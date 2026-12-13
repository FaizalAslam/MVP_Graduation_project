import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdtempSync, readdirSync, rmdirSync, unlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createApplication } from '../../apps/api/src/app.ts';
import { getBooking } from '../../apps/api/src/repositories/bookings.ts';

const origin = 'http://127.0.0.1:5173';
async function setup(databasePath = ':memory:') {
  const app = await createApplication({ databasePath, seedDemoData: true });
  app.server.listen(0, '127.0.0.1'); await once(app.server, 'listening'); app.stopScheduler();
  const address = app.server.address(); assert.ok(address && typeof address === 'object');
  const base = `http://127.0.0.1:${address.port}`;
  async function request(path: string, session?: { cookie: string; csrf: string }, body?: unknown, key = randomUUID(), csrf = session?.csrf) {
    const response = await fetch(base + path, { method: body === undefined ? 'GET' : 'POST',
      headers: { ...(session ? { Cookie: session.cookie } : {}), ...(body === undefined ? {} : {
        Origin: origin, 'X-UC-Request': '1', 'Content-Type': 'application/json', 'Idempotency-Key': key, ...(csrf ? { 'X-CSRF-Token': csrf } : {}),
      }) }, ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    return { status: response.status, data: await response.json(), cookie: response.headers.get('set-cookie')?.split(';')[0] ?? '' };
  }
  async function login(professional = false) {
    const result = await request('/api/auth/login', undefined, {
      email: professional ? 'rahul@uc.demo.test' : 'customer@uc.demo.test', password: professional ? 'ProviderDemo!2026' : 'CustomerDemo!2026', role: professional ? 'professional' : 'customer',
    });
    assert.equal(result.status, 200);
    return { cookie: result.cookie, csrf: result.data.csrfToken as string };
  }
  async function signup() {
    const result = await request('/api/auth/customer/signup', undefined, { name: 'Another Customer', email: `${randomUUID()}@example.test`, password: 'CustomerDemo!2026' });
    assert.equal(result.status, 201);
    return { cookie: result.cookie, csrf: result.data.csrfToken as string };
  }
  async function selection(session: { cookie: string; csrf: string }) {
    const cat = await request('/api/services', session);
    const date = cat.data.dates[2];
    const available = await request(`/api/availability?serviceId=ac-service&areaId=saket-demo&date=${date}`, session);
    assert.equal(available.status, 200); assert.ok(available.data.slots.length > 1);
    const slot = available.data.slots[0];
    return { slot, date, input: { serviceId: 'ac-service', serviceAreaId: 'saket-demo', date, slotId: slot.id, slotVersion: slot.version, quoteVersion: available.data.service.quoteVersion,
      address: { line1: 'Demo Flat 12, Saket', city: 'New Delhi', postalCode: '110017' } } };
  }
  async function close() {
    app.stopScheduler(); app.closeLiveUpdates();
    await new Promise<void>((resolve, reject) => app.server.close((error) => error ? reject(error) : resolve())); app.db.close();
  }
  return { ...app, base, request, login, signup, selection, close };
}
const responseBody = (booking: any) => ({ expectedVersion: booking.version, assignmentId: booking.assignment.id, assignmentVersion: booking.assignment.version });

test('catalogue/slots use future IST dates, trusted quote and full duration; replacements have no public login slots', async () => {
  const app = await setup();
  try {
    const c = await app.login(); const { slot, date, input } = await app.selection(c);
    assert.equal(Date.parse(slot.endAt) - Date.parse(slot.startAt), 60 * 60_000);
    assert.equal(slot.professionalName, 'Rahul Sharma'); assert.ok(slot.startAt > new Date().toISOString());
    assert.equal((await app.request(`/api/availability?serviceId=wrong&areaId=saket-demo&date=${date}`, c)).status, 400);
    assert.equal((await app.request('/api/availability?serviceId=ac-service&areaId=saket-demo&date=2020-01-01', c)).status, 400);
    assert.equal((await app.request('/api/bookings', c, { ...input, customerId: 'someone-else' })).status, 400);
    assert.equal((await app.request('/api/bookings', c, { ...input, address: { ...input.address, postalCode: '999999' } })).status, 400);
    assert.equal((await app.request('/api/availability')).status, 401);
  } finally { await app.close(); }
});

test('two sessions share booking and acceptance; acceptance preserves separate unanswered arrival check-in', async () => {
  const app = await setup();
  try {
    const c = await app.login(); const p = await app.login(true); const { input } = await app.selection(c);
    const created = await app.request('/api/bookings', c, input);
    assert.equal(created.status, 201); assert.equal(created.data.lifecycle, 'pending_provider');
    const id = created.data.id;
    assert.equal(created.data.priceMinor, 59900); assert.equal(created.data.assignment.state, 'offered');
    assert.equal(app.db.prepare("SELECT COUNT(*) AS n FROM reservations WHERE booking_id = ? AND status = 'active'").get(id)?.n, 1);
    assert.equal(app.db.prepare('SELECT COUNT(*) AS n FROM scheduled_jobs WHERE cycle_id IN (SELECT id FROM check_in_cycles WHERE booking_id = ?)').get(id)?.n, 9);
    const seen = await app.request(`/api/professional/appointments/${id}`, p);
    assert.equal(seen.data.customerName, 'Ananya Verma');
    const accepted = await app.request(`/api/professional/appointments/${id}/accept`, p, responseBody(seen.data));
    assert.equal(accepted.status, 200); assert.equal(accepted.data.lifecycle, 'confirmed');
    assert.equal((await app.request(`/api/bookings/${id}`, c)).data.assignment.state, 'accepted');
    assert.equal(app.db.prepare('SELECT check_in_response_at FROM assignments WHERE id = ?').get(created.data.assignment.id)?.check_in_response_at, null);
    assert.equal(app.db.prepare('SELECT COUNT(*) AS n FROM booking_schedule_history WHERE booking_id = ?').get(id)?.n, 1);
    assert.deepEqual(app.db.prepare('PRAGMA foreign_key_check').all(), []);
  } finally { await app.close(); }
});

test('slot race has one winner; same-key retry creates one booking; a reused key rejects changed input', async () => {
  const app = await setup();
  try {
    const c = await app.login(); const other = await app.signup(); const { input } = await app.selection(c);
    const key = randomUUID();
    const results = await Promise.all([app.request('/api/bookings', c, input, key), app.request('/api/bookings', other, input)]);
    assert.deepEqual(results.map((item) => item.status).sort(), [201, 409]);
    const winner = results.findIndex((item) => item.status === 201);
    if (winner === 0) {
      const replay = await app.request('/api/bookings', c, input, key);
      assert.equal(replay.status, 200); assert.equal(replay.data.id, results[0]!.data.id);
      assert.equal((await app.request('/api/bookings', c, { ...input, address: { ...input.address, line1: 'Different House 13' } }, key)).data.error.code, 'IDEMPOTENCY_CONFLICT');
    }
    assert.equal(app.db.prepare('SELECT COUNT(*) AS n FROM bookings').get()?.n, 7);
    assert.equal(app.db.prepare('SELECT COUNT(*) AS n FROM idempotency_records WHERE command = ?').get('create_booking')?.n, 1);
  } finally { await app.close(); }
});

test('decline requires an understandable reason, releases capacity and preserves booking/history', async () => {
  const app = await setup();
  try {
    const c = await app.login(); const p = await app.login(true); const { input, slot, date } = await app.selection(c);
    const created = await app.request('/api/bookings', c, input); const id = created.data.id; const body = responseBody(created.data);
    assert.equal((await app.request(`/api/professional/appointments/${id}/decline`, p, body)).status, 400);
    assert.equal((await app.request(`/api/professional/appointments/${id}/decline`, p, { ...body, reasonCode: 'other', reason: ' ' })).status, 400);
    const declined = await app.request(`/api/professional/appointments/${id}/decline`, p, { ...body, reasonCode: 'equipment_issue' });
    assert.equal(declined.status, 200); assert.equal(declined.data.activeAssignmentId, null); assert.equal(declined.data.lifecycle, 'needs_recovery');
    const detail = await app.request(`/api/bookings/${id}`, c);
    assert.equal(detail.data.assignment.reason, 'Equipment issue'); assert.equal(detail.data.assignment.state, 'declined');
    assert.ok(detail.data.history.some((event: any) => event.type === 'provider_request_declined'));
    assert.equal(app.db.prepare("SELECT COUNT(*) AS n FROM reservations WHERE booking_id = ? AND status = 'active'").get(id)?.n, 0);
    assert.equal(app.db.prepare("SELECT COUNT(*) AS n FROM scheduled_jobs WHERE cycle_id IN (SELECT id FROM check_in_cycles WHERE booking_id = ?) AND state != 'cancelled'").get(id)?.n, 0);
    const refreshed = await app.request(`/api/availability?serviceId=ac-service&areaId=saket-demo&date=${date}`, c);
    assert.ok(refreshed.data.slots.some((candidate: any) => candidate.id === slot.id));
    assert.equal((await app.request(`/api/professional/appointments/${id}/accept`, p, body)).status, 409);
  } finally { await app.close(); }
});

test('stale quotes and availability versions require review; all mutations enforce role and CSRF', async () => {
  const app = await setup();
  try {
    const c = await app.login(); const p = await app.login(true); const other = await app.signup(); const { input, date } = await app.selection(c);
    assert.equal((await app.request('/api/bookings', p, input)).status, 403);
    assert.equal((await app.request('/api/bookings', c, input, randomUUID(), '')).status, 403);
    app.db.prepare('UPDATE services SET price_minor = 69900, quote_version = quote_version + 1').run();
    assert.equal((await app.request('/api/bookings', c, input)).data.error.code, 'QUOTE_CHANGED');
    const updated = { ...input, quoteVersion: input.quoteVersion + 1 };
    app.db.prepare('UPDATE provider_availability SET version = version + 1 WHERE id = ?').run(`primary-day-${date}`);
    assert.equal((await app.request('/api/bookings', c, updated)).data.error.code, 'SLOT_CHANGED');
    const fresh = await app.selection(c); const created = await app.request('/api/bookings', c, fresh.input);
    assert.equal(created.data.priceMinor, 69900);
    assert.equal((await app.request(`/api/bookings/${created.data.id}`, other)).status, 404);
    assert.equal((await app.request(`/api/professional/appointments/${created.data.id}/accept`, c, responseBody(created.data))).status, 403);
    assert.equal((await app.request(`/api/professional/appointments/${created.data.id}/accept`, p, { ...responseBody(created.data), expectedVersion: 999 })).data.error.code, 'STALE_APPOINTMENT');
  } finally { await app.close(); }
});

test('notification enqueue failure rolls back booking, reservation, jobs, history and idempotency', async () => {
  const app = await setup();
  try {
    const c = await app.login(); const { input } = await app.selection(c);
    const counts = () => ['bookings', 'assignments', 'reservations', 'check_in_cycles', 'scheduled_jobs', 'domain_events', 'notifications', 'idempotency_records'].map((table) => app.db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get()?.n);
    const before = counts();
    app.db.exec("CREATE TEMP TRIGGER fail_booking_notification BEFORE INSERT ON notifications BEGIN SELECT RAISE(ABORT, 'TEST_ENQUEUE_FAILURE'); END");
    const key = randomUUID(); const failed = await app.request('/api/bookings', c, input, key);
    assert.equal(failed.status, 500); assert.deepEqual(counts(), before);
    app.db.exec('DROP TRIGGER fail_booking_notification');
    assert.equal((await app.request('/api/bookings', c, input, key)).status, 201);
  } finally { await app.close(); }
});

test('configured travel buffers exclude adjacent capacity and required check-in blocks unrelated acceptance', async () => {
  const app = await setup();
  try {
    const c = await app.login(); const p = await app.login(true); const initial = await app.selection(c);
    app.db.prepare('UPDATE provider_availability SET travel_buffer_minutes = 15, version = version + 1 WHERE id = ?').run(`primary-day-${initial.date}`);
    const { input, slot, date } = await app.selection(c);
    const created = await app.request('/api/bookings', c, input); assert.equal(created.status, 201);
    const reserved = app.db.prepare('SELECT starts_at, ends_at FROM reservations WHERE booking_id = ?').get(created.data.id)!;
    assert.equal(Date.parse(String(reserved.starts_at)), Date.parse(slot.startAt) - 15 * 60_000);
    assert.equal(Date.parse(String(reserved.ends_at)), Date.parse(slot.endAt) + 15 * 60_000);
    const remaining = await app.request(`/api/availability?serviceId=ac-service&areaId=saket-demo&date=${date}`, c);
    assert.ok(remaining.data.slots.every((candidate: any) => Date.parse(candidate.startAt) >= Date.parse(slot.endAt) + 30 * 60_000));
    app.db.prepare('UPDATE check_in_cycles SET required_at = ? WHERE booking_id = ?').run(new Date(Date.now() - 60_000).toISOString(), 'demo-upcoming');
    const blocked = await app.request(`/api/professional/appointments/${created.data.id}/accept`, p, responseBody(created.data));
    assert.equal(blocked.data.error.code, 'CHECK_IN_REQUIRED');
    // The affected offered request itself remains acceptable when no other accepted assignment is overdue.
    app.db.prepare('UPDATE check_in_cycles SET responded_at = ? WHERE booking_id = ?').run(new Date().toISOString(), 'demo-upcoming');
    app.db.prepare('UPDATE check_in_cycles SET required_at = ? WHERE booking_id = ?').run(new Date(Date.now() - 60_000).toISOString(), created.data.id);
    assert.equal((await app.request(`/api/professional/appointments/${created.data.id}/accept`, p, responseBody(created.data))).status, 200);
  } finally { await app.close(); }
});

test('persisted booking, provider decision and idempotency survive reopening the shared database', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'uc-phase3-')); const databasePath = join(directory, 'booking.sqlite');
  let id = ''; let input: any; let key = '';
  const first = await setup(databasePath);
  try {
    const c = await first.login(); const p = await first.login(true); input = (await first.selection(c)).input; key = randomUUID();
    const created = await first.request('/api/bookings', c, input, key); id = created.data.id;
    assert.equal((await first.request(`/api/professional/appointments/${id}/accept`, p, responseBody(created.data))).status, 200);
  } finally { await first.close(); }
  const second = await setup(databasePath);
  try {
    const c = await second.login(); const detail = await second.request(`/api/bookings/${id}`, c);
    assert.equal(detail.data.assignment.state, 'accepted');
    assert.equal((await second.request('/api/bookings', c, input, key)).data.id, id);
    assert.equal(getBooking(second.db, { id: 'demo-customer', displayName: 'Ananya', role: 'customer', email: '', providerId: null }, id).history.some((event) => event.type === 'provider_request_accepted'), true);
  } finally {
    await second.close(); for (const file of readdirSync(directory)) unlinkSync(join(directory, file)); rmdirSync(directory);
  }
});
