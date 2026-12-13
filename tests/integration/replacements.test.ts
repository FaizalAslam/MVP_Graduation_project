import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdtempSync, readdirSync, rmdirSync, unlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import type { RecoverySnapshot, ReplacementOfferView, SessionUser } from '../../packages/contracts/dist/index.js';
import { createApplication } from '../../apps/api/src/app.ts';
import { recoverBooking } from '../../apps/api/src/application/recovery.ts';
import { getBooking } from '../../apps/api/src/repositories/bookings.ts';

const customer: SessionUser = { id: 'demo-customer', role: 'customer', displayName: 'Ananya Verma', email: 'customer@uc.demo.test', providerId: null };
const professional: SessionUser = { id: 'demo-professional', role: 'professional', displayName: 'Rahul Sharma', email: 'rahul@uc.demo.test', providerId: 'primary-professional' };
async function setup(databasePath = ':memory:') {
  const app = await createApplication({ databasePath, seedDemoData: true, demoMode: true, demoOperatorKey: 'ReplacementTest!2026' });
  const start = Date.parse(String(app.db.prepare("SELECT scheduled_start_at FROM bookings WHERE id = 'demo-upcoming'").get()!.scheduled_start_at));
  // Place this deterministic booking at 15:00 IST so the full service fits fixture availability.
  const day = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(start));
  const scheduled = Date.parse(`${day}T15:00:00+05:30`);
  app.db.prepare("UPDATE bookings SET scheduled_start_at = ?, scheduled_end_at = ? WHERE id = 'demo-upcoming'").run(new Date(scheduled).toISOString(), new Date(scheduled + 60 * 60000).toISOString());
  app.db.prepare("UPDATE reservations SET starts_at = ?, ends_at = ? WHERE booking_id = 'demo-upcoming'").run(new Date(scheduled).toISOString(), new Date(scheduled + 60 * 60000).toISOString());
  // Rebuild the fixture cycle deadlines consistently with its changed test schedule.
  const cycle = app.db.prepare("SELECT id FROM check_in_cycles WHERE booking_id = 'demo-upcoming'").get()!;
  const offsets: Record<string, number> = { initial_prompt:60, required_check_in:50, reminder:45, escalate_calls:40, call_1:40, call_2:38, call_3:36, uncertainty_notice:15, rescue_window_end:-15 };
  for (const [stage, offset] of Object.entries(offsets)) app.db.prepare('UPDATE scheduled_jobs SET due_at = ? WHERE cycle_id = ? AND stage = ?').run(new Date(scheduled - offset * 60000).toISOString(), cycle.id!, stage);
  app.db.prepare('UPDATE check_in_cycles SET first_prompt_at = ?, required_at = ?, reminder_at = ?, escalation_at = ? WHERE id = ?').run(...[60,50,45,40].map((offset) => new Date(scheduled - offset * 60000).toISOString()), cycle.id!);
  function advance(offset: number) { app.clock.set(new Date(scheduled + offset * 60000).toISOString()); app.reliability.tick(); app.replacements.refresh(); }
  function search() { for (const offset of [-60,-50,-45,-40,-39,-38,-37,-36,-35]) advance(offset); }
  function body(offer: ReplacementOfferView) { return { expectedBookingVersion: offer.bookingVersion, expectedSearchVersion: offer.searchVersion, expectedOfferVersion: offer.version, idempotencyKey: randomUUID() }; }
  function accept(offer: ReplacementOfferView, input = body(offer)) { return app.replacements.accept(offer.providerId, offer.id, input, true); }
  function agree(state: RecoverySnapshot) { return app.replacements.acceptEta(customer, state.bookingId, {
    expectedBookingVersion: state.bookingVersion, assignmentId: state.assignmentId, expectedAssignmentVersion: state.assignmentVersion,
    scheduleRevision: state.scheduleRevision, etaRevision: state.etaRevision, idempotencyKey: randomUUID(),
  }); }
  return { ...app, start: scheduled, advance, search, body, accept, agree, close: () => { app.stopScheduler(); app.db.close(); } };
}

test('replacement offers open after three unanswered calls; source remains assigned until a winner', async () => {
  const f = await setup();
  try {
    f.advance(-40); assert.equal(f.replacements.offers().length, 0);
    for (const offset of [-39,-38,-37,-36]) f.advance(offset);
    assert.equal(f.replacements.offers().length, 0);
    f.advance(-35); const offers = f.replacements.offers(); assert.equal(offers.length, 2);
    assert.equal(f.db.prepare("SELECT state FROM assignments WHERE id = 'demo-upcoming-assignment'").get()!.state, 'accepted');
    assert.ok(offers.every((offer) => Date.parse(offer.arrivalAt) <= f.start + 15 * 60000));
    f.replacements.refresh(); assert.equal(f.replacements.offers().length, 2);
  } finally { f.close(); }
});

