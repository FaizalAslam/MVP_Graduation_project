# UC Appointment Reliability - MVP Product Requirements Document

Version: 2.0  
Updated: 13 December 2026 (India)  
Project: NL_Graduation project 1  
Companion: IMPLEMENTATION.md  
Status: product and build specification; application not yet implemented

## 1. Product summary

Build a working two-sided appointment prototype in which a customer books a home service, a professional receives the booking, and the customer's experience changes in response to the professional's actions or lack of response.

The core intervention is an arrival-confirmation workflow beginning 60 minutes before the appointment, followed by reminders, three human call attempts, replacement-provider matching, and customer-controlled recovery. The MVP must demonstrate actual changes to shared booking data across separate customer and provider sessions.

This document supersedes version 1.0. The previous customer-only simulation, 30-minute first check-in, five-minute timeout, and localStorage-only architecture are no longer the build scope. This is a graduation-project prototype, not an official UC application or a statement of existing UC policies.

## 2. Problem, segment and outcome

Primary segment: customers who have completed more than one UC service and subsequently experience a delayed or cancelled appointment. For measurement, use at least two prior completed services and a disruption to the current booking. Make the count configurable because the original phrase "ordered more than once" could also include placed orders.

Customer need: "Tell me early if my service is at risk, give me an explanation and workable choices, and let me speak directly to a person."

Professional need: "Let me acknowledge an appointment or report a problem quickly, with a clear understanding of what the customer sees."

Desired outcome: fewer surprises at appointment time and more recoveries chosen by the customer. No quantified improvement or retention claim is assumed.

New customers may sign up and book. Their status and support experience must still work; segment eligibility is an analytics flag, not a reason to withhold essential notifications. Seed a repeat-customer account with three completed services and a historical disruption, plus a separate new-customer scenario.

## 3. Scope and operating assumptions

### 3.1 Included

- Entry screen with "Customer - Log in / Sign up" and "Service professional - Log in".
- Customer registration, login, logout and a seeded repeat-customer login.
- One predefined primary-provider credential set; no provider signup.
- Customer UC Home, My bookings, and Profile.
- Minimal functional booking: one service, address, available appointment, review and confirmation.
- Provider dashboard, new requests, appointment details, on-time confirmation, delay reporting, cancellation with a reason, and customer response visibility.
- Shared persistent bookings, role-based access and updates between separate browser sessions.
- Server-managed check-in schedule, notification inboxes and a controllable demo clock.
- Three simulated human call attempts with explicit outcomes.
- A small replacement-provider pool with realistic fixture availability.
- Replacement acceptance, atomic reassignment and the customer's decision about any delay.
- Waiting, rescheduling, cancellation, human-support request and an arrival acceptance decision.
- Audit history, error states, resettable fixtures and scenario tests.

### 3.2 Excluded

- Full UC service catalogue, cart, payment processing, refunds and compensation automation.
- Unrelated service-category destinations, earnings, payouts, recruitment or provider onboarding.
- A full support-agent application or real telephony, push, SMS and staffed chat integrations.
- AI chatbot or AI triage before human support.
- Live GPS/travel prediction, full dispatch optimisation and production authentication/recovery systems.

### 3.3 Bounded implementation choices

Start with AC service & repair in one fictional service area. Use a fixed fixture duration and displayed demo price; both must be visible before confirmation. One service tile on Home opens a booking panel. Other categories retain reference appearance without requiring additional products.

Use one primary provider and at least two replacement-provider records. Only the primary provider has public login credentials. The replacement records can be exercised through a clearly labelled developer-only actor switch using the same offer acceptance logic. This preserves the single provider-login requirement without pretending one professional is a pool.

Customer booking, provider updates, reservations and reassignment must be functional. Telephone calls, external notifications and human connections remain explicitly simulated. Internal notifications are functional in the two app sessions.

## 4. Reference design and screen coverage

Retain UC's supplied visual language: white canvas, dark sans-serif text, generous whitespace, light borders, restrained purple actions, simple outline icons, and the Home header/service-grid/banner composition.

