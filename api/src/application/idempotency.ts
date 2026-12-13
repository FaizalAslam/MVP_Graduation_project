import { createHash } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { ApiError } from './errors.ts';

function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).sort(([a], [b]) => a.localeCompare(b)).map(([k, v]) => [k, canonical(v)]));
  return value;
}
/** Call only inside the transaction containing the domain changes. */
export function idempotent<T>(db: DatabaseSync, actor: string, command: string, body: Record<string, unknown>, nowAt: string, action: () => T): T {
  const key = body.idempotencyKey;
  if (typeof key !== 'string' || !/^[\w-]{8,128}$/.test(key)) throw new ApiError(400, 'INVALID_INPUT', 'A valid idempotency key is required.');
  const hash = createHash('sha256').update(JSON.stringify(canonical(body))).digest('hex');
  const prior = db.prepare('SELECT request_hash, result FROM idempotency_records WHERE actor_scope = ? AND command = ? AND key = ?').get(actor, command, key);
  if (prior) {
    if (prior.request_hash !== hash) throw new ApiError(409, 'IDEMPOTENCY_CONFLICT', 'This key was already used for different input.');
    return JSON.parse(String(prior.result)) as T;
  }
  const result = action();
  db.prepare('INSERT INTO idempotency_records VALUES (?, ?, ?, ?, ?, ?)').run(actor, command, key, hash, JSON.stringify(result), nowAt);
  return result;
}
