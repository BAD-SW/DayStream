# Suite 03 — System Admin (platform operators)

Persona: `system@daystream.test`. Covers specs 03 (tenants, configuration, feature flags), 24 (query editor), 31 (prospect categories, coverage map, territories), 37 (themes), and the system Reports / Processes pages added with spec 10. Platform billing has its own suite (05). Conventions: [README](../README.md).

---

### SYS-01 · Create and edit a tenant
`P0` `regression` · Spec 03 R2 · Status: Verified
1. At `/admin/tenants`, create `E2E {RUN} SysTenant` with all required fields, an owner `e2e-{RUN}-sys@daystream.test`, currency and contract start/end dates.
2. Reopen it; in the Settings tab change the name and a locale field; save.
**Expect:** the tenant window opens as a wide tabbed modal: Overview, Settings, Billing, Charge History, Audit Trail. Edits persist after reload. Required fields are enforced with inline messages.
**Cross-check:** the Audit Trail tab lists the edit with field-level from → to and the acting user.

### SYS-02 · Tenant contract dates validate
`P1` `regression` · Commit `b4c704f` · Status: Failing
1. Set a contract end date before the start date. 2. Clear the dates. 3. Set valid dates.
**Expect:** step 1 is refused; steps 2–3 follow the rules in the form (record whether dates are mandatory). The removed legacy billing fields (frequency / amount) no longer appear anywhere in the tenant window.
**Run 20261207-2:** product defect: the date fields show MM/DD/YYYY but an en-GB browser stores typed dates as DD/MM ("12/31/2027" became 2027-01-01); the API refusal "The contract end date cannot be before its start date" is not shown on screen.

### SYS-03 · Suspend and re-activate a tenant
`P0` `regression` `guarded` · Spec 03 R2 · Status: Failing
**Pre:** `E2E {RUN} SysTenant` only. Never the seeded tenants.
1. Suspend from the Overview tab. 2. Try to log in as that tenant's owner. 3. Activate. 4. Log in again.
**Expect:** while suspended the owner cannot use the app (login refused or a suspended notice); after activation access returns with data intact.
**Cross-check:** Audit Trail shows one clean entry per status change (not duplicated).
**Run 20261207-2:** product defect: suspend and activate are audited (usr_audit_log tenant.suspended / tenant.activated) but not listed in the tenant window's Audit Trail.

### SYS-04 · Manage businesses from the system level
`P1` `regression` · Spec 03 R2 · Status: Failing
1. Using the context switcher, enter the E2E tenant; create a business; edit it; archive it.
**Expect:** the business appears, updates and is archived (not hard-deleted); archived businesses are excluded from active lists.
**Run 20261207-2:** needs David's decision: the archived business stays in /admin/businesses, marked Archived. That fits the UI rule "no table opens with a filter applied" but not this case's "out of the active list".

### SYS-05 · System users: create, edit, deactivate
`P0` `regression` · Spec 02 R4 · Status: Verified
1. At `/admin/users` create a user `e2e-{RUN}-admin@daystream.test`; change their role; deactivate/delete them.
**Expect:** list reflects each change; the deactivated user cannot log in; a system admin cannot remove their own last admin access.

### SYS-06 · Configuration tabs load and save
`P1` `regression` · Spec 03 R7 · Status: Verified
1. At `/admin/config`, open every tab (email, storage, notifications, platform billing / receiving account, payment processors, API keys, prospects, logs, query history).
2. Change one harmless value (for example a notification toggle), save, reload, then restore it.
**Expect:** every tab renders; the change persists and is restored. Secrets are shown masked and are never returned in clear by `GET /api/v1/admin/system-config/*`.

### SYS-07 · Email and storage "test" actions report honestly
`P2` `regression` · Status: Verified
1. Press the test action on the email and storage tabs.
**Expect:** a clear success or a clear, specific failure. Never a silent no-op. (Email test must target a `.test` address.)

