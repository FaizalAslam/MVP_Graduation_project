# UC appointment reliability MVP

Working directory: MVP. Product requirements: PRD.md v2. Build plan: IMPLEMENTATION.md v2.

Phase 2 adds customer signup/login, the single professional login, persistent server sessions, ownership-protected reads, profile-name editing and the uploaded customer/provider layouts. Concurrent later-phase work is also being integrated; see PHASE_2.md for the scope and verification of this milestone.

Phase 5 adds eligible replacement offers after three unanswered calls, an atomic switch to one winning provider, and versioned customer ETA consent. It uses the shared Phase 4 scheduler and integrates with the customer recovery screens. See PHASE_5.md for the rules, demonstration steps and verification evidence.

## Phase 1 scope

The foundation includes React/TypeScript/Vite, a TypeScript HTTP API, one shared SQLite database, shared API contracts and timing policy, tracked migrations, an idempotent foundation seed, and the uploaded-wireframe screen map.

The Phase 1 entry scaffold has been extended with working authentication and the UC/customer/provider layouts. The original foundation evidence remains in PHASE_1.md. No real payment, SMS, phone call or home service occurs.

## Install and run

Use Node.js 24.15.0 or a later 24.x release. Commands below run from MVP:

```powershell
npm ci
npm run dev
```

Open http://127.0.0.1:5173. The API runs on http://127.0.0.1:4000. Development startup builds shared contracts, then starts Vite and the API together. Stop with Ctrl+C. A port conflict fails explicitly rather than moving to another port silently.

Dependencies are pinned in package-lock.json. For the initial restricted-network build, packages were installed from an existing local npm cache with scripts disabled. The normal user command remains npm ci. Dependency installation is managed at the root rather than through workspace symlinks because this Windows environment does not permit creating those links. Source boundaries remain apps/web, apps/api and packages/contracts.

Vite's built-in JSX transform is used; React Fast Refresh is not configured in Phase 1. This does not change the build or route plan.

## Configuration

Optional: copy .env.example to .env. Defaults bind only to loopback. DATABASE_PATH resolves relative to MVP, regardless of shell location. Data is stored at data/uc-demo.sqlite, with WAL sidecars. Do not commit this database or sessions.

DEMO_MODE defaults to false. Enable it and configure DEMO_OPERATOR_KEY to use /demo from the local machine. Operator endpoints require the key and a loopback connection; mutations also require the configured origin. Replacement actors have no public login. This is a separate local demonstration tool, outside customer navigation.

### Local demo accounts

| Portal | Email | Default password |
| --- | --- | --- |
| Customer | customer@uc.demo.test | CustomerDemo!2026 |
| Service professional | rahul@uc.demo.test | ProviderDemo!2026 |

These are fictional, local-only accounts. No real UC credentials are used. Startup seeds them once with salted scrypt hashes. Override DEMO_CUSTOMER_PASSWORD and DEMO_PROVIDER_PASSWORD before the first seed; rerunning the seed never silently resets an existing password. SEED_DEMO_DATA=false disables automatic identity/booking fixtures. Only one provider account has login credentials; two replacement-provider records have no user account or public login.

The repeat customer has three completed services, a historical provider cancellation, and two sample future appointments. A newly signed-up customer has empty history. Sessions use opaque HttpOnly/SameSite cookies, eight-hour wall-clock expiry, token rotation and current-session logout. Browser storage is not used for credentials or session tokens. Authenticated mutations check the configured Origin and session CSRF token. Login is limited to ten attempts per IP per 15 minutes; signup to twenty per hour. Use separate normal/incognito or browser profiles for customer/provider sessions.

Only email/password login is implemented. No email verification or password recovery is claimed. With HTTPS deployment, set the exact APP_ORIGIN and SESSION_COOKIE_SECURE=true; deployment is outside this local milestone.

## Build and serve from one process

```powershell
npm run typecheck
npm run build
npm start
```

After a build, http://127.0.0.1:4000 serves both the built frontend and API from the same process. Development uses two processes with Vite proxying /api to that same API/database. Unknown API paths do not fall through to the SPA.

## Database commands

```powershell
npm run db:migrate
npm run db:seed
```

