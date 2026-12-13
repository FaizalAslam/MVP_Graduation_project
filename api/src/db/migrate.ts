import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import type { DatabaseSync } from 'node:sqlite';
import { transaction } from './connection.ts';

export function migrate(db: DatabaseSync): number {
  db.exec(`CREATE TABLE IF NOT EXISTS schema_migrations (
    version INTEGER PRIMARY KEY, name TEXT NOT NULL UNIQUE,
    checksum TEXT NOT NULL, applied_at TEXT NOT NULL
  ) STRICT`);
  const folder = new URL('./migrations/', import.meta.url);
  const files = readdirSync(folder).filter((name) => /^\d+_.+\.sql$/.test(name)).sort();
  for (const name of files) {
    const version = Number(name.split('_')[0]);
    const sql = readFileSync(new URL(name, folder), 'utf8');
    const checksum = createHash('sha256').update(sql).digest('hex');
    const previous = db.prepare('SELECT checksum FROM schema_migrations WHERE version = ?').get(version);
    if (previous) {
      if (previous.checksum !== checksum) throw new Error(`Applied migration changed: ${name}`);
      continue;
    }
    transaction(db, () => {
      db.exec(sql);
      db.prepare('INSERT INTO schema_migrations VALUES (?, ?, ?, ?)')
        .run(version, name, checksum, new Date().toISOString());
    });
  }
  return schemaVersion(db);
}

export function schemaVersion(db: DatabaseSync): number {
  return Number(db.prepare('SELECT COALESCE(MAX(version), 0) AS version FROM schema_migrations').get()?.version);
}
