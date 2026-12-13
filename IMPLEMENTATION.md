# UC Appointment Reliability - Implementation Specification

Version: 2.0  
Updated: 13 December 2026 (India)  
Project: NL_Graduation project 1  
Product contract: PRD.md version 2.0  
Status: implementation plan, not implemented source or a test-pass report

## 1. Architecture and build contract

Implement a responsive customer application and a professional application sharing one authoritative backend and database. The customer must be able to book and the provider must be able to accept, delay or cancel that actual booking. Separate browser sessions must observe the same persisted records.

Proposed stack: React + TypeScript + Vite frontend; Node.js + TypeScript HTTP backend; SQLite database for a single-server local demonstration. Use a transactional SQLite adapter compatible with the chosen Node runtime. Select compatible supported dependency versions during scaffolding, verify their official documentation then, and commit the lockfile. No dependency/runtime versions are claimed as already installed.

Use server-sent booking/inbox updates with authoritative refetch, plus a short polling fallback. A five-second fallback polling interval is acceptable as a visible degraded state; normal connected updates target two seconds. Server scheduling and shared state must not depend on browser timers or localStorage.

This replaces the version 1.0 localStorage repository and provider-only demo panel. Only external calls, external notification delivery, support connections and replacement actor selection remain simulated. Domain transitions, authentication, booking, reservations and reassignment are functional.

### 1.1 Responsibility split

| Layer | Owns |
| --- | --- |
| Customer frontend | Authentication, Home, booking form, bookings/recovery, Profile, inbox and customer decisions |
| Professional frontend | Login, new requests, appointment updates, check-in, inbox, arrival/completion and customer response |
| API/application services | Authorisation, validation, commands, transactions, DTOs and idempotency |
| Database | Users/sessions, bookings, assignment history, reservations, check-ins, jobs, calls, offers, notifications and events |
| Scheduler | Fixed appointment-relative checkpoints, due-job execution and restart reconciliation |
| Demo module | Shared clock, deterministic simulated call outcomes, replacement actors, failures and fixture reset |

## 2. Proposed repository structure

Use the existing MVP directory as the project location. Avoid generating unrelated products.

~~~text
MVP/
  PRD.md
  IMPLEMENTATION.md
  README.md
  package.json
  package-lock.json
  apps/
    web/src/
      app/Router.tsx
      app/SessionProvider.tsx
      api/client.ts
      api/liveUpdates.ts
      pages/RoleSelection.tsx
      pages/CustomerAuth.tsx
      pages/ProviderLogin.tsx
      customer/HomePage.tsx
      customer/BookingsPage.tsx
      customer/ProfilePage.tsx
      customer/BookingPanel.tsx
      customer/BookingDetail.tsx
      customer/RecoveryPanel.tsx
      customer/ArrivalDecision.tsx
      provider/AppointmentsPage.tsx
      provider/AppointmentDetail.tsx
      provider/CheckInCard.tsx
      provider/DelayDialog.tsx
      provider/CancellationDialog.tsx
      components/UcHeader.tsx
      components/NotificationInbox.tsx
      components/HumanSupportPanel.tsx
      components/SlotPicker.tsx
      components/ConfirmationDialog.tsx
      demo/DemoPanel.tsx
      styles/tokens.css
      styles/global.css
      assets/
    api/src/
      server.ts
      auth/
      routes/
      application/
      domain/
      repositories/
      scheduler/
      notifications/
      demo/
      db/migrations/
      db/seed.ts
  packages/contracts/
  tests/unit/
  tests/integration/
  tests/e2e/
  design/reference-manifest.md
  design/visual-review.md
  data/
~~~

Generated database/session files stay out of source control. No real credentials/customer data are seeded. Files above other than the two specifications are planned deliverables, not files claimed to exist.

## 3. Routes, roles and authentication

