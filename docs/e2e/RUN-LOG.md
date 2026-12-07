# E2E Run Log

One entry per run, newest first. Each entry records what was run, against which commit, and the outcome of every script that did not pass.

## Entry template

```
## Run {RUN} — {scope: smoke | full | suites …}
- Commit: <sha> · Migrations at: <latest number> · Processor mode: mock | stripe-test
- Result: <passed> passed · <failed> failed · <blocked> blocked · <skipped> skipped (of <total>)
- Duration: <minutes>

### Failures
| Script | Step | Expected | Actual | Evidence | Verdict |
|---|---|---|---|---|---|
| BKG-004 | 3 | … | … | screenshot / response | product defect · script wrong · environment |

### Blocked / skipped
| Script | Reason |

### Script corrections made after this run
| Script | What changed and why |

### Leftover test data
What was not cleaned up, if anything.
```

"Verdict" matters: a **product defect** is reported and left failing; a **script wrong** result means the script is corrected and the correction is listed; an **environment** result means the run is repeated after the environment is fixed.

---

## Runs

## Run 20261207-2 — suites 02–05 (block by block, both halves)

- Commit: e6c4799 + uncommitted test work · Migrations at: 217 · Processor mode: stripe-test
- Browser runs get their own RUN id per invocation (minute precision, e.g. 20261207-2023); API runners use RUN=20261207-1.
- Suite 02: statuses and findings are in the suite file (AUTH-02, 08, 10, 12, 20 failing).

| Suite | API runner | Browser (Playwright) |
|---|---|---|
| 03 system admin | r03 + rmods: 26 pass, 1 fail (SYS-08) | 21 passed (incl. SYS-12 ×3), 7 failed, 2 blocked |
| 04 tenant admin | r03 (TEN) + rmods: all pass (new TEN-06, TEN-08 checks) | 11 passed, 2 failed |
| 05 billing layers | r05: 16 pass | 11 passed, 3 failed; BILL-15/16 no screen |

### Failures
| Case | Detail | Verdict |
|---|---|---|
| SYS-02 | date fields show MM/DD/YYYY, en-GB browser stores DD/MM; API refusal not shown | product defect |
| SYS-03 | suspend/activate missing from the tenant's Audit Trail | product defect |
| SYS-04 | archived business stays listed (marked Archived) | rule changed — David decides (unfiltered tables vs "out of the active list") |
| SYS-08 | customer/manager/reception 403 on /admin/feature-flags; customer Events module never shows | product defect |
| SYS-09 | tenant changes not findable in the platform Audit Log (stored under the edited tenant) | product defect |
| SYS-11 | rejected queries not in History; "status code 400/408" instead of the reason | product defect |
| SYS-18 | "Connection failed" instead of "SMTP host is required." | product defect |
| TEN-02 | no logo upload in the business window (favicon URL only); short timezone list | rule changed — David decides |
| TEN-06 | tenant context switcher opens empty (API returns the businesses) | product defect |
| BILL-08 | Charge History stale in the same window right after a charge | product defect |
| BILL-10 | tenant /admin/billing shows none of its platform charges | product defect |
| BILL-12 | Charge History stale; business Audit Trail lacks the charge | product defect |

### Blocked
| Case | Reason |
|---|---|
| SYS-15 | no Google Places API key configured |
| SYS-19 | no Google Cloud application-default credentials |

### Script corrections made after this run
| Case | What changed and why |
|---|---|
| SYS-13 | cross-check moved to the tenant window's prospect-generation categories (the tenant Prospects page lost its category menu on 2 Nov) |
| r05 BILL-12/13 | queried `pay_tenant_billing_charges` (no such table) behind a `.catch` that turned the error into a pass; now `pay_business_billing_charges`, no catch; leftover credits cleared before charging |
| Browser, billing | money fields take keystrokes (fill() leaves 0.00); network-idle waits capped (Stripe frames) |

### Leftover test data
E2E tenants, businesses and prospects of each RUN; old "Test Provisioning Tenant" rows; E2E …Cat categories. Cleanup pending at the end of the full run.

## Run 20261207-1 — suite 00, first run with Playwright (browser half)

- Pull: merge of origin/main (22 commits, to 5b0b8e8) as ddb2655. One conflict in BookingCalendar.tsx Month view: Bill's past-day counts kept together with our THE-23 5 rule ("+N more" counts only services with bookings). Setup: build packages/shared, migrate:dev (203–217 applied).
- New: Playwright browser tests in `packages/e2e` (first suite: 00). 7 personas log in through /login; 83 browser tests, 2.2 min.
- Scope: suite 00 only, both halves. The rest of the book is not part of this run.

| Case | API / command line | Browser (Playwright) |
|---|---|---|
| PRE-01 | pass (`npm ls`: nothing missing) | no screen |
| PRE-02 | pass (217 applied) | no screen |
| PRE-03 | pass | no screen |
| PRE-04 | pass | pass |
| PRE-05 | pass | pass |
| PRE-06 | pass (7 roles) | no screen |
| PRE-07 | pass (all levels Stripe test) | no screen |
| PRE-08 | **fail**: 9 of 1716 unit tests (below) | no screen |
| PRE-09 | pass (server 0 errors; client 19, was 20) | no screen |
| SMK-01 … SMK-11 | SMK-09 pass (only SMK-09 has an API half) | pass, all 11 |

### Failures
| Case | Detail | Verdict |
|---|---|---|
| PRE-08 | server `auth.test.ts` register/login/refresh (4): 500 "has no Customer role". cc89943 (Bill, 6 Dec) looks for a Customer role with `tenant_id` = the tenant; the seed tenant …0001 uses the shared roles (`tenant_id` NULL, fixed ids). Customer self-sign-up in tenant …0001 is refused. | **product defect** (cc89943) |
| PRE-08 | shared `supported-languages.test.ts` (4): expects English only; Spanish is now on the list (Bill's language work). | test wrong (Bill's test not updated) |
| PRE-08 | server `segment-filters` "birthday next month": December fixture. Same as 20261203-1. | test wrong (date-dependent) |

### Script corrections made after this run
| Case | What changed and why |
|---|---|
| SMK-05 | `/customers/import` → `/business?tab=migration` (redirect added by Bill in 0921f79, spec 50); `/check-in` removed (staff screen removed in 180fa14, spec 51 self check-in). |
| SMK-08 | `/kiosk` added (public self check-in kiosk, 180fa14). |
| PRE-08, PRE-09 | baselines updated (test counts; client type errors 19). |

### Leftover test data
None (suite 00 creates no data; SMK-11 restores light mode).

## Run 20261203-1 — Bill's 21 commits (to a99834b) merged locally

- Pull: merge of origin/main (ff3c0bf..a99834b) on top of local db2b660, no conflicts; our Month fix (THE-23 5) kept. Setup: build packages/shared, migrate:dev (180–202 applied); no new packages.
- Not yet pushed: db2b660 (17 Nov) and the merge commit.
- Server unit 1281 / 1282 pass. Fail: segment-filters "birthday next month" (Bill, 17d6b20) — date-dependent fixture: in December, Bea's 1 Jan birthday is also "next month". Test defect, not product.
- Client unit 179 / 179 pass.
- Full runner set (fullrun.sh): 258 pass, 12 fail (11 scripts).
  - Now pass: SYS-01, CUS-31 (language support, 38015cf).
  - Still failing, same as 20261117-1 (decision pending): AUTH-03, BKG-05, BKG-07, CHK-05, PAY-03, OFF-06, SET-17, SET-18, SET-21.
  - New: INB-04, INB-07 — every staff role now uses the Inbox (17d6b20, code note "owner, 3 Dec 2026"). Rule change; scripts need updating once confirmed.

## Run 20261117-1 — Bill's 4 commits (to ff3c0bf) pulled; Month fixes committed (db2b660)