test('full eligibility and exact +15 boundary exclude unqualified, busy and +16 minute candidates', async () => {
  const f = await setup();
  try {
    f.db.prepare("UPDATE replacement_provider_settings SET arrival_offset_minutes = 15 WHERE provider_id = 'replacement-on-time'").run();
    f.db.prepare("UPDATE replacement_provider_settings SET arrival_offset_minutes = 16 WHERE provider_id = 'replacement-later'").run();
    f.search(); let offers = f.replacements.offers().filter((offer) => offer.state === 'open');
    assert.equal(offers.length, 1); assert.equal(Date.parse(offers[0]!.arrivalAt), f.start + 15 * 60000);
    f.db.prepare("DELETE FROM provider_services WHERE provider_id = 'replacement-on-time'").run();
    assert.equal(f.replacements.offers().filter((offer) => offer.state === 'open').length, 0);
    f.db.prepare("INSERT INTO provider_services VALUES ('replacement-on-time','ac-service')").run();
    const tooShortEnd = new Date(f.start + 60 * 60000).toISOString();
    f.db.prepare("UPDATE provider_availability SET ends_at = ? WHERE provider_id = 'replacement-on-time' AND starts_at < ?").run(tooShortEnd, tooShortEnd);
    assert.equal(f.replacements.offers().filter((offer) => offer.state === 'open').length, 0);
  } finally { f.close(); }
});

test('first valid acceptance atomically replaces original; competing acceptance and replay create one winner', async () => {
  const f = await setup();
  try {
    f.search(); const offers = f.replacements.offers(); const input = f.body(offers[0]!);
    const accepted = f.accept(offers[0]!, input);
    assert.deepEqual(f.accept(offers[0]!, input), accepted);
    assert.throws(() => f.accept(offers[1]!), /no longer open/);
    assert.equal(f.db.prepare("SELECT COUNT(*) AS n FROM assignments WHERE booking_id = 'demo-upcoming' AND state = 'accepted'").get()!.n, 1);
    assert.equal(f.db.prepare("SELECT state FROM assignments WHERE id = 'demo-upcoming-assignment'").get()!.state, 'unassigned_unresponsive');
    assert.equal(f.db.prepare("SELECT status FROM reservations WHERE id = 'demo-upcoming-reservation'").get()!.status, 'released');
    assert.equal(f.db.prepare("SELECT COUNT(*) AS n FROM reservations WHERE booking_id = 'demo-upcoming' AND status = 'active'").get()!.n, 1);
    assert.equal(f.db.prepare("SELECT COUNT(*) AS n FROM domain_events WHERE type = 'replacement_assigned'").get()!.n, 1);
    assert.deepEqual(f.db.prepare('PRAGMA foreign_key_check').all(), []);
    const history = getBooking(f.db, customer, 'demo-upcoming').history.map((event) => event.type);
    assert.ok(history.indexOf('replacement_assigned') > history.indexOf('replacement_search_opened'));
    const currentVersion = Number(f.db.prepare("SELECT version FROM bookings WHERE id = 'demo-upcoming'").get()!.version);
    const oldVersion = Number(f.db.prepare("SELECT version FROM assignments WHERE id = 'demo-upcoming-assignment'").get()!.version);
    assert.throws(() => f.reliability.respond(professional, 'demo-upcoming-assignment', { response: 'on_time', expectedBookingVersion: currentVersion, expectedAssignmentVersion: oldVersion, idempotencyKey: randomUUID() }), /changed|current/);
  } finally { f.close(); }
});

