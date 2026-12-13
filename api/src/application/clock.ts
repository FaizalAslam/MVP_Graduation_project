import type { DatabaseSync } from 'node:sqlite';

/** All appointment commands read the same clock; session expiry remains wall time. */
export function clockNow(db: DatabaseSync): string {
  const clock = db.prepare('SELECT mode, now_at FROM demo_clock WHERE singleton = 1').get();
  return clock?.mode === 'controlled' ? String(clock.now_at) : new Date().toISOString();
}

export function indiaDate(instant: string): string {
  return new Date(Date.parse(instant) + 330 * 60_000).toISOString().slice(0, 10);
}

export function bookingDates(now: string): string[] {
  const midnight = Date.parse(`${indiaDate(now)}T00:00:00+05:30`);
  return Array.from({ length: 14 }, (_, index) => indiaDate(new Date(midnight + index * 86400_000).toISOString()));
}