| Source | Use | Review status |
| --- | --- | --- |
| Supplied UC Home screenshot | Header, service grid, banner, promises, spotlight and visual proportions | Visible in conversation |
| Supplied UC My bookings screenshot | Back/title/Help row, divider, narrow content column and empty state | Visible; exclude operating-system notification overlay |
| Supplied UC Profile screenshot | Logo header, profile identity, referral tile, menu spacing and logout | Visible; replace personal details with fictional data |
| Generated delayed-booking concept | Direction for new recovery cards and actions | Illustrative concept, not an existing UC screen |
| stitch_multiplatform_ui_wireframe_design.zip | User-supplied customer/provider wireframe reference | Attached; archive could not be opened during this revision |
| stitch_multiplatform_ui_wireframe_design (1).zip | User-supplied customer/provider wireframe reference | Attached; archive could not be opened during this revision |

The contents and role mapping of the ZIPs are not verified. Inspect and map them before final screen implementation; do not claim the layouts have been reproduced. Latest agreed product behaviour takes precedence if a wireframe still contains an older timeline. Exact visual fidelity remains subject to original assets, fonts, viewport matching and visual review.

### 4.1 Screen inventory

| ID | Surface | Required content/actions |
| --- | --- | --- |
| S01 | Role selection | UC identity; customer login/signup; professional login |
| S02 | Customer authentication | Login, signup, validation, session errors, back to role choice |
| S03 | Professional authentication | Predefined account only; no signup; errors and logout |
| S04 | UC Home | Reference appearance; functional AC service booking entry; bookings/Profile navigation |
| S05 | Booking panel | Service, duration, address, date/time, price, review, confirm, submitting and failure |
| S06 | My bookings | Upcoming/history tabs; pending acceptance, confirmed and disrupted cards; empty state |
| S07 | Booking details/recovery | Original time, current assignment, ETA, reason, event history, available choices and human support |
| S08 | Profile | Reference shell; fictional identity; basic name editing; My bookings, Help and logout |
| S09 | Provider dashboard | New requests, upcoming, history; service/date/time/area/status; notification indicator |
| S10 | Provider appointment | Booking details, accept/decline, arrival check-in, delay, cancellation, customer response |
| S11 | Provider dialogs | ETA validation; cancellation reason; confirmation, submitting, success/error |
| S12 | Human support panel | Direct human request; queued/callback/failure; explicit simulation disclosure |
| S13 | Customer arrival decision | Arrived professional identity and proposed start; accept service now or reschedule |
| D01 | Demo controls | Shared clock, call outcomes, replacement actors, scenario fixtures and reset; outside customer navigation |

Keep the customer navigation to UC, My bookings and Profile. Booking and recovery are nested panels/details, not unrelated product destinations. Use "My bookings" in the UI consistently. Profile rows outside scope may remain visual with an honest demo notice. No AI conversation appears on any support path.

## 5. End-to-end journeys

### 5.1 Customer booking and provider acceptance

1. Customer chooses customer mode and logs in or signs up.
2. On Home, selects the supported service, enters/confirms address and chooses an available appointment.
3. Reviews service, duration, date/time and price; explicitly confirms.
4. System creates one shared booking, reserves capacity and displays "Awaiting professional confirmation".
5. Primary professional receives a new request. Acceptance changes the booking to confirmed in both sessions.
6. Declining an unaccepted request requires a reason and releases the provisional reservation. Customer sees "Your request was not accepted" and recovery choices. Do not label it a cancellation of an accepted appointment.
7. New-request acceptance is distinct from the later arrival check-in. Pending requests still fall under the no-response timeline if they approach appointment time.

No real payment is taken. Booking confirmation must not say "Paid". Double submission must create one booking.

### 5.2 Professional response

The professional can confirm on time, report a later ETA, or cancel an accepted assignment. Updates are permitted before the scheduled check-in; a known problem reaches the customer immediately.

- On time: record confirmation and stop unanswered-check-in reminders/calls.
- Running late: require a future ETA later than the appointment start; show original time and revised ETA. Offer the customer waiting, alternative appointments, cancellation and human help.
- Cannot attend: require a reason, show it to the customer, remove the assignment's active capacity and expose recovery.
- Required check-in: prominent pending action before accepting new work, while allowing access to existing appointment details and problem reporting. It must not encourage interaction while driving.

### 5.3 Exact no-response timeline

Let S be the scheduled appointment start in the current schedule revision. All times below are relative to S, not to the time a notification was opened.

| Time before appointment | Required action |
| --- | --- |
| 60 minutes | Send the first arrival-confirmation notification to the assigned professional. |
| 50 minutes | If unanswered, show the required check-in: "On time", "Running late", "Cannot attend". |
| 45 minutes | If still unanswered, send another reminder and highlight the pending check-in. |
| 40 minutes | Escalate immediately and begin human support call attempts. |
| Around 35 minutes, after three unanswered calls | Offer the appointment to other eligible professionals who can arrive at S or no later than S + 15 minutes. |
| 15 minutes | If arrival remains unconfirmed and no replacement is confirmed, notify the customer of uncertainty and possible delay, with recovery options and direct human support. |

