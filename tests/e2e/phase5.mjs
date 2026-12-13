import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdirSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import { createApplication } from '../../apps/api/src/app.ts';

const origins = [], key = 'ReplacementBrowser!2026';
const app = await createApplication({ databasePath: ':memory:', seedDemoData: true, demoMode: true,
  demoOperatorKey: key, allowedOrigins: origins, webDistPath: fileURLToPath(new URL('../../apps/web/dist/', import.meta.url)) });
const directory = fileURLToPath(new URL('../../.local/visual-phase5/', import.meta.url));
mkdirSync(directory, { recursive: true });
// A daytime fixture guarantees realistic pool availability independent of the test's wall time.
const day = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(Date.now() + 86400_000));
const start = Date.parse(`${day}T15:00:00+05:30`), iso = (time) => new Date(time).toISOString();
app.db.prepare("UPDATE bookings SET scheduled_start_at = ?, scheduled_end_at = ? WHERE id = 'demo-upcoming'").run(iso(start), iso(start + 3600_000));
app.db.prepare("UPDATE booking_schedule_history SET starts_at = ?, ends_at = ? WHERE booking_id = 'demo-upcoming'").run(iso(start), iso(start + 3600_000));
app.db.prepare("UPDATE reservations SET starts_at = ?, ends_at = ? WHERE booking_id = 'demo-upcoming'").run(iso(start), iso(start + 3600_000));
const cycle = app.db.prepare("SELECT id FROM check_in_cycles WHERE booking_id = 'demo-upcoming'").get();
for (const [stage, offset] of Object.entries({ initial_prompt:60, required_check_in:50, reminder:45, escalate_calls:40, call_1:40, call_2:38, call_3:36, uncertainty_notice:15, rescue_window_end:-15 })) {
  app.db.prepare('UPDATE scheduled_jobs SET due_at = ? WHERE cycle_id = ? AND stage = ?').run(iso(start - offset * 60000), cycle.id, stage);
}
app.db.prepare('UPDATE check_in_cycles SET first_prompt_at = ?, required_at = ?, reminder_at = ?, escalation_at = ? WHERE id = ?')
  .run(...[60,50,45,40].map((offset) => iso(start - offset * 60000)), cycle.id);
