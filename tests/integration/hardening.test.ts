import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { createApplication } from '../../apps/api/src/app.ts';
import { transaction } from '../../apps/api/src/db/connection.ts';
import type { SessionUser } from '../../packages/contracts/dist/index.js';

const user: SessionUser = { id: 'demo-professional', role: 'professional', displayName: 'Rahul Sharma', email: 'rahul@uc.demo.test', providerId: 'primary-professional' };
async function fixture() {
  const app = await createApplication({ databasePath: ':memory:', seedDemoData: true, demoMode: true });
  const start = Date.parse(String(app.db.prepare("SELECT scheduled_start_at FROM bookings WHERE id = 'demo-upcoming'").get()!.scheduled_start_at));
  const advance = (offset: number) => { app.clock.set(new Date(start + offset * 60_000).toISOString()); app.reliability.tick(); };
  return { ...app, start, advance, close: () => { app.stopScheduler(); app.db.close(); } };
}

test('a failed scheduler effect rolls back, persists its error, and retries once without duplicate side effects', async () => {
  const f = await fixture();
  try {
    f.db.exec(`CREATE TRIGGER fail_reminder_enqueue BEFORE INSERT ON notifications
      WHEN NEW.type = 'initial_prompt' BEGIN SELECT RAISE(ABORT, 'INJECTED_ENQUEUE_FAILURE'); END;`);
    f.advance(-60);
    const job = () => f.db.prepare("SELECT j.* FROM scheduled_jobs j JOIN check_in_cycles c ON c.id = j.cycle_id WHERE c.booking_id = 'demo-upcoming' AND j.stage = 'initial_prompt'").get()!;
    assert.equal(job().state, 'failed'); assert.match(String(job().last_error), /INJECTED_ENQUEUE_FAILURE/); assert.equal(job().attempt_count, 1);
    assert.equal(f.db.prepare("SELECT COUNT(*) AS n FROM domain_events WHERE type = 'initial_prompt'").get()!.n, 0);
    assert.equal(f.reliability.getState(user, 'demo-upcoming').status, 'not_requested');
    f.db.exec('DROP TRIGGER fail_reminder_enqueue');
    f.reliability.tick(); assert.equal(job().state, 'failed');
    f.advance(-59); assert.equal(job().state, 'succeeded'); assert.equal(job().attempt_count, 2); assert.equal(job().last_error, null);
    f.reliability.tick(); assert.equal(f.db.prepare("SELECT COUNT(*) AS n FROM domain_events WHERE type = 'initial_prompt'").get()!.n, 1);
    assert.equal(f.db.prepare("SELECT COUNT(*) AS n FROM notifications WHERE type = 'initial_prompt'").get()!.n, 1);
  } finally { f.close(); }
});

test('arrival response is committed even when inbox delivery fails, and returns its actual delivery state', async () => {
  const f = await fixture();
  try {
    f.advance(-60); f.db.prepare('UPDATE reliability_settings SET fail_inbox_delivery = 1').run();
    const state = f.reliability.getState(user, 'demo-upcoming');
    const result = f.reliability.respond(user, state.assignmentId, { response: 'on_time', expectedBookingVersion: state.bookingVersion,
      expectedAssignmentVersion: state.assignmentVersion, idempotencyKey: randomUUID() });
    assert.equal(result.customerUpdate, 'failed');
    assert.equal(f.reliability.getState(user, 'demo-upcoming').status, 'on_time');
    f.db.prepare('UPDATE reliability_settings SET fail_inbox_delivery = 0').run(); f.advance(-59);
    assert.equal(f.db.prepare("SELECT COUNT(*) AS n FROM domain_events WHERE type = 'arrival_confirmed'").get()!.n, 1);
    assert.equal(f.db.prepare("SELECT delivery_state FROM notifications WHERE type = 'arrival_confirmed' AND recipient_user_id = 'demo-customer'").get()!.delivery_state, 'inbox_delivered');
  } finally { f.close(); }
});

