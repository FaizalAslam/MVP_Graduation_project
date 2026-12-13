import assert from 'node:assert/strict';
import { once } from 'node:events';
import { fileURLToPath } from 'node:url';
import { createApplication } from '../apps/api/dist/app.js';

// Runs a real built application on an ephemeral loopback port, without mutating demo data.
const app = await createApplication({
  databasePath: ':memory:',
  webDistPath: fileURLToPath(new URL('../apps/web/dist/', import.meta.url)),
});
try {
  app.server.listen(0, '127.0.0.1');
  await once(app.server, 'listening');
  const address = app.server.address();
  assert.ok(address && typeof address === 'object');
  const base = `http://127.0.0.1:${address.port}`;
  const page = await fetch(base);
  const html = await page.text();
  assert.equal(page.status, 200);
  assert.ok(html.includes('id="root"'));
  const assets = [...html.matchAll(/(?:src|href)="(\/assets\/[^\"]+)"/g)].map((match) => match[1]);
  assert.equal(assets.length, 2);
  for (const asset of assets) assert.equal((await fetch(base + asset)).status, 200);
  const health = await fetch(base + '/api/health').then((response) => response.json());
  assert.equal(health.status, 'ok');
  assert.ok(health.database.schemaVersion >= 2);
  const foundation = await fetch(base + '/api/foundation').then((response) => response.json());
  assert.equal(foundation.services[0].id, 'ac-service');
  assert.equal(foundation.policy.firstPromptBeforeMinutes, 60);
  assert.equal(foundation.policy.replacementMaxDelayMinutes, 15);
  assert.equal((await fetch(base + '/professional/login')).status, 200);
  assert.equal((await fetch(base + '/api/not-a-real-route')).status, 404);
  assert.equal((await fetch(base + '/assets/missing.js')).status, 404);
  console.log('PASS: built frontend, both assets, nested route, API, SQLite catalogue and API/asset boundaries.');
} finally {
  await new Promise((resolve, reject) => app.server.close((error) => error ? reject(error) : resolve()));
  app.db.close();
}
