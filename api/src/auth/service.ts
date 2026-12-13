import { createHash, createHmac, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { DatabaseSync } from 'node:sqlite';
import type { SessionResponse, SessionUser, UserRole } from '../../../../packages/contracts/dist/index.js';
import { ApiError } from '../application/errors.ts';
import { transaction } from '../db/connection.ts';
import { hashPassword, verifyPassword } from './passwords.ts';

const cookieName = 'uc_session';
const digest = (value: string) => createHash('sha256').update(value).digest('hex');
const csrf = (token: string) => createHmac('sha256', token).update('uc-session-csrf-v1').digest('hex');

export interface AuthOptions {
  allowedOrigins: readonly string[];
  secureCookies: boolean;
  sessionTtlMs?: number;
  now?: () => number;
}
export interface Authenticated {
  user: SessionUser;
  csrfToken: string;
  token: string;
}

export function validateName(value: unknown): string {
  if (typeof value !== 'string' || value.trim().length < 2 || value.trim().length > 80 || /[\x00-\x1f]/.test(value)) {
    throw new ApiError(400, 'INVALID_INPUT', 'Enter a name between 2 and 80 characters.');
  }
  return value.trim();
}
function credentials(body: Record<string, unknown>) {
  const email = typeof body.email === 'string' ? body.email.trim().toLowerCase() : '';
  const password = typeof body.password === 'string' ? body.password : '';
  if (email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || password.length < 8 || password.length > 128) {
    throw new ApiError(400, 'INVALID_INPUT', 'Enter a valid email and a password between 8 and 128 characters.');
  }
  return { email, password };
}

export function createAuthService(db: DatabaseSync, options: AuthOptions) {
  const now = options.now ?? Date.now;
  const ttl = options.sessionTtlMs ?? 8 * 60 * 60 * 1000;
  const cookie = (value: string, age: number) => `${cookieName}=${value}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${age}${options.secureCookies ? '; Secure' : ''}`;
  function tokenOf(request: IncomingMessage): string | null {
    const matches = (request.headers.cookie ?? '').split(';').map((part) => part.trim()).filter((part) => part.startsWith(`${cookieName}=`));
    if (matches.length !== 1) return null;
    const value = matches[0]?.slice(cookieName.length + 1) ?? '';
    return /^[a-f0-9]{64}$/.test(value) ? value : null;
  }
  function userOf(id: string): SessionUser | null {
    const row = db.prepare(`SELECT u.id, u.role, u.display_name AS displayName,
      u.normalised_email AS email, p.id AS providerId FROM users u
      LEFT JOIN providers p ON p.user_id = u.id WHERE u.id = ?`).get(id);
    return row ? row as unknown as SessionUser : null;
  }
  function read(request: IncomingMessage): Authenticated | null {
    const token = tokenOf(request);
    if (!token) return null;
    const row = db.prepare(`SELECT user_id FROM sessions
      WHERE id_hash = ? AND revoked_at IS NULL AND expires_at > ?`).get(digest(token), new Date(now()).toISOString());
    const user = row && typeof row.user_id === 'string' ? userOf(row.user_id) : null;
    return user ? { user, token, csrfToken: csrf(token) } : null;
  }
  function requireSession(request: IncomingMessage, role?: UserRole): Authenticated {
    const auth = read(request);
    if (!auth) throw new ApiError(401, 'UNAUTHENTICATED', 'Please log in to continue.');
    if (role && auth.user.role !== role) throw new ApiError(403, 'FORBIDDEN', 'This page belongs to the other portal.');
    return auth;
  }
  function checkMutation(request: IncomingMessage, auth?: Authenticated) {
    const origin = request.headers.origin;
    if (!origin || !options.allowedOrigins.includes(origin) || request.headers['x-uc-request'] !== '1' || request.headers['sec-fetch-site'] === 'cross-site') {
      throw new ApiError(403, 'FORBIDDEN', 'This request could not be verified. Refresh and try again.');
    }
    if (auth) {
      const supplied = request.headers['x-csrf-token'];
      if (typeof supplied !== 'string' || !/^[a-f0-9]{64}$/.test(supplied) ||
        !timingSafeEqual(Buffer.from(supplied, 'hex'), Buffer.from(auth.csrfToken, 'hex'))) {
        throw new ApiError(403, 'FORBIDDEN', 'Your session changed. Refresh and try again.');
      }
    }
  }
  function revoke(request: IncomingMessage) {
    const token = tokenOf(request);
    if (token) db.prepare('UPDATE sessions SET revoked_at = ? WHERE id_hash = ?').run(new Date(now()).toISOString(), digest(token));
  }
  function issue(request: IncomingMessage, response: ServerResponse, userId: string): SessionResponse {
    const token = randomBytes(32).toString('hex');
    transaction(db, () => {
      revoke(request);
      db.prepare('INSERT INTO sessions(id_hash, user_id, expires_at) VALUES (?, ?, ?)')
        .run(digest(token), userId, new Date(now() + ttl).toISOString());
    });
    response.setHeader('Set-Cookie', cookie(token, Math.floor(ttl / 1000)));
    return { user: userOf(userId), csrfToken: csrf(token) };
  }
  function limit(scope: string, max: number, windowMs: number, increment = false) {
    const key = digest(scope);
    const row = db.prepare('SELECT attempts, window_started_at FROM auth_rate_limits WHERE scope = ?').get(key);
    const current = row && now() - Number(row.window_started_at) < windowMs ? Number(row.attempts) : 0;
    if (current >= max) throw new ApiError(429, 'RATE_LIMITED', 'Too many attempts. Please try again later.');
    if (increment) db.prepare(`INSERT INTO auth_rate_limits VALUES (?, 1, ?)
      ON CONFLICT(scope) DO UPDATE SET attempts = ?, window_started_at = ?`)
      .run(key, now(), current + 1, current > 0 ? Number(row?.window_started_at) : now());
  }
  async function login(request: IncomingMessage, response: ServerResponse, body: Record<string, unknown>): Promise<SessionResponse> {
    const { email, password } = credentials(body);
    if (body.role !== 'customer' && body.role !== 'professional') throw new ApiError(400, 'INVALID_INPUT', 'Choose a valid portal.');
    const scopes = [`login-ip:${request.socket.remoteAddress}`, `login-email:${email}`];
    // Count before awaiting the hash so concurrent failures cannot bypass the limiter.
    for (const scope of scopes) limit(scope, 10, 15 * 60_000, true);
    const row = db.prepare('SELECT id, role, password_hash FROM users WHERE normalised_email = ?').get(email);
    const valid = await verifyPassword(password, typeof row?.password_hash === 'string' ? row.password_hash : null);
    if (!valid || row?.role !== body.role || typeof row.id !== 'string') {
      throw new ApiError(401, 'INVALID_CREDENTIALS', 'Email or password is incorrect for this portal.');
    }
    db.prepare('DELETE FROM auth_rate_limits WHERE scope = ?').run(digest(scopes[1] ?? ''));
    return issue(request, response, row.id);
  }
  async function signup(request: IncomingMessage, response: ServerResponse, body: Record<string, unknown>): Promise<SessionResponse> {
    if (Object.keys(body).some((key) => !['name','email','password'].includes(key))) throw new ApiError(400, 'INVALID_INPUT', 'Only customer registration is available.');
    limit(`signup-ip:${request.socket.remoteAddress}`, 20, 60 * 60_000, true);
    const name = validateName(body.name);
    const { email, password } = credentials(body);
    if (db.prepare('SELECT id FROM users WHERE normalised_email = ?').get(email)) throw new ApiError(409, 'DUPLICATE_IDENTITY', 'An account with this email already exists.');
    const encoded = await hashPassword(password);
    const id = randomUUID();
    transaction(db, () => {
      if (db.prepare('SELECT id FROM users WHERE normalised_email = ?').get(email)) throw new ApiError(409, 'DUPLICATE_IDENTITY', 'An account with this email already exists.');
      db.prepare("INSERT INTO users VALUES (?, 'customer', ?, ?, ?, ?)").run(id, name, email, encoded, new Date(now()).toISOString());
      db.prepare('INSERT INTO customer_profiles(user_id) VALUES (?)').run(id);
    });
    return issue(request, response, id);
  }
  function logout(request: IncomingMessage, response: ServerResponse) {
    revoke(request);
    response.setHeader('Set-Cookie', cookie('', 0));
  }
  return { read, requireSession, checkMutation, login, signup, logout };
}
