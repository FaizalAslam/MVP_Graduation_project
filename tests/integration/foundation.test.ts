import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtempSync, readdirSync, rmdirSync, unlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import type { DatabaseSync } from 'node:sqlite';
import { createApplication } from '../../apps/api/src/app.ts';
import { openDatabase, transaction } from '../../apps/api/src/db/connection.ts';
import { migrate } from '../../apps/api/src/db/migrate.ts';
import { seedFoundation } from '../../apps/api/src/db/seed.ts';

function fixture(db: DatabaseSync) {
  seedFoundation(db);
  db.exec(`INSERT INTO users VALUES ('customer', 'customer', 'Test customer', 'customer@example.test', 'not-a-real-hash', '2026-12-13T00:00:00.000Z');
    INSERT INTO providers VALUES ('primary', NULL, 'Test professional', 1);
    INSERT INTO providers VALUES ('replacement', NULL, 'Test replacement', 1);`);
  const booking = db.prepare(`INSERT INTO bookings
    (id,customer_id,service_id,address_snapshot,service_area_id,scheduled_start_at,scheduled_end_at,lifecycle,price_minor,currency,created_at)
    VALUES (?, 'customer', 'ac-service', '{}', 'saket-demo', ?, ?, 'confirmed', 59900, 'INR', '2026-12-13T00:00:00.000Z')`);
  booking.run('booking-1', '2026-12-13T09:30:00.000Z', '2026-12-13T10:30:00.000Z');
  booking.run('booking-2', '2026-12-13T10:00:00.000Z', '2026-12-13T11:00:00.000Z');
}

test('migrations and seed are repeatable and preserve existing catalogue data', () => {
  const db = openDatabase(':memory:');
  try {
    assert.ok(migrate(db) >= 2);
    seedFoundation(db);
    db.prepare('UPDATE services SET price_minor = ? WHERE id = ?').run(69900, 'ac-service');
    assert.ok(migrate(db) >= 2);
    seedFoundation(db);
    assert.equal(db.prepare('SELECT COUNT(*) AS count FROM services').get()?.count, 1);
    assert.equal(db.prepare('SELECT price_minor FROM services').get()?.price_minor, 69900);
    assert.equal(db.prepare('PRAGMA foreign_keys').get()?.foreign_keys, 1);
    assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), []);
  } finally { db.close(); }
});

test('one active assignment per booking; ending old assignment allows a replacement', () => {
  const db = openDatabase(':memory:');
  try {
    migrate(db); fixture(db);
    db.exec(`INSERT INTO assignments(id,booking_id,provider_id,schedule_revision,state,offered_at)
      VALUES ('a1','booking-1','primary',1,'accepted','2026-12-13T00:00:00.000Z')`);
    assert.throws(() => db.exec(`INSERT INTO assignments(id,booking_id,provider_id,schedule_revision,state,offered_at)
      VALUES ('a2','booking-1','replacement',1,'accepted','2026-12-13T00:00:00.000Z')`), /UNIQUE/);
    transaction(db, () => {
      db.exec(`UPDATE assignments SET state = 'unassigned_unresponsive' WHERE id = 'a1';
        INSERT INTO assignments(id,booking_id,provider_id,schedule_revision,state,offered_at)
        VALUES ('a2','booking-1','replacement',1,'accepted','2026-12-13T00:00:00.000Z');
        UPDATE bookings SET active_assignment_id = 'a2' WHERE id = 'booking-1';`);
    });
    assert.equal(db.prepare("SELECT state FROM assignments WHERE id = 'a1'").get()?.state, 'unassigned_unresponsive');
    assert.equal(db.prepare("SELECT active_assignment_id FROM bookings WHERE id = 'booking-1'").get()?.active_assignment_id, 'a2');
  } finally { db.close(); }
});