### SYS-08 · Feature flag turns a module on and off
`P0` `regression` · Spec 03 R8; Bill `42be667`, `8e804dd` · As: system, then customer · Status: Failing
1. Record the state of `feature.events`. Turn it on. 2. As customer, reload: check the sidebar. 3. Turn it off; as customer reload. 4. Restore the original state.
**Expect:** the customer's Events module appears in step 2 and disappears in step 3.
**Note (7 Dec 2026):** since spec 51 gap 6 (`42be667`) staff `/events` opens the Bookings calendar, so the flag only drives the customer's Events module. Community is no longer a flag: migration 217 made it the module `module.community` (see SYS-20).
**API:** `r03` — the Events flag and the Community module exist; a customer can read the flags that decide their modules.
**Run 20261207-2:** product defect: customer (and manager, reception) get 403 on GET /admin/feature-flags, so the customer's Events module never shows.

### SYS-09 · Audit log: filter, page, and trace an action
`P1` `regression` · Spec 02 R9 · Status: Failing
1. Filter the log by action type, by user, and by date range covering this run; page forward and back.
**Expect:** filters combine correctly; the entries from SYS-01 to SYS-08 are present with the right actor.
**Run 20261207-2:** product defect: tenant changes are stored with the edited tenant's id; the platform Audit Log lists only the active context's tenant, so they cannot be found there.

### SYS-10 · Query editor runs a read query
`P1` `regression` · Spec 24 R5–R8 · Status: Verified
1. At `/query-editor`, browse the schema; run `SELECT id, name FROM sys_tenants LIMIT 5`.
2. Save the query; reopen it from saved queries; export the result.
**Expect:** results render in a table with row count and timing; the query appears in history; the export downloads with the same rows.

### SYS-11 · Query editor refuses anything but reads
`P0` `negative` · Spec 24 R2, R4 · Status: Failing
1. Run in turn: an `UPDATE`, a `DELETE`, a `DROP TABLE`, two statements separated by `;`, a `SELECT` hiding a write (`SELECT 1; DELETE …`, a data-modifying CTE).
2. Run a deliberately heavy query (large cross join).
**Expect:** every write is rejected before execution with a clear reason and no data changes; the heavy query is stopped by the row / time limit or can be cancelled.
**Cross-check:** each attempt, including the rejected ones, is in query history and the audit log (spec 24 R11).
**Run 20261207-2:** product defect: rejected queries are not written to sys_query_history (only audited as query_validate_reject), and the screen shows "Request failed with status code 400/408" instead of the API's reason.

### SYS-12 · Query editor is closed to other personas
`P0` `negative` · Spec 24 R1 · As: owner, reception, customer · Status: Verified
1. Open `/query-editor`; call `POST /api/v1/query-editor/execute`.
**Expect:** denied in the UI and 403 from the API. (Record what a tenant owner gets: the route comment says system admin and tenant owner are allowed, tenant-scoped.)

### SYS-13 · Prospect categories CRUD
`P1` `regression` · Spec 31 R2 · Status: Verified
1. At `/admin/prospect-categories` add category `E2E {RUN} Cat` mapped to a Google Places type; edit it; delete it.
**Expect:** each change is reflected in the list.
**Cross-check:** while it exists the category is offered for prospect generation in the tenant window (Settings → Prospects). Changed 7 Dec 2026: the tenant's own Prospects page has had no category menu since the column filters (2 Nov 2026); its Category column filter lists only categories of existing prospects.

### SYS-14 · Coverage map and territory assignment
`P1` `regression` · Spec 31 R1, R3; commit `31d1108` · Status: Verified
1. Open `/admin/coverage-map`. 2. Open the E2E tenant's Settings → territory; pick a territory with the territory picker; preview; save.
**Expect:** the map renders (or shows a clear "maps key missing" state, not a crash); the preview shows the territory composition before saving; after saving the map shows the tenant's coverage.
**Cross-check:** `GET /api/v1/prospects/territories/{tenantId}` returns the saved territory; overlapping an already-assigned territory is flagged.

### SYS-15 · System-level prospect generation
`P2` `regression` `needs-config` · Spec 31 R4; commit `31d1108` · Status: Blocked
**Pre:** a Google Places API key is configured (Configuration → API keys). Otherwise `Blocked`.
1. For the E2E tenant, preview generation, then generate prospects for one category in its territory.
**Expect (Bill `efa58ad`, `f790458`):** generation starts in the background and the panel shows live progress and the final result (no waiting on one long request, no cost-estimate dialog); the Google Places usage table beside the buttons shows this month's calls; generation creates prospects only inside the territory and stays within the per-run call limit; running it again does not duplicate them.
**Run 20261207-2:** blocked: no Google Places API key configured.

