# Uploaded wireframe reference manifest

Reviewed: 13 December 2026. This manifest maps the actual uploaded HTML sources to PRD v2 screens. Originals were inspected as text and preserved unchanged; embedded wireframe scripts were not executed as application logic.

## Source archives

The exact uploaded filenames were found in the user's Downloads folder after the remote transfer failed. Local copies were used, matching the attachment filenames and byte counts. SHA-256 below identifies the copies reviewed.

| Archive | Bytes | SHA-256 | Extracted location |
| --- | --- | --- | --- |
| stitch_multiplatform_ui_wireframe_design.zip | 1,909,092 | 1f48078b157f8195d416029db09ac96ea764af97988e87b7979a37fd1087f943 | design/wireframes/customer/ |
| stitch_multiplatform_ui_wireframe_design (1).zip | 35,632 | 70bff8218f6a49d2606078766d265a4897d04cb8680b671541f65e7bc29d5dd7 | design/wireframes/provider/ |

Each extraction contains a `stitch_multiplatform_ui_wireframe_design` directory. Screen paths below are relative to that directory. `wireframe-inventory.json` records each HTML path, title and digest. Archive entries were checked for traversal, unexpected absolute paths and oversized files before extraction.

## Screen mapping

| Source screen / code.html | PRD mapping | Planned route or component | Notes |
| --- | --- | --- | --- |
| customer: uc_homepage_website | S04 | /uc, HomePage | Desktop two-column discovery, promotional imagery, service grid and spotlight |
| customer: uc_homepage_app | S04 | /uc responsive variant | Mobile header, cards and bottom navigation |
| customer: my_orders_website | S06, S07, S12 | /bookings, BookingDetail, RecoveryPanel | Populated delayed AC appointment, alternatives, direct representative action |
| customer: my_orders_app | S06, S07, S12 | /bookings responsive variant | Same recovery actions adapted to app-sized layout |
| customer: profile_website | S08 | /profile | Verified Customer, referral tile, menu rows and Logout |
| customer: profile_app | S08 | /profile responsive variant | Mobile profile shell |
| provider: 1._pro_role_selection | S01 | /, RoleSelection | Two role cards, centred introduction, outlined professional card; implemented as Phase 1 entry shell |
| provider: 2._pro_login | S03 | /professional/login | Single professional account, credential fields, error and demo annotation; functional login is Phase 2 |
| provider: 3._pro_my_appointments | S09 | /professional/appointments | New requests/Upcoming/History; accept and reasoned decline; loading/empty states |
| provider: 4._pro_appointment_details | S10 | /professional/appointments/:id | Appointment card and prominent check-in; obsolete 30-minute timing must change |
| provider: 5._pro_on_time_confirmation | S11 | ConfirmationDialog | Confirm time, recorded success and separate delivery failure |
| provider: 6._pro_report_a_delay | S11 | DelayDialog | Date/time inputs, calculated delay, optional reason, customer preview |
| provider: 7._pro_cancel_appointment | S11 | CancellationDialog | Mandatory reason, Other explanation, safe preview and final confirmation |
| provider: 8._pro_customer_response_states | S10, S11 | AppointmentDetail response section | Agreed to wait, rescheduled, pending response and stale-state refresh |

## Design system actually present

Both archives include `urban_company_design_system.md`, and their HTML includes matching Tailwind configuration. App CSS tokens were transcribed from these sources, including violet #6E42E5, ink #0F0F0F, divider #E5E7EB, amber delay colours, 4/8px spacing, 12px cards and 8px buttons. The role-selection screen uses its supplied 672px content width and two-card composition.

Fonts referenced: Inter and Plus Jakarta Sans. Icons referenced: Material Symbols Outlined. Original sources depend on a Tailwind CDN script, Google Fonts and some remote image URLs. The actual application uses local CSS and inline SVG instead of running the CDN/scripts. Fonts are currently declared with Arial fallback; matching font binaries are not yet supplied locally. The homepage includes an embedded PNG, extracted to design/reference-images; external images are not assumed downloaded.

The design-system document mentions component sticker sheets under components/, but those files are absent from both archives. Do not claim those missing files were reviewed or invent their implementations as canonical source components.

## Required adaptations to remain aligned with PRD

1. Provider details contains `30-MINUTE ARRIVAL CHECK-IN`, 2:30 PM demo controls and earlier-than-30-minute wording. Preserve the card hierarchy, but replace timing with first notification at 60, required at 50, reminder at 45 and human calls starting at 40 minutes before S.
2. Three unanswered calls, replacement pool and the +15-minute replacement boundary are new requirements absent from these wireframes. Add them in later phases using the same components/tokens.
3. Response-state wireframe assumes a single professional's alternate slots. Show actual shared availability, including the replacement pool where applicable.
4. Provider cancellation removes the original professional from Upcoming; the customer's recovery booking identity and assignment history must remain intact. Do not flatten assignment cancellation into cancellation of all recovery.
5. Dashboard example includes multiple service types. The MVP's working booking catalogue remains AC service & repair only; other service examples do not expand scope.
6. Wireframe screen numbers, FLOW/customer-impact footers and demo-state toggles are design annotations. Exclude them from ordinary customer/provider UI. Operator tools stay separate.
7. Do not copy fixed dates, personal-looking phone numbers or frontend validation-only credentials into real authentication logic. Phase 2 seeds fictional identities with hashed passwords.
8. The provider login source offers phone/email. The current PRD's baseline authentication is email/password; phone login would need an explicit matching server implementation before advertising it.
9. Where sources contain more customer navigation categories, restrict functional navigation to UC, My bookings and Profile.

## Layout coverage gaps

No dedicated customer login/signup, new-booking form, replacement search, uncertainty/call escalation, customer cancellation confirmation or arrival-decision layouts are included. S02, S05, S13 and D01 require layouts composed from the supplied system in their implementation phases. Booking details and human support have partial coverage through the delayed-booking screens.

This is a source/layout mapping review, not a rendered pixel-comparison sign-off. See visual-review.md for the current visual status.
