# Phase 52: Post-MVP Features - Tasks

## Overview

One section per requirement, each worked as confirm, specify, build, verify. The tasks came from Phase 51 (gaps 8, 9, 12 and 13, owner, 3 Dec 2026; gap 10, owner, 6 Dec 2026) with their progress and notes.

## Task Status Legend

- ✅ **Complete**: Task is finished and verified
- 🟡 **In Progress**: Task is currently being worked on
- 📋 **Planned**: Task is defined but not started
- ⏸️ **Blocked**: Task is waiting on dependencies
- ❌ **Cancelled**: Task is no longer needed

---

## 1. Staff mobile app (Requirement 1, formerly Phase 51 gap 8)
- [x] ✅ Confirm current state (19 Nov 2026: customer app is an unreleased Expo scaffold without push; web app not installable; the server already has schedule, customers, notes, forms, QR check-in, time clock, Inbox and notifications)
- ⏸️ On hold (owner, 19 Nov 2026): set aside for now. When resumed, decide a native app (staff mode in the Expo app; testable in Expo Go, push needs a store build) or the web app made installable (testable over Wi-Fi; camera and push need an https tunnel)
- [ ] Agree requirements
- [ ] Design
- [ ] Build
- [ ] Verify live and close with the owner

## 2. Video hosting and livestream (Requirement 2, formerly Phase 51 gap 9)
- ⏸️ On hold (owner, 19 Nov 2026): skipped for now. Matters most to class studios selling online memberships (Momence, Mindbody, Arketa); needs an outside video service (for example Mux, Cloudflare Stream or Vimeo) with usage-based cost
- [ ] Confirm current state (course authoring, paid access) and choose a video provider
- [ ] Design
- [ ] Build
- [ ] Verify live and close with the owner

## 3. AI assistant and receptionist (Requirement 3, formerly Phase 51 gap 12)
- [ ] Tracked: finished in Phase 21

## 4. Integrated phone (Requirement 4, formerly Phase 51 gap 13)
- [ ] Choose a telephony provider and agree requirements
- [ ] Design
- [ ] Build
- [ ] Verify live and close with the owner

## 5. Payroll payout (Requirement 5, formerly Phase 51 gap 10)
- [x] ✅ Confirm current state (6 Dec 2026: pay runs work out gross, deductions and net, tips included, and post wages owed to Payroll Payable; tax profiles, tables and W-2 / 1099 records are US-only data; no payslips, staff bank details, payment, "paid" step or filing; nothing for Spain)
- [ ] Decide with the owner: build (payslips, bank payment file, paid step, export for the accountant) or a payroll provider, and which countries first (for Spain: DayStream works out IRPF and Social Security, or records what the gestoría works out)
- [ ] Agree requirements
- [ ] Design
- [ ] Build
- [ ] Verify live and close with the owner

## 6. Tenant email server (Requirement 6, from Phase 43)
- [x] ✅ Confirm current state (7 Dec 2026: one email connection per business, its own or DayStream's; nothing at tenant level)
- [ ] Agree requirements and design (the tenant's connection, sending to its businesses, providing it to businesses)
- [ ] Build
- [ ] Verify live and close with the owner

---

**Status**: 📋 Planned
**Last Updated**: December 7, 2026
