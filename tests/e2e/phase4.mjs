import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdirSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import { createApplication } from '../../apps/api/src/app.ts';

const origin = [];
const operatorKey = 'BrowserOperator!2026';
const app = await createApplication({ databasePath: ':memory:', seedDemoData: true, demoMode: true,
  demoOperatorKey: operatorKey, allowedOrigins: origin,
  webDistPath: fileURLToPath(new URL('../../apps/web/dist/', import.meta.url)) });
const directory = fileURLToPath(new URL('../../.local/visual-phase4/', import.meta.url));
mkdirSync(directory, { recursive: true });
const start = Date.parse(app.db.prepare("SELECT scheduled_start_at FROM bookings WHERE id = 'demo-upcoming'").get().scheduled_start_at);
app.clock.set(new Date(start - 61 * 60_000).toISOString()); app.reliability.tick();
let browser;
let base;
const errors = [];
const measurements = {};
async function login(page, pro = false) {
  await page.goto(base + (pro ? '/professional/login' : '/customer/login'));
  await page.getByLabel('Email address').fill(pro ? 'rahul@uc.demo.test' : 'customer@uc.demo.test');
  await page.getByLabel('Password', { exact: true }).fill(pro ? 'ProviderDemo!2026' : 'CustomerDemo!2026');
  await page.getByRole('button', { name: 'Log in', exact: true }).click();
  await page.waitForURL(pro ? '**/professional/appointments' : '**/uc');
}
async function until(check, timeout = 6000) {
  const end = Date.now() + timeout;
  while (Date.now() < end) { if (await check()) return; await new Promise((resolve) => setTimeout(resolve, 50)); }
  assert.fail('Timed out waiting for the authoritative browser update.');
}
try {
  app.server.listen(0, '127.0.0.1'); await once(app.server, 'listening');
  base = `http://127.0.0.1:${app.server.address().port}`; origin.push(base);
  browser = await chromium.launch({ headless: true });
  const customer = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
  const professional = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
  const operator = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
  for (const context of [customer, professional, operator]) { context.setDefaultTimeout(10000); context.on('page', (page) => page.on('pageerror', (error) => errors.push(error.message))); }
  const c = await customer.newPage(), p = await professional.newPage(), d = await operator.newPage();
  await login(c); await login(p, true);
  await c.goto(base + '/bookings/demo-upcoming'); await p.goto(base + '/professional/appointments/demo-upcoming');
  await p.getByRole('heading', { name: 'Arrival check-in', exact: true }).waitFor();
  assert.equal(await p.getByRole('heading', { name: 'Arrival check-in', exact: true }).count(), 1);
  await d.goto(base + '/demo'); await d.getByLabel('Operator key').fill(operatorKey); await d.getByRole('button', { name: 'Open controls', exact: true }).click();
  await d.getByRole('heading', { name: 'Shared clock', exact: true }).waitFor();
  const checkpoint = async (offset) => {
    const targetAt = new Date(start - offset * 60_000).toISOString();
    await d.getByRole('button', { name: offset > 0 ? `S − ${offset} min` : 'S + 15 min', exact: true }).click();
    await until(() => app.clock.read().nowAt === targetAt);
  };
  await checkpoint(60); await p.getByRole('button', { name: 'Inbox (1)', exact: true }).waitFor();
  await p.getByRole('button', { name: 'Inbox (1)', exact: true }).click();
  await p.getByRole('button', { name: 'Mark read', exact: true }).click();
  await p.getByText(/Reading a reminder does not confirm arrival/).waitFor();
  await p.keyboard.press('Escape');
  await p.getByRole('dialog').waitFor({ state: 'hidden' });
  assert.equal(app.db.prepare("SELECT responded_at FROM check_in_cycles WHERE assignment_id = 'demo-upcoming-assignment'").get().responded_at, null);
  const beforeRequired = Date.now(); await checkpoint(50);
  await p.getByText('Response required', { exact: true }).waitFor();
  measurements.checkInSyncMs = Date.now() - beforeRequired;
  assert.ok(measurements.checkInSyncMs <= 2000, `Required check-in sync took ${measurements.checkInSyncMs} ms`);
  await p.screenshot({ path: directory + 'professional-required.png', fullPage: true });
  // Live refresh must not erase a partly entered delay form or steal its focus.
  await p.getByRole('button', { name: /running late/ }).click();
  const eta = p.getByLabel('Expected arrival (India time)');
  const preservedEta = await eta.inputValue();
  await checkpoint(45); await until(() => app.db.prepare("SELECT COUNT(*) AS n FROM domain_events WHERE type = 'reminder'").get().n > 0);
  await p.getByRole('dialog').waitFor(); assert.equal(await eta.inputValue(), preservedEta);
  await p.keyboard.press('Escape');
  await checkpoint(40); await checkpoint(38); await checkpoint(36); await checkpoint(35);
  await c.getByText('Replacement search: open. No replacement is confirmed.', { exact: false }).waitFor();
  assert.equal(app.db.prepare("SELECT COUNT(*) AS n FROM call_attempts WHERE outcome = 'unanswered'").get().n, 3);
  await d.screenshot({ path: directory + 'operator-three-calls.png', fullPage: true });
  await checkpoint(15);
  await c.getByRole('button', { name: /Inbox \([1-9]/ }).click();
  await c.getByRole('dialog').getByText(/We are sorry: your professional has not confirmed arrival/).waitFor();
  await c.screenshot({ path: directory + 'customer-uncertainty-inbox.png', fullPage: true });
  await c.keyboard.press('Escape');
  console.log('PASS: exact clock checkpoints, independent sessions, read-only inbox acknowledgement, three simulated calls and uncertainty notice.');
  // Reporting a delay immediately updates the other role without accepting the ETA for them.
  await p.getByRole('button', { name: /running late/ }).click();
  await p.getByRole('button', { name: 'Confirm update', exact: true }).click();
  await c.getByText(/Customer agreement to this ETA has not been recorded/).waitFor();
  await c.screenshot({ path: directory + 'customer-delay.png', fullPage: true });
  assert.equal(app.db.prepare('SELECT COUNT(*) AS n FROM customer_decisions').get().n, 0);
  console.log('PASS: professional delay reaches customer with exact ETA and no implied customer consent.');
  await p.setViewportSize({ width: 390, height: 844 });
  await p.getByRole('button', { name: /arrive on time/ }).focus();
  await p.keyboard.press('Enter'); await p.getByRole('dialog').waitFor(); await p.keyboard.press('Escape');
  assert.equal(await p.getByRole('button', { name: /arrive on time/ }).evaluate((node) => node === document.activeElement), true);
  assert.equal(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
  await p.screenshot({ path: directory + 'professional-mobile.png', fullPage: true });
  await c.setViewportSize({ width: 390, height: 844 });
  assert.equal(await c.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
  await c.screenshot({ path: directory + 'customer-mobile.png', fullPage: true });
  assert.deepEqual(errors, []);
  writeFileSync(directory + 'measurements.json', JSON.stringify(measurements, null, 2));
  console.log(`PASS: mobile overflow, keyboard dialog focus return and no browser errors. Check-in sync: ${measurements.checkInSyncMs} ms.`);
} catch (error) {
  if (browser) for (const [i, context] of browser.contexts().entries()) for (const [j, page] of context.pages().entries()) {
    console.error('Browser failure:', page.url(), await page.getByRole('alert').allTextContents().catch(() => []));
    await page.screenshot({ path: `${directory}failure-${i}-${j}.png`, fullPage: true }).catch(() => {});
  }
  throw error;
} finally {
  if (browser) await browser.close();
  app.stopScheduler();
  if (app.server.listening) await new Promise((resolve) => app.server.close(resolve));
  app.db.close();
}
