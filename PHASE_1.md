# Phase 1 handoff

Completed: 13 December 2026. Scope: IMPLEMENTATION.md section 15, Phase 1. PRD v2 remains the product contract; no business requirements were changed.

## Exit criteria

| Criterion | Result | Evidence |
| --- | --- | --- |
| Inspect available uploaded wireframes | Complete | Both exact filenames found locally; 14 HTML sources and both design-system documents inspected |
| Map screens to routes/components | Complete | design/reference-manifest.md and wireframe-inventory.json |
| Scaffold web/API/shared contracts | Complete | apps/web, apps/api, packages/contracts and one root dependency lock |
| Database migrations | Complete | Tracked/checksummed SQL, foreign keys, active assignment and capacity constraints |
| One shared backend/database boots | Complete | API startup, production built-page/API smoke, development Vite-to-API proxy smoke |
| Honest scope and design status | Complete | No login/booking claims; visual limitations and required PRD adaptations recorded |

## Implemented

- React/TypeScript/Vite entry shell adapted from uploaded provider screen 1, with local design-system tokens and two role links.
- Honest placeholders for planned authentication/customer/provider routes. These are route boundaries, not access controls or functioning login screens.
- Node TypeScript API with bundled SQLite, loopback defaults, controlled static build serving, JSON error boundaries and graceful shutdown.
- Shared health/foundation DTOs, domain-state types and the exact PRD timing policy. The scheduler is not yet implemented.
- Schema for identities/sessions, service/area/availability, bookings/schedule history, assignments/reservations, check-in/jobs/calls, replacement offers/searches, customer decisions, support, events/notifications/outbox, idempotency and clock.
- Idempotent foundation catalogue seed. No customer/provider credentials or real user data created yet.
- Root install/run/typecheck/build/database commands and a pinned lockfile.

## Verification performed

| Check | Actual result |
| --- | --- |
| npm install with offline cached packages | Passed; root dependencies installed, no workspace symlink requirement |
| npm ls --depth=0 | Passed; React/React DOM 19.2.5, Vite 8.0.8, TypeScript 5.9.3 and pinned types |
| npm run typecheck | Passed for contracts, API and web |
| npm test | 5 integration tests passed, 0 failed |
| npm run build | Passed; contracts/API compiled and frontend bundled |
| npm run smoke | Passed: built page, JS/CSS, nested SPA route, API, SQLite catalogue and missing API/asset boundaries |
| npm run smoke:dev | Passed: Vite page/module serving, API proxy, shared database readiness and role-selection React markup |
| npm run dev | Both API and Vite reported ready on configured loopback ports |
| Separate-process/browser preview | Could not reach the long-running loopback server from this session; connection timed out. No browser visual sign-off claimed. |

The integration tests verify repeatable migrations/seed and preservation of edited data; single active assignment; capacity insert/update conflicts with rollback; mandatory cancellation reason and cross-booking FK protection; shared database reads, reopen persistence and restricted Phase 1 API exposure.

## Environment adaptations

1. Remote wireframe transfer failed with DNS resolution errors. Exact local uploaded ZIP copies in Downloads were accessible; these were safely extracted and inspected instead. Digests and byte counts are in the manifest.
2. npm registry access was unavailable. Installed from locally cached registry packages; a compatible cached nanoid 3.3.18 override is pinned and included in the lockfile.
3. Windows denied npm workspace symlink creation. Use a single root install and explicit shared-contract build, while retaining web/API/contracts source boundaries. No administrator privileges or security settings were requested or changed.
4. The API uses Node's bundled SQLite boundary rather than a native npm adapter. Runtime/import was verified locally and official Node 24.15.0 docs checked. This is a local prototype choice, not production validation.

## PRD alignment and next phase

- R01: role selection layout and links scaffolded; session-aware routing still Phase 2.
- R04/R27: uploaded design tokens and accessible entry controls implemented; UC shells and full accessibility acceptance remain later work.
- R08-R15: exact timings exist in a shared policy; job execution, three unanswered outcomes and recovery are Phase 4/5.
- R23/R24: database foundations and constraints tested; complete audit/transactional commands remain Phase 3 onward.
- R26: no private data routes are exposed before auth exists; actual role-based authorisation is Phase 2.
- R02/R03/R05-R07/R16-R22/R25/R28-R30 are not claimed complete by this foundation milestone.

Start Phase 2 with customer signup/login, one primary-provider login, server sessions and ownership checks, seeded fictional identities, role routing, and the actual UC Home/My bookings/Profile and provider screen layouts. Use the uploaded source map, preserve the PRD timing changes and keep all operator controls separate. Customer booking is Phase 3.

No deployment, real calls, notifications to real people, payments or production service integrations were performed.