test('an obsolete schedule cycle cancels its pending jobs and cannot start a replacement search', async () => {
  const f = await fixture();
  try {
    f.advance(-40);
    const old = f.reliability.getState(user, 'demo-upcoming');
    // Exercise the scheduler boundary a future reschedule command must use.
    transaction(f.db, () => {
      f.db.prepare("UPDATE assignments SET state = 'superseded', ended_at = ?, version = version + 1 WHERE id = ?").run(f.clock.read().nowAt, old.assignmentId);
      f.db.prepare("UPDATE reservations SET status = 'released' WHERE assignment_id = ?").run(old.assignmentId);
      f.db.prepare(`INSERT INTO assignments(id,booking_id,provider_id,schedule_revision,state,offered_at)
        VALUES ('new-schedule-assignment','demo-upcoming','primary-professional',2,'offered',?)`).run(f.clock.read().nowAt);
      f.db.prepare(`UPDATE bookings SET schedule_revision = 2, active_assignment_id = 'new-schedule-assignment',
        scheduled_start_at = ?, scheduled_end_at = ?, lifecycle = 'pending_provider', version = version + 1 WHERE id = 'demo-upcoming'`)
        .run(new Date(f.start + 86400_000).toISOString(), new Date(f.start + 86400_000 + 3600_000).toISOString());
    });
    f.advance(-39);
    assert.equal(f.db.prepare("SELECT status FROM check_in_cycles WHERE assignment_id = ?").get(old.assignmentId)!.status, 'closed');
    assert.equal(f.db.prepare("SELECT COUNT(*) AS n FROM scheduled_jobs WHERE cycle_id IN (SELECT id FROM check_in_cycles WHERE assignment_id = ?) AND state = 'pending'").get(old.assignmentId)!.n, 0);
    assert.equal(f.db.prepare('SELECT stale FROM call_attempts WHERE id = ?').get(old.calls[0]!.id)!.stale, 1);
    assert.equal(f.reliability.getState(user, 'demo-upcoming').scheduleRevision, 2);
    assert.equal(f.reliability.getState(user, 'demo-upcoming').status, 'not_requested');
    f.advance(-15); assert.equal(f.db.prepare("SELECT COUNT(*) AS n FROM domain_events WHERE type = 'arrival_uncertain'").get()!.n, 0);
    assert.equal(f.db.prepare('SELECT COUNT(*) AS n FROM replacement_searches').get()!.n, 0);
  } finally { f.close(); }
});

test('a new urgent cycle starts calls at actual time and never treats ordinary acceptance as arrival', async () => {
  const f = await fixture();
  try {
    // A newly created urgent request is offered, with no explicit arrival response.
    f.db.prepare("UPDATE bookings SET scheduled_start_at = ?, scheduled_end_at = ? WHERE id = 'demo-request'")
      .run(new Date(f.start - 25 * 60_000).toISOString(), new Date(f.start + 35 * 60_000).toISOString());
    f.advance(-40); // Request starts in 15 minutes; its first cycle is now created/reconciled.
    const state = f.reliability.getState(user, 'demo-request');
    // Existing fixture cycle was built at startup. Rebuild as a brand new request cycle.
    f.db.prepare('DELETE FROM scheduled_jobs WHERE cycle_id IN (SELECT id FROM check_in_cycles WHERE assignment_id = ?)').run(state.assignmentId);
    f.db.prepare('DELETE FROM check_in_cycles WHERE assignment_id = ?').run(state.assignmentId);
    f.reliability.tick();
    const urgent = f.reliability.getState(user, 'demo-request');
    assert.equal(urgent.responseAt, null); assert.equal(urgent.required, true);
    assert.equal(urgent.calls[0]!.startedAt, f.clock.read().nowAt); assert.equal(urgent.calls[0]!.outcome, 'ringing');
    assert.equal(urgent.searchState, null);
    assert.throws(() => f.reliability.respond(user, urgent.assignmentId, { response: 'on_time', expectedBookingVersion: urgent.bookingVersion,
      expectedAssignmentVersion: urgent.assignmentVersion, idempotencyKey: randomUUID() }), /Accept this request/);
  } finally { f.close(); }
});
