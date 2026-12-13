import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdtempSync, readdirSync, rmdirSync, unlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import type { SessionUser } from '../../packages/contracts/dist/index.js';
import { createApplication } from '../../apps/api/src/app.ts';
import { getBooking } from '../../apps/api/src/repositories/bookings.ts';
import { alternatives, providerProgress, recoverBooking } from '../../apps/api/src/application/recovery.ts';
import { respondToRequest } from '../../apps/api/src/application/booking-commands.ts';

const customer: SessionUser = { id: 'demo-customer', role: 'customer', displayName: 'Ananya', email: 'customer@uc.demo.test', providerId: null };
const professional: SessionUser = { id: 'demo-professional', role: 'professional', displayName: 'Rahul', email: 'rahul@uc.demo.test', providerId: 'primary-professional' };
const other: SessionUser = { ...customer, id: 'not-the-owner' };
async function fixture(databasePath = ':memory:') {
  const app = await createApplication({ databasePath, seedDemoData: true, demoMode: true, demoOperatorKey: 'RecoveryOperator!2026' });
  app.stopScheduler();
  const id = 'demo-upcoming';
  const read = () => getBooking(app.db, customer, id);
  const body = (booking = read()) => ({ expectedVersion: booking.version, scheduleRevision: booking.scheduleRevision, idempotencyKey: randomUUID() });
  const recover = (action: Parameters<typeof recoverBooking>[3], extra: Record<string, unknown> = {}) => recoverBooking(app.db, customer, id, action, { ...body(), ...extra });
  const progress = (action: 'arrived' | 'complete', extra: Record<string, unknown> = {}) => {
    const booking = read();
    return providerProgress(app.db, professional, booking.activeAssignmentId!, action, { ...body(booking), assignmentVersion: booking.assignment!.version, ...extra });
  };
  const checkIn = (response: string, extra: Record<string, unknown> = {}) => {
    const booking = read();
    return app.reliability.respond(professional, booking.activeAssignmentId!, { idempotencyKey: randomUUID(), response,
      expectedBookingVersion: booking.version, expectedAssignmentVersion: booking.assignment!.version, ...extra });
  };
  const close = () => { app.stopScheduler(); app.db.close(); };
  return { ...app, id, read, body, recover, progress, checkIn, close };
}
function waitBody(booking: ReturnType<typeof getBooking>) {
  const assignment = booking.activeAssignmentId ? booking.assignment : null;
  return { assignmentId: assignment?.id ?? null, assignmentVersion: assignment?.version ?? null, etaRevision: assignment?.etaRevision ?? null, etaUnknown: !assignment?.etaAt };
}

test('waiting binds to assignment/schedule/ETA; revised ETA invalidates agreement; unknown ETA is explicit', async () => {
  const f = await fixture();
  try {
    f.recover('wait', waitBody(f.read()));
    assert.equal(f.read().decisions.at(-1)!.type, 'keep_open_eta_unknown');
    const eta = new Date(Date.parse(f.read().startAt) + 10 * 60_000).toISOString(); f.checkIn('delayed', { etaAt: eta });
    const snapshot = f.read(); f.recover('wait', waitBody(snapshot));
    assert.equal(f.read().decisions.at(-1)!.etaRevision, snapshot.assignment!.etaRevision);
    f.checkIn('delayed', { etaAt: new Date(Date.parse(eta) + 5 * 60_000).toISOString() });
    const latest = f.read();
    assert.equal(latest.decisions.some((item) => item.type === 'wait_for_eta' && item.etaRevision === latest.assignment!.etaRevision), false);
    assert.throws(() => f.recover('wait', waitBody(snapshot)), /arrival estimate changed|professional changed/i);
    f.checkIn('cannot_attend', { reasonCode: 'equipment_issue' });
    f.recover('wait', waitBody(f.read()));
    assert.equal(f.read().decisions.at(-1)!.assignmentId, null);
    assert.equal(f.read().decisions.at(-1)!.type, 'keep_open_eta_unknown');
  } finally { f.close(); }
});

