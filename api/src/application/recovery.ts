import { randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import type { AlternativesResponse, BookingDetail, SessionUser } from '../../../../packages/contracts/dist/index.js';
import { transaction } from '../db/connection.ts';
import { getBooking } from '../repositories/bookings.ts';
import { availability, resolveSlot, seedBookableAvailability } from './availability.ts';
import { scheduleCheckIn } from './booking-commands.ts';
import { bookingDates, clockNow } from './clock.ts';
import { ApiError } from './errors.ts';
import { idempotent } from './idempotency.ts';

const openLifecycles = ['pending_provider', 'confirmed', 'needs_recovery'];
function open(booking: BookingDetail) {
  if (!openLifecycles.includes(booking.lifecycle)) throw new ApiError(409, 'BOOKING_TERMINAL', 'This appointment is already in service or closed. Refresh to see its current status.');
}
function fields(body: Record<string, unknown>, allowed: string[]) {
  if (Object.keys(body).some((key) => !['idempotencyKey', ...allowed].includes(key))) throw new ApiError(400, 'INVALID_INPUT', 'The request includes unsupported fields.');
}
function current(booking: BookingDetail, body: Record<string, unknown>, requireAssignment = false) {
  if (body.expectedVersion !== booking.version || body.scheduleRevision !== booking.scheduleRevision) throw new ApiError(409, 'VERSION_CONFLICT', 'The appointment changed. Review its current details before confirming.');
  if (requireAssignment && (!booking.assignment || !booking.activeAssignmentId || booking.assignment.id !== booking.activeAssignmentId || body.assignmentId !== booking.activeAssignmentId || body.assignmentVersion !== booking.assignment.version)) {
    throw new ApiError(409, 'ASSIGNMENT_CHANGED', 'The assigned professional changed. Refresh the appointment.');
  }
}
function command(db: DatabaseSync, user: SessionUser, name: string, body: Record<string, unknown>, action: () => BookingDetail): BookingDetail {
  try { return transaction(db, () => idempotent(db, user.id, `recovery_${name}`, body, clockNow(db), action)); }
  catch (error) {
    if (error instanceof Error && error.message.includes('PROVIDER_CAPACITY_CONFLICT')) throw new ApiError(409, 'SLOT_UNAVAILABLE', 'The professional no longer has capacity for the full service. Choose another appointment or ask for human help.');
    throw error;
  }
}
function metadata(db: DatabaseSync, id: string) {
  const row = db.prepare('SELECT service_id, service_area_id, customer_id FROM bookings WHERE id = ?').get(id)!;
  return { serviceId: String(row.service_id), serviceAreaId: String(row.service_area_id), customerId: String(row.customer_id) };
}
function duration(booking: BookingDetail) { return (Date.parse(booking.endAt) - Date.parse(booking.startAt)) / 60_000; }

function record(db: DatabaseSync, booking: BookingDetail, user: SessionUser, type: string, message: string, providerIds: string[], payload: Record<string, unknown> = {}) {
  const now = clockNow(db); const eventId = randomUUID();
  db.prepare('UPDATE bookings SET version = version + 1 WHERE id = ?').run(booking.id);
  const demoActor = user.id === 'local-demo-operator';
  db.prepare('INSERT INTO domain_events VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)').run(eventId, booking.id, booking.version + 1,
    demoActor ? 'demo_operator' : user.role, user.id, demoActor ? user.providerId : null, type, now, JSON.stringify({ ...payload, message }));
  const recipients = [{ userId: metadata(db, booking.id).customerId, providerId: null }, ...[...new Set(providerIds)].map((providerId) => ({ userId: null, providerId }))];
  for (const recipient of recipients) {
    const id = randomUUID();
    db.prepare(`INSERT INTO notifications(id,recipient_user_id,recipient_provider_id,booking_id,event_id,type,payload,delivery_state)
      VALUES (?, ?, ?, ?, ?, ?, ?, 'queued')`).run(id, recipient.userId, recipient.providerId, booking.id, eventId, type, JSON.stringify({ message }));
    db.prepare("INSERT INTO notification_outbox(id,notification_id,state,next_attempt_at) VALUES (?, ?, 'pending', ?)").run(randomUUID(), id, now);
  }
}
function providers(db: DatabaseSync, bookingId: string): string[] {
  return db.prepare('SELECT provider_id FROM assignments WHERE booking_id = ?').all(bookingId).map((row) => String(row.provider_id));
}
function stopWork(db: DatabaseSync, bookingId: string) {
  db.prepare("UPDATE replacement_offers SET state = 'withdrawn', version = version + 1 WHERE search_id IN (SELECT id FROM replacement_searches WHERE booking_id = ?) AND state = 'open'").run(bookingId);
  db.prepare("UPDATE replacement_searches SET state = 'cancelled', version = version + 1 WHERE booking_id = ? AND state = 'open'").run(bookingId);
  db.prepare("UPDATE scheduled_jobs SET state = 'cancelled' WHERE cycle_id IN (SELECT id FROM check_in_cycles WHERE booking_id = ?) AND state IN ('pending','running','failed')").run(bookingId);
  db.prepare("UPDATE call_attempts SET outcome = 'cancelled', ended_at = ?, stale = 1 WHERE cycle_id IN (SELECT id FROM check_in_cycles WHERE booking_id = ?) AND outcome IN ('scheduled','ringing')").run(clockNow(db), bookingId);
  db.prepare("UPDATE check_in_cycles SET status = 'closed', follow_up_required = 0 WHERE booking_id = ?").run(bookingId);
}
function endAssignment(db: DatabaseSync, bookingId: string, reason: string) {
  db.prepare("UPDATE assignments SET state = 'superseded', ended_at = ?, end_reason_code = ?, version = version + 1 WHERE booking_id = ? AND state IN ('offered','accepted')").run(clockNow(db), reason, bookingId);
  db.prepare("UPDATE reservations SET status = 'released' WHERE booking_id = ? AND status = 'active'").run(bookingId);
}
function decision(db: DatabaseSync, booking: BookingDetail, type: string, assignmentId: string | null, etaRevision: number | null) {
  db.prepare('INSERT INTO customer_decisions VALUES (?, ?, ?, ?, ?, ?, ?)').run(randomUUID(), booking.id, assignmentId, booking.scheduleRevision, etaRevision, type, clockNow(db));
}

export function alternatives(db: DatabaseSync, user: SessionUser, bookingId: string, limit = 3): AlternativesResponse {
  const booking = getBooking(db, user, bookingId); open(booking);
  const meta = metadata(db, bookingId); seedBookableAvailability(db);
  const slots = bookingDates(clockNow(db)).flatMap((date) => availability(db, meta.serviceId, meta.serviceAreaId, date,
    { excludeBookingId: bookingId, includeDemoActors: true, durationMinutes: duration(booking) }).slots.map((slot) => ({ ...slot, date })))
    .filter((slot) => !(slot.startAt === booking.startAt && slot.professionalName === booking.assignment?.professionalName))
    .filter((slot) => !(slot.professionalName === booking.assignment?.professionalName && booking.assignment?.etaAt && slot.startAt < booking.assignment.etaAt))
    .sort((a, b) => Math.abs(Date.parse(a.startAt) - Date.parse(booking.startAt)) - Math.abs(Date.parse(b.startAt) - Date.parse(booking.startAt)) || a.startAt.localeCompare(b.startAt) || a.professionalName.localeCompare(b.professionalName));
  return { slots: slots.slice(0, Math.min(60, Math.max(3, limit))), total: slots.length, bookingVersion: booking.version };
}

export function recoverBooking(db: DatabaseSync, user: SessionUser, bookingId: string, action: 'wait' | 'cancel' | 'reschedule' | 'start' | 'human-support', body: Record<string, unknown>): BookingDetail {
  if (user.role !== 'customer') throw new ApiError(403, 'FORBIDDEN', 'Only the customer can make this choice.');
  const extra = action === 'wait' ? ['assignmentId','assignmentVersion','etaRevision','etaUnknown'] : action === 'reschedule' ? ['slotId','slotVersion','date'] : action === 'start' ? ['assignmentId','assignmentVersion','etaRevision','confirmed'] : action === 'human-support' ? ['channel'] : ['confirmed'];
  fields(body, ['expectedVersion', 'scheduleRevision', ...extra]);
  return command(db, user, `${bookingId}_${action}`, body, () => {
    const booking = getBooking(db, user, bookingId);
    current(booking, body, action === 'start');
    const now = clockNow(db);
    if (action === 'human-support') {
      if (body.channel !== 'human_chat' && body.channel !== 'human_callback') throw new ApiError(400, 'INVALID_INPUT', 'Choose a human chat or callback request.');
      const existing = db.prepare("SELECT id FROM support_requests WHERE booking_id = ? AND customer_id = ? AND channel = ? AND state IN ('requested','queued','callback_requested','connected')").get(bookingId, user.id, body.channel);
      if (existing) return booking;
      const available = db.prepare('SELECT support_available FROM recovery_settings WHERE singleton = 1').get()?.support_available === 1;
      const state = available ? body.channel === 'human_chat' ? 'queued' : 'callback_requested' : 'failed';
      db.prepare('INSERT INTO support_requests VALUES (?, ?, ?, ?, ?, 1, ?)').run(randomUUID(), bookingId, user.id, body.channel, state, now);
      record(db, booking, user, 'human_support_requested', available ? 'Demo: your request for a human representative has been recorded. No real call or chat has been started.' : 'Demo support is unavailable. Your request could not be queued. No real call or chat has been started.', [], { channel: body.channel, state, simulated: true });
      return getBooking(db, user, bookingId);
    }
    open(booking);
    if (action === 'wait') {
      const assignment = booking.activeAssignmentId ? booking.assignment : null;
      if (assignment) current(booking, body, true);
      else if (body.assignmentId !== null || body.assignmentVersion !== null || body.etaRevision !== null) throw new ApiError(409, 'ASSIGNMENT_CHANGED', 'Review the current unassigned appointment before keeping it open.');
      if (assignment && (!['offered','accepted'].includes(assignment.state) || body.etaRevision !== assignment.etaRevision)) throw new ApiError(409, 'INVALID_ETA', 'The arrival estimate changed or the professional has not accepted. Review the latest update.');
      if (assignment?.etaAt ? body.etaUnknown !== false || assignment.etaAt <= now : body.etaUnknown !== true) throw new ApiError(409, 'INVALID_ETA', 'Choose the current future ETA, or explicitly keep the appointment open with an unknown arrival time.');
      const type = assignment?.etaAt ? 'wait_for_eta' : 'keep_open_eta_unknown';
      if (!booking.decisions.some((item) => item.type === type && item.assignmentId === (assignment?.id ?? null) && item.scheduleRevision === booking.scheduleRevision && item.etaRevision === (assignment?.etaRevision ?? null))) {
        decision(db, booking, type, assignment?.id ?? null, assignment?.etaRevision ?? null);
        record(db, booking, user, 'customer_waiting', assignment?.etaAt ? `Customer agreed to wait for arrival at ${new Intl.DateTimeFormat('en-IN', { timeZone: 'Asia/Kolkata', day: 'numeric', month: 'short', year: 'numeric', hour: 'numeric', minute: '2-digit' }).format(new Date(assignment.etaAt))} IST.` : 'Customer chose to keep the appointment open; arrival time is not confirmed.', providers(db, bookingId), { assignmentId: assignment?.id ?? null, scheduleRevision: booking.scheduleRevision, etaRevision: assignment?.etaRevision ?? null, etaAt: assignment?.etaAt ?? null });
      }
      return getBooking(db, user, bookingId);
    }
    if (action === 'cancel') {
      if (body.confirmed !== true) throw new ApiError(400, 'CUSTOMER_APPROVAL_REQUIRED', 'Confirm that you want to cancel this appointment.');
      const afterDisruption = booking.history.some((item) => /delayed|provider_cancelled|declined|uncertainty|replacement_search|unresponsive/.test(item.type)) || booking.lifecycle === 'needs_recovery' || !!booking.assignment?.reason || !!booking.assignment?.etaAt && booking.assignment.etaAt > booking.startAt;
      stopWork(db, bookingId); endAssignment(db, bookingId, 'cancelled_by_customer');
      decision(db, booking, 'cancel', booking.activeAssignmentId, booking.assignment?.etaRevision ?? null);
      db.prepare("UPDATE bookings SET lifecycle = 'cancelled_by_customer', active_assignment_id = NULL WHERE id = ?").run(bookingId);
      record(db, booking, user, 'customer_cancelled', 'Customer confirmed cancellation. No payment, fee or refund was processed in this demo.', providers(db, bookingId), { afterDisruption });
      return getBooking(db, user, bookingId);
    }
    if (action === 'reschedule') {
      const meta = metadata(db, bookingId);
      if (typeof body.date !== 'string' || typeof body.slotId !== 'string' || typeof body.slotVersion !== 'string') throw new ApiError(400, 'INVALID_INPUT', 'Choose an available alternative appointment.');
      const selected = resolveSlot(db, { ...meta, date: body.date, slotId: body.slotId, slotVersion: body.slotVersion }, { excludeBookingId: bookingId, includeDemoActors: true, durationMinutes: duration(booking) });
      const previousProvider = booking.activeAssignmentId ? db.prepare('SELECT provider_id FROM assignments WHERE id = ?').get(booking.activeAssignmentId)?.provider_id : null;
      if (selected.providerId === previousProvider && (selected.slot.startAt === booking.startAt || booking.assignment?.etaAt && selected.slot.startAt < booking.assignment.etaAt)) throw new ApiError(409, 'SLOT_UNAVAILABLE', 'Choose a different feasible appointment.');
      stopWork(db, bookingId); endAssignment(db, bookingId, 'customer_rescheduled');
      decision(db, booking, 'reschedule', booking.activeAssignmentId, booking.assignment?.etaRevision ?? null);
      const revision = booking.scheduleRevision + 1; const assignmentId = randomUUID();
      db.prepare(`INSERT INTO assignments(id,booking_id,provider_id,schedule_revision,state,offered_at) VALUES (?, ?, ?, ?, 'offered', ?)`).run(assignmentId, bookingId, selected.providerId, revision, now);
      db.prepare(`UPDATE bookings SET scheduled_start_at = ?, scheduled_end_at = ?, schedule_revision = ?, active_assignment_id = ?, lifecycle = 'pending_provider', service_started_at = NULL, service_completed_at = NULL WHERE id = ?`).run(selected.slot.startAt, selected.slot.endAt, revision, assignmentId, bookingId);
      db.prepare("INSERT INTO reservations VALUES (?, ?, ?, ?, ?, ?, 'active')").run(randomUUID(), bookingId, assignmentId, selected.providerId, selected.reservedStart, selected.reservedEnd);
      db.prepare("INSERT INTO booking_schedule_history VALUES (?, ?, ?, ?, 'customer_rescheduled', ?, ?)").run(bookingId, revision, selected.slot.startAt, selected.slot.endAt, user.id, now);
      scheduleCheckIn(db, bookingId, assignmentId, selected.slot.startAt, revision);
      record(db, booking, user, 'customer_rescheduled', 'Customer confirmed a new appointment. Waiting for professional acceptance. The previous schedule is retained in history.', providers(db, bookingId), { oldStartAt: booking.startAt, newStartAt: selected.slot.startAt, scheduleRevision: revision });
      return getBooking(db, user, bookingId);
    }
    const assignment = booking.assignment!;
    if (body.confirmed !== true || assignment.state !== 'accepted' || !assignment.arrivalReportedAt || body.etaRevision !== assignment.etaRevision) throw new ApiError(409, 'CUSTOMER_APPROVAL_REQUIRED', 'Review the current professional and reported arrival before explicitly starting service.');
    const reservation = db.prepare("SELECT * FROM reservations WHERE assignment_id = ? AND status = 'active'").get(assignment.id);
    if (!reservation) throw new ApiError(409, 'SLOT_UNAVAILABLE', 'This assignment no longer has reserved capacity. Ask for human help.');
    const buffer = Number(db.prepare('SELECT COALESCE(MAX(travel_buffer_minutes),0) AS buffer FROM provider_availability WHERE provider_id = ? AND starts_at <= ? AND ends_at >= ?').get(String(reservation.provider_id), String(reservation.starts_at), String(reservation.ends_at))?.buffer ?? 0) * 60_000;
    db.prepare('UPDATE reservations SET starts_at = ?, ends_at = ? WHERE id = ?').run(new Date(Date.parse(now) - buffer).toISOString(), new Date(Date.parse(now) + duration(booking) * 60_000 + buffer).toISOString(), String(reservation.id));
    stopWork(db, bookingId);
    decision(db, booking, 'start_service_now', assignment.id, assignment.etaRevision);
    db.prepare("UPDATE bookings SET lifecycle = 'in_service', service_started_at = ? WHERE id = ?").run(now, bookingId);
    record(db, booking, user, 'service_started', 'Customer explicitly confirmed: start service now with the currently assigned professional.', providers(db, bookingId));
    return getBooking(db, user, bookingId);
  });
}

export function providerProgress(db: DatabaseSync, user: SessionUser, assignmentId: string, action: 'arrived' | 'complete', body: Record<string, unknown>): BookingDetail {
  if (user.role !== 'professional' || !user.providerId) throw new ApiError(403, 'FORBIDDEN', 'Only the assigned professional can update service progress.');
  const providerId = user.providerId;
  fields(body, ['expectedVersion','scheduleRevision','assignmentVersion']);
  const assignment = db.prepare('SELECT booking_id FROM assignments WHERE id = ? AND provider_id = ?').get(assignmentId, user.providerId);
  if (!assignment) throw new ApiError(404, 'NOT_FOUND', 'Assignment not found.');
  const bookingId = String(assignment.booking_id);
  return command(db, user, `${assignmentId}_${action}`, body, () => {
    const booking = getBooking(db, user, bookingId); current(booking, { ...body, assignmentId }, true);
    if (booking.assignment?.state !== 'accepted') throw new ApiError(409, 'ASSIGNMENT_CHANGED', 'This professional is no longer authorised for the appointment.');
    const now = clockNow(db);
    if (action === 'arrived') {
      open(booking);
      if (booking.assignment.arrivalReportedAt) return booking;
      stopWork(db, bookingId);
      db.prepare('UPDATE assignments SET arrival_reported_at = ?, check_in_response_at = ?, eta_at = ?, eta_revision = eta_revision + 1, version = version + 1 WHERE id = ?').run(now, now, now, assignmentId);
      db.prepare('UPDATE check_in_cycles SET responded_at = ? WHERE assignment_id = ?').run(now, assignmentId);
      record(db, booking, user, 'provider_arrived', `${booking.assignment.professionalName} marked arrival. Customer confirmation is required before service starts. This is a demo report, not verified location.`, [providerId]);
    } else {
      if (booking.lifecycle !== 'in_service' || !booking.serviceStartedAt || !booking.decisions.some((item) => item.type === 'start_service_now' && item.assignmentId === assignmentId && item.scheduleRevision === booking.scheduleRevision)) throw new ApiError(409, 'CUSTOMER_APPROVAL_REQUIRED', 'Service can be completed only after the customer explicitly starts it.');
      stopWork(db, bookingId);
      db.prepare("UPDATE reservations SET status = 'released' WHERE booking_id = ? AND status = 'active'").run(bookingId);
      db.prepare("UPDATE assignments SET state = 'completed', ended_at = ?, version = version + 1 WHERE id = ?").run(now, assignmentId);
      db.prepare("UPDATE bookings SET lifecycle = 'completed', active_assignment_id = NULL, service_completed_at = ? WHERE id = ?").run(now, bookingId);
      record(db, booking, user, 'service_completed', 'The customer-approved service was marked completed by the professional.', [providerId]);
    }
    return getBooking(db, user, bookingId);
  });
}