app.clock.set(iso(start - 61 * 60000)); app.reliability.tick();
let browser, base;
const errors = [], measurements = {};
async function login(page, pro = false) {
  await page.goto(base + (pro ? '/professional/login' : '/customer/login'));
  await page.getByLabel('Email address').fill(pro ? 'rahul@uc.demo.test' : 'customer@uc.demo.test');
  await page.getByLabel('Password', { exact: true }).fill(pro ? 'ProviderDemo!2026' : 'CustomerDemo!2026');
  await page.getByRole('button', { name: 'Log in', exact: true }).click();
  await page.waitForURL(pro ? '**/professional/appointments' : '**/uc');
}
try {
  app.server.listen(0, '127.0.0.1'); await once(app.server, 'listening');
  base = `http://127.0.0.1:${app.server.address().port}`; origins.push(base);
  browser = await chromium.launch({ headless: true });
  const customer = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
  const professional = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
  const operator = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
  for (const context of [customer, professional, operator]) { context.setDefaultTimeout(12000); context.on('page', (page) => page.on('pageerror', (error) => errors.push(error.message))); }
  const c = await customer.newPage(), p = await professional.newPage(), d = await operator.newPage();
  await login(c); await login(p, true);
  await c.goto(base + '/bookings/demo-upcoming'); await p.goto(base + '/professional/appointments/demo-upcoming');
  await c.getByText('Updates connected', { exact: true }).waitFor(); await p.getByText('Updates connected', { exact: true }).waitFor();
  await d.goto(base + '/demo'); await d.getByLabel('Operator key').fill(key); await d.getByRole('button', { name: 'Open controls', exact: true }).click();
  await d.getByLabel('Appointment', { exact: true }).selectOption('demo-upcoming');
  await d.locator('.checkpoint-buttons').getByRole('button', { name: /35 min$/ }).click();
  await d.getByRole('button', { name: 'Accept as Imran Khan', exact: true }).waitFor();
  await c.getByRole('heading', { name: 'Looking for another professional' }).waitFor();
  assert.equal(app.db.prepare("SELECT COUNT(*) AS n FROM call_attempts WHERE cycle_id = ? AND outcome = 'unanswered' AND stale = 0").get(cycle.id).n, 3);
  await d.screenshot({ path: directory + 'eligible-offers.png', fullPage: true });
  console.log('PASS: operator advances real scheduled stages; offers appear only after three recorded unanswered calls.');

  const acceptedAt = Date.now();
  await d.getByRole('button', { name: 'Accept as Imran Khan', exact: true }).click();
  await c.getByRole('heading', { name: 'Your replacement professional', exact: true }).waitFor();
  measurements.replacementToCustomerMs = Date.now() - acceptedAt;
  await p.getByText('Reassigned', { exact: true }).waitFor();
  assert.equal(await p.getByRole('button', { name: "I'll arrive on time", exact: true }).count(), 0);
  assert.equal(await p.getByRole('button', { name: 'Mark arrived', exact: true }).count(), 0);
  assert.equal(app.replacements.snapshot({ id: 'demo-customer', role: 'customer' }, 'demo-upcoming').consentAccepted, false);
  assert.equal(app.db.prepare("SELECT COUNT(*) AS n FROM reservations WHERE booking_id = 'demo-upcoming' AND status = 'active'").get().n, 1);
  await c.screenshot({ path: directory + 'late-replacement-decision.png', fullPage: true });
  await p.screenshot({ path: directory + 'original-professional-reassigned.png', fullPage: true });
  console.log(`PASS: customer sees replacement without reload (${measurements.replacementToCustomerMs} ms); original professional loses actions; silence is not consent.`);

  const choices = c.locator('#recovery-options');
  assert.equal(await c.getByRole('button', { name: /^Wait until/ }).count(), 1);
  await choices.getByRole('button', { name: /^Wait until/ }).click();
  await choices.getByText('You agreed to wait for this arrival estimate.', { exact: true }).waitFor();
  assert.equal(app.replacements.snapshot({ id: 'demo-customer', role: 'customer' }, 'demo-upcoming').consentAccepted, true);
  await c.reload(); await choices.getByText('You agreed to wait for this arrival estimate.', { exact: true }).waitFor();
  console.log('PASS: one customer waiting action records explicit, persistent consent to this assignment and ETA.');

  const current = app.reliability.demoStates().find((state) => state.bookingId === 'demo-upcoming');
  const revised = await fetch(base + `/api/demo/assignments/${current.assignmentId}/check-in`, { method: 'POST', headers: {
    Origin: base, 'X-UC-Request': '1', 'X-Demo-Key': key, 'Content-Type': 'application/json',
  }, body: JSON.stringify({ response: 'delayed', etaAt: iso(start + 12 * 60000), expectedBookingVersion: current.bookingVersion,
    expectedAssignmentVersion: current.assignmentVersion, operatorReason: 'The replacement professional reported a revised ETA.', idempotencyKey: randomUUID() }) });
  assert.equal(revised.status, 200);
  await choices.getByText('The assignment or arrival estimate changed. Your earlier waiting choice does not apply to this update.', { exact: true }).waitFor();
  assert.equal(app.replacements.snapshot({ id: 'demo-customer', role: 'customer' }, 'demo-upcoming').consentAccepted, false);
  await c.getByText('The original appointment time has not changed. Customer agreement to this ETA has not been recorded.', { exact: true }).waitFor();
  await c.setViewportSize({ width: 390, height: 844 });
  await c.evaluate(() => { document.activeElement?.blur(); window.scrollTo(0, 0); });
  assert.equal(await c.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
  await c.screenshot({ path: directory + 'mobile-revised-eta.png', fullPage: true });
  await choices.getByRole('button', { name: /^Wait until/ }).click();
  await choices.getByText('You agreed to wait for this arrival estimate.', { exact: true }).waitFor();
  await c.evaluate(() => { document.activeElement?.blur(); window.scrollTo(0, 0); });
  await c.screenshot({ path: directory + 'mobile-consent-recorded.png', fullPage: true });
  assert.deepEqual(errors, []);
  writeFileSync(directory + 'measurements.json', JSON.stringify({ ...measurements, browserErrors: errors, viewport: { width:390, height:844 } }, null, 2));
  console.log('PASS: new ETA invalidates previous consent; fresh mobile consent succeeds without overflow or runtime errors.');
} catch (error) {
  if (browser) for (const [i, context] of browser.contexts().entries()) for (const [j, page] of context.pages().entries()) {
    console.error('Browser context:', page.url(), await page.getByRole('alert').allTextContents().catch(() => []));
    await page.screenshot({ path: `${directory}failure-${i}-${j}.png`, fullPage: true }).catch(() => {});
  }
  throw error;
} finally {
  await browser?.close(); app.stopScheduler();
  await new Promise((resolve) => app.server.close(() => resolve())); app.db.close();
}