test('reschedule keeps booking ID/price/history, reserves new slot and cancels old jobs/offers/calls', async () => {
  const f = await fixture();
  try {
    f.checkIn('cannot_attend', { reasonCode: 'equipment_issue' });
    const previous = f.read(); const oldAssignment = previous.assignment!.id;
    f.db.prepare('UPDATE services SET price_minor = 79900, quote_version = quote_version + 1').run();
    const options = alternatives(f.db, customer, f.id, 3);
    assert.ok(options.slots.length > 0 && options.slots.length <= 3);
    const slot = options.slots.find((item) => item.professionalName === 'Rahul Sharma') ?? options.slots[0]!;
    const updated = f.recover('reschedule', { slotId: slot.id, slotVersion: slot.version, date: slot.date });
    assert.equal(updated.id, f.id); assert.equal(updated.scheduleRevision, 2); assert.equal(updated.priceMinor, previous.priceMinor);
    assert.equal(updated.lifecycle, 'pending_provider'); assert.equal(updated.scheduleHistory.length, 2);
    assert.equal(updated.scheduleHistory[0]!.startAt, previous.startAt);
    assert.equal(f.db.prepare('SELECT customer_visible_reason FROM assignments WHERE id = ?').get(oldAssignment)?.customer_visible_reason, previous.assignment!.reason);
    assert.equal(f.db.prepare("SELECT COUNT(*) AS n FROM scheduled_jobs WHERE cycle_id IN (SELECT id FROM check_in_cycles WHERE assignment_id = ?) AND state != 'cancelled'").get(oldAssignment)?.n, 0);
    assert.equal(f.db.prepare("SELECT COUNT(*) AS n FROM reservations WHERE booking_id = ? AND status = 'active'").get(f.id)?.n, 1);
    assert.equal(f.db.prepare('SELECT COUNT(*) AS n FROM scheduled_jobs WHERE cycle_id IN (SELECT id FROM check_in_cycles WHERE assignment_id = ?)').get(updated.activeAssignmentId)?.n, 9);
    assert.deepEqual(f.db.prepare('PRAGMA foreign_key_check').all(), []);
  } finally { f.close(); }
});

test('stale alternative and failed transaction cannot erase the current schedule or reservation', async () => {
  const f = await fixture();
  try {
    const original = f.read(); const option = alternatives(f.db, customer, f.id, 60).slots.find((item) => item.professionalName === 'Rahul Sharma')!;
    assert.ok(option);
    f.db.prepare('UPDATE provider_availability SET version = version + 1').run();
    assert.throws(() => f.recover('reschedule', { slotId: option.id, slotVersion: option.version, date: option.date }), /Availability changed/);
    assert.equal(f.read().startAt, original.startAt);
    const fresh = alternatives(f.db, customer, f.id, 60).slots.find((item) => item.professionalName === 'Rahul Sharma')!;
    f.db.exec("CREATE TEMP TRIGGER fail_recovery_event BEFORE INSERT ON domain_events WHEN NEW.type = 'customer_rescheduled' BEGIN SELECT RAISE(ABORT, 'TEST_RECOVERY_FAILURE'); END");
    assert.throws(() => f.recover('reschedule', { slotId: fresh.id, slotVersion: fresh.version, date: fresh.date }), /TEST_RECOVERY_FAILURE/);
    assert.equal(f.read().activeAssignmentId, original.activeAssignmentId); assert.equal(f.read().scheduleRevision, 1);
    assert.equal(f.db.prepare("SELECT COUNT(*) AS n FROM reservations WHERE booking_id = ? AND status = 'active'").get(f.id)?.n, 1);
  } finally { f.close(); }
});

test('customer cancellation needs confirmation, closes offers/jobs, keeps reasons and cannot be revived by stale arrival', async () => {
  const f = await fixture();
  try {
    const initial = f.read();
    f.clock.set(new Date(Date.parse(initial.startAt) - 40 * 60_000).toISOString()); f.reliability.tick();
    assert.throws(() => f.recover('cancel', { confirmed: false }), /Confirm that you want/);
    const before = f.read(); const input = { ...f.body(before), confirmed: true };
    const cancelled = recoverBooking(f.db, customer, f.id, 'cancel', input);
    assert.equal(cancelled.lifecycle, 'cancelled_by_customer'); assert.equal(cancelled.activeAssignmentId, null);
    assert.deepEqual(recoverBooking(f.db, customer, f.id, 'cancel', input), cancelled);
    assert.equal(f.db.prepare("SELECT COUNT(*) AS n FROM reservations WHERE booking_id = ? AND status = 'active'").get(f.id)?.n, 0);
    assert.equal(f.db.prepare("SELECT COUNT(*) AS n FROM call_attempts WHERE outcome IN ('ringing','scheduled')").get()?.n, 0);
    assert.throws(() => providerProgress(f.db, professional, before.assignment!.id, 'arrived', { ...f.body(before), assignmentVersion: before.assignment!.version }), /changed/);
    assert.throws(() => f.recover('reschedule', { slotId: '', slotVersion: '', date: '' }), /already in service or closed/);
  } finally { f.close(); }
});

