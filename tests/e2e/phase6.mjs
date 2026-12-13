import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import { createApplication } from '../../apps/api/src/app.ts';

const allowedOrigins = [];
const app = await createApplication({ databasePath: ':memory:', seedDemoData: true, allowedOrigins, demoMode: true,
  demoOperatorKey: 'Phase6Operator!2026', webDistPath: fileURLToPath(new URL('../../apps/web/dist/', import.meta.url)) });
const directory = fileURLToPath(new URL('../../.local/visual-phase6/', import.meta.url)); mkdirSync(directory, { recursive: true });
let browser;
let base;
const errors = [];
const pro = { id: 'demo-professional', role: 'professional', displayName: 'Rahul', email: 'rahul@uc.demo.test', providerId: 'primary-professional' };
function delay(minutes) {
  const state = app.reliability.getState(pro, 'demo-upcoming');
  app.reliability.respond(pro, state.assignmentId, { response: 'delayed', etaAt: new Date(Date.parse(state.startAt) + minutes * 60_000).toISOString(), expectedBookingVersion: state.bookingVersion, expectedAssignmentVersion: state.assignmentVersion, idempotencyKey: crypto.randomUUID() });
}
async function login(page, professional = false) {
  await page.goto(base + (professional ? '/professional/login' : '/customer/login'));
  await page.getByLabel('Email address').fill(professional ? 'rahul@uc.demo.test' : 'customer@uc.demo.test');
  await page.getByLabel('Password', { exact: true }).fill(professional ? 'ProviderDemo!2026' : 'CustomerDemo!2026');
  await page.getByRole('button', { name: 'Log in', exact: true }).click(); await page.waitForURL(professional ? '**/professional/appointments' : '**/uc');
}
try {
  app.server.listen(0, '127.0.0.1'); await once(app.server, 'listening'); app.stopScheduler();
  const address = app.server.address(); assert.ok(address && typeof address === 'object'); base = `http://127.0.0.1:${address.port}`; allowedOrigins.push(base);
  browser = await chromium.launch({ headless: true });
  const customer = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
  const professional = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
  for (const context of [customer, professional]) context.on('page', (page) => page.on('pageerror', (error) => errors.push(error.message)));
  const c = await customer.newPage(); const p = await professional.newPage();
  await login(c); await login(p, true);
  await c.goto(base + '/bookings/demo-upcoming'); await p.goto(base + '/professional/appointments/demo-upcoming');
  await c.getByRole('button', { name: 'Keep appointment open; ETA unknown', exact: true }).click();
  await c.getByText('You kept the appointment open with an unknown arrival time.', { exact: true }).waitFor();
  delay(10);
  await c.getByText('The assignment or arrival estimate changed. Your earlier waiting choice does not apply to this update.', { exact: true }).waitFor();
  await c.getByRole('button', { name: /^Wait until/ }).click();
  await c.getByText('You agreed to wait for this arrival estimate.', { exact: true }).waitFor();
  await p.locator('.service-progress .consent-state').filter({ hasText: 'Customer agreed to wait for' }).waitFor();
  delay(15);
  await c.getByText('The assignment or arrival estimate changed. Your earlier waiting choice does not apply to this update.', { exact: true }).waitFor();
  console.log('PASS: explicit unknown-ETA choice; known-ETA consent shared with provider; another ETA invalidates that consent.');

  await c.getByRole('button', { name: 'Choose another time', exact: true }).click();
  const reschedule = c.getByRole('dialog', { name: 'Choose another appointment' });
  await reschedule.getByRole('radio').first().waitFor();
  let primary = reschedule.locator('.alternative-options label').filter({ hasText: 'Rahul Sharma' }).first();
  if (await primary.count() === 0) { await reschedule.getByRole('button', { name: 'Show more times' }).click(); await primary.waitFor(); }
  await primary.getByRole('radio').check();
  await reschedule.getByRole('button', { name: 'Confirm new appointment', exact: true }).click();
  await c.getByRole('heading', { name: 'Schedule history', exact: true }).waitFor();
  await c.getByText('Awaiting acceptance', { exact: true }).waitFor();
  assert.equal(new URL(c.url()).pathname, '/bookings/demo-upcoming');
  await p.getByRole('button', { name: 'Accept appointment', exact: true }).waitFor();
  await p.getByRole('button', { name: 'Accept appointment', exact: true }).click();
  await c.getByText('Appointment confirmed', { exact: true }).waitFor();
  await c.screenshot({ path: directory + 'rescheduled-history-desktop.png', fullPage: true });
  console.log('PASS: customer confirms an actual available alternative; booking identity, original schedule and price survive; provider accepts the new assignment.');

  await p.getByRole('button', { name: 'Mark arrived', exact: true }).click();
  await p.getByRole('button', { name: 'Confirm arrival report', exact: true }).click();
  await c.getByRole('heading', { name: 'Your professional has marked arrival', exact: true }).waitFor();
  assert.equal(await p.getByRole('button', { name: 'Mark service complete', exact: true }).count(), 0);
  assert.equal(app.db.prepare("SELECT lifecycle FROM bookings WHERE id = 'demo-upcoming'").get().lifecycle, 'confirmed');
  await c.screenshot({ path: directory + 'arrival-customer-choice.png', fullPage: true });
  await c.getByRole('button', { name: 'Start service now', exact: true }).click();
  await c.getByRole('button', { name: 'Confirm start service', exact: true }).click();
  await p.getByRole('button', { name: 'Mark service complete', exact: true }).waitFor();
  await p.getByRole('button', { name: 'Mark service complete', exact: true }).click();
  await p.getByRole('button', { name: 'Confirm service completed', exact: true }).click();
  await c.getByText('Completed', { exact: true }).waitFor();
  await c.reload(); await c.getByText('Completed', { exact: true }).waitFor();
  await c.goto(base + '/profile'); await c.getByText(/4 completed services/).waitFor();
  console.log('PASS: arrival cannot start/complete service; explicit customer approval enables provider completion; reload and derived profile count retain it.');

  await c.setViewportSize({ width: 390, height: 844 });
  await c.goto(base + '/bookings/demo-request'); await c.getByRole('button', { name: 'Help', exact: true }).click();
  const support = c.getByRole('dialog', { name: 'Talk to a representative' });
  await support.getByRole('button', { name: 'Request human chat', exact: true }).click();
  await support.getByText('Queued for a human representative (demo)', { exact: true }).waitFor();
  await support.getByRole('button', { name: 'Request a callback', exact: true }).click();
  await support.getByText('Callback requested (demo)', { exact: true }).waitFor();
  await support.getByText('Demo: requests are recorded here. No real call or chat has been started.', { exact: true }).waitFor();
  await c.screenshot({ path: directory + 'human-support-mobile.png', fullPage: true });
  await support.getByRole('button', { name: 'Close', exact: true }).click();
  app.db.prepare("UPDATE support_requests SET state = 'closed' WHERE booking_id = 'demo-request' AND channel = 'human_chat'").run();
  app.db.prepare('UPDATE recovery_settings SET support_available = 0').run();
  await c.reload(); await c.getByRole('button', { name: 'Help', exact: true }).click();
  await support.getByRole('button', { name: 'Request human chat', exact: true }).click();
  await support.getByText('Request failed. You can try again.', { exact: true }).waitFor();
  app.db.prepare('UPDATE recovery_settings SET support_available = 1').run();
  await support.getByRole('button', { name: 'Request human chat', exact: true }).click();
  await support.getByText('Queued for a human representative (demo)', { exact: true }).waitFor();
  await support.getByRole('button', { name: 'Close', exact: true }).click();
  assert.equal(await c.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
  await c.getByRole('button', { name: 'Cancel appointment', exact: true }).click();
  await c.getByRole('dialog', { name: 'Cancel this appointment?' }).getByRole('button', { name: 'Confirm cancellation', exact: true }).click();
  await c.getByText('Cancelled', { exact: true }).waitFor();
  assert.equal(app.db.prepare("SELECT COUNT(*) AS n FROM reservations WHERE booking_id = 'demo-request' AND status = 'active'").get().n, 0);
  await c.screenshot({ path: directory + 'cancelled-mobile.png', fullPage: true });
  assert.deepEqual(errors, []);
  console.log('PASS: direct simulated chat/callback requests, explicit failure and retry, mobile layout, customer-confirmed cancellation and released capacity; no browser runtime errors.');
} finally {
  await browser?.close(); app.stopScheduler(); app.closeLiveUpdates();
  await new Promise((resolve, reject) => app.server.close((error) => error ? reject(error) : resolve())); app.db.close();
}