test('late replacement requires explicit versioned consent; another ETA invalidates earlier agreement', async () => {
  const f = await setup();
  try {
    f.search(); const late = f.replacements.offers().find((offer) => offer.providerId === 'replacement-later')!;
    const accepted = f.accept(late); assert.equal(accepted.requiresCustomerApproval, true);
    let state = f.replacements.snapshot(customer, 'demo-upcoming');
    assert.equal(state.consentRequired, true); assert.equal(state.consentAccepted, false);
    state = f.agree(state); assert.equal(state.consentAccepted, true);
    const current = f.reliability.demoStates().find((item) => item.bookingId === 'demo-upcoming')!;
    f.reliability.respond(null, accepted.assignmentId, { response: 'delayed', etaAt: new Date(f.start + 12 * 60000).toISOString(),
      expectedBookingVersion: current.bookingVersion, expectedAssignmentVersion: current.assignmentVersion,
      operatorReason: 'Replacement professional supplied a new estimated arrival.', idempotencyKey: randomUUID() }, true);
    const updated = f.replacements.snapshot(customer, 'demo-upcoming');
    assert.equal(updated.consentAccepted, false); assert.equal(updated.etaRevision, (state.etaRevision ?? 0) + 1);
    assert.throws(() => f.agree(state), /changed/);
    assert.equal(f.agree(updated).consentAccepted, true);
    assert.equal(f.db.prepare("SELECT COUNT(*) AS n FROM customer_decisions WHERE type = 'wait_for_eta'").get()!.n, 2);
  } finally { f.close(); }
});

test('original on-time response closes offers; customer cancellation/reschedule never gets resurrected', async () => {
  const f = await setup();
  try {
    f.search(); const offer = f.replacements.offers()[0]!;
    const state = f.reliability.getState(professional, 'demo-upcoming');
    f.reliability.respond(professional, state.assignmentId, { response: 'on_time', expectedBookingVersion: state.bookingVersion, expectedAssignmentVersion: state.assignmentVersion, idempotencyKey: randomUUID() });
    assert.throws(() => f.accept(offer), /no longer open/);
    assert.equal(f.db.prepare("SELECT active_assignment_id FROM bookings WHERE id = 'demo-upcoming'").get()!.active_assignment_id, state.assignmentId);
  } finally { f.close(); }
  for (const mutation of ["lifecycle = 'cancelled_by_customer'", 'schedule_revision = schedule_revision + 1']) {
    const g = await setup();
    try { g.search(); const offer = g.replacements.offers()[0]!; g.db.exec(`UPDATE bookings SET ${mutation} WHERE id = 'demo-upcoming'`); assert.throws(() => g.accept(offer), /no longer open/); }
    finally { g.close(); }
  }
});

test('late stale offers and enqueue failures leave the original assignment and capacity intact', async () => {
  const f = await setup();
  try {
    f.search(); const offer = f.replacements.offers()[0]!;
    f.db.exec("CREATE TRIGGER fail_replacement_enqueue BEFORE INSERT ON notifications BEGIN SELECT RAISE(ABORT,'TEST_REPLACEMENT_ENQUEUE_FAILURE'); END;");
    assert.throws(() => f.accept(offer), /TEST_REPLACEMENT_ENQUEUE_FAILURE/);
    assert.equal(f.db.prepare("SELECT state FROM assignments WHERE id = 'demo-upcoming-assignment'").get()!.state, 'accepted');
    assert.equal(f.db.prepare("SELECT status FROM reservations WHERE id = 'demo-upcoming-reservation'").get()!.status, 'active');
    assert.equal(f.db.prepare("SELECT state FROM replacement_offers WHERE id = ?").get(offer.id)!.state, 'open');
    f.db.exec('DROP TRIGGER fail_replacement_enqueue');
    f.advance(15);
    assert.throws(() => f.accept(offer), /no longer open|expired/);
    assert.equal(f.db.prepare("SELECT lifecycle FROM bookings WHERE id = 'demo-upcoming'").get()!.lifecycle, 'needs_recovery');
  } finally { f.close(); }
});

test('all candidates may decline; silence still notifies at S-15 without fake reassignment', async () => {
  const f = await setup();
  try {
    f.search(); for (const offer of f.replacements.offers()) f.replacements.decline(offer.providerId, offer.id, { expectedOfferVersion: offer.version, reason: 'Unavailable for this appointment.', idempotencyKey: randomUUID() });
    assert.equal(f.replacements.offers().filter((offer) => offer.state === 'open').length, 0);
    f.advance(-15);
    assert.equal(f.db.prepare("SELECT COUNT(*) AS n FROM domain_events WHERE type = 'arrival_uncertain' AND booking_id = 'demo-upcoming'").get()!.n, 1);
    assert.equal(f.db.prepare("SELECT COUNT(*) AS n FROM domain_events WHERE type = 'replacement_assigned'").get()!.n, 0);
  } finally { f.close(); }
});

