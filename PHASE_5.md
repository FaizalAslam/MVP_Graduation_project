# Phase 5 handoff

Implemented on 13 December 2026 against PRD.md v2 and IMPLEMENTATION.md sections 8 and 15. Phase 2 was completed and verified before Phase 5 began; its evidence remains in PHASE_2.md. Concurrent booking, reliability and recovery changes were preserved and integrated.

## Delivered behaviour

- Replacement search requires three recorded, non-stale unanswered calls for the current assignment and schedule. Ordinary request acceptance does not count as arrival confirmation.
- Eligible candidates must match the service and area, fit the complete booked service duration and travel buffer, have no overlapping reservation, and arrive no later than 15 minutes after the original appointment. Travel time is a configured demo estimate.
- Candidate cards show professional, service, area, duration, original appointment, proposed arrival and offer state. Unassigned candidates receive no customer address or contact details in the offer payload.
- Offers do not reserve capacity for every candidate. Acceptance rechecks eligibility, versions, deadline and capacity inside an SQLite write transaction.
- One winner ends the original assignment as unassigned_unresponsive, releases its reservation, creates the replacement assignment/reservation, closes competing offers and old jobs, and records history plus notification outbox entries together. The booking ID and original schedule remain intact. Any failure rolls the transaction back.
- The original provider sees Reassigned and loses check-in/arrival actions. Their subsequent stale commands cannot alter the booking. An original on-time response that wins first closes the search instead.
- An original delay can leave the search open. If the customer explicitly chooses that original ETA, an unclaimed replacement cannot silently override the choice.
- A replacement arriving after the booked time appears with an apology, thanks for patience and a clear request to choose. Provider acceptance never creates customer consent. The integrated recovery screen provides one waiting action alongside alternate-time, cancellation and direct human-help options.
- Consent is tied to booking, assignment, schedule revision and ETA revision. A new ETA or assignment invalidates the earlier agreement. The appointment time itself is not silently rescheduled.
- All candidates may decline. If nobody is confirmed at S - 15, the existing uncertainty notice and recovery options remain available. Automatic offers close at S + 15 without silently cancelling the customer's booking.
- Replacement assignment, reservation, decisions, audit events and idempotency results survive a database reopen.

## Implementation map

| File | Purpose |
| --- | --- |
| apps/api/src/application/replacements.ts | Eligibility, offers, atomic assignment and versioned ETA consent |
| apps/api/src/routes/replacements.ts | Customer/provider ownership and restricted operator endpoints |
| apps/api/src/db/migrations/005_replacements.sql | Configured replacement arrival/travel estimates |
| packages/contracts/src/replacements.ts | Offer and customer recovery snapshots |
| apps/web/src/demo/ReplacementOffers.tsx | Provider-like cards for replacement demo actors |
| apps/web/src/customer/ReplacementArrivalPanel.tsx | Replacement identity, ETA and consent status |
| tests/integration/replacements.test.ts | Twelve focused state, transaction, race, access and restart tests |
| tests/e2e/phase5.mjs | Separate customer, original-provider and operator browser sessions |

The supplied customer/provider wireframes and their design tokens remain the UI references. The archives contain no dedicated replacement-search screen; these cards extend the supplied system. Font and remote-image substitutions remain documented in design/visual-review.md. Pixel identity with the original UC website is not claimed.

## Try the replacement flow

1. From MVP, enable DEMO_MODE=true and configure DEMO_OPERATOR_KEY in .env, then run npm run dev. Operator mode is disabled by default.
2. Use separate browser profiles for the customer and primary professional. Credentials remain in README.md. Book AC service at a daytime slot and accept it as Rahul. The replacement fixtures have fictional availability from 09:00 to 20:00 IST; the full service must fit. A sample appointment outside those hours may correctly have no offers.
3. Open /demo locally in a separate operator session and enter the configured key. Select the new booking. Operator access is not another customer login role.
4. Advance normally through S - 60, S - 50, S - 45, S - 40 and S - 35. Leave the jump option off to play intermediate calls. For a distant appointment, advance in increments no greater than one day.
5. Three simulated unanswered calls produce replacement cards. Accept as Amit for the original time, or Imran for a 10-minute delay. Only one can win. The customer updates without a reload; Rahul sees Reassigned.
6. For a late replacement, confirm that no waiting agreement exists until the customer chooses Wait until the displayed ETA. Reload to verify persistence. A subsequent ETA update requires a new choice.
7. In a separate fresh scenario, decline every candidate and advance to S - 15. Verify uncertainty, available recovery options and the direct human-support request. No real call or agent connection is made.

All replacement actors are fictional provider records without public credentials. The original one-provider-login constraint is retained. The local operator panel simulates their actions; notifications are an in-app inbox/outbox, not SMS or real dispatch.

## Verification

Run npm run verify from MVP for the integrated type, domain, production build, browser, production-smoke and development-smoke checks. It also detects source changes during verification. The targeted browser command after a build is node tests/e2e/phase5.mjs; the complete browser runner includes it automatically.

The focused tests exercise the exact +15/+16 boundary, competing HTTP accepts, stale original-provider responses in both orderings, changing capacity/service/area/travel eligibility, customer cancellation during search, all-candidate decline, notification enqueue rollback, repeated requests, fresh ETA consent, authorisation and database reopen. Browser checks cover live replacement updates, removed original-provider actions, one customer waiting action, reload persistence, invalidated consent, 390 x 844 layout and runtime errors.

Automated results and local timing measurements are engineering verification, not customer interviews or usability-study evidence. Final run results are recorded below after verification completes.