Startup also runs pending migrations and the repeatable foundation seed. The foundation seed creates one AC service (60 minutes, INR 599 demo price), a Saket demo area, and the initial wall-clock record. The displayed price is fixture data, not a verified current UC offer. Rerunning seed does not overwrite edited catalogue values.

Migration checksums detect edits to already-applied SQL; use a new migration for subsequent schema changes. Transactions use SQLite write locks. Booking and replacement acceptance revalidate capacity and commit assignment, reservation, history and notification records together. Constraints prevent two active assignments per booking and overlapping active provider reservations.

Phase 1 does not offer a destructive reset command. Later demo reset will rebuild only the isolated demo fixture set. Integration tests create and clean their own temporary databases.

## Checks

```powershell
npm test
npm run typecheck
npm run build
npm run smoke
npm run smoke:dev
npm run test:e2e
```

Integration tests cover repeatable migrations/seed, assignment uniqueness, reservation conflicts and rollback, cancellation reasons, booking/assignment ownership links, shared persistence and the read-only foundation API. Test evidence and remaining work are in PHASE_1.md.

The production smoke command builds and serves the frontend/API together on an isolated ephemeral port. The development smoke command verifies Vite module serving, the real /api proxy, SQLite readiness and server-rendered role-selection markup. These checks do not replace a browser screenshot/interaction review.

Phase 1 endpoints:

| Endpoint | Result |
| --- | --- |
| GET /api/health | Live database/schema readiness, no private paths or identities |
| GET /api/foundation | Shared timeline policy, demo catalogue and truthful unimplemented capabilities |

The foundation endpoints remain read-only. Phase 2 also exposes /api/auth/customer/signup, /api/auth/login, /api/auth/session, /api/auth/logout, /api/profile, ownership-protected /api/bookings and provider-scoped /api/professional/appointments. Additional booking/reliability routes belong to the integrated later phases.

## Source-of-truth timing

packages/contracts/src/index.ts contains the agreed 60/50/45/40-minute stages, three calls at 40/38/36 minutes, the 15-minute customer uncertainty threshold, and the 15-minute maximum replacement delay. The backend scheduler executes them against one shared clock. Search opens after three recorded unanswered outcomes, normally around S - 35. Replacement offers expire at S + 15; no response never means customer consent.

End-to-end testing uses separate browser profiles against the same server. One is the customer, one the primary professional. A separate restricted demo panel simulates call outcomes and replacement actors. Browser storage is not the authoritative booking store.

## Design references and alignment

design/reference-manifest.md maps all six customer and eight provider HTML screens from the uploaded ZIPs. Original extracted sources are in design/wireframes; a digest inventory is in design/wireframe-inventory.json. The raw ZIP copies are retained locally in design/incoming. Embedded homepage reference images are in design/reference-images.

The existing documents' statements that the archives were unavailable describe the earlier drafting session. Phase 1 has now inspected their local copies; the reference manifest records the verified current state. No product/timing requirements were changed.

Fonts and external images in the HTML are not guaranteed offline. The app uses local CSS/SVG and explicit font fallbacks, without executing wireframe CDN scripts. See design/visual-review.md for differences and pending visual checks.

Technical references checked during scaffolding:

- https://nodejs.org/download/release/v24.15.0/docs/api/sqlite.html
- https://react.dev/learn/build-a-react-app-from-scratch
- https://vite.dev/guide/
- https://vite.dev/config/server-options.html#server-proxy

Node's bundled SQLite API is a release candidate in the selected runtime. It is used behind a small database boundary for this local prototype; no production-readiness claim is made.

## Phase 3 booking

Functional AC booking, shared provider requests, accept/decline, reservations and slot conflict handling are complete. See PHASE_3.md for scope and verification. Open AC & Appliance Repair on Home, choose an address/time, and confirm the request. Use a separate browser profile for the professional. Acceptance confirms the appointment; arrival check-in remains separate. Run `npm run test:e2e:phase3` for the browser flow.

## Phase 6 recovery

Waiting, versioned ETA consent, shared alternative selection, confirmed reschedule/cancellation, direct simulated support, customer-approved service start and provider completion are implemented. See PHASE_6.md for the workflow, migration and verification. Run `npm run test:e2e:phase6` for this browser flow; `npm run verify` runs all available checks. Arrival is user-reported, and no real call, chat, payment or service occurs.