For the demo, schedule calls at S - 40, S - 38 and S - 36 minutes, with each attempt resolving within one simulated minute. This is an implementation default supporting the agreed "about 35 minutes" rule, not an additional business policy. Replacement search requires three recorded unanswered outcomes; elapsed time alone is insufficient.

Busy, failed and unanswered outcomes must remain distinct. A failed call is retried or escalated as a failure; do not invent three unanswered calls. If the operator is unavailable, flag that operational failure and still issue the customer uncertainty notice at S - 15. Never imply real calls occurred in the prototype.

### 5.4 Replacement search and assignment

- Offer only to professionals qualified for the service and area, free for travel and the full service duration, and able to arrive by S + 15 minutes.
- Keep the original assignment until a replacement acceptance commits, unless it was explicitly cancelled/declined already. Outstanding offers are not confirmed assignments.
- First valid acceptance wins. In one transaction, reserve the replacement's capacity, end the original active assignment, create the new assignment, close other offers and record the reason/history.
- Do not cancel the customer's booking merely because the professional changed.
- For original-provider silence, display "We could not confirm the original professional's arrival after three call attempts." Do not fabricate a provider-supplied cancellation reason.
- Notify the customer immediately of the replacement identity and ETA.
- A replacement arriving by S can retain the customer's selected time. A replacement arriving after S requires explicit customer acknowledgement of the revised ETA; assignment confirmation does not mean acceptance of a delay.
- Keep the original promised time in history. The 15-minute replacement allowance is a matching limit, not permission to silently alter the appointment.
- If the original professional responds while search is open, an on-time response can close unclaimed offers if no replacement has won. Delay/cancellation responses update the customer and may leave replacement search open. After reassignment, the original professional cannot update/start the appointment.
- Replacements beyond S + 15 are not eligible for this automatic rescue offer. A later appointment can still be offered as an explicit customer-selected reschedule.

### 5.5 Customer choice and service arrival

Customer options are wait with an accurate ETA (or an explicit unknown ETA), choose another available appointment, cancel, or contact a representative.

Silence never means acceptance of a revised ETA. Changing the ETA again clears the previous waiting agreement. Customer cancellation or rescheduling closes incompatible replacement offers and invalidates stale provider updates.

If someone arrives after disruption, show the currently authorised professional and ask the customer to accept the service now or choose another time. Arrival alone must not automatically start/complete the service. If the original professional arrives after being unassigned, human help can reconcile an explicit reassignment before work begins; never allow two active assignments. A previously cancelled/rescheduled booking cannot be revived without a new explicit customer confirmation.

For testing, provider marks "Arrived", customer confirms "Start service now", and provider can then mark the service completed. These controls are not GPS or proof of physical presence.

## 6. Requirements and acceptance criteria

