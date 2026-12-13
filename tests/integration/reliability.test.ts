import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdtempSync, readdirSync, rmdirSync, unlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import type { SessionUser } from '../../packages/contracts/dist/index.js';
import { createApplication } from '../../apps/api/src/app.ts';
import { respondToRequest } from '../../apps/api/src/application/booking-commands.ts';

const key = 'TestOperatorKey!2026';
const customer: SessionUser = { id: 'demo-customer', role: 'customer', displayName: 'Ananya Verma', email: 'customer@uc.demo.test', providerId: null };
const professional: SessionUser = { id: 'demo-professional', role: 'professional', displayName: 'Rahul Sharma', email: 'rahul@uc.demo.test', providerId: 'primary-professional' };
const asIso = (value: number) => new Date(value).toISOString();
async function fixture(databasePath = ':memory:') {
  const app = await createApplication({ databasePath, seedDemoData: true, demoMode: true, demoOperatorKey: key });
  const start = Date.parse(String(app.db.prepare("SELECT scheduled_start_at FROM bookings WHERE id = 'demo-upcoming'").get()!.scheduled_start_at));
  app.clock.set(asIso(start - 61 * 60_000));
  app.reliability.tick();
  const advance = (offset: number) => { app.clock.set(asIso(start + offset * 60_000)); app.reliability.tick(); };
  const state = () => app.reliability.getState(professional, 'demo-upcoming');
  const count = (type: string) => Number(app.db.prepare("SELECT COUNT(*) AS n FROM domain_events WHERE booking_id = 'demo-upcoming' AND type = ?").get(type)!.n);
  const respond = (response: string, extra: Record<string, unknown> = {}) => {
    const current = state();
    return app.reliability.respond(professional, current.assignmentId, { response, expectedBookingVersion: current.bookingVersion,
      expectedAssignmentVersion: current.assignmentVersion, idempotencyKey: randomUUID(), ...extra });
  };
  return { ...app, start, advance, state, count, respond, close: () => { app.stopScheduler(); app.db.close(); } };
}

test('exact 60/50/45/40 stages, three unique calls and search only after third unanswered outcome', async () => {
  const f = await fixture();
  try {
    assert.equal(f.state().status, 'not_requested');
    f.advance(-60.001); assert.equal(f.count('initial_prompt'), 0);
    f.advance(-60); assert.equal(f.count('initial_prompt'), 1); assert.equal(f.state().required, false);
    f.advance(-50.001); assert.equal(f.state().required, false);
    f.advance(-50); assert.equal(f.state().required, true); assert.equal(f.count('required_check_in'), 1);
    f.advance(-45); assert.equal(f.count('reminder'), 1);
    f.advance(-40); assert.equal(f.count('escalate_calls'), 1);
    assert.deepEqual(f.state().calls.map((call) => call.outcome), ['ringing','scheduled','scheduled']);
    f.advance(-39); assert.equal(f.state().calls[0]!.outcome, 'unanswered'); assert.equal(f.state().searchState, null);
    f.advance(-38); assert.equal(f.state().calls[1]!.outcome, 'ringing');
    f.advance(-37); assert.equal(f.state().calls[1]!.outcome, 'unanswered');
    f.advance(-36); assert.equal(f.state().calls[2]!.outcome, 'ringing'); assert.equal(f.state().searchState, null);
    f.advance(-35); assert.equal(f.state().searchState, 'open');
    assert.equal(f.count('replacement_search_opened'), 1);
    for (let i = 0; i < 3; i++) f.reliability.tick();
    assert.equal(f.count('replacement_search_opened'), 1);
    assert.equal(f.state().calls.length, 3);
    assert.equal(f.count('initial_prompt'), 1);
    assert.ok(f.state().calls.every((call) => call.simulated && call.startedAt && call.endedAt));
    f.advance(-15); assert.equal(f.count('arrival_uncertain'), 1);
    f.advance(15); assert.equal(f.state().searchState, 'expired');
    assert.equal(f.db.prepare("SELECT lifecycle FROM bookings WHERE id = 'demo-upcoming'").get()!.lifecycle, 'needs_recovery');
  } finally { f.close(); }
});

