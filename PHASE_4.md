# Phase 4 — Check-in, shared clock, inbox and simulated calls

Implemented against PRD v2 and IMPLEMENTATION.md Phase 4 on 13 December 2026.

## Working behaviour

- Persistent appointment-relative jobs: S−60 prompt, S−50 required, S−45 reminder, S−40 escalation, calls at S−40/38/36, S−15 uncertainty, S+15 rescue cutoff.
- Three distinct simulated calls, each normally resolving after one simulated minute. Only three recorded unanswered outcomes open the search record; no replacement is promised or assigned in Phase 4.
- Answered/busy/failed calls pause for explicit human follow-up. The operator can record a professional response with operator and simulated actor audit.
- On-time, revised ETA and reasoned cancellation commands validate ownership, current assignment, versions and idempotency. ETA responses do not move the original appointment or create customer consent.
- A required unresolved arrival response blocks accepting unrelated work, including while the appointment needs recovery. The affected request remains accessible.
- Both roles have persisted in-app inboxes. Read acknowledgements do not count as arrival responses. The outbox retries independently of booking transitions.
- One backend clock governs booking availability and scheduling. Local operator controls require DEMO_MODE, a loopback connection, the independent operator key, and an expected clock version.
- Normal clock advances execute intermediate minutes. Explicit jumps reconcile current actions without inventing past calls. Restart does the same; scheduled and actual execution times stay separate.
- Existing Phase 3 booking commands persist the same cycle/jobs consumed by this scheduler. Startup reconciles older sample appointments.

## Verification completed

- `node --test tests/integration/reliability.test.ts`: 13 passed.
- `npm run typecheck`: passed at integration checkpoint.
- `npm run build`: passed.
- `node tests/e2e/phase4.mjs`: passed using the installed Playwright Chromium cache. Three isolated browser contexts exercised the customer, professional and operator.
- Measured required check-in synchronisation: **832 ms** in this local connected run (target ≤2 seconds). This is one local measurement, not a production service guarantee.
- Browser checks included reading a reminder without responding, unfinished delay-form preservation, exact checkpoints, three-call search, uncertainty notice, ETA without consent, keyboard dialog focus return, 390px overflow and no JavaScript page errors.

Screenshots and measurements are reproducible under `.local/visual-phase4/`. Fonts use the documented local fallbacks. Phase 7 records the combined visual/failure review and final verification.

## Run the demonstration

From MVP, set `DEMO_MODE=true` in `.env` and run `npm run dev`. Open `/demo` in a separate tab; the documented local-only default key is `LocalOperator!2026` (override with `DEMO_OPERATOR_KEY`). Choose a current appointment, freeze time, then use the checkpoint buttons. Use separate browser profiles for the customer and professional. Default credentials are in README.

Controlled time persists across restart while demo mode is enabled. Restarting with DEMO_MODE=false restores wall time and removes operator API access. For a clean scenario use a new DATABASE_PATH; no existing user data is deleted automatically.

The scheduler works with tabs closed while the server runs. It cannot execute while the server is stopped. Inbox entries are in-app delivery only. All human calls are simulated; no actual phone connection occurs.

Replacement candidate offers/reassignment are Phase 5. Customer wait/reschedule/cancel/support/start/completion are Phase 6. Phase 4 does not claim those later flows are functional.
