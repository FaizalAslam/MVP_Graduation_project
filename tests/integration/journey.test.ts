import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import test from 'node:test';
import { createApplication } from '../../apps/api/src/app.ts';

test('integrated API journey: real booking, three calls, replacement, revised ETA consent, arrival, customer start and one completion', async () => {
  const origin = 'http://127.0.0.1:5173';
  const operatorKey = 'IntegratedJourney!2026';
  const app = await createApplication({ databasePath: ':memory:', seedDemoData: true, demoMode: true, demoOperatorKey: operatorKey });
  app.server.listen(0, '127.0.0.1'); await once(app.server, 'listening');
  const address = app.server.address(); assert.ok(address && typeof address === 'object');
  const base = `http://127.0.0.1:${address.port}`;
  interface Session { cookie: string; csrf: string }
  async function request(path: string, session?: Session, body?: Record<string, unknown>, operator = false) {
    const response = await fetch(base + path, { method: body ? 'POST' : 'GET', headers: {
      ...(session ? { Cookie: session.cookie } : {}), ...(operator ? { 'X-Demo-Key': operatorKey } : {}),
      ...(body ? { Origin: origin, 'X-UC-Request': '1', 'Content-Type': 'application/json',
        'Idempotency-Key': String(body.idempotencyKey ?? randomUUID()), ...(session ? { 'X-CSRF-Token': session.csrf } : {}) } : {}),
    }, ...(body ? { body: JSON.stringify(body) } : {}) });
    return { status: response.status, data: await response.json(), cookie: response.headers.get('set-cookie')?.split(';')[0] ?? '' };
  }
  async function login(pro = false): Promise<Session> {
    const result = await request('/api/auth/login', undefined, { email: pro ? 'rahul@uc.demo.test' : 'customer@uc.demo.test', password: pro ? 'ProviderDemo!2026' : 'CustomerDemo!2026', role: pro ? 'professional' : 'customer' });
    assert.equal(result.status, 200); return { cookie: result.cookie, csrf: result.data.csrfToken };
  }
  async function advance(target: number, jump: boolean) {
    while (app.clock.now() < target) {
      const instant = Math.min(target, app.clock.now() + 1440 * 60_000);
      const result = await request('/api/demo/clock/advance', undefined, { targetAt: new Date(instant).toISOString(), jump,
        expectedClockVersion: app.clock.read().version, idempotencyKey: randomUUID() }, true);
      assert.equal(result.status, 200, JSON.stringify(result.data));
    }
  }
  try {
    const c = await login(), p = await login(true);
    const catalogue = await request('/api/services', c);
    const date = catalogue.data.dates[1];
    const available = await request(`/api/availability?serviceId=ac-service&areaId=saket-demo&date=${date}`, c);
    const slot = available.data.slots.find((item: { startAt: string }) => {
      const local = new Date(Date.parse(item.startAt) + 330 * 60_000); return local.getUTCHours() === 15 && local.getUTCMinutes() === 0;
    });
    assert.ok(slot, 'The next-day 15:00 IST fixture slot must be available.');
    const created = await request('/api/bookings', c, { serviceId: 'ac-service', serviceAreaId: 'saket-demo', date,
      slotId: slot.id, slotVersion: slot.version, quoteVersion: available.data.service.quoteVersion,
      address: { line1: 'Fictional Flat 12, Saket', city: 'New Delhi', postalCode: '110017' } });
    assert.equal(created.status, 201);
    const id = created.data.id;
    const accepted = await request(`/api/professional/appointments/${id}/accept`, p, { expectedVersion: created.data.version,
      assignmentId: created.data.assignment.id, assignmentVersion: created.data.assignment.version });
    assert.equal(accepted.status, 200); assert.equal(accepted.data.assignment.checkInResponseAt, null);
    const start = Date.parse(accepted.data.startAt);
    await advance(start - 61 * 60_000, true);
    await advance(start - 35 * 60_000, false);
    const offers = await request('/api/demo/replacements', undefined, undefined, true);
    const offer = offers.data.offers.find((item: { bookingId: string; providerId: string; state: string }) => item.bookingId === id && item.providerId === 'replacement-later' && item.state === 'open');
    assert.ok(offer);
    const replaced = await request(`/api/demo/replacement-offers/${offer.id}/accept`, undefined, { providerId: offer.providerId,
      expectedBookingVersion: offer.bookingVersion, expectedSearchVersion: offer.searchVersion, expectedOfferVersion: offer.version, idempotencyKey: randomUUID() }, true);
    assert.equal(replaced.status, 200, JSON.stringify(replaced.data));
    let booking = (await request(`/api/bookings/${id}`, c)).data;
    assert.equal(booking.assignment.professionalName, 'Imran Khan');
    assert.equal(booking.decisions.length, 0);
    assert.equal(app.db.prepare("SELECT state FROM assignments WHERE id = ?").get(created.data.assignment.id)!.state, 'unassigned_unresponsive');
    const consent = await request(`/api/bookings/${id}/accept-eta`, c, { expectedBookingVersion: booking.version,
      assignmentId: booking.activeAssignmentId, expectedAssignmentVersion: booking.assignment.version,
      scheduleRevision: booking.scheduleRevision, etaRevision: booking.assignment.etaRevision, idempotencyKey: randomUUID() });
    assert.equal(consent.status, 200);
    const reliability = await request(`/api/bookings/${id}/reliability`, c);
    assert.equal(reliability.data.etaConsentAccepted, true);
    await advance(start - 15 * 60_000, false);
    assert.equal(app.db.prepare("SELECT COUNT(*) AS n FROM domain_events WHERE booking_id = ? AND type = 'arrival_uncertain'").get(id)!.n, 0);
    await advance(start + 10 * 60_000, false);
    booking = (await request(`/api/bookings/${id}`, c)).data;
    const progressBody = () => ({ providerId: offer.providerId, expectedVersion: booking.version, scheduleRevision: booking.scheduleRevision,
      assignmentVersion: booking.assignment.version, idempotencyKey: randomUUID() });
    const denied = await request(`/api/demo/assignments/${booking.activeAssignmentId}/complete`, undefined, progressBody(), true);
    assert.equal(denied.status, 409); assert.equal(denied.data.error.code, 'CUSTOMER_APPROVAL_REQUIRED');
    const arrived = await request(`/api/demo/assignments/${booking.activeAssignmentId}/arrived`, undefined, progressBody(), true);
    assert.equal(arrived.status, 200, JSON.stringify(arrived.data)); booking = arrived.data;
    assert.notEqual(booking.lifecycle, 'in_service');
    const started = await request(`/api/bookings/${id}/start`, c, { expectedVersion: booking.version, scheduleRevision: booking.scheduleRevision,
      assignmentId: booking.activeAssignmentId, assignmentVersion: booking.assignment.version, etaRevision: booking.assignment.etaRevision,
      confirmed: true, idempotencyKey: randomUUID() });
    assert.equal(started.status, 200, JSON.stringify(started.data)); booking = started.data;
    const assignmentId = booking.activeAssignmentId;
    const completion = progressBody();
    const completed = await request(`/api/demo/assignments/${assignmentId}/complete`, undefined, completion, true);
    assert.equal(completed.status, 200, JSON.stringify(completed.data)); assert.equal(completed.data.lifecycle, 'completed');
    const historyTypes = completed.data.history.map((event: { type: string }) => event.type);
    assert.ok(historyTypes.indexOf('replacement_search_opened') < historyTypes.indexOf('replacement_assigned'), 'Same-instant events retain their causal order.');
    const replay = await request(`/api/demo/assignments/${assignmentId}/complete`, undefined, completion, true);
    assert.equal(replay.status, 200); assert.deepEqual(replay.data, completed.data);
    assert.equal(app.db.prepare("SELECT COUNT(*) AS n FROM domain_events WHERE booking_id = ? AND type = 'service_completed'").get(id)!.n, 1);
    assert.equal(app.db.prepare("SELECT COUNT(*) AS n FROM reservations WHERE booking_id = ? AND status = 'active'").get(id)!.n, 0);
    const audit = app.db.prepare("SELECT actor,actor_id,simulated_actor_id FROM domain_events WHERE booking_id = ? AND type = 'service_completed'").get(id)!;
    assert.equal(audit.actor, 'demo_operator'); assert.equal(audit.actor_id, 'local-demo-operator'); assert.equal(audit.simulated_actor_id, offer.providerId);
    assert.equal((await request('/api/profile', c)).data.completedServiceCount, 4);
    assert.deepEqual(app.db.prepare('PRAGMA foreign_key_check').all(), []);
  } finally {
    app.stopScheduler(); await new Promise<void>((resolve) => app.server.close(() => resolve())); app.db.close();
  }
});
