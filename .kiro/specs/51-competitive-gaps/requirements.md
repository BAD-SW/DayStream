# Phase 51: Competitive Gaps - Requirements

## Overview

DayStream was compared feature by feature with MangoMint (front-desk and clinical depth for salons, spas and med-spas) and Momence (class-centric booking, marketing and content for studios) in `docs/COMPETITIVE_COMPARISON_MANGOMINT_MOMENCE.md`. This phase specifies the capabilities DayStream lacks or has only in part. Each requirement records the gap's current state (checked against the code when this phase was opened) so work starts from what exists, not from the snapshot.

The acceptance criteria below set the capability each gap must reach. They are refined, and a design is written, when a gap is started; the owner decides when a gap is closed.

## Goals

- Close the gaps that cost DayStream deals against MangoMint and Momence
- Build each gap on what DayStream already has rather than alongside it
- Keep one record of every gap, its state and where it is being finished
- Keep DayStream's advantages (flat all-in pricing, franchise layer, CMS) intact while doing so

## Requirements

### Front desk and clinical

#### Requirement 1: Forms, Waivers and E-Signature

**User Story**: As a business owner, I want customers to complete intake forms, health questionnaires and waivers online and sign them before their first visit, so that I have their consent and history on file without paper.

**Current state**: ✅ Complete, closed with the owner (3 Dec 2026); the description below is what was there before. Scaffolding only. Customers can have uploaded files (`cus_documents`, no type or signature), free-text notes, and the website has a contact form (`web_form_submissions`). No form builder, no form definitions, no signatures. Files go through one storage service whose S3 backend is not implemented, so all files are on local disk. Anonymisation clears name, email and notes but leaves uploaded documents and their files, the photo, personal-data export files and activity text.

**Agreed with the owner**: forms are each business's own (no franchise-level forms); what a form contains and when it is used depend on the business (information gathering, liability release and so on); a missing form never blocks a booking or check-in, collecting it is staff's responsibility; any staff member may see completed forms for now; businesses write their own language versions; the stored PDF is the record (answers are not kept as data); both local and S3 storage must work, chosen on Configuration > Storage; existing files are moved once into the new folder structure (a real deployment starts with new files only).

##### Acceptance Criteria

1. THE system SHALL let a business build forms on Business Setup > Templates, as a Form template type alongside the existing document templates, with headings and text plus the fields: short and long text, single and multiple choice, date, yes/no, an "I agree" checkbox and a signature line.
2. THE system SHALL let a business keep several forms, mark each active or inactive, duplicate them, and create language versions of a form, with the customer shown the version in their language where one exists.
3. THE system SHALL let a business say when a form applies (for example for certain services, before a first visit, or again after a period) and SHALL show staff, on the customer's profile, booking and check-in, which applicable forms are missing or out of date. THE system SHALL NOT block a booking or a check-in because a form is missing.
4. THE system SHALL let a form be completed on a tablet or other device in the business (staff open the form for the customer and hand the device over), from a secure link sent to the customer's phone or email before a visit, or by staff on the customer's behalf.
5. THE system SHALL, where a form has an "I agree" checkbox and signature line, require both before the form can be submitted, and SHALL record the date and time, device and network address, and the form version signed.
6. THE system SHALL store each completed form as a PDF of exactly what was completed and signed (questions, answers, signature, date, form version) in the platform's file storage, in a folder structure separated by tenant, business and customer, and SHALL keep in the database only a reference to it and its status, not the answers. (Keeping answers as structured data as well is a possible later addition, not part of this gap.)
7. THE system SHALL show completed forms on the customer's profile, read-only, and SHALL let staff print a completed form or email a copy to the customer on request.
8. THE system SHALL, when a customer is anonymised, delete their completed forms and stored form documents, together with their uploaded documents and files, photo, personal-data export files and the personal details in their activity history; and SHALL, when a customer is deleted, delete all their stored files. In both cases THE system SHALL remove the customer's folders as well as the files, and SHALL never leave an empty folder behind when a file is deleted.
9. THE system SHALL store files where the platform's Storage configuration (Configuration > Storage) says: on the local file system or in an AWS S3 bucket, both fully working, so features can be tested locally before deploying to AWS. Changing the setting SHALL take effect without restarting the server, and Test Connection SHALL prove the location can be written to, read from and deleted from.
10. THE system SHALL keep the S3 secret key encrypted and SHALL NOT send it back to the browser once saved.
11. THE system SHALL lay out every stored file in a folder structure separated by tenant and business (and customer, for customer files), and SHALL move existing files into that structure once, updating the references to them, so no file is lost.

#### Requirement 2: Treatment Charting

**User Story**: As a therapist or practitioner, I want structured treatment notes per session, so that I can record what was done and see the customer's history at the next visit.

**Current state**: ✅ Complete, closed with the owner (3 Dec 2026); the description below is what was there before. Not started. Customer notes are encrypted free text with an optional category. They can be added and deleted but not edited, are not linked to a booking, delete permanently without an audit entry, and show "sensitive" notes only to the business owner and manager (a fixed list of role names, not a permission). Nothing in the system records a clinical session, a sign-off or an amendment. Reception, therapist and trainer share one "Staff" permission set, and there is no screen to change a role's permissions. The only read that is audited today is a sensitive note.

##### Acceptance Criteria

1. THE system SHALL let a business define chart templates (for example SOAP or a treatment record) built from the same field types as forms (headings, write-in answers, yes/no, choices, checkbox tables and dates).
2. THE system SHALL let staff complete a chart against a booking, or standalone from the customer profile, and SHALL show the customer's previous charts at the next visit.
3. THE system SHALL let a service name a default chart template, which is suggested when staff open a booking for that service.
4. THE system SHALL restrict charts to roles holding a clinical permission (business owner, manager, therapist and trainer by default, not reception), and SHALL refuse access to every other role.
5. THE system SHALL log every view, creation, sign-off and amendment of a chart, and SHALL refuse the action if the log entry cannot be written.
6. THE system SHALL store a chart's answers encrypted so they can be shown in the app, and SHALL produce a PDF when the chart is signed off.
7. THE system SHALL let the practitioner sign off a chart with one action that records their name and the time, and SHALL lock the chart from then on.
8. THE system SHALL let any user with chart access add a dated amendment to a signed-off chart, keeping the original visible and unchanged.
9. THE system SHALL keep charts out of the customer's own view.
10. THE system SHALL remove a customer's charts when the customer is anonymised or deleted, as it does for forms.
11. THE system SHALL leave existing customer notes unchanged by this requirement.

#### Requirement 3: Virtual Waiting Room

**User Story**: As a customer, I want to tell the business I have arrived from my phone and be told when to come in, so that I don't queue at the desk.

**Current state**: ✅ Complete, closed with the owner (3 Dec 2026); the description below is what was there before. Partial. Kiosk, QR and phone-link check-in (with forms), reception check-in, walk-ins and no-show handling are built. Missing: a waiting list for staff (the Bookings page shows only a status badge), a "ready for you" message, an alert to the practitioner and front desk when someone arrives, and a way to mark a session as started (the "in progress" status exists but nothing sets it). The staff Check-in button on the Bookings page skips the check-in window rules and writes no check-in record, so it differs from the kiosk and the phone link. The Bookings page lists every appointment with no date range.

