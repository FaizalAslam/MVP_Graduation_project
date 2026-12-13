import { createHash, timingSafeEqual } from 'node:crypto';
import { ApiError } from "../application/errors.js";
import { json, readJson } from "./http.js";
const hash = (key) => createHash('sha256').update(key).digest();
export function createReplacementRoutes(db, auth, service, options, publish) {
    function method(request, expected) {
        if (request.method !== expected)
            throw new ApiError(405, 'METHOD_NOT_ALLOWED', 'This action is not available.');
    }
    function operator(request) {
        if (!options.demoMode)
            throw new ApiError(404, 'NOT_FOUND', 'Endpoint not available.');
        const key = request.headers['x-demo-key'];
        if (!['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(request.socket.remoteAddress ?? '') || typeof key !== 'string' ||
            !options.demoOperatorKey || !timingSafeEqual(hash(key), hash(options.demoOperatorKey)))
            throw new ApiError(403, 'FORBIDDEN', 'Local demo operator access is required.');
    }
    return async (request, response, path) => {
        const recovery = /^\/api\/bookings\/([^/]+)\/recovery$/.exec(path);
        if (recovery) {
            method(request, 'GET');
            const session = auth.requireSession(request, 'customer');
            json(response, 200, service.snapshot(session.user, recovery[1]));
            return true;
        }
        const consent = /^\/api\/bookings\/([^/]+)\/accept-eta$/.exec(path);
        if (consent) {
            method(request, 'POST');
            const session = auth.requireSession(request, 'customer');
            auth.checkMutation(request, session);
            const result = service.acceptEta(session.user, consent[1], await readJson(request));
            publish(result.bookingId);
            json(response, 200, result);
            return true;
        }
        if (path === '/api/professional/replacement-offers') {
            method(request, 'GET');
            const session = auth.requireSession(request, 'professional');
            json(response, 200, { offers: service.offers().filter((offer) => offer.providerId === session.user.providerId) });
            return true;
        }
        const providerAction = /^\/api\/professional\/replacement-offers\/([^/]+)\/(accept|decline)$/.exec(path);
        if (providerAction) {
            method(request, 'POST');
            const session = auth.requireSession(request, 'professional');
            auth.checkMutation(request, session);
            if (!session.user.providerId)
                throw new ApiError(403, 'FORBIDDEN', 'No professional is assigned to this account.');
            const body = await readJson(request);
            const result = providerAction[2] === 'accept' ? service.accept(session.user.providerId, providerAction[1], body, false) : service.decline(session.user.providerId, providerAction[1], body);
            if ('bookingId' in result)
                publish(result.bookingId);
            json(response, 200, result);
            return true;
        }
        if (path === '/api/demo/replacements') {
            operator(request);
            method(request, 'GET');
            json(response, 200, { offers: service.offers() });
            return true;
        }
        const demoAction = /^\/api\/demo\/replacement-offers\/([^/]+)\/(accept|decline)$/.exec(path);
        if (demoAction) {
            operator(request);
            method(request, 'POST');
            auth.checkMutation(request);
            const body = await readJson(request);
            const providerId = typeof body.providerId === 'string' ? body.providerId : '';
            if (!db.prepare('SELECT id FROM providers WHERE id = ? AND user_id IS NULL AND demo_only = 1').get(providerId))
                throw new ApiError(403, 'FORBIDDEN', 'Choose a replacement demo actor without a public login.');
            const result = demoAction[2] === 'accept' ? service.accept(providerId, demoAction[1], body, true) : service.decline(providerId, demoAction[1], body, true);
            if ('bookingId' in result)
                publish(result.bookingId);
            json(response, 200, result);
            return true;
        }
        return false;
    };
}