| Route | Access | Purpose |
| --- | --- | --- |
| / | Public or role-aware | Role choice when signed out; redirect to role home when signed in |
| /customer/login | Public | Customer login |
| /customer/signup | Public | Customer registration |
| /professional/login | Public | One predefined professional account |
| /uc | Customer | UC Home and supported service entry |
| /bookings | Customer | Own booking list |
| /bookings/:id | Owning customer | Detail, recovery and arrival choice |
| /profile | Customer | Profile and logout |
| /professional/appointments | Professional | New/upcoming/history |
| /professional/appointments/:id | Assigned/offered professional | Request/detail/actions with current-state permissions |
| /demo | Local demo operator only | Clock, call outcomes, replacement actors, scenarios; absent outside enabled demo mode |

Booking panels may use query state/nested routes without adding customer navigation destinations. Browser back restores the parent page and unsaved-form handling.

Customer signup requires name, email and password; address is collected when booking. Phone may be collected for a callback preference, with validation and fictional fixtures. No email/phone verification is implied for the local demo. Production verification and password recovery are separate work.

Seed one primary-provider credential set and a repeat-customer account. Read demo passwords from seed environment variables with documented local-only defaults in the eventual README; hash server-side, never store plaintext passwords or put privileged keys in frontend code. Do not invent actual UC credentials.

Use server sessions with opaque cookie IDs, expiry, login rate limits and logout invalidation. Configure production cookie/security settings if deployment is later authorised. Restrict state-changing requests to the expected application origin and protect authenticated mutations against cross-site requests. The server derives actor and role from the session, never from a submitted customerId/providerId.

Separate browser profiles or a normal/incognito pair provide independent customer/provider sessions. Logging out one session must not erase shared bookings or log out the other session.

Replacement providers have fixture actor IDs, not public login credentials. In local demo mode, an authenticated demo operator can invoke the same application command as an explicitly selected replacement actor. Record both operator and simulated actor in the audit trail. The endpoint must be unavailable when demo mode is off and must not be exposed as ordinary provider impersonation.

## 4. Domain data model

Keep booking identity, appointment schedule, provider assignment and customer consent separate. Replacement normally keeps the same customer booking ID. Rescheduling increments scheduleRevision and preserves immutable prior schedule/assignment events; it does not erase a cancellation reason or assignment history.

Suggested tables/entities:

| Entity | Essential fields |
| --- | --- |
| User | id, role, displayName, normalisedEmail, passwordHash, createdAt |
| Session | idHash, userId, expiresAt, revokedAt |
| CustomerProfile | userId, contactPreference, masked display phone; completed count derived from completed bookings |
| Provider | id, userId nullable, name, skills, serviceAreaIds, demoOnly |
| Service | id, name, durationMinutes, priceMinor, currency |
| Booking | id, customerId, serviceId, addressSnapshot, serviceAreaId, scheduledStartAt, scheduledEndAt, scheduleRevision, activeAssignmentId nullable, lifecycle, version, createdAt |
| BookingScheduleHistory | bookingId, scheduleRevision, startAt, endAt, reason, confirmedBy, createdAt |
| Assignment | id, bookingId, providerId, scheduleRevision, version, state, offeredAt, acceptedAt, endedAt, endReasonCode, customerVisibleReason, etaAt, etaRevision, checkInResponseAt |
| Reservation | id, bookingId, assignmentId, providerId, startsAt, endsAt, status |
| CheckInCycle | id, bookingId, assignmentId, scheduleRevision, firstPromptAt, requiredAt, reminderAt, escalationAt, respondedAt nullable, status |
| ScheduledJob | id, cycleId, stage, dueAt, state, attemptCount, lastError, executedAt |
| CallAttempt | id, cycleId, sequence 1..3, scheduledAt, startedAt, endedAt, outcome, simulated |
| ReplacementSearch | id, bookingId, scheduleRevision, sourceAssignmentId, version, state, openedAt, windowEndAt |
| ReplacementOffer | id, searchId, providerId, proposedArrivalAt, proposedEndAt, version, state, expiresAt |
| CustomerDecision | id, bookingId, assignmentId, scheduleRevision, etaRevision nullable, type, createdAt |
| SupportRequest | id, bookingId, customerId, channel, state, simulated, createdAt |
| Notification | id, recipientUserId nullable, recipientProviderId nullable, bookingId, eventId, type, payload, deliveryState, readAt |
| DomainEvent | id, bookingId, aggregateVersion, actor, actorId, simulatedActorId nullable, type, occurredAt, payload |
| IdempotencyRecord | actorScope, command, key, requestHash, result, createdAt |
| DemoClock | singleton, mode, nowAt, version |