test('capacity overlap is rejected and a failed transaction rolls back', () => {
  const db = openDatabase(':memory:');
  try {
    migrate(db); fixture(db);
    db.exec(`INSERT INTO assignments(id,booking_id,provider_id,schedule_revision,state,offered_at)
      VALUES ('a1','booking-1','primary',1,'accepted','2026-12-13T00:00:00.000Z');
      INSERT INTO assignments(id,booking_id,provider_id,schedule_revision,state,offered_at)
      VALUES ('a2','booking-2','primary',1,'accepted','2026-12-13T00:00:00.000Z');
      INSERT INTO reservations VALUES ('r1','booking-1','a1','primary','2026-12-13T09:30:00.000Z','2026-12-13T10:30:00.000Z','active');`);
    assert.throws(() => transaction(db, () => {
      db.exec(`UPDATE bookings SET version = 2 WHERE id = 'booking-2';
        INSERT INTO reservations VALUES ('r2','booking-2','a2','primary','2026-12-13T10:00:00.000Z','2026-12-13T11:00:00.000Z','active');`);
    }), /PROVIDER_CAPACITY_CONFLICT/);
    assert.equal(db.prepare("SELECT version FROM bookings WHERE id = 'booking-2'").get()?.version, 1);
    assert.equal(db.prepare('SELECT COUNT(*) AS count FROM reservations').get()?.count, 1);
    // Touching intervals are allowed; the future reservation command includes any travel buffer.
    db.exec(`INSERT INTO reservations VALUES ('r3','booking-2','a2','primary','2026-12-13T10:30:00.000Z','2026-12-13T11:30:00.000Z','active')`);
    assert.throws(() => db.exec("UPDATE reservations SET starts_at = '2026-12-13T10:15:00.000Z' WHERE id = 'r3'"), /PROVIDER_CAPACITY_CONFLICT/);
  } finally { db.close(); }
});

test('provider cancellation needs a reason and cannot point at a different booking', () => {
  const db = openDatabase(':memory:');
  try {
    migrate(db); fixture(db);
    assert.throws(() => db.exec(`INSERT INTO assignments(id,booking_id,provider_id,schedule_revision,state,offered_at)
      VALUES ('bad','booking-1','primary',1,'cancelled_by_provider','2026-12-13T00:00:00.000Z')`), /CHECK/);
    db.exec(`INSERT INTO assignments(id,booking_id,provider_id,schedule_revision,state,offered_at)
      VALUES ('a1','booking-1','primary',1,'accepted','2026-12-13T00:00:00.000Z')`);
    assert.throws(() => transaction(db, () => {
      db.exec("UPDATE bookings SET active_assignment_id = 'a1' WHERE id = 'booking-2'");
    }), /FOREIGN KEY/);
    assert.equal(db.prepare("SELECT active_assignment_id FROM bookings WHERE id = 'booking-2'").get()?.active_assignment_id, null);
  } finally { db.close(); }
});

test('the API uses persistent shared state and protects booking data before login', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'uc-phase1-'));
  const path = join(directory, 'test.sqlite');
  const app = await createApplication({ databasePath: path });
  try {
    app.server.listen(0, '127.0.0.1');
    await once(app.server, 'listening');
    const address = app.server.address();
    assert.ok(address && typeof address === 'object');
    const url = `http://127.0.0.1:${address.port}`;
    const health = await fetch(`${url}/api/health`).then((response) => response.json());
    assert.ok(health.database.schemaVersion >= 2);
    const foundation = await fetch(`${url}/api/foundation`).then((response) => response.json());
    assert.equal(foundation.services[0].id, 'ac-service');
    assert.equal(foundation.capabilities.authentication, true);
    assert.equal((await fetch(`${url}/api/bookings`)).status, 401);
    assert.equal((await fetch(`${url}/api/demo/state`)).status, 404);
    assert.equal((await fetch(`${url}/api/health`, { method: 'POST' })).status, 405);
    app.db.prepare('UPDATE services SET price_minor = 79900 WHERE id = ?').run('ac-service');
    const secondConnection = openDatabase(path);
    try { assert.equal(secondConnection.prepare('SELECT price_minor FROM services').get()?.price_minor, 79900); }
    finally { secondConnection.close(); }
  } finally {
    await new Promise<void>((resolve, reject) => app.server.close((error) => error ? reject(error) : resolve()));
    app.db.close();
  }
  const reopened = await createApplication({ databasePath: path });
  try { assert.equal(reopened.db.prepare('SELECT price_minor FROM services').get()?.price_minor, 79900); }
  finally { reopened.db.close(); }
  // Delete only explicit test files, then the empty temporary directory; no recursive removal.
  for (const file of readdirSync(directory)) unlinkSync(join(directory, file));
  rmdirSync(directory);
});
