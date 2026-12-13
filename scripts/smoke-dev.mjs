import assert from 'node:assert/strict';
import { once } from 'node:events';
import { fileURLToPath } from 'node:url';
import { createServer } from 'vite';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createApplication } from '../apps/api/src/app.ts';

const app = await createApplication({ databasePath: ':memory:' });
let web;
try {
  app.server.listen(0, '127.0.0.1');
  await once(app.server, 'listening');
  const address = app.server.address();
  assert.ok(address && typeof address === 'object');
  process.env.API_PORT = String(address.port);
  web = await createServer({
    configFile: fileURLToPath(new URL('../apps/web/vite.config.ts', import.meta.url)),
    server: { port: 5199, strictPort: false, open: false },
  });
  await web.listen();
  const webAddress = web.httpServer?.address();
  assert.ok(webAddress && typeof webAddress === 'object');
  const base = `http://127.0.0.1:${webAddress.port}`;
  assert.equal((await fetch(base)).status, 200);
  const health = await fetch(base + '/api/health').then((response) => response.json());
  assert.equal(health.database.status, 'ready');
  assert.equal((await fetch(base + '/src/main.tsx')).status, 200);
  const { RoleSelection } = await web.ssrLoadModule('/src/pages/RoleSelection.tsx');
  const html = renderToStaticMarkup(createElement(RoleSelection));
  assert.ok(html.includes('Choose how you want to continue'));
  assert.ok(html.includes('href="/customer/login"'));
  assert.ok(html.includes('href="/professional/login"'));
  console.log('PASS: Vite page/module serving, API proxy to shared SQLite and React role-selection rendering.');
} finally {
  app.stopScheduler();
  const closingWeb = web?.close();
  const closingApi = new Promise((resolve, reject) => app.server.close((error) => error ? reject(error) : resolve()));
  web?.httpServer?.closeAllConnections();
  app.server.closeAllConnections();
  await Promise.all([closingWeb, closingApi]);
  app.db.close();
}
