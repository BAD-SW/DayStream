# DayStream

Multi-tenant SaaS booking and business-management platform for service businesses
(wellness/recovery centers, studios, spas, clinics, gyms). Like Momence/Mindbody,
aimed at health-optimization businesses. First real customer target: **Transcend
Health Mallorca**.

**Before coding, read `AGENTS.md`** (KIRO-maintained conventions; may describe
target state the code hasn't reached yet).

## Working rules

- When unsure, ask; don't guess. Any behaviour choice not covered by a decision the
  owner made (defaults, hiding/showing options, who may do what) is asked in chat
  before building it.
- Work only on what was requested.
- Verify end to end before saying "done": open the change the way a user would
  (from the sidebar, not a typed URL) and compare it with the design it implements.
- Implement DayStream Hub designs exactly: same structure, CSS and values. If the app
  can't match (missing data or model), ask.
- If a test is blocked for lack of data, create `E2E …` dummy data or enable the
  setting, then test. Don't report it as Blocked.
- Commits are authored by `davidmedinaf` alone: no `Co-Authored-By` trailer.
- Linear (free plan, 250 issues): propose titles before creating; one ticket per
  area, merged aggressively; all TBD/TBC items in one single ticket; project
  "Daystream CORE".

## End-to-end testing

The test book is `docs/e2e/` (`README.md` = rules, coverage, sync marker;
`suites/` = test cases; `RUN-LOG.md` = run history). Two halves:
- **API:** runners in `C:\AI\PROJECTS\_tools\daystream-e2e\` (`fullrun.sh`).
- **Browser:** Playwright in `packages/e2e` (`npm run e2e -w packages/e2e`; report
  in `packages/e2e/report`). One test per case, titled with the case ID.
  Chrome by hand only to compare a screen with its Hub design.

- **Keep the book current, unasked.** After every change of ours and every pull of
  Bill's work: add, update or retire the test cases it affects, then move the
  "Synced through commit" marker. A feature without test cases is a gap to fix at
  once, not later.
- **Two kinds of run, as David asks:** *updates* = every case touched by the
  latest changes; *full* = every case in the book, all of it.
- **Really execute every case.** No skipping, no assuming a case passes, no
  counting a case as run because a similar one passed. Never decide alone to skip
  a case.
- **How a case counts as executed:** run through the API (runners) **and** in the
  real app in the browser (Playwright), both. Only one of the two = not executed.
  Cases with no screen (e.g. dependency or migration checks) say so in the book.
- **Every new or changed case gets its runner check and its Playwright test in
  the same session.**
- **Where:** dev copy :3000 / :3001 (dev DB). Payments use **Stripe test mode**
  (test cards), not the mock processor.
- **Blocked = impossible to run, not inconvenient.** Missing data or a setting
  that is off is not a blocker: create `E2E …` data or enable it. A real blocker is
  reported to David with: the case, why it can't run, and what is needed to run it.
- **Time or size problems:** say so before starting and agree phases/blocks with
  David; never shrink the run on my own.
- **Report:** every case appears in the result as passed, failed or blocked (with
  reason). Failures carry a verdict: product defect, rule changed (needs David's
  decision) or test wrong. Never edit a case just to make it pass. Record each run
  in `RUN-LOG.md`.

## Product rules

- **Wording:** "business" = DayStream's paying client ("tenant" = an organisation
  owning several businesses); "customer" = the end user who books.
- Business users see only business-level modules and data, never tenant/system.
  An API that lets them reach tenant/platform data is a defect.
- Times are shown in the business's local time (`sys_businesses.timezone`). UTC on
  screen is a defect.
- Business-wide configuration lives under **Settings**; feature screens link to it.
- Money is integer cents, shown as currency.
- A service can't go live without at least one variant (duration + price).
- Staff = a user login + an HR profile; creating one creates both.

## UI standards (apply to every page)

- One Save button per page, in the title row; changed fields, sections and tabs are
  marked; Save is enabled only when something changed; message: "You have unsaved
  changes."
- Leaving with unsaved changes asks "Leave without saving?" with Leave / Stay.
- Title row and tabs stay sticky under the top bar; little space above the title.
- No page or table opens with a filter applied. Date lists sort newest first.
  Filter popovers: Clear beside Cancel / Apply.
- Tables: column filter = icon beside the sort icon; multi-select with typing,
  tick then Apply/Cancel; no paging, the page scrolls with title row and table
  header pinned. Date filters: quick ranges + two-month calendar + typed
  From/To dd/mm/yyyy; a preset reopens showing its name.
- Reusable pieces: `components/unsaved/DraftSections.tsx` (useDraft),
  `components/unsaved/LeaveGuard.tsx`, `StickyPageTop.tsx`, TabBar `changed`.
- Roll a new UI standard out one module at a time.
- Custom design system (not Tailwind/MUI); dark/light mode everywhere.

## Personas

Persona is fixed per login (in the JWT). `system` and `tenant` users can switch
their active *context* to a tenant/business without changing persona.

| Persona | Scope | Main modules |
|---|---|---|
| `system` | Whole platform | Tenants, Coverage Map, Prospect Categories, Users, Configuration, Audit Log, Query Editor |
| `tenant` | One organisation | Businesses, Prospects, Users, Billing, Reports |
| `business` | One business | Customers (CRM), Appointments, Schedule, Offerings, Business Setup, Accounting (incl. Payroll), Reports, Marketing, Website, Settings |
| `customer` | End user | Own bookings and events |

Trap: in the tenant admin UI, "customers" means **businesses**.

Hierarchy: Platform → Tenant → Business → Locations, Services (→ variants), Staff,
Resources, Customers.

## Running locally

- `npm run dev` from the repo root. Ports come from `.env`
  (`CLIENT_PORT` / `SERVER_PORT`; `.env.example` defaults 4000/4001).
- David's machine: dev copy **3000 / 3001**; testing copy (worktree
  `DAYSTREAM-testing`, DB `daystream_testing`) **2000 / 2001**. Never use
  4000/4001 there: another app runs on them.
- API docs: `/api/docs` on the API port.

## Test accounts (password `password123`)

| Email | Persona / role |
|---|---|
| `system@daystream.test` | system, platform admin |
| `tenant@daystream.test` | tenant owner |
| `owner@transcend.test` | business owner |
| `manager@transcend.test` | business, manager |
| `reception@transcend.test` | business, front desk |
| `therapist@transcend.test`, `trainer@transcend.test` | business, staff |
| `customer@transcend.test` | customer |

`owner@transcend.test` works in business `…0002`, named "DayStream". The
`*@transcend.test` accounts hold the rich demo data. If the header shows the wrong
business, clear `sessionStorage.ds_active_context` (THE-13).

## Known issue

Availability for resource-type services with **no staff assigned** has a known bug
in the staff-list handling (`availability.service.ts`). Not a new bug to chase.

Current status, roadmap and decisions: the **DayStream Hub**, not this file.