test('eligibility is rechecked at acceptance for capacity, area and travel changes', async () => {
  for (const change of ['capacity','area','travel']) {
    const f = await setup();
    try {
      f.search(); const offer = f.replacements.offers()[0]!;
      if (change === 'capacity') {
        // Occupy the candidate with another real reservation after their offer was made.
        f.db.prepare(`INSERT INTO assignments(id,booking_id,provider_id,schedule_revision,state,offered_at)
          VALUES ('competing-work','demo-completed-1',?,1,'accepted',?)`).run(offer.providerId, f.clock.read().nowAt);
        f.db.prepare("INSERT INTO reservations VALUES ('competing-capacity','demo-completed-1','competing-work',?,?,?,'active')")
          .run(offer.providerId, offer.arrivalAt, offer.endAt);
      } else if (change === 'area') f.db.prepare('DELETE FROM provider_service_areas WHERE provider_id = ?').run(offer.providerId);
      else f.db.prepare('UPDATE replacement_provider_settings SET travel_minutes = 60 WHERE provider_id = ?').run(offer.providerId);
      assert.throws(() => f.accept(offer), /Capacity or arrival/);
      assert.equal(f.db.prepare("SELECT state FROM assignments WHERE id = 'demo-upcoming-assignment'").get()!.state, 'accepted');
      assert.equal(f.db.prepare("SELECT COUNT(*) AS n FROM domain_events WHERE type = 'replacement_assigned'").get()!.n, 0);
    } finally { f.close(); }
  }
});

test('an original delayed response keeps search useful until the customer explicitly chooses that ETA', async () => {
  const f = await setup();
  try {
    f.search(); const old = f.replacements.offers()[0]!;
    const state = f.reliability.getState(professional, 'demo-upcoming');
    f.reliability.respond(professional, state.assignmentId, { response: 'delayed', etaAt: new Date(f.start + 20 * 60000).toISOString(),
      expectedBookingVersion: state.bookingVersion, expectedAssignmentVersion: state.assignmentVersion, idempotencyKey: randomUUID() });
    const offer = f.replacements.offers().find((item) => item.id === old.id)!;
    assert.equal(offer.state, 'open'); assert.ok(offer.bookingVersion > old.bookingVersion);
    assert.throws(() => f.accept(old), /changed/);
    const recovery = f.replacements.snapshot(customer, 'demo-upcoming');
    recoverBooking(f.db, customer, 'demo-upcoming', 'wait', { expectedVersion: recovery.bookingVersion, scheduleRevision: recovery.scheduleRevision,
      assignmentId: recovery.assignmentId, assignmentVersion: recovery.assignmentVersion, etaRevision: recovery.etaRevision,
      etaUnknown: false, idempotencyKey: randomUUID() });
    assert.throws(() => f.accept(offer), /no longer open/);
    f.replacements.refresh(); assert.equal(f.replacements.offers().filter((item) => item.state === 'open').length, 0);
  } finally { f.close(); }
});

test('confirmed replacement suppresses no-replacement notice; explicit customer cancellation wins stale offers', async () => {
  const f = await setup();
  try {
    f.search(); f.accept(f.replacements.offers()[0]!); f.advance(-15);
    assert.equal(f.db.prepare("SELECT COUNT(*) AS n FROM domain_events WHERE type = 'arrival_uncertain' AND booking_id = 'demo-upcoming'").get()!.n, 0);
    assert.equal(f.replacements.snapshot(customer, 'demo-upcoming').consentRequired, false);
  } finally { f.close(); }
  const g = await setup();
  try {
    g.search(); const offer = g.replacements.offers()[0]!;
    const state = g.replacements.snapshot(customer, 'demo-upcoming');
    recoverBooking(g.db, customer, 'demo-upcoming', 'cancel', { expectedVersion: state.bookingVersion, scheduleRevision: state.scheduleRevision, confirmed: true, idempotencyKey: randomUUID() });
    assert.throws(() => g.accept(offer), /no longer open/);
    assert.equal(g.replacements.snapshot(customer, 'demo-upcoming').replacementAssigned, false);
    assert.equal(g.db.prepare("SELECT COUNT(*) AS n FROM reservations WHERE booking_id = 'demo-upcoming' AND status = 'active'").get()!.n, 0);
  } finally { g.close(); }
});

