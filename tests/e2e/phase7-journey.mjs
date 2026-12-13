import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import { createApplication } from '../../apps/api/src/app.ts';

const origins = [], operatorKey = 'FullJourneyBrowser!2026';
const app = await createApplication({ databasePath: ':memory:', seedDemoData: true, demoMode: true,
  demoOperatorKey: operatorKey, allowedOrigins: origins, webDistPath: fileURLToPath(new URL('../../apps/web/dist/', import.meta.url)) });
const directory = fileURLToPath(new URL('../../.local/visual-phase7-journey/', import.meta.url));
mkdirSync(directory, { recursive: true });
let browser, base;
const errors = [];
async function login(page, professional = false) {
  await page.goto(base + (professional ? '/professional/login' : '/customer/login'));
  await page.getByLabel('Email address').fill(professional ? 'rahul@uc.demo.test' : 'customer@uc.demo.test');
  await page.getByLabel('Password', { exact: true }).fill(professional ? 'ProviderDemo!2026' : 'CustomerDemo!2026');
  await page.getByRole('button', { name: 'Log in', exact: true }).click();
  await page.waitForURL(professional ? '**/professional/appointments' : '**/uc');
}
async function advance(target, jump = false) {
  while (app.clock.now() < target) {
    const at = Math.min(target, app.clock.now() + 1440 * 60000);
    const response = await fetch(base + '/api/demo/clock/advance', { method: 'POST', headers: { Origin: base, 'X-UC-Request': '1', 'X-Demo-Key': operatorKey, 'Content-Type': 'application/json' },
      body: JSON.stringify({ targetAt: new Date(at).toISOString(), jump, expectedClockVersion: app.clock.read().version, idempotencyKey: randomUUID() }) });
    assert.equal(response.status, 200, JSON.stringify(await response.json()));
  }
}
try {
  app.server.listen(0, '127.0.0.1'); await once(app.server, 'listening');
  base = `http://127.0.0.1:${app.server.address().port}`; origins.push(base);
  browser = await chromium.launch({ headless: true });
  const customer = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
  const professional = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
  const operator = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
  for (const context of [customer, professional, operator]) { context.setDefaultTimeout(15000); context.on('page', (page) => page.on('pageerror', (error) => errors.push(error.message))); }
  const c = await customer.newPage(), p = await professional.newPage(), d = await operator.newPage();
  await login(c); await login(p, true);
  await c.goto(base + '/uc?book=ac-service');
  await c.getByLabel('House / flat and street').fill('Fictional Flat 12, Saket');
  await Promise.all([c.waitForResponse((response) => response.url().includes('/api/availability?') && response.ok()), c.getByLabel('Date (IST)').selectOption({ index: 1 })]);
  await c.getByRole('radio', { name: /3:00 pm/i }).check();
  await c.getByRole('button', { name: 'Confirm booking request', exact: true }).click(); await c.waitForURL('**/bookings/*');
  const id = c.url().split('/').at(-1);
  const start = Date.parse(app.db.prepare('SELECT scheduled_start_at FROM bookings WHERE id = ?').get(id).scheduled_start_at);
  await p.goto(base + '/professional/appointments/' + id);
  await p.getByRole('button', { name: 'Accept appointment', exact: true }).click();
  await c.getByText('Appointment confirmed', { exact: true }).waitFor();
  await d.goto(base + '/demo'); await d.getByLabel('Operator key').fill(operatorKey); await d.getByRole('button', { name: 'Open controls', exact: true }).click();
  await d.getByLabel('Appointment', { exact: true }).selectOption(id);
  await advance(start - 61 * 60000, true); await advance(start - 35 * 60000);
  await d.getByRole('button', { name: 'Accept as Imran Khan', exact: true }).click();
  await c.getByText('Your replacement professional', { exact: true }).waitFor();
  const choice = c.getByRole('region', { name: 'Your appointment choices' });
  await choice.getByRole('button', { name: /Wait until/ }).click();
  await c.getByText(/The customer agreed to this current ETA/).waitFor();
  assert.equal(await p.getByRole('button', { name: /arrive on time/ }).count(), 0);
  await c.screenshot({ path: directory + 'customer-replacement-consent.png', fullPage: true });
  await advance(start + 10 * 60000);
  await Promise.all([d.waitForResponse((response) => response.url().endsWith('/api/demo/service-progress') && response.ok()), d.getByRole('button', { name: 'Refresh service progress', exact: true }).click()]);
  await d.getByRole('button', { name: 'Mark arrived as Imran Khan', exact: true }).click();
  await c.getByRole('heading', { name: 'Your professional has marked arrival', exact: true }).waitFor();
  assert.notEqual(app.db.prepare('SELECT lifecycle FROM bookings WHERE id = ?').get(id).lifecycle, 'in_service');
  await c.getByRole('button', { name: 'Start service now', exact: true }).click();
  await c.getByRole('button', { name: 'Confirm start service', exact: true }).click();
  await c.getByText('Service is in progress with your explicit approval.', { exact: true }).waitFor();
  await d.getByRole('button', { name: 'Refresh service progress', exact: true }).click();
  await d.getByRole('button', { name: 'Complete service as Imran Khan', exact: true }).click();
  await c.getByText(/^Service completed at /).waitFor();
  assert.equal(app.db.prepare("SELECT COUNT(*) AS n FROM domain_events WHERE booking_id = ? AND type = 'service_completed'").get(id).n, 1);
  assert.equal(app.db.prepare("SELECT COUNT(*) AS n FROM reservations WHERE booking_id = ? AND status = 'active'").get(id).n, 0);
  await c.setViewportSize({ width: 390, height: 844 });
  assert.equal(await c.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
  await c.screenshot({ path: directory + 'customer-completed-mobile.png', fullPage: true });
  assert.deepEqual(errors, []);
  console.log('PASS: full browser journey across booking, check-in/calls, replacement, exact ETA consent, actor arrival, customer-authorised start and one completion.');
} catch (error) {
  if (browser) for (const [i, context] of browser.contexts().entries()) for (const [j, page] of context.pages().entries()) {
    console.error('Journey browser failure:', page.url(), await page.getByRole('alert').allTextContents().catch(() => []));
    await page.screenshot({ path: `${directory}failure-${i}-${j}.png`, fullPage: true }).catch(() => {});
  }
  throw error;
} finally {
  if (browser) await browser.close(); app.stopScheduler();
  if (app.server.listening) await new Promise((resolve) => app.server.close(resolve)); app.db.close();
}