- Pull: fast-forward to ff3c0bf; one conflict in Calendar.css (Bill's design tokens kept, our inside hover outline added back). Setup: build packages/shared, migrate:dev (174_waiting_room, 175_cancel_stale_checkin_records, 176-179 applied); no new packages.
- Month (THE-23 5): days without bookings show no service rows; today outline shown whole; hover rule live (checked in the browser).
- Client unit 159 / 159 pass. Full runner set (fullrun.sh): 258 pass, 12 fail. None in the calendar. All failures follow Bill's changes since 10 Nov and need a decision (rule changed or defect), not fixed:
  - AUTH-03: new staff get the role "technician", not "staff" (generic roles, fc6f33e).
  - BKG-05, CHK-05: check-in of a booking on a later day refused (check-in rules, 180fa14 / e4e3a01); the rest of the lifecycle cascades.
  - BKG-07: staff bookings skip both the minimum notice and the 30-day horizon (skipLeadTime, 180fa14). Notice skip is Bill's "staff same-day booking"; the horizon skip may not be intended.
  - PAY-03: a paid booking can be checked out a second time (prepaid check-out, ff3c0bf?).
  - SYS-01, CUS-31: only "en" is accepted as a language (single language list, f6fbd3d).
  - SET-17, SET-18, SET-21: import behaviour changed (appointment rows now read, header detection, membership columns).
  - OFF-06: test data — the late booking fell on a day the staff member does not work.

## Run 20261112-1 — Month Grid totals; merge of Bill's 22 commits (spec 50 Waves 3-4, spec 51)

- Month Grid: empty cells when nothing is booked; top row Total = sum of the service rows (Thu 12: 3, hover "3 booked (2 bookings)"). Verified in the browser.
- Merge: conflicts in ServiceDetail, routes/services, service.service (calendar_color + default_chart_group_id both kept), routes/bookings (location/staff + skipLeadTime both kept). Bill's additions to the deleted BookingCreate / BookingEdit moved into the New Appointment window: FormsNeededNotice (customer section), phone check-in Copy link and Treatment chart (edit). Verified in the browser on an existing booking.
- Setup after the pull: npm install (@aws-sdk/client-s3), build packages/shared, migrate:dev (162, 166, 167, 168-173 applied).
- Client 159 / 159 pass; server 1244: 1222 pass on the first full run, the 22 failures were leftovers of earlier pre-migration runs (3 CEV Hosted events removed) and one timeout; the 3 files rerun: 41 / 41 pass.

## Run 20261111-8 — THE-23 4.2 / 4.3, location filter, payment step (local, not committed)

- 4.2: boxes side by side across overlaps; numbers on every row (hub capNow: staff free = working that day and not busy then; shared = people then; group = latest session); the 2/14 vs 2/15 was a staff member busy with Cold Plunge 15:00–15:30 (now in the hover text). 4.3: Week numbers with one service; (1) for multi-person services; Month Grid bigger; month capacity with no hours set up = 08:00–21:00 (hub). Past days in Month faded (David: yes).
- Location: migration 175 `apt_bookings.location_id` (backfilled with the primary location), create / update store it, calendar API `location_id` (bookings, hours, staff of the location via sys_location_staff, month), Location select, popup / window preselect. e2e-loc 8 pass (temporary second location, inactive after).
- Payment step (PAY-1 A): components/booking/PaymentStep.tsx, server booking-payment.service (quote on a scratch order without order number; pay: package session redeemed, membership included / member price, code, account credit when it covers all, card on file / card form / cash with change / transfer / gift card / other / later). e2e-pay 7 pass; UI: step 4 opened from More options, Pay later confirmed (booking cancelled after). Defect found and fixed: cancel with a refund choice on a €0 order was refused.
- Not built, waiting for a design decision: tips (PAY-3 yes) and deposits (PAY-4 yes). Split (PAY-2) and terminal (PAY-5) later as decided.
- Client 159, server 1133 pass; change rules 16, CAL-5 8 pass.

### Leftover test data
None: bookings cancelled, test credit withdrawn, package sessions given back, test location inactive.

## Run 20261111-7 — calendar rebuilt on the hub mock's own classes (local, not committed)

- David: booking text was centred and cut at the top; the + was centred instead of the agreed blue + at the right. Both were my own departures from the hub. Fixed by rebuilding the calendar with the hub's classes and values (components/booking/Calendar.css copied from the mock: ctb, seg, nav, lab, btn, ctb2, spills/spill/spg, cpg, cal2/hd/tm/c2, cnew, capn, bk2.sc/bk2.more, gh, nowl, c2.off/nocap, mon/mday/mnum/mplus/cnt/svl/mmore/mpop, mx/mxt/mxs/mxd/mxc).
- Now as in the hub: + = small blue circled + at the right of the cell, on hover (the number hides), visible beside a booking; boxes start 2 px below the cell top, leave 36 px at the right, text from the top (cut only at the bottom); 11.5 px grid, 30 px rows, times centred; toolbar 13 px buttons and 15 px date; week headers “Mon 9 Nov”, no today underline, not clickable; Month days with “N bookings” in blue, + top right, today outlined; Month Grid with a Bookings row, two-letter weekdays, coloured cells; dashed preview “New · Service option / 10:00–11:00”.
- Not as in the hub, needs a decision: one location at a time (bookings store no location).
- Client 159 pass.

## Run 20261111-6 — CAL-5 and CAL-11 (local, not committed)

- CAL-5: edit window Cancel appointment (reason, fee preview, refund choice when paid) / Mark as no-show (started). Server: `GET /bookings/:id/cancel-preview`, `refund_to` on staff cancel (refund first; refusal = 409 with reason). e2e-cal5: 8 pass (one defect found and fixed in the run: credit for a walk-in answered 500). Browser: panel on a real future booking, Keep appointment.
- CAL-11: migration 174 `svc_services.calendar_color` (174 because Bill's unmerged commits use 170–173); service PUT accepts it (#rrggbb or null); filters return it; calendar uses it everywhere; Offerings → service → Calendar colour with Use the default. Checked Float Tank pink in Week, then reset.
- Client 158, server 1133 pass.

### Leftover test data
Test bookings cancelled or no-show; the €90.75 test account credit for Olivia Cano was withdrawn (status refunded, remaining 0).

## Run 20261111-5 — THE-23 4.1: round 8 window, popup, sticky header, search (local, not committed)

- Built: New / Edit Appointment round 8 (components/booking/AppointmentWindow.tsx) as a window over the calendar (+ New appointment, More options, booking click; View appointment for read-only) and as the /bookings/new and /bookings/:id/edit pages (old BookingCreate / BookingEdit pages and their tests removed); popup with the round 8 customer search, service boxes, option chips, participants, free Location then Staff (dropdown above 6); sticky header, Calendar | List switch (calendar and list), no Appointments list link, hours grid fits the screen and scrolls inside.
- Server: customers `search_mode=booking` (name, surname, email before @, phone digits); availability days returns `free_times` and takes staff_id / location_id; availability with a staff member chosen for a service with no staff assigned no longer returns nothing (defect found in this run, fixed).
- Checked from the sidebar: popup (search “test” → only Test Verify; olivia → 2), More options → window prefilled, Confirm booking (created, then cancelled), Edit (own time kept, staff month colours), View only (no-show), List switch, /bookings/new page. Client 158 pass (4 new), server 1133; change-rule E2E 16 pass; e2e-caldesign 12 pass (with temporary hours, removed after).

## Run 20261111-4 — THE-23 §4: calendar look = hub screenshot (local, not committed)

- Compared David's two screenshots (hub vs localhost) element by element and changed: toolbar buttons (square 8 px, white), date “Wednesday 11 November · today”, segmented controls (navy active, white rest), BY label, + New appointment (blue), pills (white, round dot, All solid navy), column pager with dots, column headers (grey band, round dot, “N staff working”), light grid lines, 30-minute rows 30 px, 24 h labels, booking boxes (tint, coloured edge, bold dark text, centred, 80 % wide), green numbers at the right, no inner scrollbar.
- “N staff working” now = staff working that day (new server staff-working.service: same day rules as availability — shifts / patterns / day off — plus anyone booked); By Staff columns use it too.
- Checked from the sidebar with temporary opening hours (removed after). e2e-caldesign 12 pass; client 165, server 1133.
- Differences left, by decision or data: the page title and the Appointments list link (app-wide page header); no Location selector (one location in this business); names / counts are the local data (15 staff incl. 11 “E2E Reset”); payment status only in the box tooltip (the hub box shows none).

## Run 20261111-3 — BKG-26 and the calendar look (local, not committed)

- Defect found by David: Bookings/Orders (sidebar → `/bookings`) still opened the old Appointments table; the new calendar lived only at `/bookings/calendar`, and earlier runs opened that address directly. Fixed: `/bookings` = calendar (today, Day) for staff, the table moved to `/bookings/list`; customers keep their list.
- Look matched to the hub mock: tinted booking boxes with service-colour edge and dark text (payment status = small dot), 24 h times, grid at least 08:00–21:00, weeks Monday–Sunday (server week range too), Month Monday first, centred column headers, Week at most 3 boxes per time then +N (opens the day).
- Checked from the sidebar in the browser: Day today, Week, Month, grey hours (temporary hours, removed after). e2e-caldesign 12 pass (one check corrected for Monday weeks); client 165, server calendar 10 pass.

## Run 20261111-2 — suites: BKG-17, BKG-18, BKG-19, BKG-24, BKG-25 (calendar 11 Nov design, local, not committed)

- API run (localhost:3001, owner@transcend.test), e2e-caldesign: 12 checks pass — `hours_set_up` / `day_hours` (Sunday closed, holiday override with its label, Saturday 09:00–14:00, every day of the month); month staff services get a capacity when no staff are assigned (all active staff, same rule as availability); Day `slot_capacity`: booking Cold Plunge at 11:00 moves 0 booked / 13 free to 1 / 12; `day_staff` includes the booked staff member; nothing before opening; Sunday closed.
- Change-rule checks (run 20261111-1 script) rerun: all pass once the temporary hours were removed (with them, the script's 01:00 “started” booking is refused as outside opening hours: environment).
- Browser (localhost:3000): toolbar Today ‹ › · Day/Week/Month · By Service/Staff · Calendar/Grid · + New appointment; pills paged with All at the left, column pages on the same line; Day by Service columns paged (Services 1–6 of 8); 1/10 group and 1/13 staff numbers; stripes before availability starts; grey hours, closed Sunday and holiday in Week, Day and Month; popup from Day (created a booking for Adrián Sánchez, then cancelled it), Month (+ on a day lists free times), More options → New Booking prefilled (service, option, day, 11:00, location).
- Unit tests: client `BookingCalendar.test.tsx` 30 pass (tests for the replaced Day/Week code removed, 8 new); client 165, server 1133 pass.
- Environment notes: the browser extension's mouse clicks did not reach the page in this session, so clicks were sent with JavaScript (no app error). The local data has 11 staff named “E2E Reset” (left by earlier runs) who are offered for every service.
- Product note (known, not chased): resource-only services (Fire & Ice) are offered by availability on closed days; the calendar still shows those days closed.

### Leftover test data
None: temporary location hours and the holiday override were deleted; the two test bookings were cancelled.

## Run 20261111-1 — suites: BKG-19, BKG-21, BKG-22, BKG-23 (calendar and change rules, local, not committed)

- API run against localhost:3001 as owner@transcend.test: 15 checks pass (change rules: future, paid, started, cancelled; reschedule into the past refused; notes; month `services` / `capacity_days`).
- Shared room: dummy service “E2E Shared Room CAL-17” (6 places) created, tested (4 at 10:00, 3 at 10:30 refused, 2 at 10:30 saved), then archived; bookings cancelled.
- Browser (localhost:3000): pills paged with All at the left (Week, Month); no Week Summary switch; Month Calendar / Grid (Grid fits the width); cancelled booking opens as View appointment with Close only.
- Unit tests: server `booking-change-rules.test.ts` 11 pass; client `BookingCalendar.test.tsx` 58 pass.
- Not covered: month capacity numbers (the local primary location has no weekly hours, so capacity is null and only booked shows).

| Script | What changed and why |
|---|---|
| BKG-19 | Filters are pills with pages; Week Summary dropped (CAL-14, CAL-23) |
| BKG-21 | New: month Calendar / Grid per service (CAL-15, CAL-16) |
| BKG-22 | New: change rules (CAL-19, CAL-22) |
| BKG-23 | New: shared room capacity at the same moment (CAL-17) |

## Run 20261105-1 — full, after the push of 4 Nov (main at `4e43a22`, Bill's `411f334` merged)
- Commit: `4e43a22` · Migrations at: 165 + 161_import_source · Processor mode: mock
- Scope: every runner (`fullrun.sh`), including `rmig2` (SET-21, SET-22) and `rinbox`. Unit tests (with the Navy default change made after the run): server 1121 of 1122, client 191 of 191
- Result: all scripts pass (270 script checks; sweep: 14892 calls, none answered with another organisation's data). SET-21 and SET-22 now pass in full, including the Enrolled / Buyers tabs that run 20261104-3 could not reach
- `r00` and `r02` stopped at their first call with "fetch failed" (the API was restarting when the run started); both were run again straight after and pass (7 and 9). Environment, not product
- Unit tests: the one left fails only when the whole suite runs at once and changes between runs (once the queue timing test, once a segments test); each passes on its own

## Run 20261104-3 — suites for Bill's pull of 4 Nov (`411f334`, data migration Wave 2)
- Commit: `82306c8` + the merge of `411f334` · Migrations at: 165 + 161_import_source · Processor mode: mock
- Scope: the areas Bill's change touches (David, 4 Nov: no full run for a small pull). `r03` (setup), `rbill3` (SET-17 to SET-20), new `rmig2` (SET-21, SET-22); Data Migration page checked in the browser (Memberships and Packages listed, upload opens; our header, Save and separator kept). Unit tests: server 1120 of 1120, client 191 of 191; client type errors 27, the same as before the merge
- Result: the import checks pass: memberships (columns, trial, 3 imported / 4 failed with reasons, warnings for no card and a past date, period dates, card linked, allowances, no duplicates, no email) and packages (trial, 2 imported / 1 matched / 2 failed, original date, 90-day expiry, no duplicates); customers and payment methods imports (SET-18, SET-19) pass
- Not completed: the Enrolled / Buyers tab checks (SET-21, SET-22) and SET-17 Staff, SET-20, PAY-25 need the data the suites in between create (business access, staff, invoicing); running the suites in order was stopped when the cached test logins from the stopped full run got mixed up (environment, not product). The tabs read the same tables the imports write; to re-check in the next full run

## Run 20261104-1 — full, after merging Bill's work (10 commits) and building THE-22 fixes, THE-23 items 1–3 and THE-18 (Inbox)
- Commit: `c8e0267` plus the two date fixes below (committed after this run) · Migrations at: 165 (local only; Bill's 158–160 and ours 156–165) · Processor mode: mock
- Scope: every runner (r00, r02, r02b, r02c, r03, r05 to r15, Bill's checks `rbill` / `rbill3`, `rprof`, `rrefund`, `rcev`, `revdel`, `rleads`, the cross-organisation sweep) and the new runner `rinbox` (INB-01, 03, 04, 06, 07, 08, CUS-40, UIX-19, EVT-20). Unit tests: server 1119 of 1120 (the one left is the queue timing test below), client 191 of 191
- Result: all scripts pass after the fixes and corrections below (267 script checks; sweep: 9344 calls, none answered with another organisation's data)

### Failures
| Script | Step | Expected | Actual | Evidence | Verdict |
|---|---|---|---|---|---|
| BKG-02, BKG-12, BKG-16 | list | the bookings list filtered by `date_from` / `date_to` | 500 "cannot cast type integer to date" | `$` lost from the `date_to` placeholder in `6914a30` (2 Nov, our commit) | **product defect, fixed**: placeholder restored, test `bookings-list-dates` |
| — (found by the same check) | People `created_to` | People filtered by "added up to" | the same lost `$` (our `aec1b2e`) | code scan of our diff | **product defect, fixed**, same test file |
| r08 to r15 (first pass) | all | — | `fetch failed`: the API restarted during the run | API answered again minutes later; each runner passed when run again | environment |
| CUS-33, CUS-36, SET-20, PAY-05 (first pass) | — | — | stale queue rows left "processing" by the restart; data r08 / r10 create was missing | passed when run again after r08 to r15 | environment |
| BKG-14 | 1 | days of the script's month | the script still asked for October 2026, now past | — | script wrong: the month now moves with the shifted dates |
| REP-08 | summary | `total_bookings` | the report answers `totalBookings` (it always did; the 28 Oct pass compared undefined with 0) | API 1 = database 1 | script wrong: reads `totalBookings` |

### Unit test left failing
| Test | What | Verdict |
|---|---|---|
| booking-notifications · "does not process future-scheduled notifications" | times out (60 s) only when the whole suite runs, while other files use the same queue; passes alone (8 of 8, 17 s). It failed the same way in the full suite earlier the same day, before the Inbox code | test timing, not product; to be made independent of the shared queue |

### Blocked
INB-10 to INB-13 (SMS, WhatsApp, inbound email, saved replies, snooze): not built (THE-19, spec 41).

### Leftover test data
E2E `20261104-1` records in the E2E organisation and one closed E2E conversation (James Wilson) at Transcend; the demo data (`demo-seed` 1–5) is listed in the demo manifest for `demo-cleanup`.

## Run 20261028-3 — full, fresh organisation, after pulling Bill's work
- Commit: `bf80267` (merge of Bill `619bef3` into `ac0ba19`) · Migrations at: 158 (Bill's 156 gift-card expiry and 157 data migration applied) · Processor mode: mock (and the Stripe test connection already set up)
- Scope: every runner (r00 to r15, Bill's checks, profile, refunds, customer events, Bill's 2026-10-28 checks `rbill3`, sweep, routes). Unit tests: server 1000 of 1000. Type check: server 0, client 30 (unchanged)
- Result: all pass except **SET-18** (one check): **D-57**, Bill's import takes a mostly-text customer file as having no header row (KI-18). Product defect, left failing until David decides who fixes it

### Runs 20261028-1 and 20261028-2 (discarded: script dates)
- Many runners had fixed dates in the week of Monday 2026-10-26, now in the past, so slots, bookings and everything built on them failed (OFF-07, BKG-01 to 03, payroll, events…). Verdict: script wrong. The runners now take those dates shifted by whole weeks to next week (`D()` in `e2e.cjs`, same weekday and spacing) and turn Madrid local times into instants with the right summer/winter offset (`madrid()`)
- Run 2 crashed in the People runner, where the date change had landed inside a database query; fixed, and the run repeated from scratch as run 3

### Script corrections made after run 3
| Script | What changed and why |
|---|---|
| BKG-12 | The iCal check still held the date 2026-10-30; it now uses the shifted Friday. Checked against the iCal file of run 3 (DTSTART 16:00 UTC = 17:00 Madrid): passes |
| CUS-33 | Failed in the run because its email waited behind the queue (the New Customer email of every created person now adds to it); passed when run again |
| CUS-11 | Retired: its runner checks are kept as notes only (CUS-24 still uses the old import API) |

## Run 20261022-1 addendum — first-time tickets and event emails
- Scope: `rcev` (EVT-06 to EVT-14, BKG-21, REP-11), then suites 10, 12, 15, Bill's checks, CUS-29 to CUS-38 and REP-10 again. Unit tests: server 983 of 983. Type check: server 0, client 30
- Result: all pass. Two failures on the way were test data, not the product:
  - REP-07: EVT-13 had added a second business to the E2E organisation, and a business owner may manage organisation-wide reports only in a single-business organisation. The runner now archives that business after EVT-13; the earlier ones were archived
  - CUS-33: its queued email waited behind about 40 emails of the suites run just before (the sender takes 50 a minute; the script waits 60 seconds); passed when run again

## Run 20261022-1 — full, on a fresh organisation, after customer events (THE-20) and commission after a refund (THE-21)
- Commit at start: `90909b6` plus the THE-20 and THE-21 changes (committed after this run) · Migrations at: 158 (local only) · Processor mode: mock for the E2E organisation
- Scope: every runner (suites 00 and 02 to 16, Bill's checks, CUS-29 to CUS-38, REP-10) and the new runner `rcev` (EVT-06 to EVT-13, BKG-21, REP-11)
- Unit tests: server 983 of 983 (8 new). Type check: server 0, client 30 (unchanged baseline)
- Result: all scripts pass. A first pass re-ran the setup suites on the data of run 20261020-2; suites 06, 08, 10, 11 and 12 then failed because the earlier run had already changed passwords, roles and bookings (environment, not product). The fresh run passes
- On screen (automation browser, signed in through the API because the sign-in form does not take typed text there): the customer's Events list, event page, online payment with the test processor, My events and My Bookings; the owner's Settings (Customer cancellations, Commission after a refund); the staff event page (Hosted at, Ticket tax, Add ticket)

### Defects
| ID | Severity | What | Fix |
|---|---|---|---|
| D-53 | Medium | An event's capacity counted a group registration as one place, and an expired payment hold kept its place | Places are counted by group size; a hold that ran out takes no place |
| D-54 | Low | My Bookings showed a customer's appointment times in UTC | Shown in the business's time zone |
| D-55 | Medium | Found in this run's first pass, before commit: Payments Received counted a refund given as account credit as money paid out | Refunds as account credit are left out, like credit notes |
| D-56 | Medium | Staff could not add ticket types to an event on screen, so an event made on screen could not be published | Tickets tab: Add ticket (name, price, how many, everyone or members only) |

### Script corrections made after this run
| Script | What changed and why |
|---|---|
| OFF-06 | The "late" booking was tomorrow at 13:00, which is more than 24 hours away when the run happens before 13:00; it is now moved to start 12 hours ahead |
| REP-10 | The Revenue cross-check now includes event-ticket lines, which the Revenue report shows as Event Revenue |
| EVT-10 | The account-credit check now looks for the refund row of that order in Payments Received |

### Leftover test data
The E2E organisation of run 20261022-1 (with a second business "Host B" made for EVT-13). In the organisation of run 20261020-2: the CEV events and registrations of the first passes.

## Run 20261020-3 — refunds in the sales reports (D-44, option A) and the Timeline Messages filter
- Commit at start: `0572811` · Migrations at: 156 (local only) · Processor mode: mock for the E2E tenant
- Scope: suites 08 (`rprof`, CUS-29 to CUS-38), 10 (`r10`), 12 (`r12` and the new runner `rrefund`, REP-10) and Bill's checks (`rbill`), on the data of run 20261020-2
- Unit tests: server 975 of 975 (1 new: the Timeline Messages filter). Type check: server 0, client 30 (unchanged baseline)
- Result: every executed script passes after the fix and the correction below. The report screens were not opened in the browser in this run (the API results were checked); the sign-in form did not take typed text in the automation browser

### Defects
| ID | Severity | What | Fix |
|---|---|---|---|
| D-44 | Medium | (run 20261020-1) Sales reports dropped a sale entirely once any line was refunded | Option A: the sale stays on its own day at full value; each refunded line is a negative row on the day of the refund (Sales by Item, Sales by Staff, Tax Summary, Revenue, Reconciliation, Discounts & Promotions, Staff Performance). Commissions still open (KI-17) |
| D-52 | Medium | Payments Received and Reconciliation counted a debit note (method `account_debit`) as a negative payment with no type; credit notes were already left out | Debit notes are left out like credit notes: they move the account balance, not money |

### Script corrections made after this run
| Script | What changed and why |
|---|---|
| REP-04 | "Payments outside a sale" counted every non-charge row as money given back, so a debit note made by Bill's checks turned it €10 short; it now counts only payments and refunds |
| CUS-31 | Messages is no longer empty: it is compared with the sent rows of `apt_notification_queue` and `mkt_campaign_recipients`, one line per kind, channel and day |

### Leftover test data
Four REP-10 orders (ORD-2026-0021, 0022, 0034 and 0036, one unit refunded each) in the E2E business of run 20261020-2.

## Run 20261020-2 — full run after the customer profile (step B again, of the B, A, B plan)
- Commit at start: `88b8835` (profile, THE-16) · Migrations at: 156 (local only; not yet on Neon) · Processor mode: mock for the E2E tenant, Stripe test for the seed business
- Method: as run 20261020-1, plus the runner `rprof` (CUS-29 to CUS-38). Fresh data in tenant `E2E 20261020-2 SysTenant B`
- Unit tests: server 974 of 974 (8 new in `customer-profile.test.ts`), client 186 of 186, shared 12 of 12. Type check: server 0, client 30 (unchanged baseline)
- Result: every executed script passes after the fixes and corrections below

### Progress
| Suite | Result |
|---|---|
| 00, 03 to 15 | all pass (7, 24, 16, 16, 14, 26, 22, 18, 14, 8, 8, 13, 12) |
| 02 Auth | all pass after two runner corrections (AUTH-04, AUTH-17) |
| Bill's features (PAY-19 to PAY-24, SYS-18, REP-09) | 8 of 8 |
| Customer profile (CUS-29 to CUS-38) | 10 of 10 |
| Cross-organisation sweep | 13,622 calls: 4 leaks found (D-48 to D-51), fixed, 0 after |
| 16 Browser tours | 57 business screens as owner (including two profiles, every profile tab and Timeline filter, and New order), 12 as platform admin, 10 as tenant owner: no failed request, no console error, no crash |
| 01 Journeys | not run as sequences; covered by suites 05 to 15 |
| 17 Inbox | Blocked (spec 47 not built) |

### Defects
| Id | Severity | Summary | State |
|---|---|---|---|
| D-48 | High | Another organisation could read a staff member's availability patterns given the staff id | Fixed |
| D-49 | High | … the staff member's service assignments | Fixed |
| D-50 | High | … the staff member's location assignments | Fixed |
| D-51 | Medium | Another organisation could read a service's reviews (names, ratings, text) given the service id | Fixed |

The sweep reads one record per table, so fresh data reached records earlier runs did not; all four predate this work.

### Script corrections made after this run
| Script | What changed and why |
|---|---|
| AUTH-04 | The refresh checks wait and retry when the login limiter answers 429 (it ran inside the same minute as other logins) |
| AUTH-17 | The 11 attempts are sent directly: the shared login helper (changed in run 20261020-1 to retry on 429) hid the limiter's answer |

### Leftover test data
The `E2E 20261020-2 …` tenant and business; an empty open order for James Wilson in the seed business `…0002` (created by the New order check in the browser tour).


## Run 20261020-1 — full run after pulling Bill's work (step B of the B, A, B plan)
- Commit at start: `d5c57bf` · Migrations at: 155 (applied locally and on Neon) · Processor mode: mock for the E2E tenant, Stripe test for the seed business
- Method: the API runners of run 20261012-6 (scratchpad `r00` … `r15`, `sweep`) plus a new runner `rbill` for Bill's features; the browser for the screen tours. Data in tenant `E2E 20261020-1 SysTenant B`, business `E2E 20261020-1 Biz B`
- Unit tests: server 966 of 966, client 186 of 186, shared 12 of 12 (after updating one membership test to Bill's rule). Type check: server 0, client 30 (unchanged baseline)
- Result: every executed script passes after the corrections and fixes below

### Progress
| Suite | Result |
|---|---|
| 00 Preflight | 7 of 7 |
| 02 Auth, access, isolation | all pass (AUTH-04 first hit the login rate limit: environment) |
| 03 System, 04 Tenant | 24 of 24, plus SYS-18 |
| 05 Billing layers | 16 of 16 |
| 06 Business setup | 16 of 16 after moving the runner's fixed test week (it had become today and the past; bookings are allowed at most 30 days ahead) |
| 07 Offerings | 14 of 14 |
| 08 People | 26 of 26 |
| 09 Bookings | 22 of 22 |
| 10 Checkout & payments | 18 of 18 after PAY-08 was rewritten for refunds from the order; new PAY-19 to PAY-24 pass |
| 11 Accounting & payroll | 14 of 14 |
| 12 Reports | 8 of 8 after D-43 and a REP-05 correction; REP-09 passes |
| 13 Marketing, 14 Website, 15 Events/community | 8, 13, 12: all pass |
| Cross-organisation sweep | 13,205 calls, 0 leaks after D-46 and D-47 |
| 16 Browser tours | 56 business screens as owner, 13 as platform admin, 10 as tenant owner, 7 addresses as customer: no failed request, no console error, no crash; above-level addresses bounce to the dashboard. One finding: D-45 |
| 01 Journeys | not run as sequences; their steps are covered by suites 05 to 15 |
| 17 Inbox | Blocked (spec 47 not built) |

### Defects
| Id | Severity | Summary | State |
|---|---|---|---|
| D-43 | High | The dashboard's month revenue and the Payments Received report ignored orders that were partially refunded (and, in the report, refunded orders and their refunds), so they understated the money taken once refunds from the order (Bill's line refunds) were used | Fixed |
| D-44 | Medium | Sales reports count only orders still `completed`: a sale disappears from them once any line is refunded | Open: needs a decision on how refunded lines show |
| D-45 | Medium | Customers cannot list events: the page they reach is the staff Events screen, and their role cannot read events | Open: product gap |
| D-46 | Critical | Another organisation's owner could read a business's payroll lines (pay, deductions) given the pay period id | Fixed: the business is required and checked |
| D-47 | High | Another organisation could read a challenge's participants (names, progress) given the challenge id | Fixed: scoped to the tenant |

### Script corrections made after this run
| Script | What changed and why |
|---|---|
| PAY-08 | Rewritten: since Bill's `764002c` a sale is refunded from its order, line by line; services are not refundable, memberships and packs are cancelled |
| REP-04 | "Money taken" now includes partially refunded and refunded sales, less every refund |
| REP-05 | The payroll check compares with the database instead of a fixed amount from the previous run |
| SET-* (runner) | The fixed test week moved from 19–24 October to 9–14 November |
| Runners | Logins wait and retry on the rate limit (429); the run id comes from `RUN` |
| Unit test | `memberships.test.ts`: a second membership in the same plan is refused (`ALREADY_ENROLLED_IN_PLAN`); other plans are allowed |

### Leftover test data
The `E2E 20261020-1 …` tenant and business, and an unused `E2E 20261020-1 …` set from the first attempt of suite 06.

## Run 20261012-6 — full run (suites 00, 02 to 16)
- Commit at start: `2a62bc8` · Migrations at end so far: 143 · Processor mode: Stripe test (platform, seed tenant, seed business); mock for the E2E tenant
- Method: each script is driven through the API by a repeatable script (kept in the session scratchpad: `r00`, `r02`, `r02b`, `r03`, `r05`, `r06`, `r07`, `r08`, `r09`, `r10`, `r11`, `r12`, `r13`, `r14`, `r15`, and `sweep` for the cross-organisation check), with the browser used for screens, menus and typed addresses. Data is created in a dedicated tenant `E2E 20261012-6 SysTenant` and its business `E2E 20261012-6 Biz` (time zone Europe/Madrid)
- A script is marked `Verified` when every check passed after fixes. Scripts whose remaining part is purely visual are noted below

### Progress
| Suite | Result | Not yet run |
|---|---|---|
| 00 Preflight & smoke | 19 of 20 pass | SMK-11 (theme toggle) to be re-checked in suite 16 |
| 02 Auth, access, isolation | 17 run, all pass after fixes | AUTH-07 (tenant menu, to re-check after the role fix), AUTH-12 (context switcher, browser) |
| 03 System admin | 13 pass after fixes | SYS-04, SYS-07, SYS-14 (map screen), SYS-15 (needs a Google Places key) |
| 04 Tenant admin | 10 pass after fixes | TEN-06 (context switcher), TEN-08 (prospect filters) |
| 05 Billing layers | 16 of 16 pass after fixes, with real Stripe test charges | BILL-03 card entry in the hosted fields was replaced by a server-side confirmation with Stripe test methods |
| 06 Business setup, schedule, clock | 16 of 16 pass after fixes | Screens themselves only covered by the smoke tour |
| 07 Offerings & pricing | 14 of 15 pass after fixes | OFF-05 (image upload, browser) |
| 08 People | 24 pass after fixes (plus CUS-18 from run 4) | CUS-09 (360 tabs), CUS-10 (quick actions), CUS-27 (column choice) need the screen; their API parts pass |
| 09 Bookings, calendar, check-in | 21 pass after fixes | BKG-08 (KI-1), BKG-17 and BKG-20 (calendar visuals), CHK-04 (late arrival, membership) |
| 10 Checkout & payments | 18 of 18 pass after fixes (mock processor; PAY-16 expiry path not waited for) | Card entry in the hosted fields and the receipt screen are browser checks |
| Cross-organisation sweep | 8,712 calls: every GET route that takes an id, opened as another organisation's owner with this run's record ids. 0 leaks after fixes | The same sweep as a customer login, and for routes that change data |
| 11 Accounting & payroll | 14 of 14 pass after fixes | Screens only covered by the smoke tour |
| 12 Reports | 8 of 8 pass after fixes (all 19 catalogue reports run) | Dashboard cards, sorting and filtering on screen are browser checks |
| 13 Marketing | 7 pass after fixes; MKT-05 Blocked (no sequence builder); MKT-09 to MKT-20 Blocked (spec 48 not built) | Screens |
| 14 Website & widget | 12 pass after fixes | WEB-05 (media upload) and the widget's own screen and messages are browser checks |
| 15 Events, community, integrations | 11 pass after fixes; INT-03 Blocked (API keys cannot be used yet) | Screens; the feature flags for Events and Community are off by default |
| 16 UI cross-cutting | UIX-08, 09, 10 pass: 60 business screens as owner, 14 as system admin, 12 as tenant owner, opened in the browser with no failed request and no console error; addresses above the login's level bounce to the dashboard | Dark / light contrast, keyboard, responsive, long content: not run |
| 01 Journeys | not run as sequences; their steps are covered by suites 05 to 15 | all 16 |
| 17 Inbox | Blocked (spec 47 not built) | |

### Defects found and fixed in this run
| Id | Severity | Summary |
|---|---|---|
| D-23 | Critical | Any signed-in user could read and change another tenant's customers, services and bookings by passing that business's id. The server never checked that the caller could reach the business named in a request |
| D-24 | Critical | A tenant owner passed every platform-only check (`requirePermission('*:*')`): all tenants, all users, platform configuration, platform billing |
| D-25 | Critical | The Query Editor gave a tenant owner the whole database (it was described as tenant-scoped; it has no tenant filter) |
| D-26 | High | Tenant-level endpoints were open to business owners (`settings:*`): create tenant users as full tenant owners, create and archive businesses, tenant reports and billing, prospects, own billing plan and credits, the tenant's billing run and bank details |
| D-27 | High | A suspended tenant's users, a deactivated user and users of an archived business could still sign in and keep using open sessions |
| D-28 | High | Seed tenant owner (and tenant owners of older tenants) held the Business Owner role and became business users after a page reload; staff created from Business Setup had no role and signed in as "customer" with no permissions (migration 138) |
| D-29 | High | Booking times were compared with opening hours and staff availability on the UTC clock, not in the business's local time. Outside UTC, offered slots were shifted and could be refused when booked |
| D-30 | High | DATE columns travelled as the previous day on a server outside UTC (holiday closures and day overrides never matched; date fields drifted) |
| D-31 | High | Service / location assignments on the staff page and those the booking engine reads were two unconnected lists (migration 140) |
| D-32 | High | Resources required by a service, and their maintenance windows, were never applied to slots or bookings |
| D-33 | High | A declined platform or tenant charge could not be collected after the card was replaced (processor idempotency key reused with a new card) |
| D-34 | Medium | Manual "Run now" billing runs did not appear in Billing Activity |
| D-35 | Medium | A customer login could ask for another customer's saved payment methods; method endpoints did not check the owner level |
| D-36 | Medium | Platform and tenant screens, and modules outside a staff role's permissions, opened as empty shells when the address was typed |
| D-37 | Medium | Managers were refused the list of locations on the Schedule screen |
| D-38 | Medium | Sign-ins, lock-outs and password resets were not in the audit log |
| D-39 | Medium | Events and Community could not be switched on: their feature flags did not exist (migration 139) |
| D-40 | Medium | Daily booking limit per provider stored but never enforced; checked-in bookings did not block their provider or resource in conflict checks; deactivated staff still offered as providers and still able to sign in |
| D-41 | Medium | Second staff member with an existing email accepted (second profile on one login); leave could be requested for another person; overlapping and out-of-hours shifts accepted |
| D-42 | Low | Tenant contract end date before start accepted; business edits not audited; duplicate prospects accepted; staff metrics failed; time clock refused unusual email endings; a system admin could deactivate themselves |
| D-43 | Critical | Two requests for the same slot at the same moment could both be saved (the checks and the insert were separate steps); the second one failed only by accident, on the booking reference. Bookings of a business are now decided one at a time |
| D-44 | Critical | The booking edit screen wrote the new time, provider, service and variant straight to the record: no conflict, opening-hours, availability, resource or capacity check, and the end time and price kept the old variant's values. Rescheduling checked only the provider's and customer's other bookings. Both now go through the same rules as a new booking |
| D-45 | High | Day and week calendar views failed (server error) on any day that had a booking of a shared or group service |
| D-46 | High | A shared session disappeared from the offered slots as soon as it had one booking; remaining places were not reported unless the service had its own availability rule. Capacity counted bookings, not people |
| D-47 | High | Check-in covered every business of the tenant (dashboard, no-shows, reports, check-in by booking or code). It is now limited to one business; "today" and report dates are the business's days |
| D-48 | High | A refused check-in (wrong day, cancelled, already in) still answered "ok" and saved a check-in record, which then blocked the real check-in. Walk-in check-in failed for every service (written against columns that do not exist). A kiosk could not work without a staff login |
| D-49 | High | Recurring series read their time as UTC (15:00 became 16:00 or 17:00 in Madrid) and skipped opening hours, provider availability and capacity |
| D-50 | High | A new business got no chart of accounts, so none of its sales reached the ledger (migration 141 repairs existing ones) |
| D-51 | High | Discount codes could be created but not used at checkout; neither codes nor promotions counted their uses, so limits never applied |
| D-52 | Medium | The profile listed every tag of the business as the person's tags; a first booking or visit never moved the lifecycle stage; archived people could be booked; name search missed accented names; importing a known person did not fill in their missing details |
| D-53 | Medium | A paused or draft service could be booked and an inactive plan sold; a category with services could be archived; price changes were not written to the price history; a refused booking said only "Failed to create booking" |
| D-54 | Medium | A no-show without a fee was not recorded (missing from the person's record and the report); the booking horizon was shown but not applied; a freed place was never offered to the waitlist and confirming an offer made no booking; a person could not rejoin a waitlist |
| D-55 | Critical | An order could be read, and lines added to it, by any signed-in user of any organisation (orders were looked up by id alone). The same for service variants and staff, plan and package contents, merchandise variants, resource requirements and utilisation, found by the sweep. Records addressed by id are now checked against the caller's business |
| D-56 | Critical | Paying an order by card on the checkout screen booked the money twice (once "on account", once for the order) and left the customer with spendable account credit of the same amount. A cash, transfer or check sale recorded no payment at all (missing from Payments and the Billing tab, not refundable, booking shown as unpaid). The order now takes or records its payment on the server in one step (migration 142) |
| D-57 | High | A customer login could list the business's payments, transactions, invoices, vouchers and gift cards with their codes (the Customer role's bookings:read permission opened them) |
| D-58 | High | Two simultaneous "pay" requests could pay an order twice; a card charge had no stable key, so a repeated request charged again |
| D-59 | Medium | A paid booking could be checked out again (a second order for the same visit); a no-show fee was closed as "paid by card" without charging anything; a renewal whose card had been removed was skipped quietly on every run, so the membership stayed active and unpaid |
| D-60 | Critical | Payroll could not be run for anyone who has a tax profile (it read the pay frequency from a column that does not exist), and the failed run left the period stuck, able only to be finalized empty. A period can now be run again until it is finalized |
| D-61 | High | Tax tables exist for 2024 only: a pay run in a later year withheld nothing, silently. The latest table up to the pay year is used |
| D-62 | High | A sale with a discount posted an entry that did not balance (revenue net of the discount, and the discount again). A voided journal entry counted twice in the P&L (the original left out, the reversal kept) |
| D-63 | High | A bill could be paid before approval, and paid any number of times for any amount. A bank statement and its lines could be read by any organisation; one journal entry could be matched to several statement lines |
| D-64 | Medium | Finalizing payroll posted nothing to the ledger; the staff-costs report left out the current period; a recovered (retried) renewal was not posted to the ledger; pay periods generated ahead kept the old length after a change of pay frequency; tax profiles accepted negative values and any pay frequency was accepted |
| D-65 | Critical | A business named in the X-Business-Id header was never checked: any signed-in user could run any report, and export it, for any business of any organisation |
| D-66 | High | The summary reports (revenue, bookings, memberships, staff, customers, financial) covered every business of the tenant for every user |
| D-67 | High | Payments Received counted a sale twice when it had a payment (order and payment both listed). The dashboard showed revenue as a fixed 0 and counted cancelled bookings in "today" |
| D-68 | Medium | Reports bucketed days by the database server's clock, not the business's (a sale just after midnight fell on the previous day or month); an inverted date range was accepted and a malformed date crashed; a scheduled report had no run time, so it never ran |
| D-69 | High | A campaign that was "sent" was only queued: nothing delivered it, it stayed "sending" for good and its figures stayed at 0. Sending now hands each message to the provider, records it per recipient and on the person's timeline, and closes the campaign |
| D-70 | High | The public unsubscribe address accepted any person's id with any organisation's id: anyone holding an id could switch off someone's messages |
| D-71 | Medium | A lead form accepted an invalid email (creating a person with it) and answered "server error" to an empty form; its public page returned the record's internals; its conversion rate could exceed 100 %. An empty sequence could be switched on; a scheduled campaign could not be given a new time, and a time in the past was accepted |
| D-72 | High | A website page had no published version: every saved edit was public at once (migration 143 keeps the published copy) |
| D-73 | Medium | The public site data returned the whole site record with the organisation's id and hosting details; the contact form accepted empty and malformed submissions, answered with the stored record, crashed for an unknown organisation and had no limit on how often it could be sent; a second page with the same address answered "server error" |
| D-74 | Medium | A slot held in the booking widget stayed on offer in the internal booking form (holds without a chosen provider were ignored) |
| D-75 | Critical | Events: registrations, attendees, tickets and the waitlist of any organisation's event could be read and changed by id; anyone signed in could register any person for any event |
| D-76 | High | Redeeming a negative number of points added points. A review could be left by someone who never had the service |
| D-77 | High | Webhooks never fired: nothing sent "booking created" or "booking cancelled" to subscribers. The signing secret was returned in every listing; deliveries of any organisation's webhook could be read by id; a webhook could point into the server's own network |
| D-78 | Medium | Events: an event could be published with no ticket; a full event turned people away instead of using its waitlist, and nothing could confirm a paid registration or a waitlist offer into a registration; cancelling an event left its registrations active; a recurrence ignored "end after N" and could not be cancelled (query error); the public calendar returned the whole record. A provider could not get their own calendar feed |
| D-79 | High | After a page reload a tenant owner was sent back to the dashboard from every organisation screen (the route guard compared two spellings of the role) |
| D-80 | High | The Memberships screen crashed, taking the whole application with it, as soon as the business had one membership (it read fields the list does not return) |
| — | — | 635 API handlers answered "server error" without recording the cause; they now log it |

### Observations (not changed)
- Adding a tenant user always creates a full tenant owner; there is no lesser tenant role in the form.
- A business owner can change tenant-wide feature overrides and tenant configuration values (`settings:*`). The business Settings screen relies on some of these keys.
- The audit log is read per tenant: a system admin sees another tenant's entries only after switching context into it.
- A password-reset email goes to a fake mailbox locally (Ethereal), so the link cannot be read back; the token rules were checked with a known-value token.
- Punches made at the time clock are never rewritten; a correction is a manual entry.
- The receiving bank account is shown back to the tenant in full (it is their own data, not a credential).
- A booking carries one resource, so only the first "required" resource requirement of a service is applied.
- A promotion changes a price only through its code at checkout; prices shown while booking change through pricing rules.
- "Reset" on a booking means "undo check-in"; a completed booking cannot be reopened.
- Check-in settings (grace period, walk-ins on or off) are shared by all businesses of a tenant.
- The waitlist has no screen yet; it works through the API only.
- A customer login cannot create bookings on the staff endpoint; customers book through the widget and portal.
- Gift cards: issuing a card takes no payment and posts nothing to the ledger; a sale paid with a gift card is posted to Cash like a cash sale. Gift-card accounting needs a decision (a liability account and a sale step).
- Vouchers can be created and validated, but nothing redeems them at checkout yet (single-use and maximum uses cannot be reached).
- A subscription started from "Subscriptions" charges nothing at the start; the first charge is the first renewal. A membership sold at checkout is paid in the order.
- A membership with a failed renewal stays "active" while retries are open; there is no "past due" status.
- A sale without a customer has an order and a ledger entry but no row in Payments (a payment needs a customer).
- No split payment: one order, one method.
- The manual, approvable "time entries" in payroll are not used by the pay run; hours come from the time clock, the schedule or bookings, as the hourly rule says.
- Tax documents are always of the US "W-2" kind and show no withheld tax, also for Spain.
- AP aging includes a bill from the moment it is entered, before approval.
- The stored daily metrics behind the configurable dashboard widgets, and scheduled reports, exist per organisation only. A business-level user may use them when the organisation has a single business; otherwise they get an empty set.
- The summary "revenue" report (older generation) means the price of completed bookings, not money taken; the catalogue's Revenue and Payments Received reports are the money figures.
- Events, Community and Integrations (webhooks, API keys, calendar feeds), like the website, belong to the organisation, not to a business: in an organisation with several businesses every business owner sees and manages the same ones. Making them per business needs a business column on their tables and is not done.
- API keys can be created and revoked but nothing accepts them yet.
- Event tickets have no payment step: staff confirm a paid registration by hand after taking the money at checkout. Recurring events are created already published and without tickets.
- The website is one per organisation, not per business: every business owner of the organisation edits the same site.
- With "payment before confirmation" switched off, a package or membership taken through the widget becomes active without any payment.
- Sequences: there is no builder (screen or endpoint) to give a sequence its steps, and no pre-built ones, so a sequence cannot be switched on. The engine behind it is covered by unit tests only.
- A scheduled campaign is stored with its time, but nothing was seen sending it when the time comes; "send now" works.
- The unsubscribe address identifies the person by id, not by a signed link.
- A scheduled report is created and listed, but nothing was seen sending it during this run.
- Orders completed before a business had a chart of accounts (earlier in this run) have no ledger entry; they are not back-filled.

### Leftover test data
Tenant `E2E 20261012-6 SysTenant B` with business `E2E 20261012-6 Biz B`: three staff, a location, a room and a sauna cabin, services (Svc, Svc2, Massage, Sauna), about 60 people, bookings in the weeks of 19 and 26 October 2026 and a few on the day of the run, promotions, pricing rules, discount codes, a kiosk registration, billing plans and Stripe test charges. Seed business: staff login `e2e-20261012-6-reset@daystream.test`.

---

## Run 20261012-5 — remaining People screens (spec 46), exploratory
- Commit: `5d7937d` plus local changes · Migrations at: 136 · As: business owner, seed business
- Scope: the screens built in this round. Not a suite run

| Checked | Result |
|---|---|
| Segments: starter set listed in plain words, labelled Rules / Fixed list | Pass |
| Create a fixed list ("E2E VIP list") | Pass |
| Create a segment with a rule; live count before saving ("3 people match right now") | Pass |
| People list: hide Phone and Added columns; their filters go too; choice remembered | Pass |
| Tick all three people, bulk "Add to a fixed list", confirmation states "3 people", result "3 people changed" | Pass |
| Campaign form: audience picker; email "0 of 3 will receive it" (nobody agreed), SMS "1 of 3" with the reasons for the rest | Pass |
| Profile Financial Summary in euros (balance due, lifetime value, account credit) | Pass |

### Findings
| Id | Severity | Summary | State |
|---|---|---|---|
| D-21 | Low | Profile Financial Summary showed fixed placeholders | Fixed, test added |
| D-22 | High | A campaign could not be given an audience from the screen, so none could be sent since the segment became mandatory | Fixed |

Not exercised in the browser: bulk tag / owner / stage / archive (covered by unit tests), removing a person from a fixed list, editing an existing segment, reception seeing no bulk controls (CUS-27 cross-check).

### Leftover test data
In the seed business: fixed list `E2E VIP list` (3 people), segment `E2E leads`.

---

## Run 20261012-4 — People screens (spec 46), exploratory
- Commit: `37aad94` plus the uncommitted spec 46 work · Migrations at: 136 · As: business owner, seed business
- Scope: not a suite run. First look in the browser at screens that until now were covered only by unit tests
- Result: all screens work after four fixes

| Checked | Result |
|---|---|
| Menu and list named "People"; view tabs All / Leads / Customers / At risk / Former with counts; Source, Owner, Last activity columns | Pass |
| Add person with a phone number and no email (CUS-18) | Pass: saved as CUST-0003, source "Added by staff", marked Incomplete |
| Add person whose phone already exists | Pass: refused with "Open their profile" |
| Profile: fact strip, owner picker, stage | Pass (badge layout fixed) |
| Consent tab: switching SMS marketing on asks for a reason and shows it in the history | Pass (after D-20) |
| Possible-duplicate banner, merge preview, merge; old link redirects to the surviving person | Pass (after D-18) |
| Segments page lists the eight starter segments | Pass |

### Findings
| Id | Severity | Summary | State |
|---|---|---|---|
| D-17 | High | A refused "add person" filled in the existing person's empty details (an email was attached to someone else's record) | Fixed, test added |
| D-18 | High | After a merge the profile form kept its old values and offered them as unsaved changes | Fixed |
| D-19 | Medium | Date of birth did not show in the profile form and lost a day per save on a server outside UTC | Fixed |
| D-20 | Low | Consent reason asked through a browser pop-up; replaced by an inline field | Fixed |
| — | Low | Profile header badges stretched across the card; style warning on the view tabs; timeline not refreshed after a merge | Fixed |
| D-21 | Low | Profile Financial Summary shows fixed "$0.00 / Good" placeholders | Open |

### Leftover test data
In the seed business: `E2E PhoneOnly` (CUST-0003, SMS consent recorded) with two merged records behind it (CUST-0004, CUST-0005). The 17 stray people left by earlier test runs were removed.

---

## Run 20261012-3 — smoke (suite 00), after the second round of fixes
- Commit: `417c0e6` plus uncommitted local fixes · Migrations at: 135 · Processor mode: stripe-test
- Result: 20 passed · 0 failed · 0 blocked (of 20). SMK-11 (theme toggle) carried over from run 2; everything else re-executed
- Duration: about 20 minutes for the smoke part
- Method: as before, in the Chrome session chosen by the user

### What changed since run 2
| Area | Change |
|---|---|
| D-7 | Processor configuration is limited to the caller's own level (AUTH-21 verified through the API for owner, tenant and system) |
| D-8 | New `GET /bookings/filters`; Bookings list, booking create / edit and the calendar take the business time zone from it; login stores the currency for managers and staff. Reception now sees filled filters and no failed calls on `/bookings`; a booking stored at 10:00 UTC shows as 12:00 PM (business in Europe/Madrid) |
| PRE-08 | Server 895 of 895, client 186 of 186, shared 12 of 12, twice in a row |
| SMK-06 | Staff, resource and location detail open, using the E2E dummy records |
| SMK-08 | Widget lists "Fire & Ice · 1 hr 30 min · €80.00" for the seed business |

### Product bugs found by repairing the unit tests, all fixed
| # | Bug |
|---|---|
| 1 | Creating an API key always failed (12-character prefix into a 10-character column) |
| 2 | Staff and customer calendar-feed routes were unreachable (shadowed by the public token route) and feed content queried a column that does not exist |
| 3 | Financial report failed: AP / AR aging queries invalid; AR read a non-existent booking column (now aged from invoices); payroll total read non-existent columns |
| 4 | Memberships report, daily membership metrics and membership export read the retired membership tables |
| 5 | Daily check-in metrics read a table renamed in July (`check_in_records`) |
| 6 | Resource lookup for a service read a table renamed in July (`service_resource_requirements`) |
| 7 | Saving an active pay rule without retyping its dates failed (date object sent as text) |
| 8 | System accounts in the chart of accounts could be archived |
| 9 | Enrolling a customer who already has a membership returned a server error instead of a clear "already enrolled" (409) |
| 10 | Community reactions and reviews always failed (login id used as customer id) |
| 11 | Staff reference numbers collided once past STF-999, so creating staff failed |
| 12 | Unit tests wiped tenant-wide data in the development database on every run (staff, resources, events, check-in records) |

### New findings, open
| Id | Severity | Summary |
|---|---|---|
| D-10 | Medium | Reception / therapist on `/bookings/calendar`: 403 on `/locations` and `/services` |
| D-11 | Low | `/check-in` logs a React duplicate-key warning |
| D-12 | Low | Seeded service "Fire & Ice" references a deleted resource (404 on booking edit, page still works) |
| D-13 | Medium | Community: challenges, points, badges and courses still use the login id as customer id |
| KI-12 | Gap | No way to configure the booking widget from the product |

### Leftover test data
Kept on purpose in the seed business `…0002`: customer James Wilson and booking `BK-2026-0004` (2026-10-20), `E2E Therapist` (login `e2e.therapist@daystream.test`), `E2E Treatment Room`, `E2E Main Location`, time zone Europe/Madrid, widget enabled.

---

## Run 20261012-2 — smoke (suite 00), after fixes
- Commit: `417c0e6` plus uncommitted local fixes · Migrations at: 135 · Processor mode: stripe-test (sandbox connection saved at platform, tenant and business level; connection test passed)
- Result: 17 passed · 1 failed · 2 blocked · 0 skipped (of 20). PRE-01 to PRE-07 and PRE-09 carried over from run 1 except PRE-02 (135 = 135), PRE-07 (now test mode) and PRE-09 (server 0, client 30 type errors), which were re-checked
- Duration: about 25 minutes
- Method: as run 1, in the Chrome session chosen by the user; screenshots taken for the query editor, "Customer not found" and the customer's My Bookings screen

### Failures
| Script | Step | Expected | Actual | Evidence | Verdict |
|---|---|---|---|---|---|
| PRE-08 | 1 | All Vitest suites pass | Server 220 of 960 fail (34 files); client 3 of 187 fail (`BookingEdit`, `DayPicker`, `ThemeProvider`); `moduleRegistry` now passes (15 of 15) | Test output | Stale tests (KI-10): files unchanged since July while the code moved on |

### Re-verified fixes
| Defect | Check | Result |
|---|---|---|
| D-1 | Owner opens `/marketing`, `/cms`, `/cms/blog`, `/cms/media`, `/integrations`, `/check-in` | Data loads, no failed calls. Reception reaches `/check-in`; reception gets 403 on marketing |
| D-2 | Sign out in the UI, then refresh with the pre-logout token | 401 |
| D-3 | Customer sidebar and routes | Sidebar: Dashboard, Bookings/Orders only. `/customers`, `/clock`, `/admin/tenants` land on `/dashboard`. `/bookings` is "My Bookings", read-only |
| D-4 | Customer token on bookings API | Lists only its own booking; another booking's detail and iCal return 404; calendar returns 403 |
| D-5 | Server start log | No `ERR_ERL_PERMISSIVE_TRUST_PROXY` after the change (local). Production unchanged until `TRUST_PROXY` is set |
| D-6 | Open a non-existent customer | "Customer not found", no unhandled rejection |

### New findings
| Id | Severity | Summary |
|---|---|---|
| D-7 | High (security) | `/pay/processors/config` (read, test, save) checks only `settings:*`: a business owner can address the platform level or another tenant / business. Read confirmed; write not attempted. Not fixed (spec 10 code in progress) |
| D-8 | Medium | Staff (reception, therapist) on `/bookings`: 403 on `/admin/businesses`, `/staff`, `/services`. Filters are empty and the business time zone is never loaded, so times show in UTC. Managers also get 403 on `/admin/businesses`. Not fixed |
| — | Low | A `fulfillment_token` key was present in local storage after logout in this browser profile; origin not traced |

### Blocked / skipped
| Script | Reason |
|---|---|
| SMK-06 | Customer detail, service detail and booking edit open. No staff, resource or location exists in the seed business (KI-9) |
| SMK-08 | Not repeated; the widget is still not enabled for the seed business |

### Script corrections made after this run
| Script | What changed and why |
|---|---|
| PRE-07 | Query parameters are `tenant_id` / `business_id`, not `owner_id` (run 1 queried the wrong scope for tenant and business) |
| SMK-07 | Expectation now describes the customer's read-only "My Bookings" and the redirects |

### Leftover test data
Kept on purpose: customer "James Wilson" (`customer@transcend.test`) in business `…0002` and booking `BK-2026-0004` on 2026-10-20, so the customer login has something of its own to show. The second `npm run test` pass added more test tenants / businesses to `daystream_dev` (KI-10).

---

## Run 20261012-1 — smoke (suite 00)
- Commit: `417c0e6` · Migrations at: 134 (115–134 applied at the start of this run) · Processor mode: mock (no connection configured at platform, tenant or business level; no Stripe keys in `.env`)
- Result: 12 passed · 6 failed · 2 blocked · 0 skipped (of 20)
- Duration: about 45 minutes, including `npm install`, migrations and calibration of the scripts
- Method: API checks with curl; screens toured in Chrome with a probe recording, per screen, the heading, visible error text, failed API calls and console errors. Screens were not all inspected visually.

### Failures
| Script | Step | Expected | Actual | Evidence | Verdict |
|---|---|---|---|---|---|
| PRE-08 | 1 | All Vitest suites pass | Client: 8 of 185 tests fail in 4 files (`moduleRegistry` 5, `ThemeProvider` 1, `BookingEdit` 1, `DayPicker` 1). Server: 222 of 960 fail in 35 files (mostly 500 / 404 where 200 / 201 expected, and `Cannot destructure property 'rows'`). Shared: 12 of 12 pass. Root script also exits non-zero because `packages/mobile` has no `test` script | Test output of this run | Not classified: there is no earlier baseline, so it is unknown which failures came with commit `417c0e6` |
| SMK-01 | 1 | Sidebar matches the persona | Customer persona's sidebar shows **Time Clock** and **My Hours** (staff features). Other six personas correct | Sidebar text after login | product defect (D-3) |
| SMK-04 | 1 | Each screen opens cleanly | As owner, `/marketing` and `/cms` render but their API calls return 403 "Insufficient permissions"; the pages show an empty state ("No pages yet") instead of an error | `GET /api/v1/marketing/campaigns`, `/marketing/sequences`, `/cms/site`, `/cms/pages` → 403 | product defect (D-1) |
| SMK-04 | 1 | Customers, Offerings and calendar show seeded data | The seed accounts' business (`…0002` "DayStream") holds 1 customer, 1 service, 3 bookings, no staff, resources or locations. The populated demo data is in another business ("Transcend Health", `83e81f01…`) that none of the seed logins belongs to | Database counts per business | environment (KI-9) |
| SMK-05 | 1 | Each screen opens cleanly | As owner, 403 on `/check-in` (`/check-in/dashboard`), `/cms/blog`, `/cms/media`, `/integrations` (`/integrations/marketplace`). The other 17 screens open cleanly | Probe output | product defect (D-1) |
| SMK-07 | 1 | Customer self-service shows only own data | `/bookings` for a customer is the staff Appointments screen (New Appointment, New Sale, staff filter) and fires three 403 calls (`/admin/businesses`, `/staff`, `/services`). `/customers` also renders for a customer (data refused with 403). Through the API the customer token lists all 3 bookings of the business, none linked to that customer (`customer_id` null) | Screenshot of `/bookings` as James Wilson; `GET /api/v1/bookings` with the customer token | product defect (D-3, D-4) |
| SMK-10 | cross-check | Refresh token no longer works after logout | `POST /api/v1/auth/refresh` with the pre-logout refresh token returns 200. Browser side passes (login page after back, tokens removed from storage) | Response status | product defect (D-2) |

### Defects found
| Id | Severity | Summary |
|---|---|---|
| D-1 | High | The seeded **Business Owner** role has no `marketing:*`, `cms:*`, `integrations:*` or check-in permission, but the sidebar offers Marketing and Website and the routes open. Six owner screens are unusable, and they hide the 403 behind an empty state. |
| D-2 | High (security) | Logout does not revoke the refresh token. Likely cause, not confirmed: `AuthContext.logout()` fires `POST /auth/logout` without waiting and the page reloads at once, cancelling the request. |
| D-3 | High | Customer persona gets staff navigation and staff screens: Time Clock, My Hours, the staff Appointments screen, and an unguarded `/customers` route. |
| D-4 | High (isolation, to confirm) | A customer token can list bookings of the business that do not belong to that customer. Seen with bookings whose `customer_id` is null; AUTH-suite scripts must confirm with bookings owned by another customer. |
| D-5 | Medium | Server start logs `ERR_ERL_PERMISSIVE_TRUST_PROXY`: `trust proxy` is `true`, which lets a client bypass the IP-based login rate limit with a forged header. |
| D-6 | Low | Booking edit for booking `f564aa39…` requests a resource that returns 404; the page still renders. Opening a non-existent customer shows "Customer not found" correctly but logs an unhandled promise rejection. |

### Blocked / skipped
| Script | Reason |
|---|---|
| SMK-06 | Customer detail (all five tabs), service detail and booking edit opened. Staff, resource and location detail could not be opened: the seed accounts' business has none (KI-9) |
| SMK-08 | `/login` and `/forgot-password` pass. The widget answers "Widget is not enabled for this business" (a correct, friendly state); listing offerings needs the widget enabled first |

### Script corrections made after this run
| Script | What changed and why |
|---|---|
| PRE-06 | Login needs `tenant_id` in the body; the persona is not in the token, so the check now reads `user.role` |
| PRE-07 | The endpoint needs `owner_level` (and `owner_id`); "nothing configured" (`data: null`) counts as safe |
| PRE-08 | Warning added: server tests write to `daystream_dev`; the root script fails on `packages/mobile` |
| PRE-09 | Client baseline recorded: 31 type errors |
| SMK-08 | Widget URL needs `business_id` and `product_id`, and the widget must be enabled |

### Leftover test data
The smoke scripts created nothing. PRE-08 (`npm run test`) added 1 tenant and 2 businesses ("Other AP Biz", "Other BK Biz", "Test Provisioning Tenant") to `daystream_dev`, on top of about 65 similar leftovers from earlier test runs. Not removed.