test('reported arrival cannot start or complete service; explicit customer start precedes exactly-once completion/count', async () => {
  const f = await fixture();
  try {
    assert.throws(() => f.progress('complete'), /customer explicitly starts/);
    const arrived = f.progress('arrived');
    assert.equal(arrived.lifecycle, 'confirmed'); assert.equal(arrived.serviceStartedAt, null);
    assert.throws(() => f.recover('start', { ...waitBody(f.read()), confirmed: true }), /unsupported fields/);
    let booking = f.read();
    const startBody = { ...f.body(booking), assignmentId: booking.activeAssignmentId, assignmentVersion: booking.assignment!.version, etaRevision: booking.assignment!.etaRevision, confirmed: true };
    const started = recoverBooking(f.db, customer, f.id, 'start', startBody);
    assert.equal(started.lifecycle, 'in_service'); assert.ok(started.serviceStartedAt);
    const beforeCount = Number(f.db.prepare("SELECT COUNT(*) AS n FROM bookings WHERE customer_id = ? AND lifecycle = 'completed'").get(customer.id)?.n);
    booking = f.read(); const completeBody = { ...f.body(booking), assignmentVersion: booking.assignment!.version };
    const completed = providerProgress(f.db, professional, booking.activeAssignmentId!, 'complete', completeBody);
    assert.equal(completed.lifecycle, 'completed'); assert.ok(completed.serviceCompletedAt);
    assert.deepEqual(providerProgress(f.db, professional, booking.activeAssignmentId!, 'complete', completeBody), completed);
    assert.equal(f.db.prepare("SELECT COUNT(*) AS n FROM bookings WHERE customer_id = ? AND lifecycle = 'completed'").get(customer.id)?.n, beforeCount + 1);
    assert.equal(f.db.prepare("SELECT COUNT(*) AS n FROM domain_events WHERE booking_id = ? AND type = 'service_completed'").get(f.id)?.n, 1);
    assert.throws(() => f.recover('start', { ...startBody, idempotencyKey: randomUUID() }), /changed|closed/);
  } finally { f.close(); }
});

test('arrival from a prior schedule cannot start the rescheduled service; stale ETA/assignment cannot imply consent', async () => {
  const f = await fixture();
  try {
    const old = f.read(); const option = alternatives(f.db, customer, f.id, 60).slots.find((item) => item.professionalName === 'Rahul Sharma')!;
    const updated = f.recover('reschedule', { slotId: option.id, slotVersion: option.version, date: option.date });
    assert.throws(() => providerProgress(f.db, professional, old.assignment!.id, 'arrived', { ...f.body(old), assignmentVersion: old.assignment!.version }), /changed/);
    respondToRequest(f.db, professional, f.id, 'accept', { expectedVersion: updated.version, assignmentId: updated.activeAssignmentId, assignmentVersion: updated.assignment!.version }, randomUUID());
    const current = f.read();
    assert.throws(() => f.recover('start', { assignmentId: current.activeAssignmentId, assignmentVersion: current.assignment!.version, etaRevision: current.assignment!.etaRevision, confirmed: true }), /Review the current professional/);
  } finally { f.close(); }
});

