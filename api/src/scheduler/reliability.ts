import { randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { APPOINTMENT_POLICY as policy } from '../../../../packages/contracts/dist/index.js';
import type { CheckInState, InboxItem, SessionUser } from '../../../../packages/contracts/dist/index.js';
import { ApiError } from '../application/errors.ts';
import { idempotent } from '../application/idempotency.ts';
import { transaction } from '../db/connection.ts';
import type { Clock } from './clock.ts';

const minute = 60_000;
const iso = (time: number) => new Date(time).toISOString();
const stages: [string, number][] = [
  ['initial_prompt', -policy.firstPromptBeforeMinutes], ['required_check_in', -policy.requiredCheckInBeforeMinutes],
  ['reminder', -policy.reminderBeforeMinutes], ['escalate_calls', -policy.humanEscalationBeforeMinutes],
  ...policy.callAttemptsBeforeMinutes.map((offset, i): [string, number] => [`call_${i + 1}`, -offset]),
  ['uncertainty_notice', -policy.uncertaintyNoticeBeforeMinutes], ['rescue_window_end', policy.replacementMaxDelayMinutes],
];
const prompts = ['initial_prompt', 'required_check_in', 'reminder', 'escalate_calls'];
interface Cycle {
  id: string; booking_id: string; assignment_id: string; schedule_revision: number;
  status: CheckInState['status']; responded_at: string | null; follow_up_required: number;
  required_at: string; scheduled_start_at: string; active_assignment_id: string | null;
  lifecycle: string; booking_version: number; customer_id: string; provider_id: string;
  assignment_version: number; assignment_state: string; check_in_response_at: string | null;
  eta_at: string | null; eta_revision: number; booking_schedule_revision: number;
  professional_name: string;
}
interface Call {
  id: string; cycle_id: string; sequence: number; scheduled_at: string;
  started_at: string | null; ended_at: string | null; outcome: string; planned_outcome: string; stale: number;
}
const cycleQuery = `SELECT c.*, b.scheduled_start_at, b.active_assignment_id, b.lifecycle,
  b.version AS booking_version, b.customer_id, b.schedule_revision AS booking_schedule_revision,
  a.provider_id, a.version AS assignment_version, a.state AS assignment_state,
  a.check_in_response_at, a.eta_at, a.eta_revision, p.name AS professional_name
  FROM check_in_cycles c JOIN bookings b ON b.id = c.booking_id
  JOIN assignments a ON a.id = c.assignment_id JOIN providers p ON p.id = a.provider_id`;

export function createReliabilityService(db: DatabaseSync, clock: Clock) {
  const cycle = (id: string) => db.prepare(`${cycleQuery} WHERE c.id = ?`).get(id) as unknown as Cycle;
  const current = (c: Cycle) => c.active_assignment_id === c.assignment_id && c.schedule_revision === c.booking_schedule_revision &&
    ['offered', 'accepted'].includes(c.assignment_state) && ['pending_provider', 'confirmed', 'needs_recovery'].includes(c.lifecycle);
  const unresolved = (c: Cycle) => current(c) && !c.responded_at && !c.check_in_response_at;

  function event(c: Cycle, type: string, message: string, recipient: 'provider' | 'customer' | 'both' | null,
    nowAt: string, payload: Record<string, unknown> = {}, actor: 'system' | 'professional' | 'demo_operator' = 'system', actorId: string | null = null) {
    db.prepare('UPDATE bookings SET version = version + 1 WHERE id = ?').run(c.booking_id);
    const version = Number(db.prepare('SELECT version FROM bookings WHERE id = ?').get(c.booking_id)!.version);
    const eventId = randomUUID();
    db.prepare('INSERT INTO domain_events VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .run(eventId, c.booking_id, version, actor, actorId, actor === 'demo_operator' ? c.provider_id : null,
        type, nowAt, JSON.stringify({ ...payload, assignmentId: c.assignment_id, scheduleRevision: c.schedule_revision, message }));
    for (const role of recipient === 'both' ? ['provider', 'customer'] : recipient ? [recipient] : []) {
      const id = randomUUID();
      db.prepare(`INSERT INTO notifications(id,recipient_user_id,recipient_provider_id,booking_id,event_id,type,payload,delivery_state)
        VALUES (?, ?, ?, ?, ?, ?, ?, 'queued')`).run(id, role === 'customer' ? c.customer_id : null,
          role === 'provider' ? c.provider_id : null, c.booking_id, eventId, type, JSON.stringify({ message }));
      db.prepare("INSERT INTO notification_outbox(id,notification_id,state,next_attempt_at) VALUES (?, ?, 'pending', ?)").run(randomUUID(), id, nowAt);
    }
  }

  /** Also reconciles appointments made by the booking service, without relying on a browser. */
  function ensureCycles() {
    const active = db.prepare(`SELECT b.id, b.schedule_revision, b.scheduled_start_at, a.id AS assignment_id,
      a.check_in_response_at, a.eta_at FROM bookings b JOIN assignments a ON a.id = b.active_assignment_id
      WHERE b.lifecycle IN ('pending_provider','confirmed','needs_recovery') AND a.state IN ('offered','accepted')
      AND a.schedule_revision = b.schedule_revision`).all();
    for (const row of active) {
      const existing = db.prepare('SELECT id FROM check_in_cycles WHERE assignment_id = ? AND schedule_revision = ?').get(row.assignment_id!, row.schedule_revision!);
      if (existing) continue;
      const start = Date.parse(String(row.scheduled_start_at));
      const id = randomUUID();
      const responded = typeof row.check_in_response_at === 'string' ? row.check_in_response_at : null;
      const status = responded ? row.eta_at && Date.parse(String(row.eta_at)) > start ? 'delayed' : 'on_time' : 'not_requested';
      db.prepare(`INSERT INTO check_in_cycles(id,booking_id,assignment_id,schedule_revision,first_prompt_at,required_at,reminder_at,escalation_at,responded_at,status)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(id, row.id!, row.assignment_id!, row.schedule_revision!,
          iso(start - 60 * minute), iso(start - 50 * minute), iso(start - 45 * minute), iso(start - 40 * minute), responded, status);
      for (const [stage, offset] of stages) db.prepare(`INSERT INTO scheduled_jobs(id,cycle_id,stage,due_at,state) VALUES (?, ?, ?, ?, ?)`)
        .run(randomUUID(), id, stage, iso(start + offset * minute), responded ? 'cancelled' : 'pending');
    }
  }

  function closeSearch(c: Cycle, state: 'cancelled' | 'expired') {
    db.prepare(`UPDATE replacement_offers SET state = ?, version = version + 1 WHERE state = 'open'
      AND search_id IN (SELECT id FROM replacement_searches WHERE booking_id = ? AND source_assignment_id = ? AND state = 'open')`)
      .run(state === 'expired' ? 'expired' : 'withdrawn', c.booking_id, c.assignment_id);
    db.prepare("UPDATE replacement_searches SET state = ?, version = version + 1 WHERE booking_id = ? AND source_assignment_id = ? AND state = 'open'")
      .run(state, c.booking_id, c.assignment_id);
  }

  function openSearch(c: Cycle, nowAt: string) {
    if (!unresolved(c) || Date.parse(nowAt) >= Date.parse(c.scheduled_start_at) + 15 * minute) return;
    const count = Number(db.prepare("SELECT COUNT(*) AS n FROM call_attempts WHERE cycle_id = ? AND outcome = 'unanswered' AND stale = 0").get(c.id)!.n);
    if (count !== policy.unansweredCallsRequired || db.prepare('SELECT id FROM replacement_searches WHERE source_assignment_id = ? AND schedule_revision = ?').get(c.assignment_id, c.schedule_revision)) return;
    db.prepare(`INSERT INTO replacement_searches(id,booking_id,schedule_revision,source_assignment_id,state,opened_at,window_end_at)
      VALUES (?, ?, ?, ?, 'open', ?, ?)`).run(randomUUID(), c.booking_id, c.schedule_revision, c.assignment_id, nowAt, iso(Date.parse(c.scheduled_start_at) + 15 * minute));
    db.prepare("UPDATE bookings SET lifecycle = 'needs_recovery' WHERE id = ?").run(c.booking_id);
    event(c, 'replacement_search_opened', 'Three simulated human calls went unanswered. Replacement search is open; no replacement is confirmed.', 'both', nowAt);
  }

  function finishCall(call: Call, nowAt: string, override?: string) {
    if (call.outcome !== 'ringing') return;
    const c = cycle(call.cycle_id);
    const stale = !unresolved(c);
    const outcome = override ?? call.planned_outcome;
    db.prepare('UPDATE call_attempts SET outcome = ?, ended_at = ?, stale = ? WHERE id = ? AND outcome = ?').run(outcome, nowAt, stale ? 1 : 0, call.id, 'ringing');
    // A running call may finish, but it cannot resurrect an obsolete assignment or mutate its booking.
    if (stale) return;
    if (outcome !== 'unanswered') db.prepare('UPDATE check_in_cycles SET follow_up_required = 1 WHERE id = ?').run(c.id);
    const message = outcome === 'unanswered' ? `Simulated human call ${call.sequence}: unanswered.`
      : `Simulated human call ${call.sequence}: ${outcome}. Arrival is still unconfirmed; human follow-up is required.`;
    event(c, `simulated_call_${outcome}`, message, 'provider', nowAt, { sequence: call.sequence, simulated: true, scheduledAt: call.scheduled_at, startedAt: call.started_at });
    if (outcome === 'unanswered') openSearch(cycle(c.id), nowAt);
  }

  function deliver(nowAt: string) {
    const failed = Number(db.prepare('SELECT fail_inbox_delivery FROM reliability_settings WHERE singleton = 1').get()!.fail_inbox_delivery) === 1;
    const pending = db.prepare("SELECT * FROM notification_outbox WHERE state IN ('pending','failed','delivering') AND next_attempt_at <= ?").all(nowAt);
    for (const row of pending) {
      db.prepare('UPDATE notifications SET delivery_state = ? WHERE id = ?').run(failed ? 'failed' : 'inbox_delivered', row.notification_id!);
      db.prepare('UPDATE notification_outbox SET state = ?, attempt_count = attempt_count + 1, next_attempt_at = ?, last_error = ? WHERE id = ?')
        .run(failed ? 'failed' : 'delivered', iso(Date.parse(nowAt) + minute), failed ? 'Simulated inbox delivery failure; retry scheduled.' : null, row.id!);
    }
  }

  function tickInTransaction() {
    const nowAt = clock.read().nowAt;
    const now = Date.parse(nowAt);
    ensureCycles();
    for (const row of db.prepare(cycleQuery).all() as unknown as Cycle[]) {
      if (!current(row)) {
        db.prepare("UPDATE check_in_cycles SET status = 'closed' WHERE id = ?").run(row.id);
        db.prepare("UPDATE scheduled_jobs SET state = 'cancelled' WHERE cycle_id = ? AND state IN ('pending','running','failed')").run(row.id);
        db.prepare("UPDATE call_attempts SET outcome = 'cancelled', ended_at = ? WHERE cycle_id = ? AND outcome = 'scheduled'").run(nowAt, row.id);
        closeSearch(row, 'cancelled');
      }
    }
    for (const call of db.prepare("SELECT * FROM call_attempts WHERE outcome = 'ringing' AND started_at <= ?").all(iso(now - policy.simulatedCallDurationMinutes * minute)) as unknown as Call[]) finishCall(call, nowAt);
    const jobs = db.prepare("SELECT * FROM scheduled_jobs WHERE state IN ('pending','running','failed') AND due_at <= ? AND (retry_at IS NULL OR retry_at <= ?) ORDER BY due_at, rowid").all(nowAt, nowAt);
    for (const job of jobs) {
      db.exec('SAVEPOINT reliability_job');
      try {
      const c = cycle(String(job.cycle_id));
      if (!current(c)) continue;
      const stage = String(job.stage);
      if (!unresolved(c) && stage !== 'rescue_window_end') {
        db.prepare("UPDATE scheduled_jobs SET state = 'cancelled' WHERE id = ?").run(job.id!); continue;
      }
      if (prompts.includes(stage)) {
        const latest = jobs.filter((candidate) => candidate.cycle_id === c.id && prompts.includes(String(candidate.stage))).at(-1);
        if (latest?.id !== job.id) {
          db.prepare("UPDATE scheduled_jobs SET state = 'succeeded', executed_at = ?, last_error = 'Coalesced into the current check-in stage' WHERE id = ?").run(nowAt, job.id!);
          continue;
        }
      }
      if (stage.startsWith('call_')) {
        if (c.follow_up_required) continue;
        const sequence = Number(stage.slice(5));
        const call = db.prepare('SELECT * FROM call_attempts WHERE cycle_id = ? AND sequence = ?').get(c.id, sequence) as unknown as Call | undefined;
        if (!call) continue;
        const previous = sequence > 1 ? db.prepare('SELECT outcome FROM call_attempts WHERE cycle_id = ? AND sequence = ?').get(c.id, sequence - 1) : null;
        if (sequence > 1 && previous?.outcome !== 'unanswered') continue;
        if (call.outcome === 'scheduled') {
          db.prepare("UPDATE call_attempts SET outcome = 'ringing', started_at = ? WHERE id = ?").run(nowAt, call.id);
          event(c, 'simulated_call_started', `Simulated human call ${sequence} is ringing. No real call was placed.`, 'provider', nowAt,
            { sequence, simulated: true, scheduledAt: call.scheduled_at, late: now > Date.parse(call.scheduled_at) + 1000 });
        }
      } else if (stage === 'rescue_window_end') {
        closeSearch(c, 'expired');
        if (unresolved(c)) event(c, 'rescue_window_ended', 'The automatic rescue window has ended. Arrival is still unconfirmed. The appointment has not been cancelled.', 'customer', nowAt);
      } else if (stage === 'uncertainty_notice') {
        event(c, 'arrival_uncertain', 'We are sorry: your professional has not confirmed arrival, and no replacement is confirmed. Arrival time is unknown.', 'customer', nowAt,
          { dueAt: job.due_at, late: now > Date.parse(String(job.due_at)) + 1000 });
      } else if (prompts.includes(stage)) {
        db.prepare("UPDATE check_in_cycles SET status = 'pending' WHERE id = ?").run(c.id);
        const messages: Record<string, string> = {
          initial_prompt: 'Please confirm arrival for your upcoming appointment.',
          required_check_in: 'Arrival check-in is required. Please respond before accepting unrelated additional work.',
          reminder: 'Reminder: please confirm arrival or report a delay for your appointment.',
          escalate_calls: 'Arrival is unconfirmed. The simulated human call sequence is starting. No real calls will be placed.',
        };
        event(c, stage, messages[stage]!, 'provider', nowAt, { dueAt: job.due_at, late: now > Date.parse(String(job.due_at)) + 1000 });
        if (stage === 'escalate_calls') {
          policy.callAttemptsBeforeMinutes.forEach((offset, i) => db.prepare(`INSERT INTO call_attempts(id,cycle_id,sequence,scheduled_at,outcome,simulated)
            VALUES (?, ?, ?, ?, 'scheduled', 1) ON CONFLICT(cycle_id,sequence) DO NOTHING`)
            .run(randomUUID(), c.id, i + 1, iso(Date.parse(c.scheduled_start_at) - offset * minute)));
        }
      }
      db.prepare("UPDATE scheduled_jobs SET state = 'succeeded', executed_at = ?, attempt_count = attempt_count + 1, last_error = NULL, retry_at = NULL WHERE id = ?").run(nowAt, job.id!);
      } catch (error) {
        db.exec('ROLLBACK TO reliability_job');
        db.prepare("UPDATE scheduled_jobs SET state = 'failed', attempt_count = attempt_count + 1, last_error = ?, retry_at = ? WHERE id = ?")
          .run((error instanceof Error ? error.message : 'Scheduler action failed').slice(0, 300), iso(now + minute), job.id!);
      } finally { db.exec('RELEASE reliability_job'); }
    }
    deliver(nowAt);
  }
  function tick() { transaction(db, tickInTransaction); }

  function authorisedCycle(user: SessionUser, bookingId: string): Cycle {
    const c = db.prepare(`${cycleQuery} WHERE b.id = ? AND c.assignment_id = b.active_assignment_id AND c.schedule_revision = b.schedule_revision`).get(bookingId) as unknown as Cycle | undefined;
    if (!c || (user.role === 'customer' ? c.customer_id !== user.id : c.provider_id !== user.providerId)) throw new ApiError(404, 'NOT_FOUND', 'Appointment not found.');
    return c;
  }
  function stateOf(c: Cycle): CheckInState {
    return { bookingId: c.booking_id, bookingVersion: c.booking_version, assignmentId: c.assignment_id,
      assignmentVersion: c.assignment_version, scheduleRevision: c.schedule_revision, startAt: c.scheduled_start_at,
      etaAt: c.eta_at, etaRevision: c.eta_revision, professionalName: c.professional_name, assignmentState: c.assignment_state,
      status: c.status, required: unresolved(c) && clock.now() >= Date.parse(c.required_at),
      responseAt: c.responded_at, followUpRequired: !!c.follow_up_required,
      etaConsentAccepted: !!db.prepare("SELECT id FROM customer_decisions WHERE booking_id = ? AND assignment_id = ? AND schedule_revision = ? AND eta_revision = ? AND type = 'wait_for_eta' LIMIT 1").get(c.booking_id, c.assignment_id, c.schedule_revision, c.eta_revision),
      searchState: (db.prepare('SELECT state FROM replacement_searches WHERE source_assignment_id = ? ORDER BY rowid DESC LIMIT 1').get(c.assignment_id)?.state as string | undefined) ?? null,
      clock: clock.read(), stages: db.prepare('SELECT stage,due_at AS dueAt,state,executed_at AS executedAt FROM scheduled_jobs WHERE cycle_id = ? ORDER BY due_at,rowid').all(c.id) as unknown as CheckInState['stages'],
      calls: (db.prepare('SELECT * FROM call_attempts WHERE cycle_id = ? ORDER BY sequence').all(c.id) as unknown as Call[]).map((call) => ({
        id: call.id, sequence: call.sequence, scheduledAt: call.scheduled_at, startedAt: call.started_at, endedAt: call.ended_at,
        outcome: call.outcome as CheckInState['calls'][number]['outcome'], simulated: true, stale: !!call.stale,
      })),
    };
  }
  function getState(user: SessionUser, bookingId: string) { return stateOf(authorisedCycle(user, bookingId)); }
  function providerStates(user: SessionUser) {
    return (db.prepare(`${cycleQuery} WHERE a.provider_id = ? AND c.assignment_id = b.active_assignment_id AND c.schedule_revision = b.schedule_revision AND c.status != 'closed'`).all(user.providerId ?? '') as unknown as Cycle[]).map(stateOf);
  }
  function versionCheck(c: Cycle, body: Record<string, unknown>) {
    if (body.expectedBookingVersion !== c.booking_version || body.expectedAssignmentVersion !== c.assignment_version) throw new ApiError(409, 'VERSION_CONFLICT', 'This appointment changed. Refresh before responding.');
    if (!current(c)) throw new ApiError(409, 'ASSIGNMENT_CHANGED', 'This assignment is no longer current.');
  }
  function respond(user: SessionUser | null, assignmentId: string, body: Record<string, unknown>, operator = false) {
    return transaction(db, () => idempotent(db, operator ? 'demo-operator' : user!.id, `check-in:${assignmentId}`, body, clock.read().nowAt, () => {
      const c = db.prepare(`${cycleQuery} WHERE a.id = ? ORDER BY c.schedule_revision DESC LIMIT 1`).get(assignmentId) as unknown as Cycle | undefined;
      if (!c || (!operator && (user?.role !== 'professional' || c.provider_id !== user.providerId))) throw new ApiError(404, 'NOT_FOUND', 'Assignment not found.');
      versionCheck(c, body);
      if (c.assignment_state !== 'accepted') throw new ApiError(409, 'REQUEST_NOT_ACCEPTED', 'Accept this request before confirming arrival.');
      if (operator && (typeof body.operatorReason !== 'string' || body.operatorReason.trim().length < 5 || body.operatorReason.length > 300)) throw new ApiError(400, 'REASON_REQUIRED', 'Record why you are responding on the professional’s behalf.');
      const nowAt = clock.read().nowAt;
      const cancellation = body.response === 'cannot_attend';
      let eta: string | null = c.scheduled_start_at;
      if (body.response === 'delayed') {
        const time = typeof body.etaAt === 'string' ? Date.parse(body.etaAt) : NaN;
        if (!Number.isFinite(time) || time <= clock.now() || time <= Date.parse(c.scheduled_start_at) || time > clock.now() + 7 * 86400_000) throw new ApiError(400, 'INVALID_ETA', 'Choose a future arrival time later than the appointment.');
        eta = iso(time);
      } else if (body.response === 'on_time') {
        if (clock.now() > Date.parse(c.scheduled_start_at)) throw new ApiError(400, 'INVALID_ETA', 'The appointment start has passed. Report an accurate delayed arrival time.');
      } else if (!cancellation) throw new ApiError(400, 'INVALID_INPUT', 'Choose on time, delayed, or cannot attend.');
      if (cancellation) {
        const reasons: Record<string, string> = { equipment_issue: 'The professional cannot attend because of an equipment issue.', transport_disruption: 'The professional cannot attend because of a transport disruption.', previous_service_overran: 'The professional cannot attend because the previous service overran.', transport: 'The professional cannot attend because of a transport disruption.', emergency: 'The professional cannot attend because of an unexpected personal emergency.', overrun: 'The professional cannot attend because the previous service overran.', other: 'The professional cannot attend because of an unexpected scheduling issue.' };
        if (typeof body.reasonCode !== 'string' || !reasons[body.reasonCode]) throw new ApiError(400, 'REASON_REQUIRED', 'Select a cancellation reason.');
        if (body.reasonCode === 'other' && (typeof body.explanation !== 'string' || body.explanation.trim().length < 5 || body.explanation.length > 300)) throw new ApiError(400, 'REASON_REQUIRED', 'Explain the cancellation for the audit record. Do not include private contact or health information.');
        // Customer sees a safe category explanation; private operator notes stay out of the inbox.
        db.prepare("UPDATE assignments SET state = 'cancelled_by_provider', ended_at = ?, end_reason_code = ?, customer_visible_reason = ?, version = version + 1 WHERE id = ?")
          .run(nowAt, body.reasonCode, reasons[body.reasonCode]!, assignmentId);
        db.prepare("UPDATE reservations SET status = 'released' WHERE assignment_id = ? AND status = 'active'").run(assignmentId);
        db.prepare("UPDATE bookings SET lifecycle = 'needs_recovery', active_assignment_id = NULL WHERE id = ?").run(c.booking_id);
        db.prepare("UPDATE check_in_cycles SET status = 'closed', responded_at = ?, follow_up_required = 0 WHERE id = ?").run(nowAt, c.id);
        closeSearch(c, 'cancelled');
        event(c, 'provider_cancelled', reasons[body.reasonCode]!, 'both', nowAt, { reasonCode: body.reasonCode, explanation: body.explanation ?? null }, operator ? 'demo_operator' : 'professional', operator ? 'local-demo-operator' : user!.id);
      } else {
        db.prepare('UPDATE assignments SET eta_at = ?, eta_revision = eta_revision + 1, check_in_response_at = ?, version = version + 1 WHERE id = ?').run(eta, nowAt, assignmentId);
        db.prepare('UPDATE check_in_cycles SET status = ?, responded_at = ?, follow_up_required = 0 WHERE id = ?').run(body.response === 'delayed' ? 'delayed' : 'on_time', nowAt, c.id);
        if (body.response === 'on_time') { closeSearch(c, 'cancelled'); db.prepare("UPDATE bookings SET lifecycle = 'confirmed' WHERE id = ?").run(c.booking_id); }
        event(c, body.response === 'delayed' ? 'provider_delayed' : 'arrival_confirmed', body.response === 'delayed'
          ? 'We are sorry: your professional reported a delay. Review the revised arrival time; this does not mean you agreed to it.' : 'Your professional explicitly confirmed arrival at the scheduled time.', 'both', nowAt,
          { etaAt: eta }, operator ? 'demo_operator' : 'professional', operator ? 'local-demo-operator' : user!.id);
      }
      if (operator) db.prepare(`INSERT INTO domain_events VALUES (?, ?, ?, 'demo_operator', 'local-demo-operator', ?, 'operator_response_recorded', ?, ?)`)
        .run(randomUUID(), c.booking_id, Number(db.prepare('SELECT version FROM bookings WHERE id = ?').get(c.booking_id)!.version), c.provider_id, nowAt, JSON.stringify({ operatorReason: body.operatorReason }));
      db.prepare("UPDATE scheduled_jobs SET state = 'cancelled' WHERE cycle_id = ? AND stage != 'rescue_window_end' AND state IN ('pending','running','failed')").run(c.id);
      db.prepare("UPDATE call_attempts SET outcome = 'cancelled', ended_at = ? WHERE cycle_id = ? AND outcome = 'scheduled'").run(nowAt, c.id);
      deliver(nowAt);
      const delivery = db.prepare('SELECT delivery_state FROM notifications WHERE booking_id = ? AND recipient_user_id = ? ORDER BY rowid DESC LIMIT 1').get(c.booking_id, c.customer_id);
      return { ok: true, customerUpdate: delivery?.delivery_state ?? 'queued' };
    }));
  }
  function inbox(user: SessionUser): InboxItem[] {
    return db.prepare(`SELECT n.id,n.booking_id AS bookingId,n.type,n.payload,e.occurred_at AS createdAt,
      n.delivery_state AS deliveryState,n.read_at AS readAt FROM notifications n JOIN domain_events e ON e.id = n.event_id
      WHERE ${user.role === 'customer' ? 'n.recipient_user_id' : 'n.recipient_provider_id'} = ? ORDER BY e.occurred_at DESC,n.rowid DESC LIMIT 100`).all(user.role === 'customer' ? user.id : user.providerId ?? '').map((row) => ({
        id: String(row.id), bookingId: String(row.bookingId), type: String(row.type), message: String(JSON.parse(String(row.payload)).message ?? ''),
        createdAt: String(row.createdAt), deliveryState: row.deliveryState as InboxItem['deliveryState'], readAt: row.readAt as string | null,
      }));
  }
  function readNotification(user: SessionUser, id: string, body: Record<string, unknown>) {
    return transaction(db, () => idempotent(db, user.id, `notification-read:${id}`, body, clock.read().nowAt, () => {
      const result = db.prepare(`UPDATE notifications SET read_at = COALESCE(read_at, ?) WHERE id = ? AND ${user.role === 'customer' ? 'recipient_user_id' : 'recipient_provider_id'} = ? AND delivery_state = 'inbox_delivered'`)
        .run(clock.read().nowAt, id, user.role === 'customer' ? user.id : user.providerId ?? '');
      if (!result.changes) throw new ApiError(404, 'NOT_FOUND', 'Delivered notification not found.');
      return { ok: true };
    }));
  }
  function overrideCall(id: string, body: Record<string, unknown>) {
    return transaction(db, () => idempotent(db, 'demo-operator', `call-outcome:${id}`, body, clock.read().nowAt, () => {
      if (!['unanswered','answered','busy','failed'].includes(String(body.outcome))) throw new ApiError(400, 'INVALID_INPUT', 'Choose a simulated call outcome.');
      const call = db.prepare('SELECT * FROM call_attempts WHERE id = ?').get(id) as unknown as Call | undefined;
      if (!call) throw new ApiError(404, 'NOT_FOUND', 'Simulated call not found.');
      if (!unresolved(cycle(call.cycle_id)) || !['scheduled','ringing'].includes(call.outcome)) throw new ApiError(409, 'VERSION_CONFLICT', 'This simulated call is no longer awaiting an outcome.');
      db.prepare('UPDATE call_attempts SET planned_outcome = ? WHERE id = ?').run(String(body.outcome), id);
      event(cycle(call.cycle_id), 'simulated_call_override', 'The demo operator selected a simulated call outcome.', null, clock.read().nowAt, { callId: id, outcome: body.outcome }, 'demo_operator', 'local-demo-operator');
      if (call.outcome === 'ringing') finishCall(call, clock.read().nowAt, String(body.outcome));
      deliver(clock.read().nowAt);
      return { ok: true };
    }));
  }
  return { tick, tickInTransaction, getState, stateOf, providerStates, respond, inbox, readNotification, overrideCall,
    demoStates: () => (db.prepare(`${cycleQuery} WHERE c.assignment_id = b.active_assignment_id AND c.schedule_revision = b.schedule_revision`).all() as unknown as Cycle[]).map(stateOf) };
}
export type ReliabilityService = ReturnType<typeof createReliabilityService>;
