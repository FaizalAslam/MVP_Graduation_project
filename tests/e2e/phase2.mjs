import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import { createApplication } from '../../apps/api/src/app.ts';

const allowedOrigins = [];
const app = await createApplication({ databasePath: ':memory:', seedDemoData: true, allowedOrigins,
  webDistPath: fileURLToPath(new URL('../../apps/web/dist/', import.meta.url)),
});
const directory = fileURLToPath(new URL('../../.local/visual-phase2/', import.meta.url));
mkdirSync(directory, { recursive: true });
let browser;
const errors = [];
async function login(page, professional = false) {
  await page.goto(base + (professional ? '/professional/login' : '/customer/login'));
  await page.getByLabel('Email address').fill(professional ? 'rahul@uc.demo.test' : 'customer@uc.demo.test');
  await page.getByLabel('Password', { exact: true }).fill(professional ? 'ProviderDemo!2026' : 'CustomerDemo!2026');
  await page.getByRole('button', { name: 'Log in', exact: true }).click();
  await page.waitForURL(professional ? '**/professional/appointments' : '**/uc');
}
let base;
try {
  app.server.listen(0, '127.0.0.1'); await once(app.server, 'listening');
  const address = app.server.address(); assert.ok(address && typeof address === 'object');
  base = `http://127.0.0.1:${address.port}`; allowedOrigins.push(base);
  browser = await chromium.launch({ headless: true });
  const customer = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
  const professional = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
  for (const context of [customer, professional]) context.on('page', (page) => page.on('pageerror', (error) => errors.push(error.message)));
  const c = await customer.newPage(); const p = await professional.newPage();
  await c.goto(base); await c.getByRole('heading', { name: 'Choose how you want to continue' }).waitFor();
  await c.screenshot({ path: directory + 'role-selection.png', fullPage: true });
  await c.getByRole('link', { name: /Customer — Log in/ }).click();
  await c.getByRole('heading', { name: 'Customer log in' }).waitFor();
  await c.screenshot({ path: directory + 'customer-login.png', fullPage: true });
  await login(c);
  await c.getByRole('heading', { name: 'Our promises' }).waitFor();
  await c.screenshot({ path: directory + 'customer-home.png', fullPage: true });
  console.log('PASS: role selection, customer login and uploaded Home layout render.');

  await c.goto(base + '/bookings'); await c.getByRole('link', { name: 'View appointment' }).first().waitFor();
  assert.equal(await c.getByRole('article').count(), 2);
  await c.screenshot({ path: directory + 'customer-bookings.png', fullPage: true });
  await c.getByRole('tab', { name: 'Completed', exact: true }).click();
  assert.equal(await c.getByRole('article').count(), 4);
  await c.getByRole('button', { name: 'Help', exact: true }).click();
  await c.getByRole('dialog').waitFor(); await c.keyboard.press('Escape');
  assert.equal(await c.getByRole('dialog').count(), 0);
  await c.goto(base + '/profile'); await c.getByRole('button', { name: 'Edit profile name' }).waitFor();
  await c.getByRole('button', { name: 'Edit profile name' }).click();
  await c.getByLabel('Full name', { exact: true }).fill('Ananya Updated');
  await c.getByRole('button', { name: 'Save name', exact: true }).click();
  await c.getByText('Your name has been updated.').waitFor(); await c.reload();
  await c.getByRole('heading', { name: 'Ananya Updated', exact: true }).waitFor();
  await c.screenshot({ path: directory + 'customer-profile.png', fullPage: true });
  console.log('PASS: owned bookings/history, Help dialog and persistent profile edit.');

  await p.goto(base + '/professional/login'); await p.getByRole('heading', { name: 'Service professional log in' }).waitFor();
  await p.screenshot({ path: directory + 'professional-login.png', fullPage: true });
  await login(p, true); await p.getByRole('tab', { name: 'New requests (1)', exact: true }).waitFor();
  await p.getByRole('link', { name: 'View appointment' }).waitFor();
  await p.screenshot({ path: directory + 'professional-dashboard.png', fullPage: true });
  await p.getByRole('tab', { name: 'Upcoming (1)', exact: true }).click();
  await p.getByRole('link', { name: 'View appointment' }).click();
  await p.getByRole('heading', { name: 'Appointment details', exact: true }).waitFor();
  await p.getByRole('heading', { name: 'Service details', exact: true }).waitFor();
  await p.screenshot({ path: directory + 'professional-detail.png', fullPage: true });
  assert.equal((await professional.request.get(base + '/api/bookings')).status(), 403);
  await c.getByRole('button', { name: 'Logout', exact: true }).click();
  await c.getByRole('heading', { name: 'Choose how you want to continue' }).waitFor();
  await p.reload(); await p.getByRole('heading', { name: 'Appointment details' }).waitFor();
  await c.goto(base + '/profile'); await c.waitForURL('**/customer/login');
  console.log('PASS: professional portal/detail, role isolation and independent logout.');

  const fresh = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
  const n = await fresh.newPage(); n.on('pageerror', (error) => errors.push(error.message));
  await n.goto(base + '/customer/signup');
  await n.getByLabel('Full name').fill('New Customer'); await n.getByLabel('Email address').fill('new-browser@example.test');
  await n.getByLabel('Password', { exact: true }).fill('NewCustomer!2026');
  await n.getByRole('button', { name: 'Create account' }).click(); await n.waitForURL('**/uc');
  await n.goto(base + '/bookings'); await n.getByRole('heading', { name: 'No bookings yet.' }).waitFor();
  await n.screenshot({ path: directory + 'new-customer-empty.png', fullPage: true });
  console.log('PASS: customer signup creates an isolated account with empty history.');

  const mobile = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  const m = await mobile.newPage(); m.on('pageerror', (error) => errors.push(error.message));
  await login(m); await m.getByRole('heading', { name: 'Our promises' }).waitFor();
  assert.equal(await m.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), true);
  await m.screenshot({ path: directory + 'mobile-home.png', fullPage: true });
  await m.goto(base + '/bookings'); await m.getByRole('link', { name: 'View appointment' }).first().waitFor();
  assert.equal(await m.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), true);
  await m.screenshot({ path: directory + 'mobile-bookings.png', fullPage: true });
  await m.getByRole('navigation', { name: 'Mobile navigation' }).getByRole('link', { name: 'Profile' }).click();
  await m.getByRole('heading', { name: 'Ananya Updated' }).waitFor();
  assert.equal(await m.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), true);
  assert.deepEqual(errors, []);
  console.log('PASS: mobile navigation/layout without horizontal overflow; no browser runtime errors.');
} catch (error) {
  if (browser) for (const [contextIndex, context] of browser.contexts().entries()) {
    for (const [pageIndex, page] of context.pages().entries()) {
      console.error('Browser failure context:', page.url(), await page.getByRole('alert').allTextContents().catch(() => []));
      await page.screenshot({ path: `${directory}failure-${contextIndex}-${pageIndex}.png`, fullPage: true }).catch(() => {});
    }
  }
  throw error;
} finally {
  await browser?.close();
  await new Promise((resolve, reject) => app.server.close((error) => error ? reject(error) : resolve()));
  app.db.close();
}
