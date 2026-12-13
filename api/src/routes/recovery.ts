import type { IncomingMessage, ServerResponse } from 'node:http';
import { createHash, timingSafeEqual } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import type { createAuthService } from '../auth/service.ts';
import { alternatives, providerProgress, recoverBooking } from '../application/recovery.ts';
import { ApiError } from '../application/errors.ts';
import type { createLiveUpdates } from './live-updates.ts';
import { json, readJson } from './http.ts';
import { respondToRequest } from '../application/booking-commands.ts';

export function createRecoveryRoutes(db: DatabaseSync, auth: ReturnType<typeof createAuthService>, live: ReturnType<typeof createLiveUpdates>, options: { demoMode?: boolean; demoOperatorKey?: string } = {}) {
  function operator(request: IncomingMessage) {
    if (!options.demoMode) throw new ApiError(404, 'NOT_FOUND', 'Endpoint not available.');
    const key = request.headers['x-demo-key'];
    const hash = (value: string) => createHash('sha256').update(value).digest();
    if (!['127.0.0.1','::1','::ffff:127.0.0.1'].includes(request.socket.remoteAddress ?? '') || typeof key !== 'string' || !options.demoOperatorKey || !timingSafeEqual(hash(key), hash(options.demoOperatorKey))) throw new ApiError(403, 'FORBIDDEN', 'Local demo operator access is required.');
  }
  return async (request: IncomingMessage, response: ServerResponse, path: string): Promise<boolean> => {
    const demoProgress = /^\/api\/demo\/assignments\/([^/]+)\/(arrived|complete|accept)$/.exec(path);
    if (path === '/api/demo/service-progress' || demoProgress) {
      operator(request);
      if (!demoProgress) {
        if (request.method !== 'GET') throw new ApiError(405, 'METHOD_NOT_ALLOWED', 'Read the demo service progress.');
        const items = db.prepare(`SELECT b.id AS bookingId,b.version AS bookingVersion,b.schedule_revision AS scheduleRevision,b.lifecycle,
          b.scheduled_start_at AS startAt,a.id AS assignmentId,a.version AS assignmentVersion,a.state AS assignmentState,
          a.arrival_reported_at AS arrivedAt,p.id AS providerId,p.name AS professionalName
          FROM bookings b JOIN assignments a ON a.id = b.active_assignment_id JOIN providers p ON p.id = a.provider_id
          WHERE p.user_id IS NULL AND p.demo_only = 1 AND a.state IN ('offered','accepted')
          AND b.lifecycle IN ('pending_provider','confirmed','needs_recovery','in_service')`).all();
        json(response, 200, { items }); return true;
      }
      if (request.method !== 'POST') throw new ApiError(405, 'METHOD_NOT_ALLOWED', 'Confirm this demo action.');
      auth.checkMutation(request);
      const body = await readJson(request);
      const actor = db.prepare(`SELECT a.provider_id,a.booking_id FROM assignments a JOIN providers p ON p.id = a.provider_id
        WHERE a.id = ? AND p.user_id IS NULL AND p.demo_only = 1 AND p.id = ?`).get(demoProgress[1]!, typeof body.providerId === 'string' ? body.providerId : '');
      if (!actor) throw new ApiError(403, 'FORBIDDEN', 'Choose the assigned replacement demo actor.');
      const user = { id: 'local-demo-operator', role: 'professional' as const, displayName: 'Local demo operator', email: 'operator@uc.demo.test', providerId: String(actor.provider_id) };
      const { providerId: _providerId, ...input } = body;
      let booking;
      if (demoProgress[2] === 'accept') {
        const current = db.prepare('SELECT schedule_revision FROM bookings WHERE id = ?').get(String(actor.booking_id));
        if (input.scheduleRevision !== current?.schedule_revision) throw new ApiError(409, 'VERSION_CONFLICT', 'The appointment schedule changed.');
        booking = respondToRequest(db, user, String(actor.booking_id), 'accept', { expectedVersion: input.expectedVersion, assignmentId: demoProgress[1], assignmentVersion: input.assignmentVersion }, input.idempotencyKey).booking;
      } else booking = providerProgress(db, user, demoProgress[1]!, demoProgress[2] as 'arrived' | 'complete', input);
      live.publish(booking.id); json(response, 200, booking); return true;
    }
    const customer = /^\/api\/bookings\/([^/]+)\/(alternatives|wait|reschedule|cancel|start|human-support)$/.exec(path);
    const provider = /^\/api\/assignments\/([^/]+)\/(arrived|complete)$/.exec(path);
    if (!customer && !provider) return false;
    const session = auth.requireSession(request, customer ? 'customer' : 'professional');
    if (customer?.[2] === 'alternatives') {
      if (request.method !== 'GET') throw new ApiError(405, 'METHOD_NOT_ALLOWED', 'Use the available appointments list.');
      const limit = Number(new URL(request.url ?? '/', 'http://localhost').searchParams.get('limit') ?? 3);
      if (!Number.isInteger(limit) || limit < 3 || limit > 60) throw new ApiError(400, 'INVALID_INPUT', 'Choose between 3 and 60 alternative appointments.');
      json(response, 200, alternatives(db, session.user, customer[1]!, limit)); return true;
    }
    if (request.method !== 'POST') throw new ApiError(405, 'METHOD_NOT_ALLOWED', 'Confirm this action using the appointment controls.');
    auth.checkMutation(request, session);
    const body = await readJson(request);
    const headerKey = request.headers['idempotency-key'];
    if (headerKey !== undefined) {
      if (typeof headerKey !== 'string' || body.idempotencyKey !== undefined && body.idempotencyKey !== headerKey) throw new ApiError(400, 'INVALID_INPUT', 'Use one consistent request key.');
      body.idempotencyKey = headerKey;
    }
    const booking = customer ? recoverBooking(db, session.user, customer[1]!, customer[2] as Parameters<typeof recoverBooking>[3], body)
      : providerProgress(db, session.user, provider![1]!, provider![2] as 'arrived' | 'complete', body);
    live.publish(booking.id); json(response, 200, booking); return true;
  };
}