test('overdue jobs coalesce prompts and never fabricate past calls; uncertainty is independent', async () => {
  const f = await fixture();
  try {
    f.advance(-15);
    assert.equal(f.count('initial_prompt'), 0); assert.equal(f.count('required_check_in'), 0); assert.equal(f.count('reminder'), 0);
    assert.equal(f.count('escalate_calls'), 1); assert.equal(f.count('arrival_uncertain'), 1);
    assert.equal(f.state().calls[0]!.startedAt, asIso(f.start - 15 * 60_000));
    assert.equal(f.state().calls[0]!.scheduledAt, asIso(f.start - 40 * 60_000));
    assert.equal(f.state().searchState, null);
    f.reliability.tick(); assert.equal(f.state().calls[0]!.outcome, 'ringing');
    f.advance(-14); assert.equal(f.state().calls[1]!.startedAt, asIso(f.start - 14 * 60_000));
    f.advance(-13); assert.equal(f.state().calls[2]!.startedAt, asIso(f.start - 13 * 60_000));
    f.advance(-12); assert.equal(f.state().searchState, 'open');
    assert.equal(f.count('arrival_uncertain'), 1);
  } finally { f.close(); }
});

for (const outcome of ['answered','busy','failed']) test(`${outcome} pauses automatic calls, requires human follow-up, and does not trigger search`, async () => {
  const f = await fixture();
  try {
    f.advance(-40);
    const call = f.state().calls[0]!;
    f.reliability.overrideCall(call.id, { outcome, idempotencyKey: randomUUID() });
    f.advance(-15);
    assert.equal(f.state().followUpRequired, true);
    assert.deepEqual(f.state().calls.map((call) => call.outcome), [outcome,'scheduled','scheduled']);
    assert.equal(f.state().searchState, null); assert.equal(f.count('arrival_uncertain'), 1);
    const state = f.state();
    f.reliability.respond(null, state.assignmentId, { response: 'on_time', operatorReason: 'Professional explicitly confirmed arrival during the simulated call.',
      expectedBookingVersion: state.bookingVersion, expectedAssignmentVersion: state.assignmentVersion, idempotencyKey: randomUUID() }, true);
    assert.equal(f.state().status, 'on_time'); assert.equal(f.state().followUpRequired, false);
    const audit = f.db.prepare("SELECT actor,actor_id,simulated_actor_id FROM domain_events WHERE type = 'operator_response_recorded'").get()!;
    assert.equal(audit.actor, 'demo_operator'); assert.equal(audit.actor_id, 'local-demo-operator'); assert.equal(audit.simulated_actor_id, 'primary-professional');
  } finally { f.close(); }
});

test('provider response stops future calls; running stale call cannot change the booking', async () => {
  const f = await fixture();
  try {
    f.advance(-40); f.respond('on_time');
    const version = f.state().bookingVersion;
    f.advance(-39);
    assert.equal(f.state().bookingVersion, version);
    assert.equal(f.state().calls[0]!.stale, true);
    assert.deepEqual(f.state().calls.slice(1).map((call) => call.outcome), ['cancelled','cancelled']);
    f.advance(-15); assert.equal(f.count('arrival_uncertain'), 0); assert.equal(f.state().searchState, null);
  } finally { f.close(); }
});

test('on-time original response closes open search; delayed ETA stays anchored to original appointment and invalidates consent revision', async () => {
  const f = await fixture();
  try {
    for (const offset of [-40,-39,-38,-37,-36,-35]) f.advance(offset);
    assert.equal(f.state().searchState, 'open');
    const original = f.state();
    f.respond('delayed', { etaAt: asIso(f.start + 10 * 60_000) });
    assert.equal(f.state().searchState, 'open');
    assert.equal(f.state().startAt, original.startAt); assert.equal(f.state().etaRevision, 1);
    f.respond('delayed', { etaAt: asIso(f.start + 12 * 60_000) }); assert.equal(f.state().etaRevision, 2);
    assert.equal(f.count('provider_delayed'), 2);
    assert.equal(f.db.prepare('SELECT COUNT(*) AS n FROM customer_decisions').get()!.n, 0);
    f.respond('on_time'); assert.equal(f.state().searchState, 'cancelled');
    assert.equal(f.db.prepare("SELECT COUNT(*) AS n FROM check_in_cycles WHERE booking_id = 'demo-upcoming'").get()!.n, 1);
  } finally { f.close(); }
});