Suggested state unions:

~~~ts
type BookingLifecycle =
  | 'pending_provider'
  | 'confirmed'
  | 'needs_recovery'
  | 'in_service'
  | 'completed'
  | 'cancelled_by_customer';

type AssignmentState =
  | 'offered'
  | 'accepted'
  | 'declined'
  | 'cancelled_by_provider'
  | 'unassigned_unresponsive'
  | 'superseded'
  | 'completed';

type CheckInStatus =
  | 'not_requested'
  | 'pending'
  | 'on_time'
  | 'delayed'
  | 'closed';

type RecoveryDecision =
  | 'wait_for_eta'
  | 'keep_open_eta_unknown'
  | 'reschedule'
  | 'cancel'
  | 'start_service_now';

type CallOutcome =
  | 'scheduled'
  | 'ringing'
  | 'unanswered'
  | 'answered'
  | 'busy'
  | 'failed'
  | 'cancelled';

type OfferState =
  | 'open'
  | 'accepted'
  | 'declined'
  | 'expired'
  | 'withdrawn';
~~~

Required invariants:

1. A booking has at most one current active assignment, including a provisional offered assignment.
2. Provider capacity cannot overlap other active reservations, including travel/service occupancy where fixtures define it.
3. Customer ETA acceptance references the current assignment, scheduleRevision and etaRevision.
4. Cancellation/decline history is immutable; assigning a replacement never deletes it.
5. All timestamps are stored as UTC instants; display with explicit Asia/Kolkata date/time.
6. Price uses integer minor units and INR. No real payment or refund record is invented.
7. Jobs identify check-in cycle and stage; general booking version changes alone do not restart timing.
8. One call sequence number exists once per cycle; one notification exists per event/type/recipient.
9. One valid replacement offer may win per search; terminal searches cannot assign anyone.
10. Arrival and service start are separate; a provider cannot authorise customer consent.

Database constraints enforce uniqueness where possible. Use transaction-protected overlap queries for reservations, not frontend filtering alone. Normalise provider qualifications and area membership as needed; table representation may change without changing these invariants.

## 5. Booking creation, requests and capacity

Booking command inputs: serviceId, address fields, serviceAreaId, selected slot token/version and idempotency key. Server derives customer identity, service duration and displayed quote from trusted records; revalidate stale quote changes with the customer before creating a booking.

Process in one transaction:

1. Validate future start, supported service/area/address and provider capacity.
2. Revalidate slot version and capacity.
3. Create pending_provider booking, schedule revision 1, primary offered assignment and provisional capacity reservation.
4. Create check-in cycle/jobs for the current appointment start.
5. Append booking_created and provider_request_created events and notifications.
6. Commit, then publish updates.

Accepting the request changes assignment to accepted and booking to confirmed. Ordinary acceptance is not an arrival confirmation; offer a separate explicit check-in action. For an urgent pending request, the UI may allow an explicit combined "Accept and confirm arrival" command in one transaction.

Declining requires reason, ends the offered assignment, releases reservation, marks needs_recovery, and informs the customer. Provider cancellation is a different command allowed on an accepted assignment. No unnecessary penalty/payment model is added.

The required check-in restriction applies to accepting unrelated additional work; it cannot block accepting/responding to the very request that needs resolution.

## 6. Shared clock and exact scheduler

Use one backend Clock abstraction. Default mode follows wall time; demo mode stores a shared controllable instant. All sessions receive clock updates. Date/time formatting, slot filtering, ETA validation, offer eligibility and jobs must use the same server clock.

Let S = current booking.scheduledStartAt. Create these stages:

| Stage key | Due time | Guard/action |
| --- | --- | --- |
| initial_prompt | S - 60 min | If current assignment has no explicit arrival response, notify and set pending |
| required_check_in | S - 50 min | If unanswered, mark required |
| reminder | S - 45 min | If unanswered, notify once |
| escalate_calls | S - 40 min | If unanswered, create escalation and attempt sequence |
| call_1 | S - 40 min | First simulated human call |
| call_2 | S - 38 min | Second only if unresolved and previous call finished |
| call_3 | S - 36 min | Third only if unresolved and previous call finished |
| uncertainty_notice | S - 15 min | Unconfirmed original arrival and no confirmed replacement: notify customer |
| rescue_window_end | S + 15 min | Close unaccepted automatic rescue offers; retain recovery choices |

Each default simulated call resolves within one simulated minute. The third unanswered outcome at around S - 35 triggers replacement search. Do not substitute a fixed S - 35 timeout for three actual recorded unanswered outcomes.

On-time/delayed/cannot-attend responses close unanswered stages appropriately. Explicit delay/cancellation always emits an immediate customer update; it never waits for uncertainty_notice. Reading or dismissing a notification does not count as responding.

The original scheduled start anchors the no-response cycle. A provider's later ETA does not move S or restart reminders. Customer-confirmed rescheduling creates a new scheduleRevision and new jobs, while closing obsolete calls/offers/jobs. An explicit replacement acceptance includes its ETA and satisfies its new assignment's initial response, avoiding retroactive reminders to the replacement.

### 6.1 Restart and overdue handling

Persist job state. A worker acquires each due job, rechecks assignment/schedule and unresolved guards, commits the transition/event/outbox once, then marks it processed. Job and event uniqueness prevent duplicate effects after restart.

When multiple stages are overdue, calculate current state in order and coalesce obsolete prompts into one current action. Never dispatch a burst of outdated reminders. Preserve actual execution time and scheduled due time separately.

Calls cannot be fabricated retrospectively. After server downtime, initiate overdue unstarted attempts in order using actual demo time and finish their outcomes before opening search. Record that escalation was late. Deliver the S - 15 uncertainty notice immediately if due and still applicable, independently of unfinished calls.

A new booking inside 60 minutes follows the same catch-up rule. Inside the call window, begin necessary escalation immediately without claiming earlier calls. The UI must display unresolved timing honestly.

Server schedules can run while browser tabs are closed; they cannot run while the server itself is stopped. State that operational limitation in the README.

## 7. Human call simulator and support

Use CallService with a demo adapter and future external adapter boundary. The demo adapter records simulated=true on every attempt and displays "Simulated human call". Provide deterministic no-answer outcomes for the demonstration and override controls for answered/busy/failed.

- Opening search requires three unique attempts with outcome unanswered.
- Busy/failed do not count as unanswered; surface the issue and allow a real retry or operator action.
- If a provider answers, operator records the explicit on-time/ETA/cancellation response on their behalf with reason/actor audit. Merely answered without an arrival response remains unresolved; later automated calls pause for human follow-up, and the uncertainty deadline remains active.
- A valid provider response cancels future unstarted attempts. A currently running attempt can finish as stale without changing the booking.
- No real outbound calls occur in MVP. Never display a real connection claim.

Customer support is a separate direct request path. Create an idempotent human_chat or human_callback request with booking context. Show queued, callback_requested, failed and closed distinctly. A simulated connected state must say "Demo connection"; the default message explicitly says no real call/chat started. No AI intermediary or forced FAQ.

## 8. Replacement search and acceptance

### 8.1 Eligibility

At search creation and again at acceptance, require:

- Matching supported service qualification and area.
- Provider differs from the source unresponsive/cancelled provider.
- Provider is not already assigned to an overlapping service.
- Capacity covers arrival/start through the full service duration, plus configured fixture travel buffers.
- Proposed arrival is feasible relative to server now and not later than S + 15 minutes.
- Before S, early arrival is represented to the customer as service beginning at S unless they explicitly choose otherwise.
- Booking/search/schedule remain current and customer has not cancelled, rescheduled or started service.
- Candidate offer has not expired/been withdrawn.

Travel feasibility is fixture-based in the MVP, not live prediction. Seed per-provider available blocks and earliest feasible arrival. A candidate with arrival S + 16 must be rejected even if otherwise free.