| ID | Requirement | Acceptance criteria |
| --- | --- | --- |
| R01 | Role entry and sessions | First unauthenticated visit offers customer login/signup and professional login; signed-in role returns to its own interface. |
| R02 | Customer signup/login | New customer can register, log in, log out and book; duplicate identity and invalid credentials show errors. |
| R03 | One provider login | One documented primary demo account; no provider signup; replacement actors available only in demo tooling. |
| R04 | Customer scope/design | UC Home, My bookings, Profile plus nested booking/recovery; reference appearance retained within declared asset limits. |
| R05 | Functional booking | Select service/address/valid slot, review price/duration and confirm; shared booking and reservation created once. |
| R06 | Provider request | Request appears on provider dashboard; accept/decline updates customer session; decline needs a reason. |
| R07 | Shared live state | Updates appear in the other connected session within a two-second target; reconnect/reload retrieves authoritative state. |
| R08 | First notification | S - 60 job fires once per schedule/assignment cycle; receipt/read/response are separate. |
| R09 | Required check-in | At S - 50 unanswered check-in becomes required and blocks accepting additional work; existing booking/problem access remains. |
| R10 | Reminder | S - 45 reminder occurs once only while unanswered. |
| R11 | Human escalation | S - 40 creates one escalation with three distinct attempt records; recorded response suppresses later unnecessary calls. |
| R12 | Search trigger | Around S - 35, search starts only after three unanswered calls; original response/assignment validity is rechecked. |
| R13 | Replacement eligibility | Service, area, availability, duration and ETA <= S + 15 must all pass; +15 accepted, +16 rejected. |
| R14 | Atomic reassignment | One valid acceptance wins; original removed and replacement reserved together; other offers closed; customer notified. |
| R15 | Final uncertainty notice | At S - 15, if original arrival remains unconfirmed and no replacement is confirmed, notify customer once with all recovery actions. |
| R16 | On-time update | Current professional can confirm arrival; customer sees time and outstanding unanswered stages stop. |
| R17 | Delay update | Require valid ETA; notify immediately; original time remains visible; revised ETA acceptance is explicit and versioned. |
| R18 | Cancellation reason | Accepted professional cannot cancel without structured reason; Other needs text; safe reason shown immediately to customer. |
| R19 | Customer recovery | Wait, reschedule, cancel and human help function; no silent changes, unavailable slots or automatic ETA acceptance. |
| R20 | Replacement delay consent | Replacement at S + 1 through S + 15 shows revised ETA and awaits customer choice. |
| R21 | Arrival control | Authorised provider can mark arrived; service starts only after explicit customer acceptance; stale provider cannot start. |
| R22 | Direct human help | No AI step; request records queued/callback/failure truthfully; demo connection is labelled simulated. |
| R23 | Audit/history | Original times, assignments, reasons, attempts and customer decisions survive reload and replacement. |
| R24 | Concurrency | Duplicate requests are idempotent; competing acceptances, stale ETAs and stale slots cannot overwrite current choices. |
| R25 | Clock/restart | Shared demo clock advances every session; restart reconciles overdue jobs without duplicate notifications or fabricated calls. |
| R26 | Access/data | Customer sees own bookings; provider sees own requests/assignments; role checks enforced server-side. |
| R27 | Accessibility | Keyboard actions, visible focus, labelled fields, dialog focus return, readable statuses and accessible errors. |
| R28 | Failure states | API/offline/slot-conflict/notification/support failures expose retry or recovery without false success. |
| R29 | Test fixtures | Repeat/new customer, primary/two replacements, busy slots, missed calls and reset available. |
| R30 | Service completion | Customer-approved service can be completed; completed count/history update once. |

## 7. Notifications and copy

In-app inboxes are functional and persistent. External delivery and calls are simulated. Do not use "delivered" when an attempt is merely queued, or "connected" when only a request exists.

| Situation | Suggested customer/provider copy |
| --- | --- |
| Booking pending | "Your request has been sent. Waiting for professional confirmation." |
| Check-in | "Can you arrive by [date/time]?" Actions: On time / Running late / Cannot attend. |
| On time | "Your professional has confirmed arrival by [time]." |
| Delay | "We're sorry your appointment is delayed. Your professional now expects to arrive by [ETA], instead of [original time]. Thank you for your patience and support." |
| Provider cancellation | "We're sorry your professional cancelled. Reason: [safe reason]. Choose another appointment or speak directly with a representative. Thank you for your patience and support." |
| Uncertainty at S - 15 | "Your appointment may be delayed. We haven't been able to confirm your professional's arrival and are looking for an alternative. We're sorry for the uncertainty. Thank you for your patience and support." |
| Replacement on time | "[Name] will now handle your appointment and has confirmed arrival by [time]." |
| Replacement late | "We've arranged another professional. [Name] expects to arrive at [ETA], [minutes] minutes after your original appointment. Would you like to wait or choose another time?" |
| No alternatives | "No alternative appointments are available right now. Try again or talk to a representative." |
| Arrival decision | "[Name] has marked arrival. Would you like to start the service now or choose another available time?" |
| Simulated human support | "Demo: your request for a human representative has been recorded. No real call or chat has been started." |

Cancellation categories: transport disruption, equipment issue, emergency, previous service overran, other. Require an understandable reason while omitting private health/contact information. Keep operator notes separate from customer-visible text.

## 8. Edge cases and decision rules