### SYS-16 · System reports and processes pages
`P1` `regression` · Spec 10 task 2.6; commit `7f15b06` · Status: Verified
1. Open `/admin/system-reports`; run each report in the catalog with a date range.
2. Open `/admin/processes`; view the Platform Billing Run schedule; change the run time; save; restore.
**Expect:** every catalogued report opens in the runner and returns rows or an explicit empty state; the schedule saves and there is still exactly one platform schedule row afterwards.
**Cross-check:** `GET /api/v1/pay/platform-billing-schedule` returns the saved time and timezone.

### SYS-17 · Themes: list, apply, protect built-ins
`P2` `regression` · Spec 37 R1, R2, R6 · Status: Verified
1. `GET /api/v1/themes`; apply a different theme through the UI if a theme gallery exists (otherwise through the system-theme setting in Configuration); reload; restore.
2. Try to delete a built-in theme.
**Expect:** the applied theme changes the UI tokens after reload and is restored; built-in themes cannot be deleted.

### SYS-18 · Platform email settings (SMTP in the database)
`P1` `regression` · Bill `70390ca` (queue-driven email engine) · As: system, owner · Status: Failing
1. Configuration → Email: open the settings. 2. As a business owner, call the same settings. 3. **Test connection** without a host.
**Expect:** the settings load for the platform admin without showing the password; the business owner is refused; a test without a host is refused with a clear message. A saved change applies without restarting the server.
**Not scripted:** a real send (local SMTP is Ethereal; no real address is ever used).
**Run 20261207-2:** product defect: a test without SMTP host shows "Connection failed" instead of the API's "SMTP host is required.".

### SYS-19 · Google Places usage monitoring settings
`P2` `regression` `needs-config` · Bill `eec0be4` · As: system · Status: Blocked
**Pre:** a Google Cloud project with Application Default Credentials on the machine (see `docs/LOCAL_DEVELOPMENT.md`). Otherwise `Blocked`.
1. Configuration → Google Cloud: set the project id (and the optional impersonation account and free threshold); save. 2. Open the prospect generation panel.
**Expect:** the settings are saved without any key file; the usage table shows this month's Places calls read from Google Cloud Monitoring; a business owner cannot read or change the settings.
**Run 20261207-2:** blocked: no Google Cloud application-default credentials on this machine (`gcloud auth application-default login` and a project needed).

### SYS-20 · Modules: platform, Apply list, tenant Features tab
`P0` `regression` · Spec 51 R20 (criteria 2–4, 8, 9, 12, 13); Bill `8e804dd`, `5b0b8e8` · As: system, owner, tenant · Status: Verified
1. Configuration → Feature Flags → Modules: Community is off for the platform (Apply disabled). 2. Apply beside Promotions: search the E2E tenant (created this run, so not ticked); tick it; the summary says "Switch on for 1, off for 0"; save. 3. Open the tenant's window → Features: Promotions is given, Community cannot be given; take Promotions away, then give it back.
**Expect:** a new tenant gets no module by itself; Apply gives the module to exactly the ticked tenants (others unchanged); the Features tab shows the same state; a module off for the platform cannot be given; taking a module from a tenant hides it from its businesses and refuses new use (`MODULE_OFF`, "Promotions is not switched on…"); giving it back restores each lower level's own choice; only the system administrator reaches the platform level; every change is in the audit trail with its level.
**API:** `rmods`.

### SYS-21 · System starter templates
`P1` `regression` · Spec 51 R17; Bill `c7ac4f6` · As: system, owner · Status: Verified
1. Configuration → Templates: check the five new document types and a starter per type. 2. Create an active system template for Task Reminder. 3. As owner, Business Setup → Templates → Task Reminder: find it marked System with Preview and Duplicate (no Edit); duplicate it. 4. Delete the system template.
**Expect:** one starter per document type, inactive; a business sees only active system templates, read only; Duplicate makes the business's own "Copy of …" copy, not active, remembering its source; a business owner cannot reach the system routes.
**API:** `rmods`.
