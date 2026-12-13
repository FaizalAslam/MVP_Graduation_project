import type { DatabaseSync } from 'node:sqlite';
import { transaction } from './connection.ts';

/** Foundation catalogue only. Identity/provider/booking fixtures belong to later phases. */
export function seedFoundation(db: DatabaseSync): void {
  transaction(db, () => {
    db.prepare(`INSERT INTO service_areas(id, name) VALUES (?, ?) ON CONFLICT(id) DO NOTHING`)
      .run('saket-demo', 'Saket, New Delhi (demo area)');
    db.prepare(`INSERT INTO services(id, name, duration_minutes, price_minor, currency)
      VALUES (?, ?, ?, ?, ?) ON CONFLICT(id) DO NOTHING`)
      .run('ac-service', 'AC service & repair', 60, 59900, 'INR');
    db.prepare(`INSERT INTO demo_clock VALUES (1, 'wall', ?, 1) ON CONFLICT(singleton) DO NOTHING`)
      .run(new Date().toISOString());
  });
}