| Condition | Required behaviour |
| --- | --- |
| Booking created inside the 60-minute window | Send immediate current check-in and apply currently due stages; do not send a burst of obsolete reminders. |
| Booking created after S - 35 | Escalate promptly if unanswered, but never claim three prior calls. Start replacement search only after actual simulated outcomes; customer uncertainty notice still applies at/after S - 15. |
| App tab closed | Server schedule continues while server runs; reopen loads missed in-app notifications. No claim of external delivery. |
| Server offline across call window | Reconcile overdue actions and record schedule slippage; no invented calls or historical timestamps. |
| Notification delivery failure | Keep provider check-in visible and retry delivery separately; no silent assumption of confirmation. |
| Human call answered | Obtain and record arrival response; "answered" without an ETA/confirmation remains unresolved and requires follow-up. |
| Original responds and replacement accepts concurrently | Transaction/version checks decide a single valid outcome; losing command refreshes current state. |
| Replacement is late or cancels later | Notify immediately, require fresh customer choice; do not restart the original 60-minute cycle against an ETA. |
| All replacements decline | Keep recovery/support available; issue final uncertainty notice when due; never promise a replacement. |
| No replacement by S - 15 | Inform customer; search may continue only while booking remains open and ETA still fits S + 15. |
| Candidate first appears after customer chose to wait with unknown ETA | Show exact ETA and request acknowledgement; unknown-ETA waiting is not blanket consent. |
| No provider by S + 15 | Close automatic rescue offers; retain manual reschedule/cancel/human-help options. Do not silently cancel or claim a no-show as fact. |
| Customer changes appointment | Increment schedule revision, release old capacity and rebuild relevant jobs; cancel old offers/calls not yet started. |
| Customer reschedules before original start | No original-time arrival overrides the new appointment. |
| Two customers choose the same slot | One capacity reservation commits; other receives a conflict and refreshed availability. |
| ETA changes | Store revision, invalidate prior wait acceptance, notify customer. |
| Refund/fee question | No payment integration; do not promise a refund, compensation or real cancellation-fee policy. |

For like-for-like demo recovery retain the displayed price without extra simulated charges. Production fee, refund, compensation and customer-cancellation rules require separately approved business policies.

## 9. Measurement and evaluation

Instrument, but do not claim causal impact from a small prototype.

| Metric | Definition |
| --- | --- |
| Booking success | Distinct successfully created bookings / valid booking attempts |
| Provider check-in response | Assignment cycles with an explicit arrival response before S / cycles prompted before S |
| Required check-in compliance | Unanswered cycles receiving response by S - 40 / cycles reaching required check-in |
| Replacement acceptance | Searches with a confirmed replacement / searches opened after three unanswered calls |
| Proactive uncertainty notice | Eligible unresolved bookings receiving notice by S - 15 / unresolved bookings eligible at that threshold |
| Recovery choice | Disrupted bookings with explicit customer recovery decision / disrupted bookings shown recovery |
| Recovery completion | Recovered services completed / recovered services confirmed |
| Human support request success | Accepted requests / attempted requests; simulated outcomes separated |
| Repeat-customer experience | Metrics above segmented by at least two prior completed services |

Guardrails to verify in acceptance: zero duplicate active assignments, unauthorised reads/writes, silent ETA acceptance, missing cancellation reasons, false call/agent claims or stale-slot confirmations. Measure stated two-second synchronisation target under local connected test conditions; record actual result.

## 10. Demonstration script

1. Open separate customer and professional browser sessions against one shared server.
2. Log in as the repeat customer; book AC service with the primary provider.
3. Provider receives and accepts. Customer sees confirmed appointment.
4. Advance clock to S - 60, S - 50, S - 45 and S - 40; verify each unanswered stage.
5. Run three simulated unanswered calls, reaching around S - 35.
6. Replacement actor accepts with arrival at S + 10; original assignment ends, customer sees new identity/ETA, chooses to wait.
7. Replacement marks arrived; customer chooses start now; provider completes.
8. Reset and run no-replacement path to S - 15; customer reschedules or cancels.
9. Separately demonstrate explicit delay, explicit cancellation with reason, answered call, competing acceptances, stale updates and arrival after rescheduling.
10. Sign up a new customer and create a booking; verify essential recovery works despite cohort difference.

## 11. Release criteria and remaining inputs

Functional demo release requires R01-R30, persistence across server restart, separate-session synchronisation, boundary/concurrency tests, customer consent checks and honest simulation labels. Source must include install/run/seed/reset/test instructions and credentials for the single primary-provider account.

Before final visual sign-off, inspect both attached archives, map actual screens to S01-S13, reconcile any older timeline labels, and compare UC reference screens at matching viewport/scroll. This visual review is pending, not a blocker to documenting the agreed functionality.

Production would additionally require staffed support, real call/notification integrations, operational service levels, approved financial policies, verified travel estimates, production authentication, and data-retention/security decisions. These are not implied to be part of the working graduation demo.
