# Phase 6 handoff

Implemented: 13 December 2026 (India). Scope: IMPLEMENTATION.md Phase 6 and sections 9/10; PRD R19, R21, R22, R23, R24, R26, R28 and R30. Phase 3 was completed and verified first; see PHASE_3.md.

## Working customer and professional flows

- Waiting is an explicit decision bound to the current assignment, schedule revision and ETA revision. A revised ETA or a replacement invalidates the earlier agreement. With no ETA, the customer explicitly keeps the appointment open with arrival time unknown, including when no professional is currently assigned.
- Alternatives come from real shared service/area/duration/capacity records, including eligible demo replacement actors. The closest three appear first; Show more and Refresh are available. Selection does not reserve capacity. Final confirmation revalidates the slot and booking version under a write transaction.
- Rescheduling retains the booking ID and agreed price, appends immutable schedule history, ends the old active assignment, releases old capacity and creates a new request/reservation/cycle. Prior cancellation reasons are retained. New requests require professional acceptance.
- Customer cancellation requires a separate confirmation. It closes active offers/searches/jobs/calls, releases reservations and retains the reason/history and whether disruption preceded cancellation. No real fee, payment or refund is calculated.
- Direct human chat/callback requests are persistent and deduplicated. Queued, callback requested, closed, failed and Demo connection states have distinct copy. Default requests explicitly say no real chat/call started. Failed requests can be retried.
- Only the currently assigned professional can report arrival. The customer sees the professional and reported arrival and separately confirms Start service now. Actual start revalidates full service/travel capacity; arrival does not silently start or complete service.
- Only a customer-approved in-service appointment can be completed. Completion releases capacity and updates the derived completed-service count exactly once. Actual service timestamps are separate from promised schedule history.
- Demo replacement progress uses the same domain commands, behind DEMO_MODE, a loopback connection, operator key, origin checks and current versions. The audit records both the operator and simulated provider. Demo actors do not gain public login credentials.

## Source and database

New application commands are in apps/api/src/application/recovery.ts and routes/recovery.ts. The additive 006_customer_recovery.sql migration stores actual service times and the support-availability fixture. Existing applied migrations were preserved.

Customer components: RecoveryPanel, ArrivalDecision and HumanSupportPanel. Professional progress: ServiceProgress. Existing booking detail, profile, SSE, inbox, shared clock and replacement controls are integrated. The layout uses the supplied spacing, violet actions, outlined cards and mobile navigation; no exact pixel equivalence or verified physical arrival is claimed.

## Verification

| Check | Result |
| --- | --- |
| npm run typecheck | Passed |
| npm test | 63 integration tests passed in the recorded run, including 12 Phase 6 tests |
| npm run build | Passed |
| node tests/e2e/phase6.mjs | Passed with independent customer/professional contexts and mobile customer layout |
| Final npm run verify | Passed: all 63 integration tests, browser suites for Phases 2 through 7, typecheck, build and both smoke checks |

Phase 6 integration coverage includes unknown/changed ETA consent; booking identity, price and schedule history after reschedule; stale-slot and transaction rollback; customer cancellation and stale arrival rejection; explicit start before exactly-once completion; full actual-service capacity conflicts; direct support failure/retry and ownership; no-slot recovery; restricted replacement progress with operator/actor audit; and database reopen persistence for schedule history, support and explicit start consent.

The browser run demonstrated unknown-ETA waiting, invalidation by two delay revisions, actual alternative selection/new provider acceptance, arrival followed by customer approval and provider completion, reload/profile count, direct support chat/callback, support failure/retry, mobile overflow and confirmed cancellation. No browser runtime errors occurred in that run. Desktop/mobile screenshots were inspected for the new recovery and support screens.

## Run and demonstrate

1. Run npm run dev from MVP and open separate customer/professional browser profiles at http://127.0.0.1:5173.
2. Log in using the README demo accounts. Open the same accepted appointment in both portals.
3. Report a delay, choose whether to wait, change the ETA and verify the earlier waiting agreement is no longer current.
4. Choose another time, review and confirm it. Verify schedule history and provider acceptance of the new request.
5. Mark arrived as the professional. Confirm Start service now as the customer. Mark complete as the professional; inspect completed history/Profile.
6. On another booking, open Help to request human chat/callback; verify the simulation labels. Confirm cancellation separately and verify released capacity.
7. With local operator mode enabled, /demo also supports acceptance, reported arrival and completion as a selected replacement actor. Customer consent remains mandatory.

Run npm run test:e2e:phase6 for focused browser verification, or npm run verify for all available checks. This Windows sandbox uses the existing browser cache at C:\Users\faiza\AppData\Local\ms-playwright; set PLAYWRIGHT_BROWSERS_PATH to that directory if the app sandbox redirects the default.

Support failure is a persisted local fixture in recovery_settings.support_available. Tests toggle it in isolated databases. No real staffing, external messaging, phone call, GPS, payment or production service integration is implied.

The full final run also passed the end-to-end booking/check-in/calls/replacement/ETA-consent/arrival/customer-start/completion journey, stream loss with indicated polling and reconnection, lost-response recovery and independent session expiry. Recorded final Phase 3 connected latency in that run: booking to provider 29 ms; acceptance to customer 19 ms.
