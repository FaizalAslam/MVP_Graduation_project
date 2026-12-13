import { createHash, randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { APPOINTMENT_POLICY, DECLINE_REASONS } from '../../../../packages/contracts/dist/index.js';
import type { BookingDetail, SessionUser } from '../../../../packages/contracts/dist/index.js';
import { transaction } from '../db/connection.ts';
import { getBooking } from '../repositories/bookings.ts';
import { catalogue, resolveSlot } from './availability.ts';
import { clockNow } from './clock.ts';
import { ApiError } from './errors.ts';

function text(value: unknown, name: string, min = 1, max = 200): string {
  if (typeof value !== 'string' || value.trim().length < min || value.trim().length > max || /[\x00-\x1f\x7f]/.test(value)) {
    throw new ApiError(400, 'INVALID_INPUT', `Enter a valid ${name}.`);
  }
  return value.trim();
}
function fields(body: Record<string, unknown>, allowed: string[]) {
  if (Object.keys(body).some((key) => !allowed.includes(key))) throw new ApiError(400, 'INVALID_INPUT', 'The request includes unsupported fields.');
}
function version(value: unknown): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 1) throw new ApiError(400, 'INVALID_INPUT', 'Refresh the appointment before trying again.');
  return value;
}

function idempotent(db: DatabaseSync, user: SessionUser, command: string, key: unknown, input: unknown, operation: () => BookingDetail) {
  const idempotencyKey = text(key, 'request key', 8, 128);
  const requestHash = createHash('sha256').update(JSON.stringify(input)).digest('hex');
  return transaction(db, () => {
    const previous = db.prepare('SELECT request_hash, result FROM idempotency_records WHERE actor_scope = ? AND command = ? AND key = ?').get(user.id, command, idempotencyKey);
    if (previous) {
      if (previous.request_hash !== requestHash) throw new ApiError(409, 'IDEMPOTENCY_CONFLICT', 'This request key was already used for a different action.');
      return { booking: JSON.parse(String(previous.result)) as BookingDetail, replayed: true };
    }
    const booking = operation();
    db.prepare('INSERT INTO idempotency_records VALUES (?, ?, ?, ?, ?, ?)').run(user.id, command, idempotencyKey, requestHash, JSON.stringify(booking), clockNow(db));
    return { booking, replayed: false };
  });
}

function event(db: DatabaseSync, bookingId: string, aggregateVersion: number, user: SessionUser, type: string, message: string, now: string, recipient: { userId?: string; providerId?: string }) {
  const eventId = randomUUID();
  const payload = JSON.stringify({ message });
  db.prepare('INSERT INTO domain_events VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)').run(eventId, bookingId, aggregateVersion, user.id === 'local-demo-operator' ? 'demo_operator' : user.role, user.id, user.id === 'local-demo-operator' ? user.providerId : null, type, now, payload);
  const notificationId = randomUUID();
  db.prepare(`INSERT INTO notifications(id, recipient_user_id, recipient_provider_id, booking_id, event_id, type, payload, delivery_state)
    VALUES (?, ?, ?, ?, ?, ?, ?, 'queued')`).run(notificationId, recipient.userId ?? null, recipient.providerId ?? null, bookingId, eventId, type, payload);
  db.prepare("INSERT INTO notification_outbox VALUES (?, ?, 'pending', 0, ?, NULL)").run(randomUUID(), notificationId, now);
}

/** Persist timing now; Phase 4 executes these jobs. No past calls or deliveries are invented. */
export function scheduleCheckIn(db: DatabaseSync, bookingId: string, assignmentId: string, startAt: string, scheduleRevision = 1) {
  const cycleId = randomUUID();
  const relative = (minutes: number) => new Date(Date.parse(startAt) - minutes * 60_000).toISOString();
  db.prepare(`INSERT INTO check_in_cycles(id, booking_id, assignment_id, schedule_revision, first_prompt_at, required_at,
    reminder_at, escalation_at, status) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'not_requested')`)
    .run(cycleId, bookingId, assignmentId, scheduleRevision, relative(APPOINTMENT_POLICY.firstPromptBeforeMinutes), relative(APPOINTMENT_POLICY.requiredCheckInBeforeMinutes), relative(APPOINTMENT_POLICY.reminderBeforeMinutes), relative(APPOINTMENT_POLICY.humanEscalationBeforeMinutes));
  const stages: [string, number][] = [
    ['initial_prompt', 60], ['required_check_in', 50], ['reminder', 45], ['escalate_calls', 40],
    ...APPOINTMENT_POLICY.callAttemptsBeforeMinutes.map((minute, index): [string, number] => [`call_${index + 1}`, minute]),
    ['uncertainty_notice', 15], ['rescue_window_end', -15],
  ];
  for (const [stage, minutes] of stages) db.prepare(`INSERT INTO scheduled_jobs(id, cycle_id, stage, due_at, state)
    VALUES (?, ?, ?, ?, 'pending')`).run(randomUUID(), cycleId, stage, relative(minutes));
}