test('invalid ETA, stale versions, missing reasons, and replay mismatches do not mutate assignments', async () => {
  const f = await fixture();
  try {
    const original = f.state();
    assert.throws(() => f.respond('delayed', { etaAt: 'invalid' }), /future arrival/);
    assert.throws(() => f.respond('delayed', { etaAt: asIso(f.start) }), /future arrival/);
    assert.throws(() => f.respond('cannot_attend'), /cancellation reason/);
    assert.throws(() => f.respond('on_time', { expectedBookingVersion: 999 }), /changed/);
    assert.equal(f.state().bookingVersion, original.bookingVersion);
    const body = { response: 'on_time', expectedBookingVersion: original.bookingVersion, expectedAssignmentVersion: original.assignmentVersion, idempotencyKey: randomUUID() };
    f.reliability.respond(professional, original.assignmentId, body);
    f.reliability.respond(professional, original.assignmentId, body);
    assert.equal(f.count('arrival_confirmed'), 1);
    assert.throws(() => f.reliability.respond(professional, original.assignmentId, { ...body, response: 'delayed' }), /different input/);
    f.advance(1); assert.throws(() => f.respond('on_time'), /start has passed/);
  } finally { f.close(); }
});

test('cancellation keeps its reason, releases capacity and informs customer immediately', async () => {
  const f = await fixture();
  try {
    f.respond('cannot_attend', { reasonCode: 'transport' });
    assert.equal(f.db.prepare("SELECT state FROM assignments WHERE id = 'demo-upcoming-assignment'").get()!.state, 'cancelled_by_provider');
    assert.match(String(f.db.prepare("SELECT customer_visible_reason FROM assignments WHERE id = 'demo-upcoming-assignment'").get()!.customer_visible_reason), /transport/);
    assert.equal(f.db.prepare("SELECT status FROM reservations WHERE booking_id = 'demo-upcoming'").get()!.status, 'released');
    assert.ok(f.reliability.inbox(customer).some((item) => item.type === 'provider_cancelled' && item.deliveryState === 'inbox_delivered'));
    f.advance(-15); assert.equal(f.count('arrival_uncertain'), 0);
  } finally { f.close(); }
});

test('delivery retries independently; reading notification never counts as check-in', async () => {
  const f = await fixture();
  try {
    f.db.prepare('UPDATE reliability_settings SET fail_inbox_delivery = 1').run();
    f.advance(-60);
    let item = f.reliability.inbox(professional)[0]!;
    assert.equal(item.deliveryState, 'failed'); assert.equal(f.state().status, 'pending');
    f.db.prepare('UPDATE reliability_settings SET fail_inbox_delivery = 0').run();
    f.advance(-59); item = f.reliability.inbox(professional)[0]!;
    assert.equal(item.deliveryState, 'inbox_delivered'); assert.equal(f.count('initial_prompt'), 1);
    f.reliability.readNotification(professional, item.id, { idempotencyKey: randomUUID() });
    assert.equal(f.state().responseAt, null);
    assert.throws(() => f.reliability.readNotification(customer, item.id, { idempotencyKey: randomUUID() }), /not found/);
    f.advance(-50); assert.equal(f.state().required, true);
  } finally { f.close(); }
});

test('required check-in blocks unrelated acceptance while the affected request remains resolvable', async () => {
  const f = await fixture();
  try {
    f.advance(-50);
    assert.throws(() => respondToRequest(f.db, professional, 'demo-request', 'accept', { expectedVersion: 1, assignmentId: 'demo-request-assignment', assignmentVersion: 1 }, randomUUID()), /required arrival check-in/);
    f.respond('on_time');
    assert.equal(respondToRequest(f.db, professional, 'demo-request', 'accept', { expectedVersion: 1, assignmentId: 'demo-request-assignment', assignmentVersion: 1 }, randomUUID()).booking.lifecycle, 'confirmed');
  } finally { f.close(); }
});

test('restart reconciles overdue jobs and resumes real recorded calls without duplication', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'uc-phase4-'));
  const path = join(directory, 'restart.sqlite');
  const first = await fixture(path);
  const start = first.start;
  first.advance(-60);
  first.clock.set(asIso(start - 15 * 60_000)); // Server was offline across the intermediate stages.
  first.close();
  const second = await createApplication({ databasePath: path, seedDemoData: true, demoMode: true });
  try {
    let state = second.reliability.getState(professional, 'demo-upcoming');
    assert.equal(state.calls[0]!.startedAt, asIso(start - 15 * 60_000)); assert.equal(state.searchState, null);
    assert.ok(second.reliability.inbox(customer).some((item) => item.type === 'arrival_uncertain'));
    second.clock.set(asIso(start - 14 * 60_000)); second.reliability.tick();
    state = second.reliability.getState(professional, 'demo-upcoming');
    assert.equal(state.calls[0]!.outcome, 'unanswered'); assert.equal(state.calls[1]!.outcome, 'ringing');
    assert.equal(second.db.prepare("SELECT COUNT(*) AS n FROM domain_events WHERE booking_id = 'demo-upcoming' AND type = 'initial_prompt'").get()!.n, 1);
  } finally {
    second.stopScheduler(); second.db.close();
    for (const name of readdirSync(directory)) unlinkSync(join(directory, name));
    rmdirSync(directory);
  }
});

