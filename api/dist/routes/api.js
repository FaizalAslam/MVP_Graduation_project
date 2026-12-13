import { APPOINTMENT_POLICY } from '../../../../packages/contracts/dist/index.js';
import { ApiError } from "../application/errors.js";
import { createAuthService, validateName } from "../auth/service.js";
import { schemaVersion } from "../db/migrate.js";
import { getBooking, getProfile, listBookings } from "../repositories/bookings.js";
import { json, readJson } from "./http.js";
import { availability, catalogue, seedBookableAvailability } from "../application/availability.js";
import { createBooking, respondToRequest } from "../application/booking-commands.js";
function method(request, expected) {
    if (request.method !== expected)
        throw new ApiError(405, 'METHOD_NOT_ALLOWED', 'This action is not available.');
}
export function createApiRoutes(db, auth, live) {
    return async (request, response, path) => {
        if (path === '/api/health') {
            method(request, 'GET');
            const health = { status: 'ok', phase: 6, database: { status: 'ready', schemaVersion: schemaVersion(db) } };
            json(response, 200, health);
            return;
        }
        if (path === '/api/services') {
            method(request, 'GET');
            auth.requireSession(request, 'customer');
            seedBookableAvailability(db);
            json(response, 200, catalogue(db));
            return;
        }
        if (path === '/api/availability') {
            method(request, 'GET');
            auth.requireSession(request, 'customer');
            seedBookableAvailability(db);
            const query = new URL(request.url ?? '/', 'http://localhost').searchParams;
            json(response, 200, availability(db, query.get('serviceId') ?? '', query.get('areaId') ?? '', query.get('date') ?? ''));
            return;
        }
        if (path === '/api/events') {
            method(request, 'GET');
            live.connect(request, response);
            return;
        }
        if (path === '/api/foundation') {
            method(request, 'GET');
            const services = db.prepare(`SELECT id, name, duration_minutes AS durationMinutes,
        price_minor AS priceMinor, currency FROM services ORDER BY id`).all();
            const foundation = {
                phase: 6, timeZone: 'Asia/Kolkata', policy: APPOINTMENT_POLICY, services,
                capabilities: { authentication: true, booking: true, externalCalls: false },
            };
            json(response, 200, foundation);
            return;
        }
        if (path === '/api/auth/session') {
            method(request, 'GET');
            const session = auth.read(request);
            json(response, 200, { user: session?.user ?? null, csrfToken: session?.csrfToken ?? null });
            return;
        }
        if (path === '/api/auth/login' || path === '/api/auth/customer/signup') {
            method(request, 'POST');
            auth.checkMutation(request);
            const body = await readJson(request);
            const result = path.endsWith('/signup') ? await auth.signup(request, response, body) : await auth.login(request, response, body);
            json(response, path.endsWith('/signup') ? 201 : 200, result);
            return;
        }
        if (path === '/api/auth/logout') {
            method(request, 'POST');
            const session = auth.requireSession(request);
            auth.checkMutation(request, session);
            auth.logout(request, response);
            json(response, 200, { user: null, csrfToken: null });
            return;
        }
        if (path === '/api/profile') {
            const session = auth.requireSession(request, 'customer');
            if (request.method === 'PATCH') {
                auth.checkMutation(request, session);
                const body = await readJson(request);
                if (Object.keys(body).some((key) => key !== 'name'))
                    throw new ApiError(400, 'INVALID_INPUT', 'Only your name can be edited here.');
                const name = validateName(body.name);
                db.prepare('UPDATE users SET display_name = ? WHERE id = ?').run(name, session.user.id);
                json(response, 200, getProfile(db, { ...session.user, displayName: name }));
                return;
            }
            method(request, 'GET');
            json(response, 200, getProfile(db, session.user));
            return;
        }
        if (path === '/api/bookings' || /^\/api\/bookings\/[^/]+$/.test(path)) {
            const session = auth.requireSession(request, 'customer');
            if (path === '/api/bookings' && request.method === 'POST') {
                auth.checkMutation(request, session);
                const result = createBooking(db, session.user, await readJson(request), request.headers['idempotency-key']);
                if (!result.replayed)
                    live.publish(result.booking.id);
                json(response, result.replayed ? 200 : 201, result.booking);
                return;
            }
            method(request, 'GET');
            json(response, 200, path === '/api/bookings' ? { bookings: listBookings(db, session.user) } : getBooking(db, session.user, path.split('/').at(-1) ?? ''));
            return;
        }
        const requestAction = /^\/api\/professional\/appointments\/([^/]+)\/(accept|decline)$/.exec(path);
        if (requestAction) {
            method(request, 'POST');
            const session = auth.requireSession(request, 'professional');
            auth.checkMutation(request, session);
            const result = respondToRequest(db, session.user, requestAction[1] ?? '', requestAction[2], await readJson(request), request.headers['idempotency-key']);
            if (!result.replayed)
                live.publish(result.booking.id);
            json(response, 200, result.booking);
            return;
        }
        if (path === '/api/professional/appointments' || /^\/api\/professional\/appointments\/[^/]+$/.test(path)) {
            const session = auth.requireSession(request, 'professional');
            method(request, 'GET');
            json(response, 200, path === '/api/professional/appointments' ? { bookings: listBookings(db, session.user) } : getBooking(db, session.user, path.split('/').at(-1) ?? ''));
            return;
        }
        throw new ApiError(404, 'NOT_FOUND', 'Endpoint not available.');
    };
}