export function createBooking(db: DatabaseSync, user: SessionUser, body: Record<string, unknown>, key: unknown) {
  if (user.role !== 'customer') throw new ApiError(403, 'FORBIDDEN', 'Only customers can create a booking.');
  fields(body, ['serviceId', 'serviceAreaId', 'date', 'slotId', 'slotVersion', 'quoteVersion', 'address']);
  const address = body.address;
  if (!address || typeof address !== 'object' || Array.isArray(address)) throw new ApiError(400, 'INVALID_INPUT', 'Enter a service address.');
  const addressBody = address as Record<string, unknown>;
  fields(addressBody, ['line1', 'city', 'postalCode']);
  const input = {
    serviceId: text(body.serviceId, 'service'), serviceAreaId: text(body.serviceAreaId, 'area'),
    date: text(body.date, 'date', 10, 10), slotId: text(body.slotId, 'slot', 64, 64), slotVersion: text(body.slotVersion, 'slot version', 64, 64),
    quoteVersion: version(body.quoteVersion),
    address: { line1: text(addressBody.line1, 'address', 5), city: text(addressBody.city, 'city'), postalCode: text(addressBody.postalCode, 'postal code', 6, 6) },
  };
  if (input.serviceAreaId !== 'saket-demo' || input.address.city.toLowerCase() !== 'new delhi' || input.address.postalCode !== '110017') {
    throw new ApiError(400, 'UNSUPPORTED_SERVICE_AREA', 'The demo serves Saket, New Delhi, postal code 110017.');
  }
  return idempotent(db, user, 'create_booking', key, input, () => {
    const service = catalogue(db).services.find((item) => item.id === input.serviceId);
    if (!service) throw new ApiError(400, 'UNSUPPORTED_SERVICE_AREA', 'Choose a supported service.');
    if (service.quoteVersion !== input.quoteVersion) throw new ApiError(409, 'QUOTE_CHANGED', 'The service quote changed. Review the current price and duration before confirming.');
    const selected = resolveSlot(db, input);
    const now = clockNow(db);
    if (selected.slot.startAt <= now) throw new ApiError(409, 'SLOT_UNAVAILABLE', 'Choose a future appointment.');
    const bookingId = randomUUID();
    const assignmentId = randomUUID();
    db.prepare(`INSERT INTO bookings(id, customer_id, service_id, address_snapshot, service_area_id,
      scheduled_start_at, scheduled_end_at, lifecycle, price_minor, currency, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, 'pending_provider', ?, 'INR', ?)`)
      .run(bookingId, user.id, input.serviceId, JSON.stringify(input.address), input.serviceAreaId, selected.slot.startAt, selected.slot.endAt, service.priceMinor, now);
    db.prepare("INSERT INTO booking_schedule_history VALUES (?, 1, ?, ?, 'customer_booking', ?, ?)").run(bookingId, selected.slot.startAt, selected.slot.endAt, user.id, now);
    db.prepare(`INSERT INTO assignments(id, booking_id, provider_id, schedule_revision, state, offered_at)
      VALUES (?, ?, ?, 1, 'offered', ?)`).run(assignmentId, bookingId, selected.providerId, now);
    db.prepare('UPDATE bookings SET active_assignment_id = ? WHERE id = ?').run(assignmentId, bookingId);
    db.prepare("INSERT INTO reservations VALUES (?, ?, ?, ?, ?, ?, 'active')").run(randomUUID(), bookingId, assignmentId, selected.providerId, selected.reservedStart, selected.reservedEnd);
    scheduleCheckIn(db, bookingId, assignmentId, selected.slot.startAt);
    event(db, bookingId, 1, user, 'booking_created', 'Your request has been sent. Waiting for professional confirmation.', now, { userId: user.id });
    event(db, bookingId, 1, user, 'provider_request_created', 'New AC service request awaiting acceptance.', now, { providerId: selected.providerId });
    return getBooking(db, user, bookingId);
  });
}

