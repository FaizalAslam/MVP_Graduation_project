import { createHash, timingSafeEqual } from 'node:crypto';
import { ApiError } from "../application/errors.js";
import { providerProgress } from "../application/recovery.js";
import { respondToRequest } from "../application/booking-commands.js";
import { json, readJson } from "./http.js";
const hash = (value) => createHash('sha256').update(value).digest();
/** Replacement actors have no login; operator commands still use the normal consent guards. */
export function createDemoProgressRoutes(db, auth, options, publish) {
    return async (request, response, path) => {
        const match = /^\/api\/demo\/assignments\/([^/]+)\/(arrived|complete|accept)$/.exec(path);
        if (path !== '/api/demo/service-progress' && !match)
            return false;
        if (!options.demoMode)
            throw new ApiError(404, 'NOT_FOUND', 'Endpoint not available.');
        const supplied = request.headers['x-demo-key'];
        if (!['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(request.socket.remoteAddress ?? '') || typeof supplied !== 'string' ||
            !options.demoOperatorKey || !timingSafeEqual(hash(supplied), hash(options.demoOperatorKey)))
            throw new ApiError(403, 'FORBIDDEN', 'Local demo operator access is required.');
        if (!match) {
            if (request.method !== 'GET')
                throw new ApiError(405, 'METHOD_NOT_ALLOWED', 'Use the service progress controls.');
            const items = db.prepare(`SELECT b.id AS bookingId,b.version AS bookingVersion,b.schedule_revision AS scheduleRevision,
        b.lifecycle,b.scheduled_start_at AS startAt,a.id AS assignmentId,a.version AS assignmentVersion,
        a.arrival_reported_at AS arrivedAt,a.state AS assignmentState,p.id AS providerId,p.name AS professionalName
        FROM bookings b JOIN assignments a ON a.id = b.active_assignment_id JOIN providers p ON p.id = a.provider_id
        WHERE p.demo_only = 1 AND p.user_id IS NULL AND a.state IN ('offered','accepted')
        AND b.lifecycle IN ('pending_provider','confirmed','needs_recovery','in_service') ORDER BY b.scheduled_start_at`).all();
            json(response, 200, { items });
            return true;
        }
        if (request.method !== 'POST')
            throw new ApiError(405, 'METHOD_NOT_ALLOWED', 'Confirm the service progress action.');
        auth.checkMutation(request);
        const body = await readJson(request);
        const actor = db.prepare(`SELECT p.id,p.name FROM providers p JOIN assignments a ON a.provider_id = p.id
      WHERE a.id = ? AND p.id = ? AND p.demo_only = 1 AND p.user_id IS NULL`).get(match[1], String(body.providerId ?? ''));
        if (!actor)
            throw new ApiError(403, 'FORBIDDEN', 'Select the replacement actor assigned to this appointment.');
        const { providerId: _selected, ...command } = body;
        const user = { id: 'local-demo-operator', role: 'professional', displayName: String(actor.name), email: 'operator@local.demo.test', providerId: String(actor.id) };
        const bookingId = String(db.prepare('SELECT booking_id FROM assignments WHERE id = ?').get(match[1]).booking_id);
        const booking = match[2] === 'accept' ? respondToRequest(db, user, bookingId, 'accept', { expectedVersion: command.expectedVersion,
            assignmentId: match[1], assignmentVersion: command.assignmentVersion }, command.idempotencyKey).booking
            : providerProgress(db, user, match[1], match[2], command);
        publish(booking.id);
        json(response, 200, booking);
        return true;
    };
}
