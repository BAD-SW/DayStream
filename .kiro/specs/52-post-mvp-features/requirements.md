# Phase 52: Post-MVP Features - Requirements

## Overview

Features planned for after DayStream's first (MVP) release. Five were moved from Phase 51 (Competitive Gaps) by the owner on 3 Dec 2026 (payroll payout on 6 Dec 2026); each was one of Phase 51's gaps, and the gap number is given with each requirement. Their user stories, current state and acceptance criteria are as they were in Phase 51. The tenant email server (Requirement 6) was added from Phase 43 on 7 Dec 2026.

## Goals

- Give staff their schedule, customers and check-in on a phone
- Host videos and stream live classes inside DayStream
- Answer and book for customers when staff are busy (finished in Phase 21)
- Bring the business's phone calls into DayStream, with the caller recognised
- Pay staff after a pay run, with their payslips, without a second payroll system
- Let a tenant send campaign-type emails to its businesses from its own email server

## Requirements

#### Requirement 1: Staff Mobile App

Formerly Phase 51, gap 8.

**User Story**: As a staff member, I want my schedule, my customers and check-in on my phone, so that I don't need a desk computer.

**Current state**: Not started. Confirmed in the code (19 Nov 2026):
- The customer app (`packages/mobile`, Phase 19) is an Expo / React Native scaffold of about 20 files: login, Home, Book, My Bookings, Events, Profile and a check-in screen that shows the customer's QR code. It has never been built for or published to the App Store or Google Play, points at a local server, and has no push notifications (nothing on the server sends them). Every staff screen is web only.
- The web app opens on a phone but is laid out for a desk: it has the mobile viewport and 12 list pages switch to cards on a small screen, but it cannot be installed on the home screen (no web app manifest) and sends no push notifications.
- What the staff app needs already exists on the server: bookings by staff member and day, customers with their notes and completed forms, check-in by a customer's QR code (`/v1/check-in/qr`, the customer's code from `/v1/check-in/qr-code/customer/:id`), the time clock (clock in, breaks, clock out; Clock and My Hours pages), the Inbox and in-app notifications (the bell), and role permissions.

##### Acceptance Criteria

1. THE system SHALL give staff a mobile app showing their schedule and bookings.
2. THE system SHALL let staff look up a customer, see their notes and forms, and check them in by scanning their QR code.
3. THE system SHALL let staff clock in and out, and receive Inbox and booking notifications.
4. THE system SHALL show each staff member only what their role allows.

#### Requirement 2: Video Hosting and Livestream

Formerly Phase 51, gap 9.

**User Story**: As a studio owner, I want to upload videos and stream live classes inside DayStream, so that online members don't need a second platform.

**Current state**: Partial. On-demand video and courses are built (Phase 22), but a video is only a link to somewhere else. No upload, no hosting, no livestream. Course authoring screens and paid access are unconfirmed.

##### Acceptance Criteria

1. THE system SHALL let a business upload videos and play them to members with access, without a third-party account.
2. THE system SHALL let a business schedule a livestream class, sell or include access, and record it for on-demand afterwards.
3. THE system SHALL restrict videos and streams to the customers whose membership or purchase includes them.

#### Requirement 3: AI Assistant and Receptionist

Formerly Phase 51, gap 12.

**User Story**: As a business owner, I want an assistant that answers customers and books for them when staff are busy, so that no enquiry goes unanswered.

**Current state**: Not started; Phase 21 has requirements only. DayStream's overview says not to claim AI. Finished in **Phase 21**; tracked here.

##### Acceptance Criteria

1. THE system SHALL meet the requirements of Phase 21, and this requirement SHALL close when Phase 21 does.

#### Requirement 4: Integrated Phone

Formerly Phase 51, gap 13.

**User Story**: As front-desk staff, I want calls to and from the business inside DayStream, with the caller recognised, so that I can help them with their record open.

**Current state**: Not started; no spec.

##### Acceptance Criteria

1. THE system SHALL place and receive calls through a connected provider and recognise the caller as a customer by number.
2. THE system SHALL log each call on the customer's timeline, with missed calls shown to staff.
3. THE system SHALL let a missed call be answered by text.