##### Acceptance Criteria

1. THE system SHALL let a customer check in for today's booking from a link on their phone.
2. THE system SHALL show staff who is waiting, since when, and for which booking.
3. THE system SHALL let staff send the waiting customer a "ready for you" message on the customer's channel.
4. THE system SHALL tell a customer who checks themselves in (on the kiosk, by QR code, or from their phone) which forms they still have to complete for the booking, and let them complete those forms there and then.
5. THE system SHALL NOT stop a customer from checking themselves in because a form is outstanding; staff still see the outstanding forms for that customer in the waiting list and at the desk.
6. THE system SHALL identify a customer at the front-desk kiosk by the phone number or email address on their booking, or by scanning their booking's QR code, and SHALL NOT identify anyone by name.
7. THE system SHALL refuse to guess when more than one person matches the phone number or email address, and SHALL send the customer to the front desk instead.
8. THE system SHALL show the customer a list of all the forms that apply to their visit, with a tick beside each completed form and a button beside each form still to complete.
9. THE system SHALL put a personal check-in link in each appointment reminder email, so a customer can check in and complete forms from their own phone without a login.
10. THE system SHALL let staff copy the same personal check-in link for any appointment.
11. WHEN nothing is scheduled for a customer today but they have other appointments in the next 60 days, THE system SHALL say so at the kiosk, list those appointments by service and date and time, and send the customer to the front desk, because an appointment may have been moved without the calendar being updated.
12. THE system SHALL let staff register, list, switch off, switch back on and delete kiosks from the business Settings, and show a registered kiosk's link again whenever they need it.
13. THE system SHALL keep a switched-off kiosk's key on its tablet, so the tablet works again as soon as it is switched back on.
14. THE system SHALL check a customer in from the staff Check-in button by the same rules and with the same check-in record as the kiosk and the phone link, and SHALL let staff check in before the earliest check-in time after a confirmation that records the override. THE system SHALL NOT refuse a customer for arriving late, and SHALL show how late they were; a reset SHALL cancel the check-in so the customer can be checked in again.
15. THE system SHALL show staff a Waiting list panel at the top of the Bookings page, limited in height and scrolling, listing each customer who has checked in and not yet started, with the service, the practitioner, how long they have waited, and any forms still to complete, walk-ins included.
16. THE system SHALL show the Bookings page's appointments in a second pane limited by a date range that starts as today.
17. WHEN a customer checks in, THE system SHALL alert the booked practitioner and the front desk in the app, and SHALL let the business choose which roles are alerted and whether they are also emailed.
18. WHEN staff mark a waiting customer ready, THE system SHALL change that customer's phone page and kiosk screen to "Please come in", email them, and update the phone page without the customer refreshing it.
19. THE system SHALL let staff start a session for a checked-in customer, SHALL record when it started, SHALL remove the customer from the Waiting list, and SHALL show on the customer's screen that the session has begun.
20. THE system SHALL put the customer's personal check-in link in the appointment confirmation email through a Check-in Link placeholder in the appointment template, and in each appointment reminder.
21. THE system SHALL queue appointment reminders automatically for confirmed appointments, at the lead times the business chose (24 and 2 hours by default), SHALL never queue the same reminder twice, and SHALL replace reminders for an appointment that was moved and drop those for one that was cancelled.
22. THE system SHALL fill the Add to Calendar placeholder with Google and Outlook links, and SHALL attach a calendar invite (.ics) to the email when the template uses that placeholder.
23. THE system SHALL let a business write an Appointment Reminder template, separate from its Appointment template, with a placeholder for how long is left before the appointment, and SHALL send the reminder through that template; until the business has one, THE system SHALL send a plain reminder that still carries the check-in link.
24. THE system SHALL show every word on the customer check-in screens (the phone page, the kiosk and the list of forms) in the customer's language, from wording held for each supported language and not written into the screens, and SHALL let a business replace any of that wording, per language, without affecting the rest.
25. THE system SHALL email a waiting customer the same "ready for you" wording the check-in screens show, in the customer's language, so the business keeps one set of wording for the screens and the email.
26. THE system SHALL let a business choose which screen Bookings opens on for staff (the calendar, or the list with the Waiting list), SHALL let each staff member's profile choose differently or follow the business setting, and SHALL keep the other screen one click away.

### Messaging and booking

#### Requirement 4: Two-Way SMS and WhatsApp

**User Story**: As front-desk staff, I want to text and WhatsApp customers and read their replies in the Inbox, so that I reach them where they answer.

**Current state**: Partial. The Inbox (Phase 47, designed by David) is built for email and in-app messages, with assignment, notes and notifications. SMS and WhatsApp are rejected as "not connected yet"; no messaging provider is integrated (mock adapters only). Phase 47's documents lag the code. Before this gap's design, what the Inbox does today is written up for the owner, and the design is agreed with David as the Inbox's designer.

##### Acceptance Criteria

1. THE system SHALL send and receive SMS and WhatsApp messages through a connected provider and show both directions in the customer's Inbox conversation.
2. THE system SHALL match an inbound message to the customer by phone number, and SHALL hold unmatched messages for staff to assign.
3. THE system SHALL respect each customer's channel consent and the provider's opt-out keywords.
4. THE system SHALL use the same connection for booking reminders and campaigns, not only the Inbox.

