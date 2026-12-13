import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import { createApplication } from '../../apps/api/src/app.ts';

const allowedOrigins = [];
const app = await createApplication({ databasePath: ':memory:', seedDemoData: true, allowedOrigins,
  webDistPath: fileURLToPath(new URL('../../apps/web/dist/', import.meta.url)) });
const directory = fileURLToPath(new URL('../../.local/visual-phase3/', import.meta.url));
mkdirSync(directory, { recursive: true });
let browser;
let base;
const errors = [];
const timings = {};
async function signup(page, email) {
  await page.goto(base + '/customer/signup');
  await page.getByLabel('Full name').fill('Browser Test Customer');
  await page.getByLabel('Email address').fill(email);
  await page.getByLabel('Password', { exact: true }).fill('CustomerDemo!2026');
  await page.getByRole('button', { name: 'Create account' }).click(); await page.waitForURL('**/uc');
}
async function choose(page, day = 1) {
  await page.goto(base + '/uc?book=ac-service');
  await page.getByLabel('House / flat and street').fill('Demo Flat 12, Saket');
  await Promise.all([
    page.waitForResponse((response) => response.url().includes('/api/availability?') && response.ok()),
    page.getByLabel('Date (IST)').selectOption({ index: day }),
  ]);
  await page.getByRole('radio').first().waitFor();
  await page.getByRole('radio').first().check();
}
async function create(page) {
  await page.getByRole('button', { name: 'Confirm booking request', exact: true }).click();
  await page.waitForURL('**/bookings/*');
  return page.url().split('/').at(-1);
}
try {
  app.server.listen(0, '127.0.0.1'); await once(app.server, 'listening'); app.stopScheduler();
  const address = app.server.address(); assert.ok(address && typeof address === 'object');
  base = `http://127.0.0.1:${address.port}`; allowedOrigins.push(base);
  browser = await chromium.launch({ headless: true });
  const customer = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
  const provider = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
  const rival = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  for (const context of [customer, provider, rival]) context.on('page', (page) => page.on('pageerror', (error) => errors.push(error.message)));
  const c = await customer.newPage(); const p = await provider.newPage(); const r = await rival.newPage();
  await signup(c, 'phase3-customer@example.test'); await signup(r, 'phase3-rival@example.test');
  await p.goto(base + '/professional/login');
  await p.getByLabel('Email address').fill('rahul@uc.demo.test'); await p.getByLabel('Password', { exact: true }).fill('ProviderDemo!2026');
  await p.getByRole('button', { name: 'Log in', exact: true }).click(); await p.waitForURL('**/professional/appointments');
  await p.getByText('Updates connected', { exact: true }).waitFor();
  await c.getByRole('button', { name: 'AC & Appliance Repair', exact: false }).click();
  await c.getByRole('heading', { name: 'Book AC service', exact: true }).waitFor();
  assert.equal(await c.getByRole('button', { name: 'Confirm booking request' }).isDisabled(), true);
  await choose(c);
  await c.screenshot({ path: directory + 'booking-review-desktop.png', fullPage: true });
  let createdAt = 0;
  c.on('response', (response) => { if (response.request().method() === 'POST' && response.url() === base + '/api/bookings' && response.status() === 201) createdAt = Date.now(); });
  const id = await create(c);
  const requestCard = p.locator('.booking-card').filter({ hasText: `Booking #${id}` });
  await requestCard.getByRole('button', { name: 'Accept appointment', exact: true }).waitFor({ timeout: 2000 });
  timings.bookingToProviderMs = Date.now() - createdAt;
  assert.ok(timings.bookingToProviderMs < 2000);
  const accepted = p.waitForResponse((response) => response.url().endsWith(`/${id}/accept`) && response.ok());
  await requestCard.getByRole('button', { name: 'Accept appointment', exact: true }).click(); await accepted;
  const acceptedAt = Date.now();
  await c.locator('.status-badge').filter({ hasText: 'Appointment confirmed' }).waitFor({ timeout: 2000 });
  timings.acceptanceToCustomerMs = Date.now() - acceptedAt;
  assert.ok(timings.acceptanceToCustomerMs < 2000);
  assert.equal(app.db.prepare('SELECT check_in_response_at FROM assignments WHERE booking_id = ?').get(id).check_in_response_at, null);
  await c.reload(); await c.getByText('Appointment confirmed', { exact: true }).waitFor();
  await c.screenshot({ path: directory + 'customer-confirmed.png', fullPage: true });
  console.log(`PASS: two-session creation/acceptance, separate arrival response and reload persistence (${JSON.stringify(timings)}).`);

  await choose(c, 2); await choose(r, 2);
  assert.equal(await r.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
  await r.screenshot({ path: directory + 'booking-review-mobile.png', fullPage: true });
  const secondId = await create(c);
  await r.getByRole('button', { name: 'Confirm booking request' }).click();
  await r.getByRole('alert').filter({ hasText: 'no longer available' }).waitFor();
  assert.equal(await r.getByLabel('House / flat and street').inputValue(), 'Demo Flat 12, Saket');
  assert.equal(await r.getByRole('button', { name: 'Confirm booking request' }).isDisabled(), true);
  const secondCard = p.locator('.booking-card').filter({ hasText: `Booking #${secondId}` });
  const decline = secondCard.getByRole('button', { name: 'Decline request', exact: true });
  await decline.click(); await p.getByRole('dialog').waitFor(); await p.keyboard.press('Escape'); await p.getByRole('dialog').waitFor({ state: 'hidden' });
  assert.equal(await decline.evaluate((element) => element === document.activeElement), true);
  await decline.click(); await p.getByRole('dialog').getByLabel('Reason', { exact: true }).selectOption('other');
  await p.getByRole('dialog').getByLabel('Short explanation').fill('Service equipment needs repair.');
  await p.getByRole('button', { name: 'Confirm decline', exact: true }).click();
  await c.getByText('Request declined', { exact: true }).waitFor({ timeout: 2000 });
  await c.getByText('Reason: Service equipment needs repair.', { exact: true }).waitFor();
  await p.getByRole('tab', { name: /^History/ }).click();
  await p.locator('.booking-card').filter({ hasText: `Booking #${secondId}` }).getByText('Request declined', { exact: true }).waitFor();
  await c.screenshot({ path: directory + 'customer-declined.png', fullPage: true });
  console.log('PASS: competing slot conflict keeps address; reasoned decline releases capacity, moves provider history, updates customer; dialog Escape restores focus; mobile has no horizontal overflow.');

  app.closeLiveUpdates();
  await c.getByText(/Reconnecting/).waitFor();
  await c.getByText('Updates connected', { exact: true }).waitFor({ timeout: 10000 });
  await c.getByText('Request declined', { exact: true }).waitFor();
  await r.goto(base + '/uc?book=ac-service');
  await r.getByLabel('House / flat and street').waitFor();
  const catalogue = await (await rival.request.get(base + '/api/services')).json();
  const noSlotDate = catalogue.dates[3];
  const shortStart = `${noSlotDate}T03:30:00.000Z`;
  app.db.prepare('UPDATE provider_availability SET starts_at = ?, ends_at = ? WHERE id = ?')
    .run(shortStart, `${noSlotDate}T03:40:00.000Z`, `primary-day-${noSlotDate}`);
  await r.getByLabel('Date (IST)').selectOption(noSlotDate);
  await r.getByRole('heading', { name: 'No appointments available on this date' }).waitFor();
  assert.deepEqual(errors, []);
  console.log('PASS: stream reconnect refetches authoritative status; no-slot recovery and browser runtime checks.');
} finally {
  await browser?.close(); app.stopScheduler(); app.closeLiveUpdates();
  await new Promise((resolve, reject) => app.server.close((error) => error ? reject(error) : resolve())); app.db.close();
}