Show offers to replacement actors through the demo panel using a provider-like offer card with service, area, time, duration and proposed ETA. Do not reveal private customer contact details to every unassigned candidate.

Open search does not reserve the appointment across all candidates. Acceptance revalidates and atomically claims capacity.

### 8.2 Acceptance transaction

Conceptual command: acceptReplacementOffer(offerId, offerVersion, searchVersion, expectedBookingVersion, idempotencyKey). Actor identity is authenticated or the controlled demo actor.

~~~text
begin transaction with write lock
  replay matching idempotent result if already committed
  verify offer actor and expected versions
  reload current booking, search, source assignment and customer decisions
  require open search, valid schedule, unexpired offer and active recovery
  recompute arrival cutoff and reservation overlap
  reserve winning provider capacity
  end original active assignment:
    unassigned_unresponsive for silence, otherwise retain cancellation/decline
  create accepted replacement assignment with explicit ETA
  point booking.activeAssignmentId to replacement
  close all losing offers and search
  release original reservation
  clear prior ETA acceptance; preserve original appointment history
  append assignment/notification events and store idempotent result
commit
publish updates
~~~

The exact original reservation release and winning reservation write order inside the transaction may vary, but rollback must restore everything on failure. A unique active-assignment constraint and version checks prevent dual winners.

For ETA <= S, the appointment remains at the selected time and customer is informed. For S < ETA <= S + 15, set visible "Awaiting your decision on the revised arrival time". Replacement assignment can be secured without falsely marking customer consent. The provider cannot start service until the customer approves.

If the customer declines the delay, reschedule/cancel explicitly releases the new reservation and closes that assignment. Do not dispatch or complete a service against a rejected time.

### 8.3 Race and return behaviour

- Original on-time response before acceptance: commit response and close unclaimed search; later candidate acceptance fails with SEARCH_CLOSED.
- Replacement acceptance before original response: old provider receives ASSIGNMENT_CHANGED and cannot act on the booking.
- Original delay during search: notify customer, retain search if still useful; no duplicate assignment.
- Customer reschedule/cancel versus candidate acceptance: one versioned transaction wins; the other refreshes. No changed appointment is silently restored.
- Search can continue after S - 15 only while booking is open and candidate ETA <= S + 15. Any late candidate needs an accurate customer update and explicit delay choice.
- At S + 15 close automatic offers. Customer may still choose a later ordinary appointment.
- Original arrives after removal: display assignment-changed status, do not permit unilateral start. Customer may request human reconciliation. An operator can reassign only with explicit customer confirmation and withdrawal of any conflicting active assignment.

## 9. Customer recovery, rescheduling and arrival

### 9.1 Alternative slots

Compute available appointments from service/area/duration and reservation data. Show up to three initially, with date/time and provider implication, plus more if available. Rank near the original time, then chronologically; do not claim inferred customer preferences or AI recommendations.

Offer selection is provisional until confirmation. Transactionally revalidate slot/version, release old capacity, close old assignment/offers, create the new assignment, increment scheduleRevision, store history and notify both sides. The booking ID may remain unchanged; historical schedule revisions remain visible.

For waiting, require current assignment/schedule/etaRevision. Keep delayed status and store the accepted revision. Changing ETA invalidates the old agreement. With no ETA, use "Keep appointment open; arrival time is not confirmed", not "Wait until [invented time]".

### 9.2 Customer cancellation

Show confirmation, then atomically close open offers/jobs, end active assignment, release capacity and mark cancelled_by_customer. Record whether cancellation followed a disruption. No real cancellation fee or refund is calculated in this prototype.

### 9.3 Arrival and completion

Authorised provider command marks arrivalReportedAt for the active assignment. Customer sees the professional name, booking and current timing, then chooses:

- Start service now: explicit customer decision; set in_service.
- Choose another time: execute normal slot-confirmed reschedule.
- Human help: direct support request, without automatically starting.

A completed/cancelled/rescheduled/stale assignment cannot restart service. Mark complete only from in_service, with one completed event and one increment to derived completed-service count. The prototype demonstrates user-reported arrival, not verified location.

## 10. API contract

