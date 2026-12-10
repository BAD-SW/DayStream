# Phase 51: Competitive Gaps - Tasks

## Overview

One section per gap, in the order of requirements.md. Each gap follows the same steps: confirm its current state in the code, agree its requirements with the owner and write its design, build it, then verify it live and have the owner close it. Gaps finished in another spec (11 and 12) are tracked here only.

## Task Status Legend

- ✅ **Complete**: Task is finished and verified
- 🟡 **In Progress**: Task is currently being worked on
- 📋 **Planned**: Task is defined but not started
- ⏸️ **Blocked**: Task is waiting on dependencies
- ❌ **Cancelled**: Task is no longer needed

---

## 0. Phase setup

### 0.1 Gap register
- [x] ✅ Gaps collected from the competitive comparison and checked against the current code (state recorded per requirement)
- [x] ✅ Order of work: top to bottom through this document, one gap at a time
- [x] ✅ Inventory confirmed as planned long term (Phase 28 left it out short term only)
- [x] ✅ Gap 14 (tips), gap 15 (service and product add-ons), gap 16 (customer self-service) and gap 17 (starter templates) added by the owner; state confirmed in the code

## 1. Forms, waivers and e-signature (Requirement 1)
- [x] ✅ Confirm current state (no forms; S3 backend unimplemented; anonymisation incomplete)
- [x] ✅ Agree requirements (criteria 1-11, from the owner's answers)
- [x] ✅ Design (design.md §1, agreed with the owner)
- [x] ✅ Build
  - [x] ✅ Storage: local and S3 chosen from Configuration > Storage, secret encrypted
  - [x] ✅ Path helper (`storagePaths`) and every file writer switched to it
  - [x] ✅ One-time move of existing files to the new layout
  - [x] ✅ Migration 168 and the shared form definition with its validator
  - [x] ✅ Form builder on the Templates tab and the `/v1/forms` routes
  - [x] ✅ Requests (device and email link) and the public form page
  - [x] ✅ Signed PDF stored in the customer's folder
  - [x] ✅ Missing and out-of-date status on profile, booking and check-in
  - [x] ✅ View, print and email a copy
  - [x] ✅ Anonymise and delete remove forms, files and folders; cleanup retry job
- [x] ✅ Verify live and close with the owner (form completed at the kiosk, stored in the customer's folder, anonymise removes it)

## 2. Treatment charting (Requirement 2)
- [x] ✅ Confirm current state and agree requirements (criteria 1-11, from the owner's answers)
- [x] ✅ Design (design.md section 2)
- [x] ✅ Build
  - [x] ✅ Migration 171: clinical permissions, `frm_forms.kind`, `svc_services.default_chart_group_id`, `chr_charts`, `chr_amendments`
  - [x] ✅ Clinical access helper (owner, manager and technician; not reception) and client permission mapping
  - [x] ✅ Shared validator: charts reject agree and signature items
  - [x] ✅ Chart service and routes with strict audit (view, create, update, sign, amend, delete, PDF)
  - [x] ✅ Charts type on the Templates tab and default chart on the service
  - [x] ✅ Customer Charts tab and booking Chart panel, with the previous chart shown
  - [x] ✅ Sign-off PDF stored in the customer's charts folder
  - [x] ✅ Anonymise, delete, merge and export hooks
  - [x] ✅ Staff roles made generic: Owner, Manager, Reception and Technician replace Staff, Therapist and Trainer (migrations 172 and 173); role dropdown on the staff profile saved with the profile; Role column on the Staff list
  - [x] ✅ Checked with live scripts (service and HTTP): reception refused, locking, amendments, audit rows, anonymise removes charts and files
- [x] ✅ Verify live and close with the owner

## 3. Virtual waiting room (Requirement 3)
- [x] ✅ Confirm current state (criteria 1, 4 and 6-13 built; staff waiting list, ready-for-you message and arrival alerts missing; customer SMS waits for gap 4)
- [x] ✅ Agree requirements (criteria 14-19, from the owner's answers)
- [x] ✅ Design (design.md section 3)
- Self check-in with forms (design.md §1.11a)
  - [x] ✅ Kiosk identifies by phone, email or QR code (never name), refuses when ambiguous
  - [x] ✅ Server: self check-in service, kiosk session, kiosk and phone routes, long personal check-in code
  - [x] ✅ Kiosk screen `/kiosk` with forms list; kiosk setup in Settings > Check-In Kiosk (fixes device registration); the separate Check-In page, menu entry and dashboard tile removed
  - [x] ✅ Kiosk lists the customer's other upcoming appointments when nothing is scheduled today
  - [x] ✅ Phone page `/check-in/:code`; link in reminder emails; staff can copy the link
  - [x] ✅ Form page returns the customer to the kiosk or phone page afterwards
  - [x] ✅ First-visit forms stay outstanding until the first visit is completed (a checked-in visit is not yet completed)
  - [x] ✅ Verified live with the owner: kiosk registered, appointment made for today, checked in at the kiosk and a pending form completed
  - [x] ✅ Phone link check-in tried live with the owner
- Build the waiting room
  - [x] ✅ Migration 174, start session and ready-for-you, reset clears them
  - [x] ✅ Staff Check-in button goes through the check-in service, with override
  - [x] ✅ Waiting list route and customer-arrived alert (Settings > Inbox event)
  - [x] ✅ Bookings page: Waiting list panel and Appointments pane with date range
  - [x] ✅ Phone page and kiosk: Please come in, started, polling; ready email
  - [x] ✅ No cut-off for late check-in (early still prompts); a reset cancels the check-in so the customer can be checked in again
  - [x] ✅ Forms completed in a window over the current page (waiting list, check-in prompt, booking, new appointment), with no redirect
  - [x] ✅ No-show button turns red when a confirmed customer is more than 15 minutes late
  - [x] ✅ Checkout: Done button returns to the Bookings screen after payment
  - [x] ✅ Check-in link and Add to Calendar (links and attached invite) in the confirmation email; reminders scheduled every 15 minutes with the link; lead times read from the business, tenant or system setting
  - [x] ✅ Words on the check-in screens (phone page, kiosk, forms list) held per language and editable per business under Templates > Check-In; the ready-for-you email uses the same wording (no separate template)
  - [x] ✅ Appointment Reminder template (own entry in the Document Type list, with a Time Until Appointment placeholder); plain reminder until the business writes one
  - [x] ✅ Any wording on the check-in screens and in the ready-for-you email can include the customer's first name, service, appointment time and business name (chips in the editor stay visible while scrolling); the entry screen of the kiosk takes the business name only
  - [x] ✅ Moved to open items (section 21): a screen for the business to set its reminder times
  - [x] ✅ Bookings opens on the calendar or the list with the Waiting list, chosen by the business (Settings > System) and, if they wish, by each staff member on their profile (migration 177)
  - [x] ✅ Verify live with the owner: business setting, staff profile choice, Calendar | List switch (verified 3 Dec 2026, tested repeatedly by the owner)
  - [x] ✅ Manage link in the appointment emails: moved to gap 16 (it needs a customer self-service page first)
- [x] ✅ Verify live and close with the owner

## 4. Two-way SMS and WhatsApp (Requirement 4)
- [x] ✅ The owner builds this gap rather than waiting for David (owner, 9 Dec 2026); Twilio chosen, first for campaigns (Phase 43 part 7, design 5.2a)
- [ ] Write up what the Inbox does today for the owner, and bring Phase 47 documents up to date (with David)
- [x] ✅ Choose the messaging provider(s) with the owner (Twilio, 9 Dec 2026)
- [x] ✅ Design (in Phase 43, design 5.2a to 5.2c, 9 and 10 Dec 2026)
- [x] ✅ Build: two-way SMS and WhatsApp in the Inbox, unknown numbers as new leads, consent and STOP (Phase 43 part 7d, 10 Dec 2026)
- [ ] Booking reminders by SMS through the same connection (Requirement 4, criterion 4)
- [ ] Verify live and close with the owner

## 5. Book-and-pay links (Requirement 5)
- [x] ✅ Confirm current state (widget payment simulated; Stripe one-time payments from staff screens only; no card can be linked to an appointment; Pay later chooses the card only at Checkout)
- [ ] Link for a customer who is not present (send the link to give a card or pay)
- [ ] Agree the rest of the requirements, one step at a time
- [ ] Design
- [x] ✅ Build: two-way SMS and WhatsApp in the Inbox, unknown numbers as new leads, consent and STOP (Phase 43 part 7d, 10 Dec 2026)
- [ ] Booking reminders by SMS through the same connection (Requirement 4, criterion 4)
- [ ] Verify live and close with the owner

## 6. Scheduled events: classes and events as one (Requirement 6)
- [x] ✅ Confirm what events and classes already do (3 Dec 2026: business scope, calendar, recurrence, paying, running, staff screens, customers; recorded in Requirement 6's current state)
- [x] ✅ Owner's direction (3 Dec 2026): classes and events are one feature; on the Bookings calendar with a New Event button, no staff Events page; each event set up on its own (staff, place or resource, capacity or none, free or paid); categories in place of types; the service Booking Type replaced; existing data is test data
- [x] ✅ Agree requirements with the owner (3 Dec 2026: Requirement 6, 21 criteria; the owner may change direction as development goes on; criterion 22, events in the Bookings list, added in Dec 2026)
- [x] ✅ Design (design.md section 6; reviewed by the owner, 3 Dec 2026)

### 6.1 Stage 1: Foundation (criteria 3-9 and 11-17; design 6.2-6.6)
- [x] ✅ Migration 203: evt_events business, category, place, capacity (no limit), registration, check-in, free, headcount; evt_categories; evt_event_staff; evt_event_resources; old columns and tables removed; test data cleared
- [x] ✅ Server: every event route and query by business, under the Bookings permissions; categories in place of types; staff and resources on the event; headcount and people at the door; types, recurring templates, series, facilitators, the public calendar and the summary report removed; check-in by reference tied to its event, a transfer only to a customer of the business; tests/events-workshops, event-archive, event-change and customer-events rewritten (77 tests)
- [x] ✅ Server: busy times (appointments and events) used by availability, the booking checks and event saving; clash warnings
- [x] ✅ Server: the calendar returns events
- [x] ✅ Client: the calendar draws events (staff columns, Events column, strip for events without staff, Week and Month chips, filter pills, "+" offers New Event)
- [x] ✅ Client: New Event and the event window (details, who's coming, waiting list, messages, history, actions)
- [x] ✅ Client: event categories in Business Setup; the staff Events pages, route and menu entry removed
- [x] ✅ Client: events in the Bookings list beside appointments (Both / Appointments / Events; date and staff filters; no buttons on an event line; a click opens the event) (criterion 22)
- [x] ✅ Tests: business scope, clash checks both ways, the calendar's events, registration and check-in settings
- [x] ✅ Verify stage 1 live with the owner (Dec 2026: event created, published, seen on the calendar and in the list)

### 6.2 Stage 2: Repeating (criterion 10; design 6.7)
- [x] ✅ Migration: evt_schedules (business, the event settings to copy, staff, resources and ticket prices, weekdays, every N weeks, start time, length, starts on, ends never / on a date / after N sessions, made until, status) with RLS; evt_events schedule_id, occurs_on and changed_from_schedule
- [x] ✅ Server: create, read, change and end a schedule (Bookings permissions, by business); its settings checked as an event's are
- [x] ✅ Server: make a schedule's sessions in the business's time zone, copying its settings, staff, resources and ticket prices; saving a schedule makes its first sessions at once
- [x] ✅ Server: a daily job (event_schedules) makes sessions up to 12 weeks ahead and moves made until forward
- [x] ✅ Server: change or cancel this session only (marked as changed from the schedule, so later schedule changes leave it)
- [x] ✅ Server: change this and later sessions (the schedule changes from that date, split in two when earlier sessions differ; later sessions without registrations are made again; sessions with registrations are changed in place and their people told)
- [x] ✅ Server: cancel a schedule from a date, cancelling its later sessions with the refunds of a cancelled event
- [x] ✅ Server: clash warnings for a schedule's sessions (staff and resources), listed before it is saved
- [x] ✅ Client: Repeat in the event window (weekdays, every N weeks, ends never / on / after), with the sessions it will make
- [x] ✅ Client: changing or cancelling a repeating session asks "this session" or "this and later sessions"
- [x] ✅ Client: repeating sessions marked on the calendar
- [x] ✅ Tests: weekdays and every N weeks, the three endings, the 12-week horizon and the job, time zone, this session, this and later (with and without registrations), cancelling from a date
- [x] ✅ Verify stage 2 live with the owner (Dec 2026: repeating patterns, one session and this-and-later changes and cancels tested)

### 6.3 Stage 3: Services (criteria 1 and 2; design 6.8)
- [x] ✅ Tests first: today's availability and booking checks for Individual, Shared, Group and Resource services, with and without a room, pinned before anything changes
- [x] ✅ Migration 205: a Resource service's Max Capacity above what its rooms hold lowered to it (Fire & Ice 1); open appointments of a service whose availability rules name one room get that room; Float Therapy set to 3 in the development data by hand
- [x] ✅ Server: availability and the booking checks need a staff member only when Requires Dedicated Staff is ticked, whatever the Booking Type
- [x] ✅ Server: a Resource service's Max Capacity limits its people at the same time, beside its resource's capacity
- [x] ✅ Server and client: the calendar's staff columns and counts, the staff working list and New Appointment follow Requires Dedicated Staff
- [x] ✅ Client: a help button (?) next to the Booking Type label with a short definition of each type (Service Details, Add service), in English and Spanish
- [x] ✅ Tests: the Gym example (the Gym holds 10 across Personal Training and Private Gym Access; a trainer takes up to 3 at the same time; one Private Gym Access booking at a time); a service of each type without staff; every existing booking test still passing
- [x] ✅ Verify stage 3 live with the owner (Dec 2026: the four Booking Types, the Gym example, events in a resource, the Month view)
### 6.4 Stage 4: Paying (criterion 9; design 6.9)
- [x] ✅ Migration 206: evt_events fee_cents (each paid event's fee from its lowest tier price, test data) and who_can_register (from its tiers' rule); mbr_plans includes_event_admission; evt_registrations member_enrollment_id; evt_ticket_tiers, the registrations' and waiting list's tier and evt_schedules tiers removed
- [x] ✅ Server: the registration fee on an event (create, change, publish needs a fee above 0, repeating sessions copy it, "this and later" changes it); the tier routes and service removed
- [x] ✅ Server: who can register (everyone, members, first-time) on the event: a customer who may not is told why; staff can still register them
- [x] ✅ Server: registering costs the fee × the people, less the member's own fee when their plan includes event admission; one order line; paid online, at reception or at Checkout; refunds as today
- [x] ✅ Server: checking in a registration with its fee unpaid opens Checkout; a member admitted by their membership is just checked in; promo codes on the event line
- [x] ✅ Server: the word "ticket" removed from messages and emails; the event email templates' placeholder becomes fee
- [x] ✅ Client: the event window's Registration fee field in place of ticket prices; who's coming shows paid, to pay or member
- [x] ✅ Client: Who can register as the first field of section 3, renamed Who, when and where
- [x] ✅ Client: the membership plan's "Includes event admission" checkbox
- [x] ✅ Client: the customer's event pages show the fee per person; no ticket choice
- [x] ✅ Tests: who can register (members, first-time, staff registering anyway); a fee for one and for a group; a member alone and in a group; paying at the door; a promo code on the event line; refunds; a repeating event's fee; publishing without a fee refused
- [x] ✅ Verify stage 4 live with the owner
### 6.5 Stage 5: Running (criteria 17-20; design 6.10)

#### 6.5.1 Part 5a: Check-in and staff cancellations
- [x] ✅ Server: today's registrations of events with check-in in the check-in screens, the kiosk and the customer's phone check-in, beside their appointments
- [x] ✅ Server: a staff cancellation refunds through the same path as a customer's
- [x] ✅ Client: check-in screens and kiosk list event places
- [x] ✅ Tests: check-in from each screen; a staff cancellation refunded
- [x] ✅ Verify part 5a live with the owner (the kiosk)

#### 6.5.2 Part 5b: Waiting list
- [x] ✅ Server: on a paid event, when a place opens the next person is offered it by email and in-app and their place held for the event's offer hold (default 4 hours, never past the start); a job passes an offer not taken to the next person; the group size kept on the waiting-list entry
- [x] ✅ Server: on a free event, the next person is given the place at once and told
- [x] ✅ Client: the event window's offer hold field; the waiting list shows offers and when they run out; staff give a waiting person the place
- [x] ✅ Client: the customer's event page shows an offer held for them and takes it by registering, or gives it back
- [x] ✅ Client: who's coming refreshes itself (on coming back to the window and every 30 seconds), so check-ins from the kiosk or a phone and offers show without reloading
- [x] ✅ Tests: an offer sent, held, passed on and taken; a free event's place given at once; a hold never past the start
- [x] ✅ Verify part 5b live with the owner

#### 6.5.2a Part 5b-2: Payment rule, waiting-list emails and accepting an offer
- [x] ✅ Migration: evt_events payment_rule (no_card default, card_required, charge_at_booking); the waitlist offer code type
- [x] ✅ Server: the Reservation Payment Rule on registering (card saved, or the fee charged; staff take a charged fee at Checkout); the two card rules need online payments; members admitted never charged
- [x] ✅ Server: joining the waiting list never charges or takes a card; the rule applies when an offer is accepted
- [x] ✅ Server: the offer's personal link and a public page to accept (following the rule) or decline without logging in
- [x] ✅ Server: templates and starters Event Waiting List Joined, Event Waiting-List Offer (with the Accept link placeholder) and Event Waiting List Closed; joining the list sends Joined
- [x] ✅ Server: when an event starts, its waiting list is closed and those still waiting or offered are told no place came free, once
- [x] ✅ Client: the event window's Reservation Payment Rule beside the registration fee
- [x] ✅ Client: the public Accept page (event, people, fee, held until; accept with the rule's step, or no thanks)
- [x] ✅ Client: the customer's event page follows the rule (no online or reception choice)
- [x] ✅ Tests: each rule on registering and on accepting; joining the list charges nothing; accepting and declining from the link; a link after the offer ends; the Joined and Closed emails sent once; the list closed at the start
- [x] ✅ Server and client: a card chosen when joining the waiting list is kept with the entry (not charged) and offered first when accepting; the offer page lists saved cards; No thanks is a clear button
- [x] ✅ Server and client: a paid event always has registration and check-in; Price is section 5 and Places and registration section 6; Check in with the fee unpaid opens Checkout and paying checks them in; Pay now (on trial) takes the fee only; one To pay badge
- [x] ✅ Verify part 5b-2 live with the owner

#### 6.5.3 Part 5c: Late-cancel and no-show fees
- [x] ✅ Migration: evt_events late_cancel_fee_cents, late_cancel_hours and no_show_fee_cents (optional)
- [x] ✅ Server: a late cancellation refunds the registration fee less the late-cancel fee, or charges it when nothing was paid (saved card, else an open order); members admitted by their membership never charged
- [x] ✅ Server: No-show as for an appointment: nobody is marked automatically; once the event has ended, staff press No-show for someone who did not check in, with the no-show fee offered (paid events with a card held and nothing paid up front) and charged only if they choose
- [x] ✅ Server: staff cancelling decide whether the late-cancel fee applies (apply it, or waive it for a full refund), as with appointments
- [x] ✅ Client: the event window's late-cancel fee (with its hours) and no-show fee; repeating sessions copy them and "this and later" changes them
- [x] ✅ Client: who's coming: No-show after the event ends, with the fee choice as in the appointment window; the staff cancel choice
- [x] ✅ Tests: a late cancellation paid ($50 fee, $20 late-cancel fee: $30 refunded) and unpaid; a member never charged; no-shows marked only with check-in; a paid no-show not charged again; a no-show fee charged and waived for an unpaid person; staff applying and waiving the late-cancel fee
- [x] ✅ Client and server: who's coming has exactly the Bookings list's appointment buttons (the shared ActionBtn: Check-in, Cancel, No-show red when late, the same No-show window); Pay now, Copy check-in link and Transfer removed with their routes
- [x] ✅ Verify part 5c live with the owner

#### 6.5.4 Part 5d: Messages and job timing
- [x] ✅ Server: the check-in link in the confirmation, place-reserved and reminder emails of events with check-in, and a Check-in Link placeholder in those event templates and their starters (migration 216); the line is left out when the event has no check-in
- [x] ✅ Server: messages: confirmation on registering, reminders at the business's Appointment reminders times (`event_reminders` job every 15 minutes, each time sent once, reminders switch respected), and the change and cancellation notices, through the email queue with event email templates (Event Reminder, Event Message); the unfinished messages in event-communications.service.ts replaced; nothing sent for an event without registration
- [x] ✅ Server: the job that makes repeating events' sessions runs hourly and does each business's schedules once a night, from 02:00 in its time zone (`evt_schedules.nightly_run_on`), not once at 02:00 UTC; the waiting-list and reminder jobs run every 15 minutes
- [x] ✅ Client: Business Setup → Templates: the event email templates (confirmation, reminder, message for changes, cancellation, waiting-list offer), English and Spanish
- [x] ✅ Tests: each message queued once, and never for an event without registration; the sessions job runs once per business at its local night, across time zones (event-messages.test.ts)
- [x] ✅ Verify part 5d live with the owner and close stage 5

### 6.6 Stage 6: Customers (criterion 21; design 6.11)
- [x] ✅ Agreed with the owner (Dec 2026): events get the same "Copy widget snippet" as services, packages and memberships; the website part is the snippet on the business's own site (no CMS events block, the CMS pages are not shown publicly); products stay in-person only (gap 7)
- [x] ✅ Client: the customer's event pages: an event without registration says there is no need to register, just come, with no Register button (the server refuses a customer's registration for it); the event's payment rule now reaches the page, so a card is asked for when the rule takes one (the rest is already by business with the new place, capacity, free or paid and waiting list)
- [x] ✅ Server: public widget routes for events: the business's upcoming events (all, one category or one schedule's sessions) and one event as a visitor sees it; registering (and paying, holding a card, or joining the waiting list) as a signed-in customer with the same rules as the customer's pages
- [x] ✅ Client: the booking widget opens on events: a list of upcoming events by category (or a schedule's sessions), the event with its price, places left and number of people, sign in, register or pay, confirmation; an event without registration listed as "just come" with no button
- [x] ✅ Client: "Copy widget snippet" in the event window (one event; a repeating event's snippet opens its upcoming sessions) and on the Bookings page beside New Event (all events or one category); the widget script opens events from the same button attributes
- [x] ✅ Tests: what a visitor may see (the business's published upcoming events only), registering a free and a paid event from the widget, a card held, a full event's waiting list, no registration, a schedule's and a category's events (event-widget.test.ts)
- [x] ✅ Verify stage 6 live with the owner and close gap 6 (6 Dec 2026)

## 7. Retail inventory (Requirement 7)
- [x] ✅ Confirm current state (products and flat variants with SKU and price only; no stock, cost, supplier, reorder level or location; sales and refunds change no stock; AP not linked to products; no stock reports; COGS account unused)
- [x] ✅ Requirements agreed with the owner (15 Nov 2026): everything missing, plus quantity on hand while an order is put together; in-person sales only, no online orders or shipping
- [x] ✅ Design written (design 7)
- [x] ✅ Owner decided: never more than is on hand; a larger quantity is limited to what is on hand, the rest of the order is unaffected
- Build (design 7.6)
  - [x] ✅ Migration 180, stock service (movements, average cost), product fields and Stock tab, opening stock by count
  - [x] ✅ Sale and refund movements; quantity on hand and warnings at Checkout; order location; stock checked before a walk-in card is charged
  - [x] ✅ Adjust, count and transfer on the product's Stock card (migration 181 for transfers; owner, 18 Nov 2026: no separate Inventory page)
  - [x] ✅ Purchase orders, receiving, vendor bills (migration 182, account 1300 Inventory; Accounting > Purchase Orders and the order page; email to vendor or mark as sent; receive in parts; bill what was received)
    - [x] ✅ A purchase order line's quantity starts at the reorder quantity of the product (or variant) at the delivery location, else 1 (owner, 19 Nov 2026)
    - [x] ✅ A purchase order's bill is approved when it is created, ready to pay (owner, 19 Nov 2026)
    - [x] ✅ Purchase Order document type in Settings > Templates (owner, 18 Nov 2026); the vendor email uses it, with a built-in layout when there is no template; replies go to the business
  - [x] ✅ Low-stock notification (owner, 19 Nov 2026: an automated process sends a low_stock notification; the list itself is a report, below); accounting postings (migration 183: 5100 Inventory Adjustments, 3900 Opening Balance Equity; cost of sales with the order journal, returns, counts, adjustments, opening stock)
  - [x] ✅ Inventory reports (owner, 18 Nov 2026), a new Inventory category in Reports (owner, 19 Nov 2026) with the usual filters and export
    - [x] ✅ Stock on Hand & Value: as of today; grouped by location; product, variant, on hand, reorder at, cost price, average cost, stock value, retail price, retail value, margin and margin % (owner, 19 Nov 2026: no SKU, barcode, supplier, status or category)
    - [x] ✅ Low Stock: as of today; grouped by location; every item at or below its reorder level, with on hand, reorder level, reorder quantity, on order, cost price and reorder cost (owner, 19 Nov 2026)
    - [x] ✅ Stock Movements: From and To; grouped by location; every stock change with date, movement, reason, change, unit cost, value, on hand after and who (owner, 19 Nov 2026)
    - [x] ✅ Report screen: a report can be as of a date (shown, not chosen), always grouped (no Group by options), with hidden columns; headers top-aligned with their icons beside them; the column filter window is solid
  - [x] ✅ Requirement 7 brought in line with what was built (criteria 5 to 10; owner, 19 Nov 2026)
- [x] ✅ Verify live and close with the owner (Checkout stock limit, Stock card, purchase orders to bills, accounting entries, low stock and the inventory reports; closed 19 Nov 2026)

## 8. Staff mobile app (Requirement 8)
- [x] ❌ Moved to Phase 52 (Post-MVP Features), Requirement 1, with its tasks and notes (owner, 3 Dec 2026)

## 9. Video hosting and livestream (Requirement 9)
- [x] ❌ Moved to Phase 52 (Post-MVP Features), Requirement 2, with its tasks and notes (owner, 3 Dec 2026)

## 10. Payroll payout (Requirement 10)
- [x] ❌ Moved to Phase 52 (Post-MVP Features), Requirement 5, with its tasks and the current state confirmed in the code (owner, 6 Dec 2026)

## 11. Multi-language (Requirement 11)
- [x] ✅ Confirm current state and agree the model with the owner (24 Nov 2026; recorded in Phase 44 requirements)
- [x] ✅ Tracked: finished in Phase 44 (closed with the owner, 25 Nov 2026)

## 12. AI assistant and receptionist (Requirement 12)
- [x] ❌ Moved to Phase 52 (Post-MVP Features), Requirement 3, with its tasks and notes (owner, 3 Dec 2026)

## 13. Integrated phone (Requirement 13)
- [x] ❌ Moved to Phase 52 (Post-MVP Features), Requirement 4, with its tasks and notes (owner, 3 Dec 2026)

## 14. Tips (Requirement 14)
- [x] ✅ Confirm current state (no tip support; order total, charge, receipt, ledger, commission, payroll and refunds recorded in requirements.md)
- [x] ✅ Requirements agreed with the owner (19 Nov 2026): off by default; offered at Checkout; one payment; cash tips a setting; Tips Payable; split by service value or evenly, as the business chooses, changeable before payment; Tips report; card and other electronic tips included in the pay run of their period (owner, 19 Nov 2026), cash tips handed over at the time; refunds
- [x] ✅ Design written (design 14)
- Build (design 14.8)
  - [x] ✅ Migration 185, settings, tips service, Checkout tip panel and payment, receipt
  - [x] ✅ Journal, refunds, payroll, Tips report
  - [x] ✅ Suggested tips before tax (default) or including tax, a setting (migration 186); receipt items before tax with Tax and Tip lines, matching Checkout (owner, 22 Nov 2026)
  - [x] ✅ Tip pool for tips with no staff member on the order (migration 187): Accounting > Payroll > Tip Pool, shared by hand, by hours clocked in or evenly among staff clocked in; cash journal on sharing; Tip pool section in the Tips report (owner, 22 Nov 2026)
  - [x] ✅ The tip follows the order before payment (migration 188): a percentage tip is worked out again when lines, promo or credits change; a typed tip is kept; no lines, no tip; a split by hand is dropped when the staff change (owner, 23 Nov 2026)
  - [x] ✅ Tip slider at Checkout from no tip to the highest percentage, starting at the business's default; settings for the default and the highest (migration 189) (owner, 23 Nov 2026)
  - [x] ✅ A service paid at reservation shown at the visit, read only: tipped on, shared with its staff, not charged or posted again, on the visit's receipt with the earlier payment taken off (owner, 23 Nov 2026)
- [x] ✅ Verified and closed with the owner (23 Nov 2026)

## 15. Service add-ons (Requirement 15)
- [x] ✅ Confirm current state (no add-on support; extras are sold only as separate checkout lines)
- [x] ✅ Agree requirements with the owner (owner 23 Nov 2026: ad hoc and product add-ons, priced per service, no extra time, chosen by staff and online, charged on top of a membership or package unless the package includes them; changed 24 Nov 2026: added on the service like an option, a name, a description and a price, no product add-ons)
- [x] ✅ Design (design.md section 15, agreed with the owner 23 Nov 2026)

### 15.1 Add-ons and services
- [x] ✅ Migration 196: svc_addons, svc_service_addons, apt_booking_addons, order line link and 'add_on' type, package item add-on
- [x] ✅ Add-ons service and routes (list, create, edit, archive; what a service offers, with prices)
- [x] ✅ Service Details → Add-ons: rows like the options, Add Add-on (name, description, price), edit and delete; saved with the page's Save changes (owner, 24 Nov 2026; replaces an Offerings → Add-ons tab with a shared list and product add-ons)
- [x] ✅ Migration 197: each add-on on its service with its price; product columns and the per-service price table dropped

### 15.2 Appointments
- [x] ✅ Booking create and update with add-ons (checked against the service, name and price kept); history entries ("Add-ons: none → Hot stones")
- [x] ✅ Appointment window: add-on chips under the option (price, paid); changing the service drops what it does not offer and says so
- [x] ✅ Price quote and price summary lines

### 15.3 Checkout
- [x] ✅ Order lines for add-ons, taxed like the service, credited to the service's staff
- [x] ✅ Open order follows add-on changes; an add-on line removed at Checkout is taken off the appointment; paid at reservation: new add-ons on the visit's order
- [x] ✅ Journal and refunds for 'add_on' (Service Revenue); revenue, staff performance and commission count it with services; receipt

### 15.4 Packages
- [x] ✅ Package item can be an add-on (package screen, customer's Packages tab); benefit engine target 'add_on' (packages only, never a membership); an add-on line is paid from the appointment's package when it includes it, in the price shown while booking and at Checkout

### 15.5 Showing them
- [x] ✅ Calendar blocks and Bookings list ("Sport Massage +", the add-ons on hover; owner, 24 Nov 2026); appointment emails show the service with its add-ons (confirmation, reminder, change, cancellation)
- [x] ✅ Booking widget: add-ons after the option; summary and simulated payment include them

- [x] ✅ A paid add-on can be removed (owner, 24 Nov 2026): clicking it in the appointment window asks for the refund (to the payment, as account credit, or none with an alternative given) and a reason; refunded first, then taken off; recorded in the history (`PUT /v1/bookings/:id/addons/:bookingAddonId/remove`). The same from Checkout: a Remove button on each add-on line of "Paid at reservation" opens the refund choice; an order partly refunded still counts as paid (card, tip base, change rules, receipt)

- [x] ✅ Calendar blocks show "Sport Massage +" like the appointment list (the add-ons on hover); Service Details → Variants to the style guide: "Add variant", edit and delete buttons 44 by 44 with spoken labels (owner, 24 Nov 2026)

### 15.6 Close
- [x] ✅ Verify live and close with the owner (24 Nov 2026)

## 16. Customer self-service (Requirement 16)
- [x] ✅ Confirm current state (booking widget with simulated payment, My Bookings with cancel, events, personal links for forms and check-in; profile routes with no page; no account page, change password, reschedule, manage link, order or membership views)
- [ ] Agree requirements with the owner (which actions customers get, whether customers sign in or use personal links, how sign-in finds the business, rescheduling rules, real payment in the widget)
- [ ] Design
- [x] ✅ Build: two-way SMS and WhatsApp in the Inbox, unknown numbers as new leads, consent and STOP (Phase 43 part 7d, 10 Dec 2026)
- [ ] Booking reminders by SMS through the same connection (Requirement 4, criterion 4)
- [ ] Verify live and close with the owner

## 17. Starter templates (Requirement 17)
- [x] ✅ Confirm current state (no template is created for a new business; a missing template gives a bare email)
- [x] ✅ Agree requirements with the owner (24 Nov 2026: system templates in a Templates tab of System Configuration; businesses see them read only and duplicate to customise; used when a business has none of its own; the five plain-text customer emails get document types; other languages later)
- [x] ✅ Design (design.md section 17, agreed with the owner 24 Nov 2026)

### 17.1 System templates
- [x] ✅ Migration 198: sys_document_templates, the copy link on business templates, starter wording for every type (not active; worded so an empty phone or address reads well)
- [x] ✅ System template service and platform administrator routes; business routes to list the active system templates and duplicate one

### 17.2 Sending
- [x] ✅ selectTemplate falls back to the active system template when the business has none of its own; dates and times in emails now in the business's time zone (they were in the server's)
- [x] ✅ Five new document types in the catalog and the sending path (rescheduled, three event emails, task reminder); the reschedule notification queued with the full appointment data

### 17.3 Screens
- [x] ✅ System Configuration → Templates tab (the Document Templates editor in system mode)
- [x] ✅ Business Templates page: system templates read only (Preview, Duplicate into an inactive "Copy of …" opened in the editor); a note says which template the business's emails of the type use

- [x] ✅ Preview and Save at the top of the template editor too (owner, 24 Nov 2026)
- [x] ✅ System templates listed above the business's own
- [x] ✅ Lists at a set width on the left, the open template or form on the right (stacked on a narrow screen); the open row highlighted; Preview and Save at the top of the editor, only New Template above the list; opening another row with unsaved changes asks first (owner, 24 Nov 2026)

### 17.3a Forms, charts and check-in wording (owner, 24 Nov 2026: system templates are not limited to emails)
- [x] ✅ Migration 199: sys_form_templates (forms and chart templates), the copy link on business forms, sys_check_in_texts; starters: health intake, consent and waiver, treatment note (not active)
- [x] ✅ System Configuration → Templates offers the same 20 types as a business (Forms, Charts, Check-In added)
- [x] ✅ System forms and charts built with the business's form builder (no services or renewal, those are each business's); a business sees the active ones read only, with Preview and Duplicate (an inactive copy applying to nothing, opened in the builder)
- [x] ✅ Platform check-in wording: built-in, then the platform's, then the business's own; the business's screen shows the platform's wording as each piece's default

### 17.4 Close
- [x] ✅ Verify live and close with the owner (24 Nov 2026)

## 18. Appointment history (Requirement 18)
- [x] ✅ Confirm current state (status history recorded in most places but not shown; other edits not recorded; no source of a change; the automatic no-show records no person)
- [x] ✅ Requirements agreed with the owner (23 Nov 2026): a History section on the appointment, for staff who may see it, not for customers; older appointments show what was recorded
- [x] ✅ Design written (design 18)
- Build (design 18)
  - [x] ✅ Migration 192 (history columns, entries that cannot be changed), history service with who and where per request and per job
  - [x] ✅ Recorded: created, every status change, field changes before and after, payments; automatic no-shows with their rule
  - [x] ✅ History endpoint and the appointment's History section; anonymising
  - [x] ✅ Fixed with it: a payment no longer undoes a check-in (confirming applies only to a pending appointment)
  - [x] ✅ History shown as a table, one line per entry (owner, 23 Nov 2026)
  - [x] ✅ Long-term storage (migration 193): history of appointments past 12 months moved to file storage (S3), one file per appointment, read with the recent history (owner, 23 Nov 2026)
  - [x] ✅ Per-tenant schedule (migration 194): the tenant sets the run time, time zone and months on its Processes page; every tenant starts with it on (owner, 23 Nov 2026)
- [x] ✅ Verified and closed with the owner (23 Nov 2026)

## 19. Paying with a membership or package (Requirement 19)
- [x] ✅ Confirm current state (memberships read from the old mem_* tables, so not recognised; one package only, on the "Charged at reservation" step; nothing at Checkout; no usage counted; nothing given back on cancel)
- [x] ✅ Requirements and design written from the owner's description (15 Nov 2026)
- [x] ✅ Owner agreed the requirements and design, with tips on what a membership or package paid (criteria 10 and 11) (23 Nov 2026)
- Build (design 19.7)
  - [x] ✅ Migration 190 and benefits service (what covers; held, used, released), replacing the mem_* pricing reads
  - [x] ✅ Benefits endpoint; booking create and update hold the chosen benefit; cancel releases it
  - [x] ✅ New Appointment: Pay with membership or package, preselected; price box, payment step and quote follow it
  - [x] ✅ Checkout: benefit per line, change, used on completion; refund releases; receipt; tips on the normal price; Paid at reservation shows what paid
  - [x] ✅ Found in testing (23 Nov 2026): packages sold at Checkout given to the customer (migration 191); customer Packages tab; no payment step or card when a membership or package pays; default order (membership, then earliest-expiring package); only usable ones listed; allowances counted on the appointment's day; appointment's service line kept at Checkout and services addable
- [x] ✅ Verified and closed with the owner, including tips on what a membership or package paid (23 Nov 2026)

## 20. Features per business, set by the tenant (Requirement 20)
- [x] ✅ Confirm current state (flags set for the whole platform on Configuration > Feature Flags; a tenant override table and API exist with no screen; no business level; most server routes do not check flags)
- [x] ✅ Agree requirements with the owner (6 Dec 2026): the main menu and the Offerings tabs as the first list; four levels (platform, tenant, business, the business's own choice); Apply lists for many tenants or businesses; what is in force carries on; today's tenants and businesses keep everything; pricing later
- [x] ✅ Design (design 20)
- [x] ✅ Migration 217: modules on the feature list, the tenant and business levels, today's tenants and businesses kept as they are (the seed too)
- [x] ✅ Server: the modules service (what a business uses, the levels, the Apply lists, the audit trail), the routes (`/v1/modules`), and refusing new use of a module that is off (`requireModules`)
- [x] ✅ Client: Feature Flags with the modules and Apply (tenants); the Features tab of the tenant's window; Tenant Settings > Features with Apply (businesses); the Features tab of the business's window; Settings > Features for the business
- [x] ✅ Client: menus, dashboard, Offerings tabs, Checkout, the customer's pages and the booking widget follow the modules in use; a screen of a module not in use is not opened by its address
- [x] ✅ Tests: the four levels, Apply setting exactly the ticked list, taking away and giving back, what carries on, refused new use, new tenants and businesses start with none (modules.test.ts, moduleRegistry.test.ts)
- [x] ✅ Verify live and close with the owner (7 Dec 2026)
## 21. Open items raised along the way
- [x] ✅ Decided (owner, 3 Dec 2026): no minimum notice or booking-ahead limit at all. A customer booking online can book any free time, like staff (walk-ins take the first free time; some businesses book repeat visits months ahead). The two service settings (2 hours, 30 days, never on a screen in use) removed with their checks (migration 202), and the unused /services/new page deleted
- [x] ✅ Removed the minimum-notice and booking-ahead limits (availability, booking, booking rules, service API, seed and export, migration 202, tests) and the unused /services/new page; one request for booking times covers at most 92 days (a guard on the work, not a booking limit)
- [x] ✅ Decided (owner, 3 Dec 2026): the chart feature is called "Service record" for every business (Spanish "Registro de servicio"); every label, message and role hint renamed in English and Spanish (the Spanish used to say "gráfico", a graph); Chart of Accounts in Accounting unchanged. Code names (charts tables, routes, permissions) unchanged
- [x] ✅ Decided (owner, 3 Dec 2026): every staff role sees and uses the Inbox (role-based security to be designed later); technicians, therapists and trainers can be assigned and mentioned; the Inbox settings stay with owners and managers, and which roles are told about each event stays in Settings → Inbox
- [x] ✅ Decided and built (owner, 3 Dec 2026): Settings → System → Reminders; Add reminder adds a row of so many hours or days before the appointment, any number of them, or none (no reminders); no limit on how many or how far ahead; until the business saves its own the tenant's or the standard 24 and 2 hours apply; saving redoes the queued reminders of upcoming appointments without repeating one already sent (GET/PUT /admin/businesses/:id/reminders; tests/reminder-times.test.ts)
- [x] ✅ Removed the hidden 08:00-20:00 hours of a service without an availability rule; such a service now follows the location hours, staff availability and resources. Opening hours now also apply to services without staff (they were only checked with the staff)
- [x] ✅ Availability checks aligned (14 Nov): when a time can be booked, location hours, the service's own availability rules, staff availability and resource schedules are all checked, both in the booking times offered and when a booking is saved; nothing set up for a location, staff member, resource or service means no limit; a resource marked Available 24/7 ignores its schedule (closures still apply); a closing time of 23:59 counts as the end of the day
- [x] ✅ The server test of the automatic no-show was limited to its own business (it had marked bookings of the real business as No-Show; four were restored)
- [x] ✅ Fixed (owner, 3 Dec 2026: the tests clean up after themselves, no separate test database): tests/helpers/cleanup.ts removes a test's businesses, tenants, users and customers with everything that points at them (from the database's foreign keys; never the seed tenant, business or fixed-id users); 65 test files call it when they finish; tests that borrowed another file's customer or business use their own or the oldest one. A full run now leaves nothing behind. One-time clean-up after a backup (daystream_dev-2026-12-02T10-36-22.dump in the user's daystream-backups folder): the 74 old test businesses (removed by the tests' own clean-up on their first run) and 22 test tenants; kept: Spain DMA SRL, Sally's Locks, Transcend Health, DayStream and the US-* tenants. Left: 17 fixed-id test staff logins the tests create again on every run
- [x] ✅ Decided (owner, 3 Dec 2026): late appointments stay manual (staff mark No-Show, helped by the red button after 15 minutes); nothing is marked automatically
- [x] ✅ Appointments that were never finished stay in the staff Appointments pane of Bookings even when they are in the past, in the same list in date order (no separate group), so staff can see and clear them up: everything before the chosen days that is not completed, cancelled or a no-show (GET /bookings open_before, staff only)
- [x] ✅ Verify live with the owner: Appointment reminders setting; earlier unfinished appointments in the Appointments pane (verified 3 Dec 2026; the owner cleared up the appointments that had dropped off the list)
- [x] ✅ Two orders were created when Checkout opened (the page loaded twice in development, and two orders made at once got the same number): Checkout reuses an order being created, and the server numbers orders and opens a booking's checkout one at a time
- [x] ✅ Reports page: each person puts the report categories in their own order by dragging a category by its handle (or with the keyboard), saved on their profile and used every time; Reset order goes back to the standard order (owner, 19 Nov 2026; migration 184, usr_preferences)
- [x] ✅ Reports category order verified live with the owner (19 Nov 2026)
- [x] ✅ Bills could not be paid: every bill starts as draft and payment needs it approved, but the Bills tab had no Approve. Bills now have Approve (draft, pending, or overdue and never approved), then Record Payment; an approved bill past its due date (overdue) can still be paid. A form's error on the Accounting page shows on its own line under its buttons
- [x] ✅ Considered addressed by the owner (19 Nov 2026), no clean-up: the extra open Checkout orders left by the duplicate-order bug in the development data (176 orders across all dev businesses share an order number with another, back to ORD-2026-0004; 110 are open, many with a line on them)
- [x] ✅ Duplicate purchase orders from the Save draft bug: PO-0003 to PO-0006 cancelled by the owner; PO-0001 (a copy of PO-0002) cancelled (owner, 19 Nov 2026)

## 22. Clean-up of the booking workflow (after the New Appointment and calendar changes)
Not gap work: fixes found while testing the booking workflow (owner, 14 Nov 2026).
- [x] ✅ Reservation Payment Rule on the service (Service Details: Not required / Taken but not charged / Charged at reservation; migration 178)
- [x] ✅ No card required: New Appointment skips the payment step; the button reads Save reservation
- [x] ✅ Renamed to Reservation Payment Rule
- [x] ✅ Card required (option A, owner 14 Nov 2026): card step in New Appointment (saved cards or a new one, customer agreement, nothing charged); card stored on the booking (migration 179) and checked on the server; walk-ins need no card; Checkout offers the booking's card first; a no-show fee uses it first; the calendar's quick popup sends these services on to the full window
- [x] ✅ Adding a card opens the card form at once (no Continue button), in New Appointment, Checkout and Take payment
- [x] ✅ A stored Stripe customer that does not exist in the connected Stripe account is replaced when a card is added (it came with imported test data and stopped every new card for that customer)
- [x] ✅ Verify Reservation Payment Rule live with the owner (No card required, Card required): verified 26 Nov 2026, all three rules; when a card is required the payment step offers the card on file or a new card
- [x] ✅ No-show fee at the owner's discretion (owner, 23 Nov 2026): the No-show dialog (Bookings list and appointment window) shows the fee and the card it would go to, or that there is no card on file, with Charge or No charge; after marking, staff are told what happened (charged to which card, not charged and why, waiting as an open order with Collect now); a waived fee is recorded in the history and on the no-show record (criteria 10 and 11). It used to say "charged to their card on file" when there was none and report nothing
- [x] ✅ No No-show on a walk-in (owner, 23 Nov 2026): the button is not shown on the Bookings list or in the appointment window, the server refuses it, and both automatic no-show functions skip walk-ins (criterion 12)
- [x] ✅ No-show on an appointment reserved with a membership or package (owner, 23 Nov 2026): charged to it, never to a card (the held allowance is used; a package use is noted "No-show"); No charge gives it back; the dialog names the membership or package (criterion 13)
- [x] ✅ Verify the No-show dialog live with the owner (card on file, no card, No charge, package or membership, no button on a walk-in): verified 26 Nov 2026, along with the No-show button turning red once the appointment is overdue
- [x] ✅ Removed the imported sample cards and Stripe customer ids of Transcend Health that do not exist in the connected Stripe account (owner, 26 Nov 2026): each checked against Stripe first; 4 still left (James Miller's Visa, Sofia Blanco's Mastercard, David Vance's ACH and George Kerr's SEPA account) marked removed, Sofia Blanco's Stripe customer id deleted; no booking held them; development data only, by a one-off script
- [x] ✅ Paying or holding while booking is by card or bank account (SEPA / ACH direct debit) only: the payment step offers Card on file, New card and Bank account (saved, or added through the direct-debit form); Cash, Check, Gift card, Other and Pay later are only at Checkout (refused by the server too). The old "Bank transfer" tile was a free-text reference, not a direct debit, and is gone. Card required accepts a saved bank account as well as a card
- [x] ✅ One step 4 for "Taken but not charged" and "Charged at reservation": what it costs on the left; on the right Card on file, New card and Bank account, a new card or bank account entered in place (a walk-in's new card still opens the card form after Confirm)
- [x] ✅ New Appointment shows the price (lines, tax, total, and when it is paid) as soon as a service and option are chosen, for every Reservation Payment Rule; it follows the customer (member prices), option and number of people. Add-ons (gap 15) will add lines here
- [x] ✅ A walk-in can only be booked for today: New Appointment offers only today once Walk-in is chosen, the calendar's quick popup refuses a walk-in on another day, and the server refuses it (also when a booking on another day is changed to a walk-in)
- [x] ✅ Check-out of an appointment paid at reservation: opens an order for anything else sold at the visit (no service line), noting the order that paid the service; with nothing added, Finish appointment completes it. It used to refuse ("already been checked out") and left the appointment in progress
- [x] ✅ A receipt for every payment, at the time and later: the booking payment step ends on Paid with Print and Email receipt; an appointment lists its payments with their receipts; the Payments page's payment detail has Print and Email receipt. Checkout (receipt page), Record payment (Email / Print) and the customer's Billing tab already had them
- [x] ✅ A walk-in's new card: the card field opens when New card is pressed, like everyone else's; it is charged once (never saved) on Take and confirm, and a declined card can be tried again on the same booking
- [x] ✅ The calendar has New Sale and Orders again (page header, as on the list)
- [x] ✅ One New / Edit Appointment screen, always the page (/bookings/new, /bookings/:id/edit): the calendar no longer opens it as a window; closing or saving goes back where it was opened from (the calendar on the same day, view and columns, or the list) with the saved message
- [x] ✅ Calendar and New / Edit Appointment on the design system: font sizes, weights, spacing, corner rounding, shadows and buttons from the standard tokens (they were fixed pixel values copied from the design mock); no fixed colours left
- [x] ✅ Verify Charged at reservation and Taken but not charged live with the owner: verified 26 Nov 2026 with the Reservation Payment Rule check
- [x] ✅ Decided (owner, 26 Nov 2026): an Update payment button at the bottom of a saved appointment changes how it will be paid: card on file, new card, bank account (SEPA / ACH) or a membership or package, in any direction; the membership or package choice moves out of Edit Appointment into Update payment (New Appointment keeps it); not offered once the appointment is paid (Charged at reservation: cancel, refund and book again), with Checkout open, after it ends, or for a walk-in
- [x] ✅ Update payment: server (GET and PUT /bookings/:id/payment: what pays now and whether it can change; the change to a card, bank account, membership or package, the card let go or the held use given back; recorded in the appointment's history as Payment); tests/appointment-payment.test.ts
- [x] ✅ Update payment: the button and panel in Edit Appointment (Card on file, New card, Bank account, Membership or package; the customer's agreement for a card or bank account; saved at once); the membership or package chooser taken out of Edit Appointment
- [x] ✅ Verify Update payment live with the owner (card to card, card to membership or package, membership or package to card, bank account, not offered when paid): verified 2 Dec 2026; the appointment's actions (Update payment, Cancel appointment or Mark as no-show) moved into the bottom bar beside Cancel and Save changes

---

**Status**: 🟡 In Progress — gaps 1, 2, 3, 6, 7, 11, 14, 15, 17, 18, 19 and 20 complete, and the open items (21) and booking clean-up (22) closed; gaps 8, 9, 12 and 13 moved to Phase 52 (post-MVP; owner, 3 Dec 2026), and gap 10 (owner, 6 Dec 2026); gaps 4 (two-way SMS and WhatsApp) and 5 (book-and-pay links) wait for the owner's talk with David; gap 16 (customer self-service) open and next
**Dependencies**: Phase 47, Phase 21, Phase 44, Phase 15, Phase 28
