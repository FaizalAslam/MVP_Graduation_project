import type { DatabaseSync } from 'node:sqlite';
import type { SharedClock } from '../../../../packages/contracts/dist/index.js';

export function createClock(db: DatabaseSync, demoMode: boolean, wallNow: () => number = Date.now) {
  // Disabling operator mode restores the single authoritative wall clock for all services.
  if (!demoMode) db.prepare("UPDATE demo_clock SET mode = 'wall', version = version + 1 WHERE singleton = 1 AND mode = 'controlled'").run();
  function read(): SharedClock {
    const row = db.prepare('SELECT * FROM demo_clock WHERE singleton = 1').get()!;
    const controlled = row.mode === 'controlled';
    return { mode: controlled ? 'controlled' : 'wall',
      nowAt: controlled ? String(row.now_at) : new Date(wallNow()).toISOString(),
      version: Number(row.version), timeZone: 'Asia/Kolkata' };
  }
  function set(instant: string) {
    db.prepare("UPDATE demo_clock SET mode = 'controlled', now_at = ?, version = version + 1 WHERE singleton = 1").run(instant);
  }
  return { read, now: () => Date.parse(read().nowAt), set };
}
export type Clock = ReturnType<typeof createClock>;