Suggested API prefix /api. All authenticated mutation requests carry an idempotency key, and affected commands carry expected aggregate/assignment/slot versions. Return typed errors and current versions; never silently apply a stale request.

| Method/path | Purpose / essential body |
| --- | --- |
| POST /auth/customer/signup | name, email, password |
| POST /auth/login | email, password, requested role |
| GET /auth/session | Server-resolved user/role |
| POST /auth/logout | Revoke current session |
| GET /services | Supported service/price/duration |
| GET /availability | serviceId, areaId, date; slots and versions |
| POST /bookings | serviceId, address, slotId/version, quoteVersion |
| GET /bookings | Current customer's bookings |
| GET /bookings/:id | Authorised detail, recovery options, history, versions |
| GET /professional/appointments | Current provider's requests/upcoming/history |
| POST /assignments/:id/accept | expected versions |
| POST /assignments/:id/decline | reasonCode, safe explanation |
| POST /assignments/:id/check-in | on_time or delayed; etaAt when delayed |
| POST /assignments/:id/cancel | reasonCode, safe explanation |
| GET /bookings/:id/alternatives | Matching available slots |
| POST /bookings/:id/wait | assignmentId, scheduleRevision, etaRevision or explicit unknown ETA |
| POST /bookings/:id/reschedule | slotId/version, expected booking version |
| POST /bookings/:id/cancel | expected booking version |
| POST /assignments/:id/arrived | expected assignment/booking versions |
| POST /bookings/:id/start | assignmentId, explicit customer confirmation |
| POST /assignments/:id/complete | expected versions |
| POST /bookings/:id/human-support | channel, contact preference if needed |
| GET /notifications | Current actor's inbox |
| POST /notifications/:id/read | Mark own notification read |
| GET /events | Authenticated live-update stream with reconnect cursor |
| GET /demo/state | Demo operator state only |
| POST /demo/clock/advance | Non-negative delta; explicit jump option for scenario setup |
| POST /demo/calls/:id/outcome | Simulated answered/unanswered/busy/failed |
| POST /demo/offers/:id/accept | Selected replacement actor; calls normal acceptance service |
| POST /demo/reset | Reset isolated demo fixture set, clock, jobs and reservations |

Candidate-facing offer listing and acceptance should have a provider-authorised service interface even when the demo panel is the only UI caller. No frontend-only shortcut directly edits database fields.

Errors: UNAUTHENTICATED, FORBIDDEN, INVALID_INPUT, DUPLICATE_IDENTITY, SLOT_UNAVAILABLE, QUOTE_CHANGED, VERSION_CONFLICT, ASSIGNMENT_CHANGED, BOOKING_TERMINAL, INVALID_ETA, REASON_REQUIRED, CHECK_IN_REQUIRED, SEARCH_CLOSED, OFFER_EXPIRED, ARRIVAL_WINDOW_EXCEEDED, CUSTOMER_APPROVAL_REQUIRED, SUPPORT_UNAVAILABLE.

Scope idempotency by actor + command + key and hash the canonical request. Reusing a key with different input is an error; retrying the same committed command returns its prior result. Write idempotency result and domain changes in the same transaction.

## 11. Live updates, notifications and reliability

Publish only after database commit. Stream lightweight events identifying changed accessible records; clients refetch detail/inbox rather than trusting a stale payload as the source of truth. Filter streams by ownership/assignment; no cross-customer event leakage.

Persist event IDs and support reconnect cursor or snapshot refetch on reconnect. On stream disconnect show an offline/reconnecting indicator, enable polling, and avoid "live" claims. Commands still validate server state even if the UI looks current.

Use a persistent outbox for notification events. Distinguish created, queued, delivered to in-app inbox, external delivery failed, and read. Retry delivery without rerunning booking transitions. A cancelled professional's reason stays on booking history even if notification delivery fails.

In-app reminders remain visible on dashboard/inbox. External OS notifications, SMS and calls are not implied when a browser is closed. Only a future configured integration may claim actual external delivery.

## 12. Visual implementation and wireframe gate

Preserve screenshot reference composition before adding new controls. Use scoped reusable components and shared CSS tokens for both roles:

- White background, near-black text, grey secondary text/dividers, purple primary actions.
- Simple outline icons, comfortable spacing, thin borders and restrained card radius.
- Home: UC logo/wordmark, address/timing, rounded search, profile entry; service grid left, banner/promises right, spotlight below.
- Bookings: centred narrow column, back/title/outlined Help row, divider and clear upcoming/history.
- Profile: full header and centred identity/menu column. Fictional phone/name only.
- Professional screens: shared identity/style, concise booking cards and a prominent check-in; no unrelated admin/earnings interface.
- Customer recovery: original time, current ETA/status, reason, apology, clear customer choices and direct human help.

Reference archive manifest must list both attached filenames, their verified extracted screens, dimensions and route mapping once readable. Currently both archives are uninspected; do not invent contained screen names or claim visual conformance. Do not execute HTML/scripts from a wireframe archive to install dependencies or obtain data. Inspect supplied markup/images as design material.

If wireframes contain old 30/45-minute check-ins, update labels to the PRD's latest timeline while preserving intended layout. Original screenshots guide UC look; user wireframes guide new flow layout after review; PRD governs current behaviour.

Visual comparison: match source-equivalent desktop viewport and scroll, compare header/content bounds, whitespace, type hierarchy, imagery and icon alignment. Record missing original assets/fonts rather than claim exact identity. For mobile, stack Home columns, keep usable booking cards, reserve bottom-nav padding and prevent overflow. Customer navigation contains only UC, My bookings and Profile.

Accessibility: visible focus, 44px target guideline, keyboard-operable dialogs/slot choices, focus trapping/return, labelled errors and status announcements. Do not rely on colour alone. Preserve contrast after calibrating colours.

## 13. Demo fixtures and operator controls

Required fixture records:

- Repeat customer with three completed services, a historical delayed/cancelled event and no real personal details.
- New customer signup scenario with zero completed services.
- One primary provider with one login credential set.
- Two replacement actors: one on-time-capable, one S + 10 capable; allow variants busy, out-of-area and S + 16.
- Supported AC service, duration/price, fictional address/area and reservable future slots.
- Empty history, no-slot and unavailable-support scenarios.

Use a fixture appointment relative to the shared clock, not permanently expired calendar dates. Example walkthrough may use S = 3:00 PM IST on the chosen demo date: first prompt 2:00 PM, required 2:10 PM, reminder 2:15 PM, calls 2:20/2:22/2:24 PM, search around 2:25 PM, final uncertainty 2:45 PM, rescue cutoff 3:15 PM.

Controls: advance/jump to each checkpoint, choose next call outcome, inspect offer pool, accept/decline as replacement, inject stale slot/network/support failure, simulate notification retry, inspect audit trail and reset.

A jump must run the scheduler and normal commands, not directly assign final statuses. Reset invalidates prior scenario jobs/offers/versions and tells connected clients to reload. Operator controls are not a fourth customer role selection option.

## 14. Verification matrix

Tests should verify behaviour/state integrity rather than mirror static UI copy.