test('HTTP competing demo accepts have one winner; actor, origin, CSRF and ownership guards hold', async () => {
  const f = await setup(); f.search();
  f.server.listen(0, '127.0.0.1'); await once(f.server, 'listening');
  const address = f.server.address(); assert.ok(address && typeof address === 'object');
  const base = `http://127.0.0.1:${address.port}`, origin = 'http://127.0.0.1:5173';
  const headers = { Origin: origin, 'X-UC-Request': '1', 'X-Demo-Key': 'ReplacementTest!2026', 'Content-Type': 'application/json' };
  async function login(role: 'customer' | 'professional') {
    const response = await fetch(base + '/api/auth/login', { method: 'POST', headers, body: JSON.stringify({ role,
      email: role === 'customer' ? customer.email : professional.email, password: role === 'customer' ? 'CustomerDemo!2026' : 'ProviderDemo!2026' }) });
    assert.equal(response.status, 200); const body = await response.json();
    return { Cookie: response.headers.get('set-cookie')!.split(';')[0]!, 'X-CSRF-Token': body.csrfToken as string };
  }
  try {
    const offers = f.replacements.offers(); const first = offers[0]!;
    assert.equal((await fetch(base + '/api/demo/replacements')).status, 403);
    assert.equal((await fetch(base + '/api/bookings/demo-upcoming/recovery')).status, 401);
    const c = await login('customer'), p = await login('professional');
    const action = `/api/demo/replacement-offers/${first.id}/accept`;
    assert.equal((await fetch(base + action, { method: 'POST', headers: { 'X-Demo-Key': headers['X-Demo-Key'], 'Content-Type': 'application/json' }, body: JSON.stringify({ ...f.body(first), providerId: first.providerId }) })).status, 403);
    assert.equal((await fetch(base + action, { method: 'POST', headers, body: JSON.stringify({ ...f.body(first), providerId: 'primary-professional' }) })).status, 403);
    assert.equal((await fetch(base + `/api/professional/replacement-offers/${first.id}/accept`, { method: 'POST', headers: { ...headers, ...p }, body: JSON.stringify(f.body(first)) })).status, 404);
    assert.equal((await fetch(base + '/api/professional/replacement-offers', { headers: c })).status, 403);
    const results = await Promise.all(offers.map((offer) => fetch(base + `/api/demo/replacement-offers/${offer.id}/accept`, {
      method: 'POST', headers, body: JSON.stringify({ ...f.body(offer), providerId: offer.providerId }),
    })));
    assert.deepEqual(results.map((result) => result.status).sort(), [200,409]);
    assert.equal(f.db.prepare("SELECT COUNT(*) AS n FROM assignments WHERE booking_id = 'demo-upcoming' AND state = 'accepted'").get()!.n, 1);
    const signup = await fetch(base + '/api/auth/customer/signup', { method: 'POST', headers, body: JSON.stringify({ name: 'Other Customer', email: 'replacement-other@example.test', password: 'OtherCustomer!2026' }) });
    const other = signup.headers.get('set-cookie')!.split(';')[0]!;
    assert.equal((await fetch(base + '/api/bookings/demo-upcoming/recovery', { headers: { Cookie: other } })).status, 404);
    assert.equal((await fetch(base + '/api/bookings/demo-upcoming/accept-eta', { method: 'POST', headers: { ...headers, Cookie: c.Cookie }, body: '{}' })).status, 403);
  } finally { f.stopScheduler(); await new Promise<void>((resolve) => f.server.close(() => resolve())); f.db.close(); }
});

test('replacement identity, capacity, ETA consent and idempotent acceptance survive a database reopen', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'uc-replacement-')), path = join(directory, 'restart.sqlite');
  const first = await setup(path);
  first.search(); const offer = first.replacements.offers().find((item) => item.providerId === 'replacement-later')!;
  const body = first.body(offer), result = first.accept(offer, body);
  first.agree(first.replacements.snapshot(customer, 'demo-upcoming')); first.close();
  const second = await createApplication({ databasePath: path, seedDemoData: true, demoMode: true });
  try {
    assert.deepEqual(second.replacements.accept(offer.providerId, offer.id, body, true), result);
    const state = second.replacements.snapshot(customer, 'demo-upcoming');
    assert.equal(state.assignmentId, result.assignmentId); assert.equal(state.consentAccepted, true);
    assert.equal(second.db.prepare("SELECT COUNT(*) AS n FROM reservations WHERE booking_id = 'demo-upcoming' AND status = 'active'").get()!.n, 1);
    assert.equal(second.db.prepare("SELECT COUNT(*) AS n FROM domain_events WHERE type = 'replacement_assigned'").get()!.n, 1);
  } finally {
    second.stopScheduler(); second.db.close();
    for (const name of readdirSync(directory)) unlinkSync(join(directory, name)); rmdirSync(directory);
  }
});