**Owner's direction (15 Nov 2026, to agree with David)**: reminders go by email (perhaps SMS later). The email carries links for the customer to reply by email, by WhatsApp (a click-to-chat link to the business's number with a reference filled in) or by SMS (a text link, for phones), and the reply lands in the Inbox. Because the customer starts the conversation, WhatsApp needs no approved templates for these replies (free-form within 24 hours of the customer's last message); business-initiated WhatsApp would. Needs: a provider account and number per channel (monthly and per-message costs, and registration in some countries such as US 10DLC), inbound email into the Inbox (not built), and a decision on whether DayStream holds one account or each business connects its own.

#### Requirement 5: Book-and-Pay Links

**User Story**: As front-desk staff, I want to send a customer a link that books a specific service and takes payment in one step, so that a conversation turns into a paid booking without a call.

**Current state**: Not started. Confirmed in the code:
- The booking widget (Phase 38) can only be opened on a service, needs the customer to sign in, and its payment is simulated (no money is taken, and no order is created).
- Stripe is connected per business and can take a one-time card payment, but only from staff screens (Checkout and the New Appointment payment step).
- The New Appointment payment step offers card, cash, transfer, gift card, other and Pay later; there is no option to send the customer a link.
- Personal links exist for forms (a secure, single-use link with an expiry, sent by email) and check-in, which a book-and-pay link can follow. Neither records when a link was opened.
- There are no deposits, no per-booking price change, and nothing cancels an unpaid booking that was never paid.
- SMS and WhatsApp are not connected (gap 4); only email can be sent today.

##### Acceptance Criteria

1. THE system SHALL let staff create a link for a customer with the service, and optionally the time, staff member and price, already chosen.
2. THE system SHALL send the link by SMS, WhatsApp or email from the Inbox or the customer's profile.
3. THE system SHALL let the customer confirm and pay in as few steps as the payment requires, and SHALL show staff when the link was opened, completed or expired.
4. THE system SHALL let a business set a Reservation Payment Rule on each service: Not required for reservation, Taken but not charged for reservation, or Charged at reservation (payment being a card or a bank account by direct debit). Existing and new services start as Not required.
5. WHEN a service needs no card, THE system SHALL save the reservation without a payment step.
6. WHEN a service requires a card, THE system SHALL require staff to attach one of the customer's saved cards, or add a new one, before the reservation is saved, SHALL record that the customer agreed to the card being kept and charged after the service and for a no-show or late-cancellation fee, and SHALL charge nothing at that time.
7. WHEN a service requires a card, THE system SHALL NOT ask a walk-in for one, because the customer is already at the business.
8. THE system SHALL offer the reservation's card first at Checkout, for the final total including anything added, SHALL let staff choose another card or method there, and SHALL charge a no-show fee to the reservation's card before any other saved card.
9. WHEN a customer is not present to give a card, THE system SHALL let staff send the customer a link to give it (the book-and-pay link of this requirement).
10. WHEN staff mark an appointment as a no-show and its option has a no-show fee, THE system SHALL show the fee and the card it would be charged to, or say that there is no card on file, and SHALL let staff choose to charge the fee or not charge it (the fee is at the owner's discretion; the amount is the option's).
11. WHEN a no-show fee is not charged, THE system SHALL tell staff why (waived, no card on file, or the card declined), SHALL keep an unpaid fee as an open order to collect at Checkout, and SHALL record a waived fee in the appointment history and on the no-show record.
12. THE system SHALL NOT offer No-show on a walk-in appointment (one with no customer), SHALL refuse to mark one as a no-show, and SHALL leave walk-ins out of any automatic no-show, because the customer is already at the business.
13. WHEN an appointment reserved with a membership or package is marked as a no-show and its option has a no-show fee, THE system SHALL charge the no-show to that membership or package (using the allowance held for the appointment) and SHALL NOT charge a card; WHEN staff choose not to charge it, THE system SHALL give the allowance back (owner, 23 Nov 2026).

### Classes and retail

#### Requirement 6: Scheduled Events (Classes and Events)

**User Story**: As a business, I want anything I schedule (a class, a workshop, yoga in the park, a weekly 5K run) to be one kind of event, on the same calendar as appointments, set up event by event, so that staff run the whole day from one screen and customers can join.

**Current state**: ✅ Complete, closed with the owner (6 Dec 2026); the description below is what was there before. Partial, confirmed in the code (3 Dec 2026). Events (Phase 14) have registrations with capacity and group size, ticket tiers paid as real orders (online or at reception, with tax and refunds), a waiting list, check-in and a recurring-template generator. But events belong to the tenant, not a business; they are not on the Bookings calendar and block no staff or resource time; recurring sessions are generated by hand 90 days at a time without tickets or staff; packages, passes and membership credits cannot pay for them; waiting-list offers, reminders and preparation messages are not sent; a staff cancellation refunds nothing; no-shows are marked by hand. Their staff screens are a separate Events page built apart from the rest of the application. Separately, a service has a Booking Type (individual, shared, group, resource) made before events existed.

**Appointment or event (owner, 3 Dec 2026)**: an appointment is something a customer asks for: the customer (or staff on their behalf) requests a service at a time that suits them. An event is something the business starts: it sets the time and place and invites customers to take part. That is the difference between them; everything else (staff, resources, capacity, price, repeating) can apply to either.

**Transition**: everything that exists today is test data (owner, 3 Dec 2026), so nothing is converted: existing events and their registrations may be removed or recreated as the new feature needs. Services keep their Booking Types, Group included (owner, Dec 2026).

##### Acceptance Criteria

Services (appointments)

1. THE system SHALL keep a service's Booking Type (Individual, Shared, Group, Resource) and SHALL show a short definition of each type in a help option next to the Booking Type label where it is chosen. THE system SHALL need a staff member for a service only when Requires Dedicated Staff is ticked (unticked: no staff member), whatever its type. THE system SHALL limit the people booked at the same time both by the service's Max Capacity and by the capacity of the resource named in its availability rules, across every service using that resource.
2. THE system SHALL treat an appointment as requested by a customer (or by staff on their behalf) at a time that suits them, and an event as started by the business at a time and place it sets, to which it invites customers.

An event, defined event by event when staff create it

3. THE system SHALL let staff create an event from the Bookings page with a New Event button, giving it a title, a date, a start and end time, and a category.
4. THE system SHALL let an event have no staff, one or several staff members; each assigned staff member's time is taken by the event.
5. THE system SHALL let an event take place at one of the business's locations, optionally using resources from Business Setup (such as a room, whose time is then taken), or at an outside place that is only named (such as a park).
6. THE system SHALL let an event have a capacity or no limit on the number of people. An event that uses a resource with a capacity SHALL take at most as many people as that resource holds (with several resources, the one that holds the most) and SHALL NOT be without a limit; staff can set it lower (owner, Dec 2026).
7. THE system SHALL let each event say whether registration is required. Without it, people can simply come; staff can still record who came, or how many, to keep track of attendance. THE system SHALL let each event say who can register: everyone, members only (an active membership at the business) or first-time customers (no earlier visit or purchase there); a customer who may not register SHALL be told why, while staff can still register them (owner, Dec 2026).
8. THE system SHALL let each event say whether people check in. With check-in, each person is checked in when they arrive (from the event's list of who is coming, the business's check-in screens or the kiosk), which is also where anything still to pay is taken; without it, nobody is asked to check in. Check-in goes with registration and payment: an event that takes payment at the door needs check-in, and the setting starts on for an event that requires registration or payment, which staff can change.
9. THE system SHALL let an event be free or charge a registration fee per person, with no other prices or pricing rules; a fee SHALL be paid with the business's payment methods (online when registering, at reception or at Checkout, including at the door), and a promo code SHALL apply to it as to any other sale. THE system SHALL let a membership plan include event admission: an active member SHALL register for the business's paid events without paying for themselves, while the other people they register pay the fee. A paid event SHALL need a fee above zero to be published. THE system SHALL call the payment a registration fee, never a ticket.
10. THE system SHALL let an event repeat (for example weekly on several days), until a date, for a number of times or with no end, creating each session ahead of time with the event's settings; staff SHALL be able to change or cancel one session or that session and all later ones.
11. THE system SHALL let a business keep its own event categories, used for reporting and filtering, in place of event types; there SHALL be no difference between a class and a workshop.
12. THE system SHALL keep every event in one business, seen and managed only by that business's staff and offered only to its customers.

One calendar

13. THE system SHALL show events on the Bookings calendar together with appointments, in each of its views, on the calendar of each staff member assigned and with the place and the number registered.
14. THE system SHALL NOT offer an appointment time over an event's assigned staff or resources, and SHALL warn staff when an event they create or change clashes with an appointment or another event.
15. THE system SHALL open an event from the calendar in its own window, where staff see and change its details, registrations, waiting list, check-in and messages, and cancel it.
16. THE system SHALL have no separate staff Events page; customers keep their event pages until events are offered in the booking widget.

Running an event

17. THE system SHALL let staff register a customer, check people in from the event's list of who is coming and from the business's check-in screens, and take payment at the door.
18. THE system SHALL offer a place that opens on a paid event to the next person on the waiting list automatically, tell them, hold the place for the time the event sets, and offer it to the next person if they do not take it; on a free event THE system SHALL give the place to the next person at once and tell them. THE system SHALL tell a person added to the waiting list that they are waiting and not registered; SHALL let a person offered a place accept or decline it from a personal link without logging in; and, when the event starts, SHALL close its waiting list and tell those still waiting that no place came free. Joining the waiting list SHALL never charge the person; a fee is charged or taken only when they accept an offer.
18a. THE system SHALL let each paid event set a Reservation Payment Rule with the same three options as a service (not required for reservation, a card taken but not charged, or charged at reservation), applied when the person registers or accepts a waiting-list offer; a member admitted by their membership SHALL never be charged.
19. THE system SHALL let each event set its own late-cancel fee (with the hours before the start from which it applies) and no-show fee, both optional, and apply them to the event's places, including refunds of the registration fee less a late-cancel fee, whether the customer or staff cancel (staff decide whether the late-cancel fee applies); THE system SHALL charge a no-show fee only to a person who paid nothing up front; a member admitted by their membership SHALL never be charged these fees.
20. THE system SHALL send the people registered a confirmation, reminders at the business's reminder times, and a notice when the event changes or is cancelled.

Customers

21. THE system SHALL let customers see a business's upcoming events, register, pay and cancel within the business's rules, first on their own event pages and later in the booking widget and on the business's website.

22. THE system SHALL list the business's events with its appointments in the staff Bookings list, in the same days and by date and time, with a choice of appointments, events or both; THE system SHALL apply the list's date and staff filters to events and leave events out when filtering on what only appointments have; an event line SHALL have no check-in, cancel or no-show buttons, and clicking it SHALL open the event to review or change it (owner, Dec 2026).

**Owner's direction (15 Nov 2026)**: a class is scheduled by the business (date, time, place, instructor, capacity) and customers sign up to it; the first ones to sign up, up to the capacity, get a place. Customers do not choose a date and time themselves, as they do for a Group service in the appointment calendar today (it offers any free start time).

**Owner's direction (3 Dec 2026)**: classes and events are one feature, not two. Any event can recur, appear in the same calendar as appointments, and be paid for in any of the ways a business offers (ticket, drop-in, class pass or package, membership credit). No separate Events page (/events) for staff: appointments and events or classes are on the same calendar, so any staff member sees both without changing screen, and a New Event button on the Bookings page (/bookings) creates one.

**Owner's direction (3 Dec 2026, after the code was checked)**: an event is something the business schedules. It can be inside the business, needing a resource such as a room, or outside at a place that is only named (for example a park). A staff member is assigned to it, so it is on their calendar. There is no difference between a class and a workshop: the event type becomes a category for reporting, like a service's category. The Booking Type options on a service (individual, shared, group, resource) were made before events existed and are questioned, the resource type included, since resources are already set up in Business Setup. The current Events pages and functions were built without much regard for the rest of the application: the good parts are kept and the feature is cleaned up and brought into it. Customers keep their own event pages until sessions are in the booking widget.

**Owner's direction (Dec 2026, stage 3)**: the Booking Types stay; each matters, and each needs a short definition so businesses choose the right one. Group is one booking for a party of several people (for example 5), which events do not replace. Requires Dedicated Staff ticked means a staff member is needed and is busy for the whole appointment; unticked means no staff member is needed. A service's rooms and equipment are set in its availability rules. Example: the Gym holds 10 people whatever service they come through; Personal Training (Shared, 3) needs a trainer and the Gym, and the trainer takes up to 3 people at the same time; Private Gym Access (Resource, 1) uses the Gym. The existing settings are enough for now: a service that takes the whole resource (Private Gym Access keeping everyone else out of the Gym) is not part of stage 3.

**Owner's direction (Dec 2026, stage 4)**: paying for an event stays simple: a registration fee per person per event, paid with the business's usual payment methods, or nothing for a member whose membership plan includes event admission (a checkbox on the plan, covering every paid event of the business, the member only). No ticket tiers or pricing rules, no packages or passes for events, and no word "ticket": the payment is a registration fee. Paying at the door goes through Checkout; promo codes apply as to any sale.

#### Requirement 7: Retail Inventory

**User Story**: As a business owner who sells products, I want stock levels tracked as I sell and receive goods, so that I know what to reorder.

**Current state**: ✅ Complete, closed with the owner (19 Nov 2026); the description below is what was there before. Phase 28 left inventory out as a short-term scope decision ("no stock levels, reorder points or quantity management"); it was always expected long term. Confirmed in the code (15 Nov 2026):
- Products (`prd_merchandise`) have a name, SKU, price, category, tax and status; variants (`prd_merchandise_variants`) are a flat name, SKU and price. There is no quantity, cost price, barcode, supplier, reorder level or location on either, and products have no `tenant_id` column.
- Selling a product at Checkout and refunding it change no stock. Product refunds work line by line.
- Accounts payable has vendors, bills with free-text lines, and expenses, with no link to products, purchase orders or receiving.
- No report covers stock; "Sales by item" notes there is no inventory module. Product sales post to revenue (4300); the chart of accounts has Cost of Goods Sold (5000) but nothing posts to it, and there is no inventory asset account.
- The data migration (Phase 50) does not import products or stock.

##### Acceptance Criteria

**Agreed with the owner (15 Nov 2026)**: all the missing pieces above are in scope, plus the quantity on hand shown while an order is being put together. All sales are made in person at the business: there is no online shop, no stock reserved for online orders, and no shipping.

1. THE system SHALL let a business choose, per product, whether its stock is tracked, and SHALL track stock for each tracked product (or each of its variants) at each location.
2. THE system SHALL keep, per product or variant, a cost price, a barcode, a supplier, and, per location, a reorder level and a reorder quantity.
3. WHEN an order is completed at Checkout, THE system SHALL reduce stock at the order's location by the quantity sold; WHEN a product line is refunded, THE system SHALL let staff choose whether the item goes back into stock or is written off, and SHALL record it either way.
4. WHILE products are being added to an order, THE system SHALL show the quantity on hand at the order's location for each product and variant, and SHALL NOT let more of a tracked product onto the order than is on hand: a larger quantity is limited to what is on hand (for example, 5 candles wanted, 3 in stock: 3 go on the order, and staff are told), and a product with none on hand cannot be added. The rest of the order is not affected (owner, 15 Nov 2026).
5. THE system SHALL let staff raise a purchase order to a vendor (Accounting > Purchase Orders), with each line's quantity starting at the reorder quantity of the product or variant at the delivery location, email it to the vendor using the business's Purchase Order template or mark it as sent, receive it in full or in part, and record what was received at which location and at what cost; what was received SHALL be able to become the vendor bill in Accounts Payable, approved and ready to pay (owner, 19 Nov 2026).
6. THE system SHALL let staff, on a product's Stock card, adjust its stock with a reason (damaged, lost, used in a service, found, correction), count it (each variant at a location; a counted number that differs from on hand becomes the new on hand), and move it between locations. There is no separate count of all products at once (owner, 18 Nov 2026).
7. THE system SHALL record every stock change (what, where, how many, why, the order, purchase order or transfer it came from, who and when), SHALL NOT let anyone edit or delete those records, and SHALL show a product's stock history.
8. WHEN a product's stock at a location falls to or below its reorder level, THE system SHALL show it on the Low Stock report and SHALL tell the staff who look after stock, once, by an automated check (the Inbox event "A product is at or below its reorder level", owners and managers by default); it SHALL be told about again only after it has been restocked above its reorder level (owner, 19 Nov 2026).
9. THE system SHALL value stock at average cost (updated on each receipt), and SHALL report, in an Inventory category of Reports grouped by location and product: stock on hand and value as of today, low stock as of today, and stock movements over a chosen period (owner, 19 Nov 2026).
10. THE system SHALL post the cost of products sold to Cost of Goods Sold and keep the value of stock in an inventory asset account, so the accounts show margin and stock value; counts and adjustments SHALL post to an inventory adjustments account and opening stock to opening balance equity.
11. THE system SHALL let a business set its opening stock with a count, and SHALL treat a product with no stock tracking as it does today (sold without stock checks).

### Staff tools and content

#### Requirement 8: Staff Mobile App

**Current state**: ➡️ Moved to **Phase 52 (Post-MVP Features)**, Requirement 1, by the owner on 3 Dec 2026: planned for after the first (MVP) release. Its user story, current state and acceptance criteria are there.

#### Requirement 9: Video Hosting and Livestream

**Current state**: ➡️ Moved to **Phase 52 (Post-MVP Features)**, Requirement 2, by the owner on 3 Dec 2026: planned for after the first (MVP) release. Its user story, current state and acceptance criteria are there.

### Payroll, language, AI and phone

#### Requirement 10: Payroll Payout

**Current state**: ➡ Moved to **Phase 52 (Post-MVP Features)**, Requirement 5, by the owner on 6 Dec 2026: planned for after the first (MVP) release. Its user story, current state (confirmed in the code that day) and acceptance criteria are there.

#### Requirement 11: Multi-Language

**User Story**: As a business in a non-English market, I want DayStream and everything it sends in my customers' languages, so that I can sell to them.

**Current state**: ✅ Complete, closed with the owner (25 Nov 2026) when Phase 44 closed; the description below is what was there before. Scaffolding only. Multiple languages were expected from the start: the top bar already has a language selector, the i18n library is installed and a few Spanish strings exist, but almost nothing is translated yet. Finished in **Phase 44**; tracked here. Confirmed in the code (24 Nov 2026): no screen uses the translation files, the supported list holds English only, the user account has no language, and the server translates 11 of about 600 messages; the full state is in Phase 44's requirements.

**Agreed with the owner (24 Nov 2026)**: Spanish (Spain) first; tenant, business and customer screens, public pages and customer messages translated, the System persona's screens in English; the user's saved language, else the device's, else English, changed from the menu bar; customer emails in the customer's account language, else the English template; translations from Google's translation service using the platform's Google API key; text entered by businesses and customers is not translated; the mobile app adds language support when it is built.

##### Acceptance Criteria

1. THE system SHALL meet the requirements of Phase 44, and this gap SHALL close when Phase 44 does.

#### Requirement 12: AI Assistant and Receptionist

**Current state**: ➡️ Moved to **Phase 52 (Post-MVP Features)**, Requirement 3, by the owner on 3 Dec 2026: planned for after the first (MVP) release. Its user story, current state and acceptance criteria are there.

#### Requirement 13: Integrated Phone

**Current state**: ➡️ Moved to **Phase 52 (Post-MVP Features)**, Requirement 4, by the owner on 3 Dec 2026: planned for after the first (MVP) release. Its user story, current state and acceptance criteria are there.

### Payments

#### Requirement 14: Tips

**User Story**: As a business owner whose staff are tipped, I want customers to be able to add a tip when they pay, so that the tip reaches the staff member and is kept separate from the sale.

**Current state**: ✅ Complete, closed with the owner (23 Nov 2026); the description below is what was there before. Nothing in the system knows about tips. An order's total is the sum of its item lines, with no order-level amount, and that total is what the card is charged, what the receipt prints, what the ledger books as cash received and what the payments report sums. Commission is worked out from the item lines only, so it would be unaffected by a tip. Payroll has no pay component for tips and no liability account for tips owed. Refunds work line by line and say nothing about a tip. Staff checkout (card, cash, transfer, check, gift card) is the only path that takes payment through orders; the booking widget's payment step is a simulation, and there is no card-terminal or kiosk payment.

##### Acceptance Criteria

**Agreed with the owner (19 Nov 2026).**

1. THE system SHALL let a business switch tipping on or off (off by default), and SHALL let it choose a default tip percentage (15% by default) and the highest percentage offered (30% by default).
2. WHEN tipping is on, THE system SHALL offer a tip at Checkout just before payment on a slider from no tip up to the highest percentage, starting at the business's default, or as a typed amount (owner, 23 Nov 2026); a choice of no tip SHALL be kept; a percentage SHALL be worked out on the sale total after discounts, before tax or including tax as the business chooses (before tax by default; owner, 22 Nov 2026), and the tip itself SHALL carry no tax. WHEN the order changes before payment (a line added, changed or removed, a promo, or who a line or the order is credited to), THE system SHALL work a percentage tip out again on the new total, SHALL keep a typed tip amount as typed, SHALL remove the tip when no lines are left, and SHALL drop a split by hand so the tip is shared among the staff now on the order (owner, 23 Nov 2026).
3. THE system SHALL charge the sale and the tip together in one payment, including a walk-in's card, and SHALL show the tip as its own line on the receipt; the receipt SHALL show each item before tax, then the tax and the tip as their own lines, as Checkout does (owner, 22 Nov 2026).
4. THE system SHALL let a business decide whether a tip may be added to cash and other manual payments (allowed by default) or to card payments only.
5. THE system SHALL record a tip as money owed to staff (a Tips Payable liability), separate from revenue, tax and commission, and SHALL keep it out of sales and profit reports.
6. THE system SHALL give each tip to the staff who served the customer, as the business chooses: split by the value of each staff member's services on the order (the default), or split evenly between every staff member on the order's services. An order credited to one staff member only gives them the whole tip. Staff SHALL be able to change who gets the tip, or split it by hand, before the order is paid.
7. THE system SHALL include each staff member's card and other electronic tips in the payroll calculation of the pay period they were collected in, as their own line of gross pay on the payslip, and SHALL clear them from what is owed once that pay run is finalised (owner, 19 Nov 2026). A tip added to a cash or other manual payment SHALL be recorded as handed to the staff member at the time and SHALL NOT be added to pay. THE system SHALL show each business the tips collected, paid and owed to each staff member for a period. Paying the staff member's bank account is Requirement 10, moved to Phase 52 (Requirement 5).
8. WHEN an order is refunded, THE system SHALL leave its tip unchanged unless the tip is refunded as its own line; refunding a tip SHALL take it off what each staff member is owed, in the same shares.
9. WHEN a tip is paid on an order with no staff member on it, THE system SHALL put the tip in the business's tip pool, and SHALL let the owner or a manager share the pool for a range of dates in one of three ways: by hand (amounts per staff member that add up to the pool for those dates), by the hours each staff member was clocked in on the day of each tip, or evenly among the staff clocked in on the day of each tip (owner, 22 Nov 2026). A tip from a day when nobody was clocked in SHALL stay in the pool until it is shared by hand. Once shared, each part SHALL be treated as that staff member's own tip (electronic parts paid in payroll, cash parts handed over from the till), and THE system SHALL show what is waiting in the pool.
10. WHEN an appointment whose service was paid at reservation is checked out, THE system SHALL show the service lines and their payment at Checkout as already paid, SHALL base a suggested tip and the staff it goes to on them as well as on anything else sold at the visit, and SHALL charge only what is sold at the visit and the tip (owner, 23 Nov 2026). THE system SHALL NOT let those lines or their payment be changed or removed at the visit, SHALL NOT post their revenue or payment again, and SHALL show them on the visit's receipt with the earlier payment taken off.
11. WHEN a line is paid with a membership or package, THE system SHALL base the tip on its normal price as Requirement 19, criterion 10, says.
#### Requirement 15: Service Add-Ons

**User Story**: As a business owner, I want to offer extras that enhance a service, such as hot stones with a massage, each with its own price, so that staff can add them when booking and I earn more per visit.

**Current state**: ✅ Complete, closed with the owner (24 Nov 2026); the description that follows is what was there before. A booking is one service and variant, and an order is a list of item lines, so an extra can only be sold today as a separate line at checkout, after the visit. Nothing links an extra to the service it goes with or offers it while booking. The only trace of the idea is an unused "free add-on" membership benefit type.

**Agreed with the owner (23 Nov 2026, changed 24 Nov 2026)**: an add-on enhances the service; it does not add time. It is kept simple: like an option, it is added on the service, with a name, a description and a price, and a service can have as many as needed. There is no shared list of add-ons and no product add-on (24 Nov 2026). An add-on has no tax category of its own. Customers choose add-ons online too. Add-ons are charged on top of a membership or package, unless a package includes them.

##### Acceptance Criteria

1. THE system SHALL let a business add, on each service, zero to many add-ons, each with a name, a description and a price, and SHALL let an add-on be edited or deleted there (a deleted add-on is no longer offered; appointments that have it keep it).
2. WHEN a service is chosen while making or changing an appointment, by staff or by a customer online, THE system SHALL show that service's add-ons with their prices, and SHALL let none, one or several be chosen.
3. THE system SHALL NOT change the appointment's length or the times offered because of an add-on.
4. THE system SHALL show each chosen add-on as its own line with its price, under the service, in the price shown while booking, and SHALL include it in the total and in what is charged at reservation.
5. THE system SHALL keep the price of each add-on as it was when it was chosen, and SHALL put each add-on on the appointment's order at Checkout as its own line, taxed like its service and credited to the service's staff member.
6. THE system SHALL charge add-ons in addition to a membership or package that pays for the service, unless the package includes that add-on; THE system SHALL let a package include add-ons, used and given back by the rules of Requirement 19.
7. THE system SHALL let staff add or remove add-ons on an existing appointment until it is checked out, and SHALL record the change in the appointment history. WHEN an add-on already paid is removed (for example it is not available on the day), THE system SHALL let staff refund it to the payment, as account credit, or not at all (an alternative being given), SHALL make the refund before taking it off, and SHALL record the choice and reason in the history (owner, 24 Nov 2026).
8. THE system SHALL show the chosen add-ons on the appointment, the calendar, the customer's appointment emails and the receipt.
### Customers

#### Requirement 16: Customer Self-Service

**User Story**: As a customer, I want to book, change and cancel my appointments and look after my own account without phoning or emailing the business, so that I can do it at any hour and the business's staff are not tied up with routine requests.

**Current state**: Partial and scattered. A customer can book through the embeddable booking widget (its payment step is a simulation, in euros only), cancel an appointment from "My Bookings" when the business allows it (with refunds as the business set), register for and pay for events, send messages, and open personal links for forms and check-in without signing in. The server has customer-profile routes (change email, phone, language and country; communication preferences; data export; a deletion request that only records the request), but no page uses them. Not built: an account page, changing a password, changing one's name or address, rescheduling, a page reached from an email link to view or change one appointment (the Manage Link placeholder in the appointment emails resolves to nothing for this reason), a list of past orders, receipts and invoices, a view of memberships, packages, gift card balances and account credit, managing a card on file, a list of forms, and a way to sign in or register outside the booking widget. Sign-in always asks for the business's tenant, and the web app's sign-in page has one tenant written into it, so a customer of any other business cannot sign in there. A customer's login is matched to their customer record by email address alone, so changing the email in the profile can break the link, and a person who is a customer of two businesses is matched to whichever the database returns first. The sidebar links for customers (Book, My Bookings, Account) point to pages that do not exist.

##### Acceptance Criteria

1. THE system SHALL let a customer register, sign in, reset a forgotten password and change their password for the business they belong to, without the customer choosing a tenant.
2. THE system SHALL give a customer an account page where they can see and change their name, email address, phone number, address and language, and their communication preferences, and keep their login and their customer record in step when the email changes.
3. THE system SHALL let a customer request a copy of their data and ask for their account to be deleted, and SHALL show staff the request to act on.
4. THE system SHALL let a customer book an appointment for themselves, see the price, pay when the business requires it by a real payment, and book the same service again from a past visit.
5. THE system SHALL let a customer see their upcoming and past appointments, cancel one within the business's cancellation rules, and move one to another time within the business's rescheduling rules.
6. THE system SHALL put a Manage link in the appointment emails that opens a page for that one appointment without signing in, showing the details and offering the actions the business allows, and SHALL make the link personal, impossible to guess, and unusable once the appointment is over.
7. THE system SHALL let a customer see their orders, receipts and invoices, their memberships, packages, gift card balances and account credit, and manage the cards they have saved.
8. THE system SHALL let a customer see which forms they have completed and which they still have to complete, and complete them.
9. THE system SHALL let the business choose which of these actions customers may do, and how far ahead of an appointment each is allowed.
10. THE system SHALL show a customer only their own information for the business they are using, and SHALL keep a customer's activity out of any other customer's view.
#### Requirement 17: Starter Templates

**User Story**: As a business owner setting up DayStream, I want ready-made, well-worded templates for every email and document the system sends, so that customers get a proper message from the first day and I only change what I want to.

**Current state**: ✅ Complete, closed with the owner (24 Nov 2026); the description below is what was there before. No template is created for a new business. A business that has not built a template for an appointment, receipt, invoice or other document gets a bare email with a greeting, the logo bar and a footer, and no details. The one exception is the appointment reminder, which falls back to a plain reminder with the check-in link while the business has no Appointment Reminder template. Each business has to write every template from a blank editor, in the Templates tab of Business Setup. Five customer emails have no template type at all and are always sent as plain text: appointment rescheduled, event registration confirmed, event place reserved, event registration cancelled, and the task reminder.

**Agreed with the owner (24 Nov 2026)**: the platform keeps system templates, built by platform administrators in a Templates tab of System Configuration (/admin/config) that works like the business's Document Templates page. A business sees the system templates read only and can duplicate one to make its own copy, which it then customises (wording, logo, colours). Placeholders fill in with the sending business's details as they do today. Languages other than English are left for later.

##### Acceptance Criteria

1. THE system SHALL let a platform administrator create, edit, preview, activate and delete system templates in a Templates tab of System Configuration, choosing the document type from the same list as the business's Document Templates page and using that type's placeholders.
2. THE system SHALL show a business the system templates alongside its own on its Document Templates page, marked as system templates, read only (viewable and previewable, not editable or deletable by the business).
3. THE system SHALL let a business duplicate a system template into its own template, which it can then edit, activate or delete like any template it wrote.
4. WHEN a business has no active template of its own for a document type, THE system SHALL send that document using the active system template for the type, with the placeholders filled in with the business's details; WHEN the business has an active template of its own for the type, THE system SHALL use that instead.
5. THE system SHALL add document types, with their placeholders, for the five customer emails that have none: appointment rescheduled, event registration confirmed, event place reserved, event registration cancelled, and task reminder; these SHALL use a business template or a system template like any other type.
6. THE system SHALL provide starter wording for a system template of every document type, in plain, friendly English with the placeholders in place, for the platform administrator to review, change and activate.
7. THE system SHALL offer the same template types on System Configuration → Templates as on a business's Templates page, including Forms, Charts and Check-In (owner, 24 Nov 2026: system templates are not limited to emails).
8. THE system SHALL let a platform administrator build system forms and chart templates with the same form builder a business uses; THE system SHALL show a business the active ones read only, with Preview and Duplicate; a duplicate SHALL become the business's own form or chart template, which the business customises and attaches to its services; a system form or chart SHALL NOT apply to a business by itself; THE system SHALL provide starters for a health intake form, a consent and waiver form and a treatment note chart.
9. THE system SHALL let a platform administrator change the default wording of the check-in screens for the platform; a business that has not changed a text SHALL see the platform's wording, and a text the business has changed SHALL stay its own.
### Records

#### Requirement 18: Appointment History

**User Story**: As a business owner, I want to see everything that happened to an appointment (who changed what, when, and why), so that I can explain any change, whether it was made by staff, by the customer or by the system.

**Current state**: ✅ Complete, closed with the owner (23 Nov 2026); the description below is what was there before. Partly recorded, not shown. Confirmed in the code:
- Status changes go to `apt_booking_status_history` (from, to, who, reason, when) from most places: creation, the lifecycle changes, check-in and the automatic no-show. The automatic no-show records no person; it only has a reason. Completing a sale at Checkout and cancelling a recurring series change the status without writing a history row.
- Moving an appointment writes a history row ("Rescheduled") and an audit row with the old and new time; other edits (service, option, staff, location, notes, price, number of people) record nothing.
- Creation, status changes, "ready for you" and moves also write to the general audit log, which only system administrators can query.
- The booking API returns the status history, but no screen shows it. A customer's activity timeline gets some booking events.
- There is no way to tell whether a change came from staff, the customer, the booking widget, a personal link, the kiosk, an import, or an automatic job.
- A late appointment was marked No-Show by the automatic no-show function, run from a server test that changes every overdue booking in the database, and nothing on screen showed how it happened (found 12 Nov 2026).

##### Acceptance Criteria

1. THE system SHALL record every change to an appointment: creation, every status change, and every change to its time, service, option, staff member, location, resource, number of people, price, notes and customer, with the value before and after.
2. THE system SHALL record for each change when it happened, who or what made it (a named staff member, the customer, or the system), where it came from (staff screen, booking widget, customer link, kiosk, import or automatic job), and the reason where one was given.
3. THE system SHALL show an appointment's history, newest first and in plain words, on the appointment for staff who may see the appointment.
4. THE system SHALL record changes made by automatic jobs with the job's name and the rule that caused them, for example "Marked No-Show automatically: not checked in 15 minutes after the start".
5. THE system SHALL record changes to an appointment's payment that follow from the appointment (order created, paid, refunded, no-show or late-cancellation fee charged) in the same history.
6. THE system SHALL keep the history when the appointment is cancelled or completed, and SHALL remove or anonymise it with the customer's other personal data when the customer is anonymised.
7. THE system SHALL NOT let anyone edit or delete history entries.
8. THE system SHALL show the history in a History section of the appointment, to every staff member who may see the appointment, and SHALL NOT show it to customers (owner, 23 Nov 2026).
9. FOR appointments made before the full history, THE system SHALL show the status changes and moves already recorded, and SHALL say that other changes were not recorded then (owner, 23 Nov 2026).

### Payments

#### Requirement 19: Paying with a Membership or Package

**User Story**: As front-desk staff, I want to see what a customer's memberships and packages cover when I book them, and use one to pay for the appointment, so that members and package holders are not charged for what they already paid for, and their allowance is always right.

**Current state**: ✅ Complete, closed with the owner (23 Nov 2026); the description below is what was there before. Confirmed in the code (15 Nov 2026):
- Memberships live in the `mbr_*` tables (plans, plan items with a quantity and how often it resets, enrollments), but the booking payment step and the membership pricing rules read the older `mem_*` tables, which nothing fills any more. A membership is therefore not recognised when booking.
- Packages are recognised only on the "Charged at reservation" payment step, and only one: the first package that has a session left for the service. The option chosen is ignored, minutes packages and products are not handled, and the session is used before payment, with nothing to undo it.
- Checkout applies no membership or package at all, and charges the option's list price.
- No use of a membership is counted (the usage table exists, nothing writes it), and a package session is never given back when a booking is cancelled.
- No screen shows a customer's packages or what is left of any membership or package.

##### Acceptance Criteria

1. WHEN a customer is chosen on a booking, THE system SHALL show every membership and package the customer holds that covers the service and option being booked, each with how much is used and how much is left (for a membership, in its current allowance period; for a package, in total, with its expiry date).
2. THE system SHALL handle customers with several memberships, several packages, or both, and SHALL let staff choose which one pays; THE system SHALL offer "Pay with membership or package" first, preselecting the one that runs out soonest, and SHALL always let staff pay with a normal payment method instead.
3. WHEN a membership or package is chosen, THE system SHALL reduce the price of what it covers to zero, and SHALL leave anything it does not cover (other services, add-ons, products) to be paid by another method.
4. THE system SHALL count a membership's allowance per period as the plan item says (per day, week or month, or without limit), and a package's allowance per item until it expires; THE system SHALL NOT offer a membership or package whose allowance for that appointment is used up, has expired, or is not active.
5. THE system SHALL hold the allowance for the booking when it is made, so the same allowance cannot be promised twice, and SHALL count it as used when the appointment is checked out (or paid at reservation).
6. THE system SHALL show the chosen membership or package at Checkout, and SHALL let staff change it, choose another, or pay with a normal method instead, before completing the order; extras and products added at Checkout SHALL be paid as usual, or by a membership or package that covers them.
7. WHEN a booking held against a membership or package is cancelled, THE system SHALL give the allowance back; WHEN a used allowance is refunded, THE system SHALL give it back.
8. THE system SHALL record on the order and its receipt which membership or package paid for which line.
9. THE system SHALL apply the same membership and package rules wherever a booking or sale is priced (New Appointment, the payment step, Checkout and the price shown while booking), so they never disagree.
10. THE system SHALL count a line paid with a membership or package at its normal price for a tip (before tax, or including the tax it would have had, as the business's tip setting says), and SHALL share the tip between staff by those normal values; THE system SHALL take the tip itself by a normal payment method, never from the membership or package (owner, 23 Nov 2026; Requirement 14).
11. WHEN an appointment paid with a membership or package at reservation is checked out, THE system SHALL show the line under Paid at reservation as paid with that membership or package, and SHALL offer a tip on it as criterion 10 says (owner, 23 Nov 2026; Requirement 14, criterion 10).

### Platform

#### Requirement 20: Features per Business, Set by the Tenant

**User Story**: As the platform owner, I want to roll a module out step by step (tested on the platform, then given to chosen tenants, then by each tenant to chosen businesses, then used by each business that wants it), so that a business only sees what fits it, and a module for one industry or region is not shown to everyone else.

**Current state**: ✅ Complete, closed with the owner (7 Dec 2026); the description below is what was there before. Confirmed in the code (15 Nov 2026, checked again 6 Dec 2026):
- Features (online booking, waitlist, memberships, packages, two-way SMS, community, advanced reporting, prospects, loyalty points, events) are switched on or off on the system's Configuration > Feature Flags page, for the whole platform.
- The database already has a tenant level: a flag can be overridden for one tenant (`sys_feature_flag_overrides`, with an API route to set it), but no screen sets it, and there is no business level at all.
- The sidebar and dashboard hide a module when its flag is off, but the flags are worked out for the tenant only, and most of the server does not check them (a switched-off feature is hidden, not refused). Reading the flags needs the settings permission, so other users get none.

**Agreed with the owner (6 Dec 2026)**: the first list is the main menu, with the Offerings tabs below it. A module is used by a business only when all four levels have it on: the platform (for testing, then release), the tenant (given by the system administrator), the business (given by the tenant) and the business itself (the owner's own choice). Nothing reaches a tenant or a business by itself. Features inside a menu item, and features for one industry or region (for example auto body repair), are added to the same list later in the same way.

##### Acceptance Criteria

1. THE system SHALL always show Dashboard, People, Bookings, Offerings, Reports, Business Setup and Settings to every business; THE system SHALL let these modules be switched off level by level: Inbox, Schedule, Accounting, Marketing, Website, Time clock (Time Clock, Timesheets and My Hours together), Community, and the Offerings tabs Services, Products, Memberships, Packages and Promotions.
2. THE system SHALL let a system administrator switch each module on or off for the whole platform on Configuration > Feature Flags; WHEN a module is off for the platform, THE system SHALL hide it from every tenant and business.
3. THE system SHALL let a system administrator give a module to many tenants at once from an Apply button beside the module on Feature Flags: a list of all tenants, ticked where the tenant has the module, with search, filters (country or region, status), Select all and Unselect all for the tenants shown, and a confirmation of how many tenants it switches on and off before saving. Saving SHALL make the tenants who have the module exactly those ticked.
4. THE system SHALL let a system administrator give a module to one tenant, or take it away, on a Features tab of the tenant's window (Tenants), showing the same state as the Apply list.
5. THE system SHALL let a tenant give each module it has to many businesses at once, from an Apply button beside the module on a Features tab of Tenant Settings, with the same list, filters, Select all, Unselect all and confirmation as criterion 3, for the tenant's businesses.
6. THE system SHALL let a tenant give a module to one business, or take it away, on a Features tab of the business's window (Businesses), showing the same state as the Apply list.
7. THE system SHALL show a business owner, on a Features tab of Settings, the modules the business has been given, and SHALL let the owner switch each on or off for their business. A module given to a business SHALL be on for it straight away.
8. THE system SHALL let a level give only what it has: a tenant only the modules given to it, a business only those given to it.
9. WHEN a module is taken away at a level, THE system SHALL hide it from everything below, and SHALL keep each lower level's own choice, so that giving the module back restores it as it was.
10. WHEN a module is off for a business, THE system SHALL hide it everywhere it shows for that business (menus, dashboard, related pages, Checkout, the customer's own pages and the booking widget), and SHALL refuse new use of it through the server (pages, links and API) with a clear message.
11. WHEN a module is switched off, THE system SHALL let what is already in force carry on (memberships already sold keep renewing, packages already sold keep their sessions, the books keep being posted) and SHALL only prevent new use. Before a module is switched off, THE system SHALL say what will carry on (for example "12 active memberships will keep renewing"). THE system SHALL keep the module's data, and switching it back on SHALL restore it as it was.
12. THE system SHALL keep every module as it is today for the tenants and businesses that exist when this is introduced (every module given and in use, Community left off), and SHALL give a new tenant or a new business no switchable module until the level above gives it.
13. THE system SHALL record in the audit trail who switched a module on or off, at which level, and for which tenants or businesses.
14. THE system SHALL let new modules, features inside a module, and industry or regional features be added to the list later with the same levels, Apply lists and rules.

---

## Dependencies

- Phase 47 (Inbox): the conversation model that SMS, WhatsApp, book-and-pay links and phone build on
- Phase 15 (Check-in): the check-in records the virtual waiting room extends
- Phase 14 (Events) and Phase 08 (Memberships): the building blocks for class depth
- Phase 28 (Products and Services): products and variants for inventory
- Phase 12 (Staff Management): pay runs for payout (also tip payout)
- Checkout and payments (orders, payment transactions, the ledger): where tips are added and recorded
- Booking widget, customer portal routes, events and the cancellation settings: the customer self-service that already exists and gets joined up
- Phase 44 (Language Support): where the multi-language gap was finished
- Phase 52 (Post-MVP Features): where gaps 8, 9, 12 and 13 were moved (owner, 3 Dec 2026), and gap 10 (owner, 6 Dec 2026)

## Success Criteria

- Each gap is closed when the owner is satisfied, and its requirement is marked complete
- The competitive comparison can be updated to show each closed gap as built
- No gap is specified twice: gaps with their own spec are finished there

## Out of Scope

- Pricing a business by its modules (Requirement 20): a price form adding up module charges for a monthly subscription may come later; for now tenants price outside the system (owner, 6 Dec 2026)

- Data migration (Phase 50): set aside for now, resumed separately
- Re-pricing DayStream: pricing stays as in the comparison unless the owner decides otherwise
- Copying competitors' interfaces: gaps are closed by capability, in DayStream's own design system

## Notes

- Gaps are worked one at a time, top to bottom in the order of tasks.md, so progress is easy to follow. How each gap is implemented is decided in its design.
- A messaging provider (Requirement 4) is needed by the virtual waiting room's "ready for you" message (Requirement 3). Until it exists, Requirement 3 can send that message by email and in-app, and add SMS when Requirement 4 is done.
- Every gap begins by confirming its current state in the code, because the comparison is a snapshot.

---

**Status**: 🟡 In Progress
**Dependencies**: Phase 47, Phase 44, Phase 15, Phase 28
**Next Phase**: Phase 52 (Post-MVP Features)