#### Requirement 5: Payroll Payout

Formerly Phase 51, gap 10.

**User Story**: As a business owner, I want to pay staff from DayStream after a pay run, so that payroll doesn't need a second system.

**Current state**: Partial. Confirmed in the code (6 Dec 2026):
- Built (Phase 12, and tips from Phase 51 gap 14): pay periods, time entries with approval, compensation (commission) rules and deductions. Running payroll works out each staff member's gross pay, deductions and net pay, tips included. Finalising a run posts it to the books: wages owed, in Payroll Payable (2200).
- Tax is US-shaped only: staff tax profiles (federal and state, filing status, allowances), tax tables (brackets, flat taxes), and W-2 and 1099-NEC records for a tax year (`tax-documents.service.ts`), kept as data, with no document produced.
- Missing: payslips (staff get nothing showing their pay); staff bank details; any payment to staff and a "paid" step (a finalised run's wages stay owed in Payroll Payable); tax filing in any country; anything for Spain (IRPF withholding, Social Security contributions, Modelo 111 and 190, the Social Security returns).

##### Acceptance Criteria

1. THE system SHALL pay a finalised pay run to staff bank accounts, directly or through a payroll provider.
2. THE system SHALL produce the payslips and tax filings the business's country requires, or hand them to a provider that does.

#### Requirement 6: Tenant Email Server

Raised during Phase 43 (Campaigns), 7 Dec 2026.

**User Story**: As a tenant owner, I want my own email server connection for campaign-type emails, so that I can send them to my businesses and offer the connection to businesses that have none.

**Current state**: Partial. Built in Phase 43 (7 Dec 2026): each business has one email connection (plain SMTP) on Settings > Integrations, either its own account or DayStream's email server, which only a system administrator can provide. A tenant can neither hold a connection nor provide one, and campaigns are sent by a business to its customers only.

##### Acceptance Criteria

1. THE system SHALL let a tenant hold an email connection (plain SMTP) of its own, kept encrypted and tested like a business's.
2. THE system SHALL let a tenant send campaign-type emails to its businesses through that connection.
3. THE system SHALL let a tenant provide its connection to its businesses, as card processors are provided, with a business's own connection used first.

---

## Dependencies

- Phase 51 (Competitive Gaps): where these requirements came from
- Phase 19 (Mobile App): the app foundation for the staff app
- Phase 22 (Community): on-demand video and courses
- Phase 21 (AI Features): where the AI assistant is finished
- Phase 47 (Inbox): the conversation model a phone line and missed-call texts build on
- Phase 12 (Staff Management): the pay runs, time tracking, commission and tax tables payroll payout builds on
- Phase 43 (Campaigns): the email connections, sending and unsubscribe the tenant email server builds on

## Success Criteria

- Each requirement is closed when the owner is satisfied, and marked complete
- The competitive comparison can be updated to show each closed requirement as built

## Out of Scope

- Anything needed for the first (MVP) release: that stays in Phase 51
- Copying competitors' interfaces: features are built in DayStream's own design system

## Notes

- Work on any requirement starts by confirming its current state in the code again, because the state above was confirmed in November 2026.
- The video service and the telephony provider each have usage-based costs; the provider is chosen with the owner before design.
- Payroll payout (Requirement 5) starts with two decisions, raised with the owner on 6 Dec 2026: build it or use a payroll provider, and which countries come first. The options put forward: (A) payslips, a bank payment file the business uploads to its bank (SEPA in Spain, NACHA in the US), a "paid" step that clears Payroll Payable, and an export of the tax figures for the accountant (gestoría), with DayStream never holding or moving money; (B) a payroll provider that pays staff and files (for example Gusto or Check in the US; Spain has no common provider with an API, payroll there is usually done by the gestoría); (C) DayStream paying staff itself, not advised (holding and moving money brings licensing and compliance duties). For Spain, whether DayStream works out IRPF and Social Security or records what the gestoría works out is also to decide.

---

**Status**: 📋 Planned
**Dependencies**: Phase 51, Phase 19, Phase 22, Phase 21, Phase 47, Phase 12, Phase 43
**Next Phase**: To be decided