test('support is direct, simulated, deduplicated and persists queued/callback/failure states', async () => {
  const f = await fixture();
  try {
    assert.throws(() => recoverBooking(f.db, other, f.id, 'human-support', { ...f.body(), channel: 'human_chat' }), /not found/);
    assert.throws(() => recoverBooking(f.db, professional, f.id, 'human-support', { ...f.body(), channel: 'human_chat' }), /Only the customer/);
    f.recover('human-support', { channel: 'human_chat' }); f.recover('human-support', { channel: 'human_chat' });
    assert.equal(f.read().supportRequests.length, 1); assert.equal(f.read().supportRequests[0]!.state, 'queued');
    f.recover('human-support', { channel: 'human_callback' });
    assert.equal(f.read().supportRequests.at(-1)!.state, 'callback_requested');
    f.db.prepare("UPDATE support_requests SET state = 'closed' WHERE channel = 'human_chat'").run();
    f.db.prepare('UPDATE recovery_settings SET support_available = 0').run();
    f.recover('human-support', { channel: 'human_chat' });
    assert.equal(f.read().supportRequests.at(-1)!.state, 'failed');
    assert.ok(f.read().history.at(-1)!.message?.includes('No real call or chat'));
    f.db.prepare('UPDATE recovery_settings SET support_available = 1').run(); f.recover('human-support', { channel: 'human_chat' });
    assert.equal(f.read().supportRequests.at(-1)!.state, 'queued');
    assert.equal(f.read().supportRequests.every((item) => item.simulated), true);
  } finally { f.close(); }
});

test('recovery HTTP routes require customer ownership, origin/CSRF and current versioned consent', async () => {
  const f = await fixture();
  try {
    f.server.listen(0, '127.0.0.1'); await once(f.server, 'listening'); f.stopScheduler();
    const address = f.server.address(); assert.ok(address && typeof address === 'object');
    const base = `http://127.0.0.1:${address.port}`;
    const login = await fetch(base + '/api/auth/login', { method: 'POST', headers: { Origin: 'http://127.0.0.1:5173', 'X-UC-Request': '1', 'Content-Type': 'application/json' }, body: JSON.stringify({ email: 'customer@uc.demo.test', password: 'CustomerDemo!2026', role: 'customer' }) });
    const session = await login.json(); const cookie = login.headers.get('set-cookie')!.split(';')[0]!;
    assert.equal((await fetch(base + `/api/bookings/${f.id}/alternatives`)).status, 401);
    assert.equal((await fetch(base + `/api/bookings/${f.id}/cancel`, { method: 'POST', headers: { Cookie: cookie, 'Content-Type': 'application/json', Origin: 'http://127.0.0.1:5173', 'X-UC-Request': '1' }, body: JSON.stringify({ ...f.body(), confirmed: true }) })).status, 403);
    const support = await fetch(base + `/api/bookings/${f.id}/human-support`, { method: 'POST', headers: { Cookie: cookie, 'Content-Type': 'application/json', Origin: 'http://127.0.0.1:5173', 'X-UC-Request': '1', 'X-CSRF-Token': session.csrfToken }, body: JSON.stringify({ ...f.body(), channel: 'human_chat' }) });
    assert.equal(support.status, 200); assert.equal((await support.json()).supportRequests[0].state, 'queued');
    await new Promise<void>((resolve, reject) => f.server.close((error) => error ? reject(error) : resolve()));
  } finally { f.close(); }
});

test('starting now revalidates full actual capacity and rolls back when another reservation conflicts', async () => {
  const f = await fixture();
  try {
    const now = Date.now();
    f.db.prepare("UPDATE reservations SET starts_at = ?, ends_at = ? WHERE booking_id = 'demo-request'")
      .run(new Date(now + 30 * 60_000).toISOString(), new Date(now + 90 * 60_000).toISOString());
    f.progress('arrived'); const booking = f.read();
    assert.throws(() => f.recover('start', { assignmentId: booking.activeAssignmentId, assignmentVersion: booking.assignment!.version, etaRevision: booking.assignment!.etaRevision, confirmed: true }), /no longer has capacity/);
    assert.equal(f.read().lifecycle, 'confirmed'); assert.equal(f.read().serviceStartedAt, null);
    assert.equal(f.read().decisions.some((item) => item.type === 'start_service_now'), false);
  } finally { f.close(); }
});

test('no-slot recovery is honest and unavailable replacement actors are excluded', async () => {
  const f = await fixture();
  try {
    f.db.prepare('UPDATE replacement_provider_settings SET enabled = 0').run();
    const available = alternatives(f.db, customer, f.id, 60);
    assert.ok(available.slots.length); assert.ok(available.slots.every((slot) => slot.professionalName === 'Rahul Sharma'));
    f.db.prepare("UPDATE provider_availability SET ends_at = strftime('%Y-%m-%dT%H:%M:%fZ', starts_at, '+1 minute')").run();
    assert.deepEqual(alternatives(f.db, customer, f.id).slots, []);
    f.recover('human-support', { channel: 'human_chat' });
    assert.equal(f.read().supportRequests[0]!.state, 'queued');
  } finally { f.close(); }
});

