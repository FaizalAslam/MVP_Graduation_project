import { createServer } from 'node:http';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { extname, isAbsolute, relative, resolve } from 'node:path';
import { ApiError } from "./application/errors.js";
import { createAuthService } from "./auth/service.js";
import { openDatabase } from "./db/connection.js";
import { migrate } from "./db/migrate.js";
import { seedFoundation } from "./db/seed.js";
import { seedDemoData } from "./db/demo-seed.js";
import { createApiRoutes } from "./routes/api.js";
import { json } from "./routes/http.js";
import { seedBookableAvailability } from "./application/availability.js";
import { createLiveUpdates } from "./routes/live-updates.js";
import { createClock } from "./scheduler/clock.js";
import { createReliabilityService } from "./scheduler/reliability.js";
import { createReliabilityRoutes } from "./routes/reliability.js";
import { createRecoveryRoutes } from "./routes/recovery.js";
import { createReplacementService, seedReplacementPool } from "./application/replacements.js";
import { createReplacementRoutes } from "./routes/replacements.js";
import { createDemoProgressRoutes } from "./routes/demo-progress.js";
const contentTypes = {
    '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
    '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml',
    '.png': 'image/png', '.webp': 'image/webp', '.woff2': 'font/woff2', '.ico': 'image/x-icon',
};
export async function createApplication(options) {
    const db = openDatabase(options.databasePath);
    try {
        migrate(db);
        seedFoundation(db);
        if (options.seedDemoData)
            await seedDemoData(db, options.demoPasswords ?? { customer: 'CustomerDemo!2026', professional: 'ProviderDemo!2026' });
        seedBookableAvailability(db);
    }
    catch (error) {
        db.close();
        throw error;
    }
    const auth = createAuthService(db, {
        allowedOrigins: options.allowedOrigins ?? ['http://127.0.0.1:5173', 'http://localhost:5173', 'http://127.0.0.1:4000', 'http://localhost:4000'],
        secureCookies: options.secureCookies ?? false, ...options.authOptions,
    });
    const live = createLiveUpdates(db, auth);
    const api = createApiRoutes(db, auth, live);
    const recoveryRoutes = createRecoveryRoutes(db, auth, live, options);
    const demoProgressRoutes = createDemoProgressRoutes(db, auth, options, live.publish);
    const clock = createClock(db, options.demoMode ?? false);
    const reliability = createReliabilityService(db, clock);
    const reliabilityRoutes = createReliabilityRoutes(db, auth, clock, reliability, options);
    seedReplacementPool(db, clock);
    const replacements = createReplacementService(db, clock);
    const replacementRoutes = createReplacementRoutes(db, auth, replacements, options, live.publish);
    reliability.tick();
    replacements.refresh();
    let worker;
    const server = createServer(async (request, response) => {
        response.setHeader('X-Content-Type-Options', 'nosniff');
        response.setHeader('Referrer-Policy', 'same-origin');
        response.setHeader('Cache-Control', 'no-store');
        try {
            const path = decodeURIComponent(new URL(request.url ?? '/', 'http://localhost').pathname);
            if (path.startsWith('/api/')) {
                if (await demoProgressRoutes(request, response, path))
                    return;
                if (await recoveryRoutes(request, response, path))
                    return;
                if (await replacementRoutes(request, response, path))
                    return;
                if (await reliabilityRoutes(request, response, path))
                    return;
                await api(request, response, path);
                return;
            }
            if (options.webDistPath && (request.method === 'GET' || request.method === 'HEAD')) {
                const root = resolve(options.webDistPath);
                let file = resolve(root, `.${path}`);
                const child = relative(root, file);
                if (child.startsWith('..') || isAbsolute(child)) {
                    json(response, 404, { error: { code: 'NOT_FOUND', message: 'Page not found.' } });
                    return;
                }
                if (!existsSync(file) || !statSync(file).isFile()) {
                    if (extname(path)) {
                        json(response, 404, { error: { code: 'NOT_FOUND', message: 'Asset not found.' } });
                        return;
                    }
                    file = resolve(root, 'index.html');
                }
                if (existsSync(file)) {
                    response.setHeader('Content-Security-Policy', "default-src 'self'; img-src 'self' data:; object-src 'none'; base-uri 'self'; frame-ancestors 'none'");
                    response.writeHead(200, { 'Content-Type': contentTypes[extname(file)] ?? 'application/octet-stream' });
                    response.end(request.method === 'HEAD' ? undefined : readFileSync(file));
                    return;
                }
            }
            json(response, 404, { error: { code: 'NOT_FOUND', message: 'Run the web development server or build the application.' } });
        }
        catch (error) {
            if (error instanceof ApiError) {
                if (error.status === 429)
                    response.setHeader('Retry-After', '900');
                json(response, error.status, { error: { code: error.code, message: error.message } });
                return;
            }
            if (error instanceof URIError) {
                json(response, 400, { error: { code: 'INVALID_INPUT', message: 'Invalid request path.' } });
                return;
            }
            console.error('Request failed:', error instanceof Error ? error.message : 'Unknown error');
            json(response, 500, { error: { code: 'INTERNAL_ERROR', message: 'The demo is temporarily unavailable.' } });
        }
    });
    server.requestTimeout = 15_000;
    server.headersTimeout = 10_000;
    server.on('listening', () => {
        worker = setInterval(() => { try {
            reliability.tick();
            replacements.refresh();
        }
        catch (error) {
            console.error('Check-in scheduler failed:', error instanceof Error ? error.message : 'Unknown error');
        } }, options.schedulerIntervalMs ?? 500);
        worker.unref();
    });
    const stopScheduler = () => { if (worker)
        clearInterval(worker); live.close(); };
    server.on('close', stopScheduler);
    return { server, db, clock, reliability, replacements, stopScheduler, closeLiveUpdates: live.close };
}
