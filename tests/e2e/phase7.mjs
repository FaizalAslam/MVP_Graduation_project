import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdirSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import { createApplication } from '../../apps/api/src/app.ts';

const origins = [];
const key = 'HardeningOperator!2026';
const app = await createApplication({ databasePath: ':memory:', seedDemoData: true, demoMode: true, demoOperatorKey: key,
  allowedOrigins: origins, webDistPath: fileURLToPath(new URL('../../apps/web/dist/', import.meta.url)) });
const start = Date.parse(app.db.prepare("SELECT scheduled_start_at FROM bookings WHERE id = 'demo-upcoming'").get().scheduled_start_at);
app.clock.set(new Date(start - 61 * 60_000).toISOString()); app.reliability.tick();
const directory = fileURLToPath(new URL('../../.local/visual-phase7/', import.meta.url));
mkdirSync(directory, { recursive: true });
const errors = [];
const timings = {};
let browser;
let base;
async function login(page, pro = false) {
  await page.goto(base + (pro ? '/professional/login' : '/customer/login'));
  await page.getByLabel('Email address').fill(pro ? 'rahul@uc.demo.test' : 'customer@uc.demo.test');
  await page.getByLabel('Password', { exact: true }).fill(pro ? 'ProviderDemo!2026' : 'CustomerDemo!2026');
  await page.getByRole('button', { name: 'Log in', exact: true }).click();
  await page.waitForURL(pro ? '**/professional/appointments' : '**/uc');
}
async function advance(offset) {
  const response = await fetch(base + '/api/demo/clock/advance', { method: 'POST', headers: {
    Origin: base, 'X-UC-Request': '1', 'X-Demo-Key': key, 'Content-Type': 'application/json',
  }, body: JSON.stringify({ targetAt: new Date(start + offset * 60_000).toISOString(), jump: true,
    expectedClockVersion: app.clock.read().version, idempotencyKey: randomUUID() }) });
  assert.equal(response.status, 200);
}
try {
  app.server.listen(0, '127.0.0.1'); await once(app.server, 'listening');
  base = `http://127.0.0.1:${app.server.address().port}`; origins.push(base);
  browser = await chromium.launch({ headless: true });
  const customer = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
  const professional = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
  for (const context of [customer, professional]) { context.setDefaultTimeout(12000); context.on('page', (page) => page.on('pageerror', (error) => errors.push(error.message))); }
  const c = await customer.newPage(), p = await professional.newPage();
  await login(c); await login(p, true);
  await c.goto(base + '/bookings/demo-upcoming'); await p.goto(base + '/professional/appointments/demo-upcoming');
  await c.getByText('Updates connected', { exact: true }).waitFor();
  await customer.route('**/api/events', (route) => route.abort('connectionfailed'));
  app.closeLiveUpdates();
  await c.getByText(/checking for updates every 5 seconds/).waitFor();
  const fallbackStart = Date.now(); await advance(-50);
  await c.getByText('Response required', { exact: true }).waitFor();
  timings.fallbackSyncMs = Date.now() - fallbackStart;
  assert.ok(timings.fallbackSyncMs < 7500);
  await c.screenshot({ path: directory + 'polling-fallback.png', fullPage: true });
  await customer.unroute('**/api/events');
  await c.getByText('Updates connected', { exact: true }).waitFor();
  console.log(`PASS: stream loss shows polling, updates through fallback (${timings.fallbackSyncMs} ms), and reconnect refreshes current state.`);

  await customer.setOffline(true);
  await c.getByText(/checking for updates every 5 seconds/).waitFor();
  await p.getByRole('button', { name: /running late/ }).click();
  await p.getByRole('button', { name: 'Confirm update', exact: true }).click();
  await p.getByRole('dialog').waitFor({ state: 'hidden' });
  await customer.setOffline(false);
  await c.getByText(/Customer agreement to this ETA has not been recorded/).waitFor();
  assert.equal(app.db.prepare('SELECT COUNT(*) AS n FROM customer_decisions').get().n, 0);
  await c.screenshot({ path: directory + 'offline-recovered-delay.png', fullPage: true });
  console.log('PASS: customer reconnect recovers a missed ETA update without accepting it or duplicating the command.');

  // A response can commit while its HTTP reply is lost. Reload must recover server truth.
  await professional.route('**/api/assignments/*/check-in', async (route) => {
    const committed = await route.fetch(); assert.equal(committed.status(), 200);
    await route.abort('connectionfailed');
  });
  const before = app.db.prepare("SELECT COUNT(*) AS n FROM domain_events WHERE type = 'arrival_confirmed'").get().n;
  await p.getByRole('button', { name: /arrive on time/ }).click();
  await p.getByRole('button', { name: 'Confirm update', exact: true }).click();
  await p.getByRole('alert').filter({ hasText: /Could not connect/ }).waitFor();
  await professional.unroute('**/api/assignments/*/check-in');
  await p.reload();
  await p.getByText('Confirmed on time', { exact: true }).waitFor();
  assert.equal(app.db.prepare("SELECT COUNT(*) AS n FROM domain_events WHERE type = 'arrival_confirmed'").get().n, before + 1);
  console.log('PASS: a committed response with a lost reply recovers after reload without a duplicate transition.');

  // Revoking one session must close its stream, redirect on the next read, and keep shared data.
  const sessionCount = app.db.prepare('SELECT COUNT(*) AS n FROM bookings').get().n;
  app.db.prepare("UPDATE sessions SET revoked_at = ? WHERE user_id = 'demo-professional'").run(new Date().toISOString());
  await p.waitForURL('**/professional/login', { timeout: 12000 });
  assert.equal(app.db.prepare('SELECT COUNT(*) AS n FROM bookings').get().n, sessionCount);
  assert.equal((await customer.request.get(base + '/api/bookings')).status(), 200);
  console.log('PASS: expired/revoked professional session loses access while the customer session and persisted bookings survive.');
  assert.deepEqual(errors, []);
  writeFileSync(directory + 'measurements.json', JSON.stringify(timings, null, 2));
} catch (error) {
  if (browser) for (const [i, context] of browser.contexts().entries()) for (const [j, page] of context.pages().entries()) {
    console.error('Hardening browser failure:', page.url(), await page.getByRole('alert').allTextContents().catch(() => []));
    await page.screenshot({ path: `${directory}failure-${i}-${j}.png`, fullPage: true }).catch(() => {});
  }
  throw error;
} finally {
  if (browser) await browser.close();
  app.stopScheduler(); if (app.server.listening) await new Promise((resolve) => app.server.close(resolve)); app.db.close();
}