| Test | Expected outcome |
| --- | --- |
| T01 Customer signup/login and provider login | Correct role access; duplicate identity/invalid credentials rejected; no provider signup |
| T02 Cross-session booking | Customer creates actual booking; provider sees it, accepts; customer receives update |
| T03 Slot race / double booking submit | One capacity winner; idempotent duplicate creates one booking |
| T04 Time boundary S - 60 | No prompt just before; one prompt at threshold; reload/restart no duplicate |
| T05 S - 50 and S - 45 | Required and reminder occur only when unanswered; unrelated work blocked, problem access allowed |
| T06 S - 40 escalation | One escalation; three distinct scheduled attempts; no search yet |
| T07 Three unanswered calls | Search opens only after third unanswered result around S - 35 |
| T08 Two unanswered plus failed/busy | No false three-call search trigger; operational failure visible; S - 15 notice still possible |
| T09 Answered call with/without response | Explicit response stops unresolved sequence; answered alone does not become on-time |
| T10 Replacement eligibility | Correct service/area/duration/capacity; S + 15 allowed, S + 16 rejected |
| T11 Two candidates accept simultaneously | One replacement and one reservation; loser sees closed/conflict |
| T12 Atomic switch rollback | Failed reservation/notification enqueue transaction leaves original assignment intact |
| T13 Original reply versus replacement acceptance | One valid outcome; stale actor cannot change or start booking |
| T14 Final uncertainty boundary | No premature fallback; exactly one S - 15 notice when unconfirmed/no replacement |
| T15 Replacement confirmed before notice | Replacement notification immediate; generic no-replacement notice suppressed |
| T16 Late replacement ETA | Customer approval absent until explicit action; assignment acceptance alone cannot start service |
| T17 Explicit delay/cancellation | Immediate customer update at any stage; cancellation reason mandatory and retained |
| T18 Wait then new ETA | Old acceptance invalidated; revised ETA needs fresh acknowledgement |
| T19 Customer reschedule/cancel during search | Offers/old jobs closed; stale acceptance cannot restore old appointment |
| T20 Arrival after reschedule/cancel | No automatic start; customer can keep their new choice |
| T21 Service start/completion | Customer approval required; completed count/history updates once |
| T22 Server restart/time jump | Due work reconciled, obsolete reminders coalesced, calls never fabricated |
| T23 Booking created inside escalation window | Immediate appropriate action, no invented earlier outcomes |
| T24 S + 15 cutoff | Open automatic offers expire; recovery remains; no silent cancellation |
| T25 Support request | Direct human path, deduplication, failure/callback and clear simulation labels |
| T26 Stream reconnect/offline | Snapshot correct; fallback indicated; no missed state or duplicate mutations |
| T27 Authorisation | Other customer/provider cannot read/write booking; demo actor tools unavailable outside demo mode |
| T28 Persistence | Decisions/history survive server restart; logout does not delete bookings |
| T29 Accessibility/responsive | Keyboard flow, focus return, readable errors/status, no overflow |
| T30 Visual review | Screenshot comparison and actual archive-to-screen mapping recorded; asset deviations listed |

Use unit tests for clock guards, eligibility and state transitions; integration tests with an isolated SQLite database for transactions/auth/scheduler; browser tests with separate customer/provider contexts for full flows. Include concurrent acceptance and booking races at the database boundary.

Before handing over application code: run actual typecheck, production build, domain/integration/browser tests and a focused visual walkthrough. Record commands and results. These specifications do not claim tests have been run or passed.

## 15. Implementation phases and exit checks

| Phase | Deliverables | Exit check |
| --- | --- | --- |
| 1 | Inspect available wireframes, map screens, scaffold web/API/contracts and DB migrations | Reference manifest truthful; one shared server and database boot |
| 2 | Auth, role routing, seeded identities and UC visual shells | Customer/provider isolation; existing screenshots compared |
| 3 | Service/availability, booking/reservations, provider new requests | Two-session booking and acceptance works; slot conflicts handled |
| 4 | Check-in jobs, inbox, shared clock and call simulator | Exact 60/50/45/40 timeline and three-call trigger demonstrated |
| 5 | Replacement offers, atomic reassignment and ETA consent | Competing accepts, +15 boundary and original-provider races pass |
| 6 | Customer recovery, direct support, arrival/completion | Waiting/reschedule/cancel/start retain consent and history |
| 7 | Failures, reconnect, restart, tests and visual review | Verification evidence and honest simulation/asset notes complete |

Do not begin publishing or contacting real people as part of this specification. Local app implementation and simulated communication are the intended scope. Any future external integrations need concrete configuration and separately authorised credentials/services.

## 16. Handoff checklist

Deliver runnable source, lockfile, migrations/seed, README, environment example without secrets, documented local-only credentials, reset instructions, scenario controls, test evidence and visual review notes.

README must state: start web/API together; use two sessions; database location; clock mode; no real payment/calls; how to reproduce the agreed timeline; how replacement actor simulation differs from public provider login; how to disable demo controls.

Outstanding production decisions include provider acceptance policy, human-call staffing/response times, travel estimation, real notification channels, account verification/recovery, financial policies, privacy/retention and deployment. No production readiness is implied.