test('replacement actor progress requires local operator auth and records operator plus simulated actor audit', async () => {
  const f = await fixture();
  try {
    const slot = alternatives(f.db, customer, f.id, 60).slots.find((item) => item.professionalName !== 'Rahul Sharma')!; assert.ok(slot);
    f.recover('reschedule', { date: slot.date, slotId: slot.id, slotVersion: slot.version });
    let booking = f.read();
    const providerId = String(f.db.prepare('SELECT provider_id FROM assignments WHERE id = ?').get(booking.activeAssignmentId!)!.provider_id);
    f.server.listen(0, '127.0.0.1'); await once(f.server, 'listening'); f.stopScheduler();
    const address = f.server.address(); assert.ok(address && typeof address === 'object'); const base = `http://127.0.0.1:${address.port}`;
    assert.equal((await fetch(base + '/api/demo/service-progress')).status, 403);
    const headers = { Origin: 'http://127.0.0.1:5173', 'X-UC-Request': '1', 'X-Demo-Key': 'RecoveryOperator!2026', 'Content-Type': 'application/json' };
    const update = async (action: string) => {
      booking = f.read();
      const result = await fetch(base + `/api/demo/assignments/${booking.activeAssignmentId}/${action}`, { method: 'POST', headers,
        body: JSON.stringify({ ...f.body(booking), providerId, assignmentVersion: booking.assignment!.version }) });
      assert.equal(result.status, 200); return result.json();
    };
    await update('accept'); await update('arrived');
    booking = f.read();
    f.recover('start', { assignmentId: booking.activeAssignmentId, assignmentVersion: booking.assignment!.version, etaRevision: booking.assignment!.etaRevision, confirmed: true });
    await update('complete');
    assert.equal(f.read().lifecycle, 'completed');
    const events = f.db.prepare("SELECT actor, actor_id, simulated_actor_id FROM domain_events WHERE booking_id = ? AND type IN ('provider_arrived','service_completed')").all(f.id);
    assert.equal(events.length, 2);
    assert.ok(events.every((item) => item.actor === 'demo_operator' && item.actor_id === 'local-demo-operator' && item.simulated_actor_id === providerId));
  } finally {
    f.stopScheduler();
    if (f.server.listening) await new Promise<void>((resolve, reject) => f.server.close((error) => error ? reject(error) : resolve()));
    f.close();
  }
});

test('schedule history, explicit start consent and support requests survive a server/database reopen', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'uc-phase6-')); const path = join(directory, 'recovery.sqlite');
  const first = await fixture(path);
  const originalStart = first.read().startAt;
  try {
    first.recover('human-support', { channel: 'human_chat' });
    const slot = alternatives(first.db, customer, first.id, 60).slots.find((item) => item.professionalName === 'Rahul Sharma')!;
    const rescheduled = first.recover('reschedule', { slotId: slot.id, slotVersion: slot.version, date: slot.date });
    respondToRequest(first.db, professional, first.id, 'accept', { expectedVersion: rescheduled.version, assignmentId: rescheduled.activeAssignmentId, assignmentVersion: rescheduled.assignment!.version }, randomUUID());
    first.progress('arrived'); const booking = first.read();
    first.recover('start', { assignmentId: booking.activeAssignmentId, assignmentVersion: booking.assignment!.version, etaRevision: booking.assignment!.etaRevision, confirmed: true });
  } finally { first.close(); }
  const second = await fixture(path);
  try {
    const booking = second.read();
    assert.equal(booking.lifecycle, 'in_service'); assert.ok(booking.serviceStartedAt);
    assert.equal(booking.scheduleHistory[0]!.startAt, originalStart); assert.equal(booking.scheduleHistory.length, 2);
    assert.equal(booking.decisions.filter((item) => item.type === 'start_service_now').length, 1);
    assert.equal(booking.supportRequests.length, 1); assert.equal(booking.supportRequests[0]!.state, 'queued');
    assert.equal(second.progress('complete').lifecycle, 'completed');
    assert.equal(second.read().history.filter((item) => item.type === 'service_completed').length, 1);
  } finally {
    second.close(); for (const file of readdirSync(directory)) unlinkSync(join(directory, file)); rmdirSync(directory);
  }
});
