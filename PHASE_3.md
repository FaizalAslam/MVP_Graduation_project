# Phase 3 handoff

Completed and verified: 13 December 2026 (India). Scope: IMPLEMENTATION.md section 15, Phase 3; PRD R05, R06, R07, R23, R24 and R26.

## Implemented

- Customer AC tile opens /uc?book=ac-service. Select address, a future IST date/time, review the trusted price/duration, and submit a booking request.
- API catalogue and 14-day rolling demo availability. Primary-provider slots run from 09:00 to 19:00 IST with half-hour starts and full service/travel occupancy. Unsupported service/address/date inputs fail server-side.
- Atomic pending booking, schedule revision/history, offered assignment, provisional reservation, check-in cycle and nine future jobs, audit events and queued notification outbox records.
- Provider new requests support acceptance and a confirmed decline dialog with mandatory structured reason; Other requires text. Decline releases capacity, retains the customer booking and history, and moves the provider record to History.
- Opaque slot IDs, slot/quote/aggregate/assignment versions, persisted actor-scoped idempotency, origin/CSRF checks and ownership enforced on the server. Acceptance never implies an arrival check-in or customer ETA approval.
- Customer/provider live invalidations through authenticated SSE with snapshot refetch on reconnect and an indicated five-second polling fallback.
- Integrated the concurrent Phase 4 clock/check-in components without overwriting them. Phase 4 owns job execution and inbox delivery; Phase 3 queues them transactionally.

## Verification

| Check | Result |
| --- | --- |
| npm run typecheck | Passed |
| npm test | 34 integration tests passed, including 8 booking tests and concurrent Phase 4 coverage |
| npm run build | Passed |
| node scripts/smoke.mjs | Passed |
| node tests/e2e/phase3.mjs | Passed with two independent authenticated browser contexts plus a mobile customer |
| Local connected update target | Booking to provider: 27 ms; provider acceptance to customer: 15 ms in the final Phase 3 run; target <2 seconds |

Browser coverage includes actual signup, Home booking entry, review, new-request appearance, acceptance, reload persistence, competing-slot conflict with address preservation, required decline reason, provider History, dialog Escape/focus return, mobile overflow, stream reconnection and no-slot recovery. There were no browser runtime errors in that run. Desktop/mobile screenshots were inspected for the new booking layout; no pixel-equivalence claim is made. Existing fonts/illustration limitations remain as documented in design/reference-manifest.md.

The tests use isolated databases and synthetic accounts. The rollback test deliberately rejects notification enqueue to verify all booking writes roll back. No real calls, payments or services occur.

## Run

Run npm run dev from MVP. Open http://127.0.0.1:5173 in separate browser profiles for customer and professional. Local accounts: customer@uc.demo.test / CustomerDemo!2026 and rahul@uc.demo.test / ProviderDemo!2026. Book from AC & Appliance Repair, then accept or decline in the professional portal.

Run npm run test:e2e:phase3 after installing the Playwright browser. This Windows sandbox required PLAYWRIGHT_BROWSERS_PATH=C:\Users\faiza\AppData\Local\ms-playwright to use the already-installed browser cache. No browser download was needed.

Customer recovery/arrival/completion are Phase 6; replacement acceptance remains Phase 5. No release/deployment claim is made for those separate phases.
