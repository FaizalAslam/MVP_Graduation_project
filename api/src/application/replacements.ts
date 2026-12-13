import { randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { APPOINTMENT_POLICY as policy } from '../../../../packages/contracts/dist/index.js';
import type { RecoverySnapshot, ReplacementOfferView, SessionUser } from '../../../../packages/contracts/dist/index.js';
import type { Clock } from '../scheduler/clock.ts';
import { transaction } from '../db/connection.ts';
import { ApiError } from './errors.ts';
import { idempotent } from './idempotency.ts';
import { bookingDates } from './clock.ts';

const minute = 60_000;
const iso = (instant: number) => new Date(instant).toISOString();
interface Search {
  id: string; booking_id: string; schedule_revision: number; source_assignment_id: string;
  version: number; state: string; window_end_at: string;
  customer_id: string; booking_version: number; booking_revision: number;
  active_assignment_id: string | null; lifecycle: string; scheduled_start_at: string;
  service_id: string; service_area_id: string; duration_minutes: number;
  source_provider_id: string; source_state: string; check_in_response_at: string | null; source_eta: string | null; source_eta_revision: number;
}
interface Candidate { providerId: string; arrivalAt: string; endAt: string; reservedStart: string; reservedEnd: string }
const searchSql = `SELECT s.*, b.customer_id, b.version AS booking_version, b.schedule_revision AS booking_revision,
  b.active_assignment_id, b.lifecycle, b.scheduled_start_at, b.service_id, b.service_area_id,
  CAST((unixepoch(b.scheduled_end_at) - unixepoch(b.scheduled_start_at)) / 60 AS INTEGER) AS duration_minutes,
  a.provider_id AS source_provider_id, a.state AS source_state,
  a.check_in_response_at, a.eta_at AS source_eta, a.eta_revision AS source_eta_revision FROM replacement_searches s
  JOIN bookings b ON b.id = s.booking_id JOIN services sv ON sv.id = b.service_id
  JOIN assignments a ON a.id = s.source_assignment_id`;

/** Fictional pool availability; no additional provider login accounts are created. */
export function seedReplacementPool(db: DatabaseSync, clock: Clock) {
  transaction(db, () => {
    for (const [provider, offset] of [['replacement-on-time',0],['replacement-later',10]] as const) {
      if (!db.prepare('SELECT id FROM providers WHERE id = ? AND user_id IS NULL').get(provider)) continue;
      db.prepare('INSERT INTO replacement_provider_settings(provider_id,arrival_offset_minutes) VALUES (?, ?) ON CONFLICT(provider_id) DO NOTHING').run(provider, offset);
      for (const date of bookingDates(clock.read().nowAt)) db.prepare(`INSERT INTO provider_availability(id,provider_id,starts_at,ends_at)
        VALUES (?, ?, ?, ?) ON CONFLICT(id) DO NOTHING`).run(`${provider}-recovery-${date}`, provider,
          new Date(`${date}T09:00:00+05:30`).toISOString(), new Date(`${date}T20:00:00+05:30`).toISOString());
    }
  });
}

export function createReplacementService(db: DatabaseSync, clock: Clock) {
  function active(search: Search) {
    const unanswered = Number(db.prepare(`SELECT COUNT(*) AS count FROM call_attempts calls JOIN check_in_cycles c ON c.id = calls.cycle_id
      WHERE c.assignment_id = ? AND c.schedule_revision = ? AND calls.outcome = 'unanswered' AND calls.stale = 0`)
      .get(search.source_assignment_id, search.schedule_revision)?.count ?? 0);
    return search.state === 'open' && search.schedule_revision === search.booking_revision &&
      unanswered === policy.unansweredCallsRequired &&
      ['pending_provider','confirmed','needs_recovery'].includes(search.lifecycle) &&
      search.active_assignment_id === search.source_assignment_id &&
      ['offered','accepted'].includes(search.source_state) &&
      !(search.check_in_response_at && search.source_eta && search.source_eta <= search.scheduled_start_at) &&
      !db.prepare(`SELECT id FROM customer_decisions WHERE booking_id = ? AND assignment_id = ?
        AND schedule_revision = ? AND eta_revision = ? AND type = 'wait_for_eta' LIMIT 1`)
        .get(search.booking_id, search.source_assignment_id, search.schedule_revision, search.source_eta_revision);
  }
  function candidates(search: Search): Candidate[] {
    const providers = db.prepare(`SELECT p.id, settings.arrival_offset_minutes, settings.travel_minutes
      FROM providers p JOIN replacement_provider_settings settings ON settings.provider_id = p.id
      JOIN provider_services ps ON ps.provider_id = p.id AND ps.service_id = ?
      JOIN provider_service_areas pa ON pa.provider_id = p.id AND pa.service_area_id = ?
      WHERE settings.enabled = 1 AND p.id != ? ORDER BY p.id`)
      .all(search.service_id, search.service_area_id, search.source_provider_id);
    const result: Candidate[] = [];
    const start = Date.parse(search.scheduled_start_at);
    for (const provider of providers) {
      const arrival = Math.max(start + Number(provider.arrival_offset_minutes) * minute,
        Math.ceil((clock.now() + Number(provider.travel_minutes) * minute) / minute) * minute);
      if (arrival > start + policy.replacementMaxDelayMinutes * minute) continue;
      const end = arrival + search.duration_minutes * minute;
      const blocks = db.prepare('SELECT * FROM provider_availability WHERE provider_id = ? ORDER BY starts_at').all(provider.id!);
      for (const block of blocks) {
        const buffer = Number(block.travel_buffer_minutes) * minute;
        const reservedStart = iso(arrival - buffer), reservedEnd = iso(end + buffer);
        if (String(block.starts_at) > reservedStart || String(block.ends_at) < reservedEnd) continue;
        if (db.prepare(`SELECT id FROM reservations WHERE provider_id = ? AND status = 'active'
          AND starts_at < ? AND ends_at > ? LIMIT 1`).get(provider.id!, reservedEnd, reservedStart)) continue;
        result.push({ providerId: String(provider.id), arrivalAt: iso(arrival), endAt: iso(end), reservedStart, reservedEnd });
        break;
      }
    }
    return result;
  }
  function withdraw(search: Search, expired: boolean) {
    db.prepare("UPDATE replacement_offers SET state = ?, version = version + 1 WHERE search_id = ? AND state = 'open'")
      .run(expired ? 'expired' : 'withdrawn', search.id);
    db.prepare("UPDATE replacement_searches SET state = ?, version = version + 1 WHERE id = ? AND state = 'open'")
      .run(expired ? 'expired' : 'cancelled', search.id);
  }
  function refreshInTransaction() {
    const nowAt = clock.read().nowAt;
    for (const search of db.prepare(`${searchSql} WHERE s.state = 'open'`).all() as unknown as Search[]) {
      const expired = nowAt >= search.window_end_at;
      if (expired || !active(search)) { withdraw(search, expired); continue; }
      const eligible = candidates(search);
      const offers = db.prepare('SELECT * FROM replacement_offers WHERE search_id = ?').all(search.id);
      for (const offer of offers) if (offer.state === 'open' && !eligible.some((candidate) => candidate.providerId === offer.provider_id)) {
        db.prepare("UPDATE replacement_offers SET state = 'withdrawn', version = version + 1 WHERE id = ?").run(offer.id!);
      }
      for (const candidate of eligible) {
        const offer = offers.find((item) => item.provider_id === candidate.providerId);
        if (!offer) db.prepare(`INSERT INTO replacement_offers(id,search_id,provider_id,proposed_arrival_at,proposed_end_at,state,expires_at)
          VALUES (?, ?, ?, ?, ?, 'open', ?)`).run(randomUUID(), search.id, candidate.providerId, candidate.arrivalAt, candidate.endAt, search.window_end_at);
        else if (['open','withdrawn'].includes(String(offer.state)) && (offer.state !== 'open' || offer.proposed_arrival_at !== candidate.arrivalAt || offer.proposed_end_at !== candidate.endAt)) {
          db.prepare("UPDATE replacement_offers SET state = 'open', proposed_arrival_at = ?, proposed_end_at = ?, version = version + 1 WHERE id = ?")
            .run(candidate.arrivalAt, candidate.endAt, offer.id!);
        }
      }
    }
  }
  const refresh = () => transaction(db, refreshInTransaction);
  function offers(): ReplacementOfferView[] {
    refresh();
    return db.prepare(`SELECT o.id,o.provider_id AS providerId,p.name AS professionalName,s.booking_id AS bookingId,
      sv.name AS serviceName,ar.name AS serviceArea,
      CAST((unixepoch(b.scheduled_end_at) - unixepoch(b.scheduled_start_at)) / 60 AS INTEGER) AS durationMinutes,
      b.version AS bookingVersion,b.schedule_revision AS scheduleRevision,s.id AS searchId,s.version AS searchVersion,
      o.version,o.state,s.state AS searchState,b.scheduled_start_at AS startAt,o.proposed_arrival_at AS arrivalAt,
      o.proposed_end_at AS endAt,o.expires_at AS expiresAt FROM replacement_offers o
      JOIN replacement_searches s ON s.id = o.search_id JOIN bookings b ON b.id = s.booking_id
      JOIN providers p ON p.id = o.provider_id JOIN services sv ON sv.id = b.service_id
      JOIN service_areas ar ON ar.id = b.service_area_id
      ORDER BY s.opened_at DESC,o.proposed_arrival_at,p.id LIMIT 100`).all() as unknown as ReplacementOfferView[];
  }
  function snapshot(user: SessionUser, bookingId: string): RecoverySnapshot {
    const row = db.prepare(`SELECT b.*,a.id AS assignment_id,a.version AS assignment_version,a.eta_at,a.eta_revision,p.name
      FROM bookings b LEFT JOIN assignments a ON a.id = b.active_assignment_id LEFT JOIN providers p ON p.id = a.provider_id
      WHERE b.id = ? AND b.customer_id = ?`).get(bookingId, user.id);
    if (!row || user.role !== 'customer') throw new ApiError(404, 'NOT_FOUND', 'Appointment not found.');
    const accepted = !!db.prepare(`SELECT id FROM customer_decisions WHERE booking_id = ? AND assignment_id = ?
      AND schedule_revision = ? AND eta_revision = ? AND type = 'wait_for_eta' LIMIT 1`)
      .get(bookingId, row.assignment_id ?? null, row.schedule_revision!, row.eta_revision ?? null);
    const eta = typeof row.eta_at === 'string' ? row.eta_at : null;
    return {
      bookingId, bookingVersion: Number(row.version), scheduleRevision: Number(row.schedule_revision),
      startAt: String(row.scheduled_start_at), nowAt: clock.read().nowAt, lifecycle: String(row.lifecycle),
      assignmentId: typeof row.assignment_id === 'string' ? row.assignment_id : null,
      assignmentVersion: row.assignment_version == null ? null : Number(row.assignment_version),
      professionalName: typeof row.name === 'string' ? row.name : null, etaAt: eta,
      etaRevision: row.eta_revision == null ? null : Number(row.eta_revision),
      searchState: (db.prepare('SELECT state FROM replacement_searches WHERE booking_id = ? AND schedule_revision = ? ORDER BY rowid DESC LIMIT 1').get(bookingId, row.schedule_revision!)?.state as string | undefined) ?? null,
      replacementAssigned: !!row.assignment_id && !!db.prepare("SELECT id FROM assignments WHERE booking_id = ? AND schedule_revision = ? AND state = 'unassigned_unresponsive' LIMIT 1").get(bookingId, row.schedule_revision!),
      consentRequired: !!eta && eta > String(row.scheduled_start_at), consentAccepted: accepted,
    };
  }
  function emit(bookingId: string, actor: string, actorId: string, simulatedActorId: string | null, type: string,
    message: string, payload: Record<string, unknown>, recipients: { userId?: string; providerId?: string; message: string }[]) {
    const eventId = randomUUID(), nowAt = clock.read().nowAt;
    const version = db.prepare('SELECT version FROM bookings WHERE id = ?').get(bookingId)!.version;
    db.prepare('INSERT INTO domain_events VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .run(eventId, bookingId, version!, actor, actorId, simulatedActorId, type, nowAt, JSON.stringify({ ...payload, message }));
    for (const recipient of recipients) {
      const id = randomUUID();
      db.prepare(`INSERT INTO notifications(id,recipient_user_id,recipient_provider_id,booking_id,event_id,type,payload,delivery_state)
        VALUES (?, ?, ?, ?, ?, ?, ?, 'queued')`).run(id, recipient.userId ?? null, recipient.providerId ?? null, bookingId, eventId, type, JSON.stringify({ message: recipient.message }));
      db.prepare("INSERT INTO notification_outbox(id,notification_id,state,next_attempt_at) VALUES (?, ?, 'pending', ?)").run(randomUUID(), id, nowAt);
    }
  }
  function accept(providerId: string, offerId: string, body: Record<string, unknown>, operator: boolean) {
    return transaction(db, () => idempotent(db, operator ? `demo-operator:${providerId}` : providerId, `replacement-accept:${offerId}`, body, clock.read().nowAt, () => {
      const offer = db.prepare('SELECT * FROM replacement_offers WHERE id = ? AND provider_id = ?').get(offerId, providerId);
      if (!offer) throw new ApiError(404, 'NOT_FOUND', 'Offer not found.');
      const search = db.prepare(`${searchSql} WHERE s.id = ?`).get(offer.search_id!) as unknown as Search;
      if (!active(search) || offer.state !== 'open') throw new ApiError(409, 'SEARCH_CLOSED', 'This offer is no longer open. Refresh the offers.');
      if (body.expectedBookingVersion !== search.booking_version || body.expectedSearchVersion !== search.version || body.expectedOfferVersion !== offer.version) throw new ApiError(409, 'VERSION_CONFLICT', 'This appointment or offer changed. Refresh before accepting.');
      if (clock.read().nowAt >= String(offer.expires_at)) throw new ApiError(409, 'OFFER_EXPIRED', 'This rescue offer has expired.');
      const candidate = candidates(search).find((item) => item.providerId === providerId);
      if (!candidate || candidate.arrivalAt !== offer.proposed_arrival_at || candidate.endAt !== offer.proposed_end_at) throw new ApiError(409, 'OFFER_UNAVAILABLE', 'Capacity or arrival time changed. Refresh the available offers.');
      const nowAt = clock.read().nowAt, assignmentId = randomUUID();
      const reason = 'We could not confirm the original professional\'s arrival after three call attempts.';
      db.prepare(`UPDATE assignments SET state = 'unassigned_unresponsive', ended_at = ?, end_reason_code = 'arrival_unconfirmed',
        customer_visible_reason = ?, version = version + 1 WHERE id = ?`).run(nowAt, reason, search.source_assignment_id);
      db.prepare("UPDATE reservations SET status = 'released' WHERE assignment_id = ? AND status = 'active'").run(search.source_assignment_id);
      db.prepare(`INSERT INTO assignments(id,booking_id,provider_id,schedule_revision,state,offered_at,accepted_at,eta_at,eta_revision,check_in_response_at)
        VALUES (?, ?, ?, ?, 'accepted', ?, ?, ?, 1, ?)`).run(assignmentId, search.booking_id, providerId, search.schedule_revision, nowAt, nowAt, candidate.arrivalAt, nowAt);
      db.prepare("INSERT INTO reservations VALUES (?, ?, ?, ?, ?, ?, 'active')").run(randomUUID(), search.booking_id, assignmentId, providerId, candidate.reservedStart, candidate.reservedEnd);
      db.prepare("UPDATE bookings SET active_assignment_id = ?, lifecycle = 'confirmed', version = version + 1 WHERE id = ?").run(assignmentId, search.booking_id);
      db.prepare("UPDATE check_in_cycles SET status = 'closed' WHERE assignment_id = ?").run(search.source_assignment_id);
      db.prepare("UPDATE scheduled_jobs SET state = 'cancelled' WHERE cycle_id IN (SELECT id FROM check_in_cycles WHERE assignment_id = ?) AND state IN ('pending','running','failed')").run(search.source_assignment_id);
      db.prepare("UPDATE call_attempts SET outcome = 'cancelled', ended_at = ? WHERE cycle_id IN (SELECT id FROM check_in_cycles WHERE assignment_id = ?) AND outcome = 'scheduled'").run(nowAt, search.source_assignment_id);
      db.prepare("UPDATE replacement_offers SET state = 'withdrawn', version = version + 1 WHERE search_id = ? AND state = 'open' AND id != ?").run(search.id, offerId);
      db.prepare("UPDATE replacement_offers SET state = 'accepted', version = version + 1 WHERE id = ?").run(offerId);
      db.prepare("UPDATE replacement_searches SET state = 'assigned', version = version + 1 WHERE id = ?").run(search.id);
      const late = candidate.arrivalAt > search.scheduled_start_at;
      const cycleId = randomUUID(), start = Date.parse(search.scheduled_start_at);
      db.prepare(`INSERT INTO check_in_cycles(id,booking_id,assignment_id,schedule_revision,first_prompt_at,required_at,reminder_at,escalation_at,responded_at,status)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
        .run(cycleId, search.booking_id, assignmentId, search.schedule_revision,
          iso(start - policy.firstPromptBeforeMinutes * minute), iso(start - policy.requiredCheckInBeforeMinutes * minute),
          iso(start - policy.reminderBeforeMinutes * minute), iso(start - policy.humanEscalationBeforeMinutes * minute), nowAt, late ? 'delayed' : 'on_time');
      const message = late ? 'We arranged another professional with a revised arrival time. We are sorry for the delay. Please choose whether to wait; your agreement has not been assumed.' : 'Another professional has accepted your appointment and confirmed the original arrival time.';
      emit(search.booking_id, operator ? 'demo_operator' : 'professional', operator ? 'local-demo-operator' : providerId, operator ? providerId : null,
        'replacement_assigned', message, { oldAssignmentId: search.source_assignment_id, assignmentId, providerId, etaAt: candidate.arrivalAt, scheduleRevision: search.schedule_revision }, [
          { userId: search.customer_id, message }, { providerId, message: 'Your replacement assignment is confirmed. Customer approval is required before service starts; review the arrival decision.' },
          { providerId: search.source_provider_id, message: 'This appointment has been reassigned. You are no longer assigned; do not attend or start this service.' },
        ]);
      return { bookingId: search.booking_id, assignmentId, arrivalAt: candidate.arrivalAt, requiresCustomerApproval: late };
    }));
  }
  function decline(providerId: string, offerId: string, body: Record<string, unknown>, operator = false) {
    return transaction(db, () => idempotent(db, `replacement-actor:${providerId}`, `replacement-decline:${offerId}`, body, clock.read().nowAt, () => {
      const offer = db.prepare(`SELECT o.id,o.version,s.state AS search_state,s.booking_id FROM replacement_offers o
        JOIN replacement_searches s ON s.id = o.search_id WHERE o.id = ? AND o.provider_id = ? AND o.state = 'open'`).get(offerId, providerId);
      if (!offer || offer.search_state !== 'open') throw new ApiError(409, 'SEARCH_CLOSED', 'This offer is no longer open.');
      if (body.expectedOfferVersion !== offer.version) throw new ApiError(409, 'VERSION_CONFLICT', 'Refresh the offer first.');
      if (typeof body.reason !== 'string' || body.reason.trim().length < 5 || body.reason.length > 240) throw new ApiError(400, 'REASON_REQUIRED', 'Explain why this offer cannot be accepted.');
      db.prepare("UPDATE replacement_offers SET state = 'declined', version = version + 1 WHERE id = ?").run(offerId);
      emit(String(offer.booking_id), operator ? 'demo_operator' : 'professional', operator ? 'local-demo-operator' : providerId,
        operator ? providerId : null, 'replacement_offer_declined', 'A replacement candidate declined their offer. No assignment was changed.',
        { offerId, providerId, reason: body.reason.trim() }, []);
      return { ok: true, bookingId: String(offer.booking_id) };
    }));
  }
  function acceptEta(user: SessionUser, bookingId: string, body: Record<string, unknown>) {
    return transaction(db, () => idempotent(db, user.id, `arrival-consent:${bookingId}`, body, clock.read().nowAt, () => {
      const state = snapshot(user, bookingId);
      if (['cancelled_by_customer','completed','in_service'].includes(state.lifecycle) || !state.assignmentId) throw new ApiError(409, 'BOOKING_TERMINAL', 'This appointment is not awaiting an arrival decision.');
      if (body.expectedBookingVersion !== state.bookingVersion || body.assignmentId !== state.assignmentId || body.expectedAssignmentVersion !== state.assignmentVersion || body.scheduleRevision !== state.scheduleRevision || body.etaRevision !== state.etaRevision) throw new ApiError(409, 'VERSION_CONFLICT', 'The professional or arrival time changed. Review the latest update.');
      if (!state.consentRequired || !state.etaAt || state.etaAt <= clock.read().nowAt) throw new ApiError(409, 'INVALID_ETA', 'Review a current future arrival time before choosing to wait.');
      if (!state.consentAccepted) {
        db.prepare("INSERT INTO customer_decisions VALUES (?, ?, ?, ?, ?, 'wait_for_eta', ?)").run(randomUUID(), bookingId, state.assignmentId, state.scheduleRevision, state.etaRevision, clock.read().nowAt);
        db.prepare('UPDATE bookings SET version = version + 1 WHERE id = ?').run(bookingId);
        for (const search of db.prepare(`${searchSql} WHERE s.booking_id = ? AND s.state = 'open'`).all(bookingId) as unknown as Search[]) withdraw(search, false);
        const row = db.prepare('SELECT provider_id FROM assignments WHERE id = ?').get(state.assignmentId)!;
        emit(bookingId, 'customer', user.id, null, 'arrival_eta_accepted', 'The customer explicitly agreed to wait for the current revised arrival time.', { assignmentId: state.assignmentId, etaRevision: state.etaRevision, etaAt: state.etaAt }, [
          { providerId: String(row.provider_id), message: 'The customer agreed to your current revised arrival time. Any further ETA change requires fresh agreement.' },
          { userId: user.id, message: 'Your choice to wait has been recorded. Thank you for your patience and support.' },
        ]);
      }
      return snapshot(user, bookingId);
    }));
  }
  return { refresh, refreshInTransaction, offers, snapshot, accept, decline, acceptEta };
}
export type ReplacementService = ReturnType<typeof createReplacementService>;