test('operator endpoints require local key and origin; actor inboxes and check-ins enforce ownership', async () => {
  const f = await fixture();
  f.server.listen(0, '127.0.0.1'); await once(f.server, 'listening');
  const address = f.server.address(); assert.ok(address && typeof address === 'object');
  const base = `http://127.0.0.1:${address.port}`;
  const origin = 'http://127.0.0.1:5173';
  async function login(role: 'customer' | 'professional') {
    const response = await fetch(`${base}/api/auth/login`, { method: 'POST', headers: { Origin: origin, 'X-UC-Request': '1', 'Content-Type': 'application/json' }, body: JSON.stringify(role === 'customer'
      ? { email: customer.email, password: 'CustomerDemo!2026', role } : { email: professional.email, password: 'ProviderDemo!2026', role }) });
    assert.equal(response.status, 200);
    const data = await response.json();
    return { cookie: response.headers.get('set-cookie')!.split(';')[0]!, csrf: data.csrfToken as string };
  }
  try {
    assert.equal((await fetch(`${base}/api/notifications`)).status, 401);
    assert.equal((await fetch(`${base}/api/demo/state`)).status, 403);
    assert.equal((await fetch(`${base}/api/demo/state`, { headers: { 'X-Demo-Key': key } })).status, 200);
    const body = JSON.stringify({ minutes: 0, expectedClockVersion: f.clock.read().version, idempotencyKey: randomUUID() });
    assert.equal((await fetch(`${base}/api/demo/clock/advance`, { method: 'POST', headers: { 'X-Demo-Key': key, 'Content-Type': 'application/json' }, body })).status, 403);
    const result = await fetch(`${base}/api/demo/clock/advance`, { method: 'POST', headers: { 'X-Demo-Key': key, Origin: origin, 'X-UC-Request': '1', 'Content-Type': 'application/json' }, body });
    assert.equal(result.status, 200);
    const c = await login('customer'); const p = await login('professional');
    f.advance(-50);
    const providerInbox = await fetch(`${base}/api/notifications`, { headers: { Cookie: p.cookie } }).then((response) => response.json());
    assert.ok(providerInbox.notifications.length > 0);
    const customerInbox = await fetch(`${base}/api/notifications`, { headers: { Cookie: c.cookie } }).then((response) => response.json());
    assert.equal(customerInbox.notifications.length, 0);
    assert.equal((await fetch(`${base}/api/assignments/demo-upcoming-assignment/check-in`, { method: 'POST', headers: { Cookie: c.cookie, Origin: origin, 'X-UC-Request': '1', 'X-CSRF-Token': c.csrf, 'Content-Type': 'application/json' }, body: '{}' })).status, 403);
    const readForeign = await fetch(`${base}/api/notifications/${providerInbox.notifications[0].id}/read`, { method: 'POST', headers: { Cookie: c.cookie, Origin: origin, 'X-UC-Request': '1', 'X-CSRF-Token': c.csrf, 'Content-Type': 'application/json' }, body: JSON.stringify({ idempotencyKey: randomUUID() }) });
    assert.equal(readForeign.status, 404);
    const signup = await fetch(`${base}/api/auth/customer/signup`, { method: 'POST', headers: { Origin: origin, 'X-UC-Request': '1', 'Content-Type': 'application/json' }, body: JSON.stringify({ name: 'Other Customer', email: 'other@example.test', password: 'OtherCustomer!2026' }) });
    const otherCookie = signup.headers.get('set-cookie')!.split(';')[0]!;
    assert.equal((await fetch(`${base}/api/bookings/demo-upcoming/reliability`, { headers: { Cookie: otherCookie } })).status, 404);
  } finally {
    f.stopScheduler(); await new Promise<void>((resolve) => f.server.close(() => resolve())); f.db.close();
  }
  const disabled = await createApplication({ databasePath: ':memory:', demoMode: false, demoOperatorKey: key });
  disabled.server.listen(0, '127.0.0.1'); await once(disabled.server, 'listening');
  const target = disabled.server.address(); assert.ok(target && typeof target === 'object');
  try { assert.equal((await fetch(`http://127.0.0.1:${target.port}/api/demo/state`, { headers: { 'X-Demo-Key': key } })).status, 404); }
  finally { disabled.stopScheduler(); await new Promise<void>((resolve) => disabled.server.close(() => resolve())); disabled.db.close(); }
});
