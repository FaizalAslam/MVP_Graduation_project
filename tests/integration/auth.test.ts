import assert from 'node:assert/strict';
import { once } from 'node:events';
import test from 'node:test';
import { mkdtempSync, readdirSync, rmdirSync, unlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApplication } from '../../apps/api/src/app.ts';
import { seedDemoData } from '../../apps/api/src/db/demo-seed.ts';

const origin = 'http://127.0.0.1:5173';
const customer = { email: 'customer@uc.demo.test', password: 'CustomerDemo!2026', role: 'customer' };
const professional = { email: 'rahul@uc.demo.test', password: 'ProviderDemo!2026', role: 'professional' };

async function setup(options: Partial<Parameters<typeof createApplication>[0]> = {}) {
  const app = await createApplication({ databasePath: ':memory:', seedDemoData: true, ...options });
  app.server.listen(0, '127.0.0.1'); await once(app.server, 'listening');
  const address = app.server.address(); assert.ok(address && typeof address === 'object');
  const base = `http://127.0.0.1:${address.port}`;
  async function request(path: string, options: { method?: string; body?: unknown; cookie?: string; csrf?: string; origin?: string; marker?: boolean } = {}) {
    const headers: Record<string, string> = {};
    if (options.body !== undefined) headers['Content-Type'] = 'application/json';
    if (options.cookie) headers.Cookie = options.cookie;
    if (options.csrf) headers['X-CSRF-Token'] = options.csrf;
    if (options.method && options.method !== 'GET') {
      headers.Origin = options.origin ?? origin;
      if (options.marker !== false) headers['X-UC-Request'] = '1';
    }
    const response = await fetch(base + path, {
      method: options.method ?? 'GET', headers,
      ...(options.body === undefined ? {} : { body: JSON.stringify(options.body) }),
    });
    return { status: response.status, headers: response.headers, data: await response.json(), cookie: response.headers.get('set-cookie')?.split(';')[0] ?? '' };
  }
  async function close() {
    await new Promise<void>((resolve, reject) => app.server.close((error) => error ? reject(error) : resolve())); app.db.close();
  }
  return { ...app, request, close };
}

test('seeded identities are hashed, repeatable and include exactly one professional login', async () => {
  const app = await setup();
  try {
    const before = app.db.prepare('SELECT password_hash FROM users ORDER BY id').all();
    assert.equal(before.length, 2);
    assert.ok(before.every((row) => String(row.password_hash).startsWith('scrypt$')));
    assert.equal(app.db.prepare("SELECT COUNT(*) AS n FROM users WHERE role = 'professional'").get()?.n, 1);
    assert.equal(app.db.prepare('SELECT COUNT(*) AS n FROM providers WHERE user_id IS NULL').get()?.n, 2);
    await seedDemoData(app.db, { customer: 'ChangedUnused!2026', professional: 'ChangedUnused!2026' });
    assert.deepEqual(app.db.prepare('SELECT password_hash FROM users ORDER BY id').all(), before);
    assert.equal(app.db.prepare('SELECT COUNT(*) AS n FROM bookings').get()?.n, 6);
    assert.deepEqual(app.db.prepare('PRAGMA foreign_key_check').all(), []);
  } finally { await app.close(); }
});

test('customer/provider sessions are independent; logout revokes only the current token', async () => {
  const app = await setup();
  try {
    const c = await app.request('/api/auth/login', { method: 'POST', body: customer });
    const p = await app.request('/api/auth/login', { method: 'POST', body: professional });
    assert.equal(c.status, 200); assert.equal(p.status, 200);
    assert.match(c.headers.get('set-cookie') ?? '', /HttpOnly; SameSite=Lax/);
    const raw = c.cookie.split('=')[1];
    assert.ok(!app.db.prepare('SELECT id_hash FROM sessions').all().some((row) => row.id_hash === raw));
    assert.equal((await app.request('/api/profile', { cookie: c.cookie })).data.completedServiceCount, 3);
    assert.equal((await app.request('/api/bookings', { cookie: c.cookie })).data.bookings.length, 6);
    assert.equal((await app.request('/api/professional/appointments', { cookie: p.cookie })).data.bookings.length, 6);
    const logout = await app.request('/api/auth/logout', { method: 'POST', body: {}, cookie: c.cookie, csrf: c.data.csrfToken });
    assert.equal(logout.status, 200);
    assert.match(logout.headers.get('set-cookie') ?? '', /Max-Age=0/);
    assert.equal((await app.request('/api/bookings', { cookie: c.cookie })).status, 401);
    assert.equal((await app.request('/api/professional/appointments', { cookie: p.cookie })).status, 200);
    assert.equal(app.db.prepare('SELECT COUNT(*) AS n FROM bookings').get()?.n, 6);
  } finally { await app.close(); }
});

test('signup is customer-only, normalises identity and starts with empty owned data', async () => {
  const app = await setup();
  try {
    const body = { name: 'New Customer', email: 'NEW@example.test ', password: 'NewCustomer!2026' };
    const result = await app.request('/api/auth/customer/signup', { method: 'POST', body });
    assert.equal(result.status, 201); assert.equal(result.data.user.role, 'customer');
    assert.equal(result.data.user.email, 'new@example.test');
    assert.deepEqual((await app.request('/api/bookings', { cookie: result.cookie })).data.bookings, []);
    assert.equal((await app.request('/api/profile', { cookie: result.cookie })).data.completedServiceCount, 0);
    assert.equal((await app.request('/api/bookings/demo-upcoming', { cookie: result.cookie })).status, 404);
    assert.equal((await app.request('/api/auth/customer/signup', { method: 'POST', body })).status, 409);
    assert.equal((await app.request('/api/auth/customer/signup', { method: 'POST', body: { ...body, email: 'other@example.test', role: 'professional' } })).status, 400);
    assert.equal((await app.request('/api/auth/professional/signup', { method: 'POST', body })).status, 404);
  } finally { await app.close(); }
});