export function respondToRequest(db: DatabaseSync, user: SessionUser, bookingId: string, action: 'accept' | 'decline', body: Record<string, unknown>, key: unknown) {
  if (user.role !== 'professional' || !user.providerId) throw new ApiError(403, 'FORBIDDEN', 'Only the assigned professional can respond.');
  fields(body, ['expectedVersion', 'assignmentId', 'assignmentVersion', ...(action === 'decline' ? ['reasonCode', 'reason'] : [])]);
  const reasonCode = action === 'decline' ? text(body.reasonCode, 'decline reason') : null;
  if (reasonCode && !Object.hasOwn(DECLINE_REASONS, reasonCode)) throw new ApiError(400, 'INVALID_INPUT', 'Choose a decline reason.');
  const reason = action === 'decline' ? reasonCode === 'other' ? text(body.reason, 'explanation', 5, 240) : DECLINE_REASONS[reasonCode as keyof typeof DECLINE_REASONS] : null;
  const input = { bookingId, action, expectedVersion: version(body.expectedVersion), assignmentId: text(body.assignmentId, 'assignment'), assignmentVersion: version(body.assignmentVersion), reasonCode, reason };
  return idempotent(db, user, `request_${action}`, key, input, () => {
    const booking = getBooking(db, user, bookingId);
    const assignment = booking.assignment;
    if (booking.version !== input.expectedVersion || assignment?.version !== input.assignmentVersion || assignment.id !== input.assignmentId || booking.activeAssignmentId !== assignment.id || assignment.state !== 'offered' || booking.lifecycle !== 'pending_provider') {
      throw new ApiError(409, 'STALE_APPOINTMENT', 'This request changed. Refresh to see its current status.');
    }
    const now = clockNow(db);
    if (booking.startAt <= now) throw new ApiError(409, 'REQUEST_EXPIRED', 'The appointment time has passed. This request can no longer be accepted or declined.');
    if (action === 'accept') {
      const required = db.prepare(`SELECT c.id FROM check_in_cycles c JOIN bookings b ON b.id = c.booking_id
        JOIN assignments a ON a.id = c.assignment_id WHERE a.provider_id = ? AND b.active_assignment_id = a.id
        AND c.booking_id != ? AND a.state = 'accepted' AND c.responded_at IS NULL AND a.check_in_response_at IS NULL
        AND c.status IN ('not_requested','pending') AND c.required_at <= ? AND b.lifecycle IN ('confirmed','needs_recovery') LIMIT 1`).get(user.providerId, bookingId, now);
      if (required) throw new ApiError(409, 'CHECK_IN_REQUIRED', 'Respond to the required arrival check-in on your existing appointment before accepting additional work.');
      if (!db.prepare("SELECT id FROM reservations WHERE assignment_id = ? AND status = 'active'").get(assignment.id)) throw new ApiError(409, 'SLOT_UNAVAILABLE', 'This request no longer has reserved capacity. Refresh the appointment.');
      db.prepare("UPDATE assignments SET state = 'accepted', accepted_at = ?, version = version + 1 WHERE id = ?").run(now, assignment.id);
      db.prepare("UPDATE bookings SET lifecycle = 'confirmed', version = version + 1 WHERE id = ?").run(bookingId);
    } else {
      db.prepare(`UPDATE assignments SET state = 'declined', ended_at = ?, end_reason_code = ?, customer_visible_reason = ?, version = version + 1 WHERE id = ?`).run(now, reasonCode, reason, assignment.id);
      db.prepare("UPDATE reservations SET status = 'released' WHERE assignment_id = ? AND status = 'active'").run(assignment.id);
      db.prepare("UPDATE bookings SET active_assignment_id = NULL, lifecycle = 'needs_recovery', version = version + 1 WHERE id = ?").run(bookingId);
      db.prepare("UPDATE check_in_cycles SET status = 'closed' WHERE assignment_id = ?").run(assignment.id);
      db.prepare("UPDATE scheduled_jobs SET state = 'cancelled' WHERE cycle_id IN (SELECT id FROM check_in_cycles WHERE assignment_id = ?) AND state = 'pending'").run(assignment.id);
    }
    const owner = db.prepare('SELECT customer_id FROM bookings WHERE id = ?').get(bookingId);
    event(db, bookingId, booking.version + 1, user, action === 'accept' ? 'provider_request_accepted' : 'provider_request_declined',
      action === 'accept' ? 'Your professional accepted the appointment. Arrival check-in is still pending.' : `Your professional declined the request. Reason: ${reason}. Your booking needs attention.`, now, { userId: String(owner?.customer_id) });
    return getBooking(db, user, bookingId);
  });
}