test('server enforces roles, scoped booking reads and current-user profile writes', async () => {
  const app = await setup();
  try {
    const c = await app.request('/api/auth/login', { method: 'POST', body: customer });
    const p = await app.request('/api/auth/login', { method: 'POST', body: professional });
    assert.equal((await app.request('/api/bookings')).status, 401);
    assert.equal((await app.request('/api/profile', { cookie: p.cookie })).status, 403);
    assert.equal((await app.request('/api/professional/appointments', { cookie: c.cookie })).status, 403);
    const detail = await app.request('/api/bookings/demo-cancelled', { cookie: c.cookie });
    assert.match(detail.data.assignment.reason, /transport disruption/);
    assert.ok(!JSON.stringify(detail.data).includes('password_hash'));
    const change = await app.request('/api/profile', { method: 'PATCH', body: { name: 'Ananya Updated' }, cookie: c.cookie, csrf: c.data.csrfToken });
    assert.equal(change.status, 200); assert.equal(change.data.displayName, 'Ananya Updated');
    assert.equal((await app.request('/api/auth/session', { cookie: c.cookie })).data.user.displayName, 'Ananya Updated');
    assert.equal((await app.request('/api/profile', { method: 'PATCH', body: { name: 'Bad', userId: 'demo-professional' }, cookie: c.cookie, csrf: c.data.csrfToken })).status, 400);
    assert.ok((await app.request('/api/bookings', { method: 'POST', body: {}, cookie: c.cookie, csrf: c.data.csrfToken })).status >= 400);
    assert.equal((await app.request('/api/demo/state', { cookie: p.cookie })).status, 404);
  } finally { await app.close(); }
});

test('cross-site/CSRF attempts fail while valid same-origin profile changes work', async () => {
  const app = await setup();
  try {
    assert.equal((await app.request('/api/auth/login', { method: 'POST', body: customer, origin: 'https://attacker.example' })).status, 403);
    assert.equal((await app.request('/api/auth/login', { method: 'POST', body: customer, marker: false })).status, 403);
    const c = await app.request('/api/auth/login', { method: 'POST', body: customer });
    assert.equal((await app.request('/api/profile', { method: 'PATCH', body: { name: 'Changed' }, cookie: c.cookie })).status, 403);
    assert.equal((await app.request('/api/auth/logout', { method: 'POST', body: {}, cookie: c.cookie, csrf: '00'.repeat(32) })).status, 403);
    assert.equal((await app.request('/api/profile', { cookie: c.cookie })).data.displayName, 'Ananya Verma');
  } finally { await app.close(); }
});

test('expired sessions and forged cookies cannot access private records', async () => {
  let now = Date.now();
  const app = await setup({ authOptions: { now: () => now, sessionTtlMs: 1000 } });
  try {
    const c = await app.request('/api/auth/login', { method: 'POST', body: customer });
    assert.equal((await app.request('/api/profile', { cookie: c.cookie })).status, 200);
    now += 1001;
    assert.equal((await app.request('/api/profile', { cookie: c.cookie })).status, 401);
    assert.equal((await app.request('/api/auth/session', { cookie: c.cookie })).data.user, null);
    assert.equal((await app.request('/api/profile', { cookie: `uc_session=${'a'.repeat(64)}` })).status, 401);
  } finally { await app.close(); }
});

test('invalid credentials stay generic and login limits survive beyond individual requests', async () => {
  const app = await setup();
  try {
    for (let i = 0; i < 10; i++) {
      const result = await app.request('/api/auth/login', { method: 'POST', body: { ...customer, password: 'IncorrectPassword!2026' } });
      assert.equal(result.status, 401); assert.equal(result.data.error.code, 'INVALID_CREDENTIALS');
    }
    const result = await app.request('/api/auth/login', { method: 'POST', body: customer });
    assert.equal(result.status, 429); assert.equal(result.headers.get('retry-after'), '900');
  } finally { await app.close(); }
});

test('sessions survive a database reopen and a new login rotates the current browser token', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'uc-auth-'));
  const databasePath = join(directory, 'auth.sqlite');
  const first = await setup({ databasePath });
  let original;
  try {
    original = await first.request('/api/auth/login', { method: 'POST', body: customer });
    assert.equal(original.status, 200);
  } finally { await first.close(); }
  const second = await setup({ databasePath });
  try {
    assert.equal((await second.request('/api/auth/session', { cookie: original.cookie })).data.user.id, 'demo-customer');
    const rotated = await second.request('/api/auth/login', { method: 'POST', body: customer, cookie: original.cookie });
    assert.equal(rotated.status, 200); assert.notEqual(rotated.cookie, original.cookie);
    assert.equal((await second.request('/api/bookings', { cookie: original.cookie })).status, 401);
    assert.equal((await second.request('/api/bookings', { cookie: rotated.cookie })).status, 200);
  } finally { await second.close(); }
  for (const file of readdirSync(directory)) unlinkSync(join(directory, file));
  rmdirSync(directory);
});
