# Phase 51: Competitive Gaps - Design Document

**Date**: November 2026
**Status**: 🎨 Design Phase — Gap 1 (Forms, waivers and e-signature)
**Dependencies**: Phase 47, Phase 21, Phase 44, Phase 15, Phase 28

---

## Overview

One section per gap, written when the gap is started. Gap 1 delivers forms (built on Business Setup > Templates, completed on a device in the business or from a link, signed, stored as a PDF) and, because the PDF must live in the platform's file storage, it also finishes the storage layer: the local and S3 backends both working from Configuration > Storage, one folder structure for every file, a one-time move of existing files, and complete anonymisation.

Requirements: requirements.md, Requirement 1 (criteria 1-11).

---

## Table of Contents

1. [Gap 1: Forms, waivers and e-signature](#1-gap-1-forms-waivers-and-e-signature)
   - [1.1 Storage: local and S3 from Configuration](#11-storage-local-and-s3-from-configuration)
   - [1.2 Folder structure and the one-time move](#12-folder-structure-and-the-one-time-move)
   - [1.3 Data model](#13-data-model)
   - [1.4 The form definition](#14-the-form-definition)
   - [1.5 Building forms (Business Setup > Templates)](#15-building-forms-business-setup--templates)
   - [1.6 Completing a form](#16-completing-a-form)
   - [1.7 The signed PDF](#17-the-signed-pdf)
   - [1.8 Which forms apply, and what's missing](#18-which-forms-apply-and-whats-missing)
   - [1.9 Viewing, printing and emailing a copy](#19-viewing-printing-and-emailing-a-copy)
   - [1.10 Anonymisation and personal-data export](#110-anonymisation-and-personal-data-export)
   - [1.11 API](#111-api)
   - [1.12 Security](#112-security)
   - [1.13 Build order](#113-build-order)
2. [Gap 2: Treatment charting](#2-gap-2-treatment-charting)
3. [Gap 3: Virtual waiting room](#3-gap-3-virtual-waiting-room)
6. [Gap 6: Scheduled events (Requirement 6)](#6-gap-6-scheduled-events-requirement-6)
7. [Gap 7: Retail inventory (Requirement 7)](#7-gap-7-retail-inventory-requirement-7)
14. [Gap 14: Tips (Requirement 14)](#14-gap-14-tips-requirement-14)
15. [Service add-ons (Requirement 15)](#15-service-add-ons-requirement-15)
17. [Starter templates (Requirement 17)](#17-starter-templates-requirement-17)
18. [Appointment history (Requirement 18)](#18-appointment-history-requirement-18)
19. [Paying with a membership or package (Requirement 19)](#19-paying-with-a-membership-or-package-requirement-19)
20. [Features per business, set by the tenant (Requirement 20)](#20-features-per-business-set-by-the-tenant-requirement-20)

---

## 1. Gap 1: Forms, waivers and e-signature

### 1.1 Storage: local and S3 from Configuration

**Today**: `services/storage.service.ts` picks its backend once, at start-up, from the `STORAGE_BACKEND` environment variable; only the local folder (`local_path`) is read from Configuration > Storage. The `S3Storage` class throws "not yet implemented" on every call. Configuration > Storage saves `storage_type`, `local_path`, `s3_bucket`, `s3_region`, `s3_access_key` and `s3_secret_key`, but choosing AWS S3 has no effect, Test Connection for S3 only checks the fields are filled in, and the secret key is stored and returned to the browser in plain text.

**Change**:

- **Backend from Configuration.** The storage service reads `storage_type` (and the S3 settings) from `sys_system_configurations` (category `storage`) with the same 60-second cache it uses for `local_path`, and builds the matching backend. Saving the Storage page clears the cache, so a change takes effect at once without a restart. `STORAGE_BACKEND` / `STORAGE_LOCAL_PATH` remain only as a fallback when nothing is configured.
- **S3 backend implemented** with the AWS SDK v3 S3 client (`@aws-sdk/client-s3`, pinned version): `save` → PutObject, `read` → GetObject, `delete` → DeleteObject, `deleteDirectory` → ListObjectsV2 + DeleteObjects for the prefix, `exists` → HeadObject. The bucket is private.
- **Credentials.** When an access key and secret are configured they are used; when both are blank the SDK's default credential chain is used, so on AWS an IAM role can replace stored keys entirely.
- **Secret key encrypted.** On save, `s3_secret_key` is encrypted with `utils/encryption.ts` (AES-256-GCM, the same as payment processor secrets) and stored as `s3_secret_key_encrypted`. GET returns a masked placeholder ("configured") instead of the key; saving with the field left as the placeholder keeps the stored key.
- **Test Connection proves the location.** For both backends it writes a small test object under `_connection-test/`, reads it back, compares, and deletes it, reporting the step that failed. For S3 it tests the values in the form before they are saved.
- **Public files under S3.** Public files (logos, website media, staff/resource/product/service images) are currently served by `app.use('/storage', ...)` straight from the local folder with `res.sendFile`. That route changes to stream through `storage.read`, so the same URLs work with either backend. It keeps refusing anything under a `private` folder. (A CDN in front of S3 is a later performance step, not part of this gap.)

### 1.2 Folder structure and the one-time move

One helper, `storagePaths` (server `utils/storage-paths.ts`), builds every path, so no feature writes paths by hand again. Layout:

```
tenants/{tenantId}/
  tenant/public/
    website/{file}                                    CMS media (the website is the tenant's)
    staff/{staffId}-{uuid}.{ext}                      staff photos (staff belong to the tenant)
  businesses/{businessId}/
    public/
      branding/logo-{uuid}.{ext}, favicon-{uuid}.{ext}
      resources/{resourceId}-{uuid}.{ext}
      products/{productId}/{size}/{fileId}.{ext}      merchandise images (original, medium, thumbnail)
      services/{serviceId}/{size}/{fileId}.{ext}      service images (original, large, medium, thumbnail)
    private/
      customers/{customerId}/
        documents/{uuid}.{ext}                        uploaded documents
        photos/{uuid}.{ext}                           customer photo
        forms/{submissionId}.pdf                      completed forms
        data-exports/{uuid}.pdf                       personal-data exports
```

Each customer has one folder with fixed subfolders by kind (`documents`, `photos`, `forms`, `data-exports`); files sit in them named by their own id. There is no folder per file. A subfolder only exists once its first file is saved.

`private` stays a path segment, so the public route's guard ("refuse any path containing a `private` segment") covers every business's private files.

**No empty folders.** On S3 a folder is only a prefix of file names, so it disappears with its last file. On the local file system folders are real, so the local backend tidies them: `delete(path)` removes the file and then each parent folder that is left empty, stopping at the business's `private` or `public` folder; `deleteDirectory(path)` removes the folder itself with everything in it. Every feature therefore leaves no empty folders behind.

CMS media and staff profiles belong to the tenant, not one business (the website is the tenant's, and staff can work across its businesses), so their files sit in the tenant's own public folder.

Every writer builds its path with `storagePaths` (`utils/storage-paths.ts`) and gets the tenant from the business (`tenantOfBusiness`), never from the caller. Replacing a logo, favicon, resource photo, staff photo or product image deletes the file it replaces; deleting website media deletes its files. File names carry a random id, so a replaced image gets a new URL rather than a stale cached one.

**The one-time move** is a server script, `npm run storage:relayout` (`scripts/storage-relayout.ts`):

1. For each place a file reference is stored, it lists the rows, works out the new path with `storagePaths`, copies the file to it, checks the copy reads back identically, updates the row, then deletes the old file. The references, found by every `storage.save` in the code:
   - customer documents (`cus_documents.storage_path`)
   - customer photos (`cus_customers.photo_path`)
   - personal-data exports (`cus_data_exports.storage_path`)
   - business logo and favicon URLs
   - CMS media file paths
   - resource photos
   - staff photos
   - merchandise images
   - service images

   The exact columns for the last five are confirmed at build time.
2. `--dry-run` lists what would move, and the counts, without touching anything.
3. It is safe to run again: rows already in the new layout are skipped, so an interrupted run can be resumed.
4. It works against whichever backend is configured. A row whose file is missing is reported and left unchanged.
5. When it finishes it removes the old top-level folders it emptied (`private/customer-documents`, `businesses`, `cms`, `staff` and so on), so only the new layout remains.

It is run once on the current environment. A real deployment starts empty and writes only the new layout.

### 1.3 Data model

Migration `168_forms.sql`. Tables carry `tenant_id` and `business_id` like every business table.

```sql
-- A form a business builds. One row per language version; versions of the same form share group_id.
frm_forms (
  id UUID PK, tenant_id UUID NOT NULL, business_id UUID NOT NULL,
  group_id UUID NOT NULL,                 -- the form across its language versions
  name VARCHAR(200) NOT NULL,
  language VARCHAR(10),                   -- NULL = the default version
  definition JSONB NOT NULL,              -- headings, text and fields (1.4)
  version INTEGER NOT NULL DEFAULT 1,     -- +1 on every saved change
  applies JSONB NOT NULL DEFAULT '{}',    -- when it applies (1.8)
  renew_after_months INTEGER,             -- NULL = never needs renewing
  is_active BOOLEAN NOT NULL DEFAULT true,
  status VARCHAR(20) NOT NULL DEFAULT 'active',   -- active | archived (soft delete)
  created_by, created_at, updated_at,
  UNIQUE (group_id, language)
)

-- A request to complete a form: a secure link, or a session on a device in the business.
frm_requests (
  id UUID PK, tenant_id, business_id, customer_id UUID NOT NULL,
  group_id UUID NOT NULL, booking_id UUID NULL,
  channel VARCHAR(16) NOT NULL,           -- device | email (sms later, with gap 4)
  token_hash VARCHAR(64) NOT NULL UNIQUE, -- SHA-256 of the link token; the token itself is never stored
  expires_at TIMESTAMPTZ NOT NULL,
  status VARCHAR(16) NOT NULL DEFAULT 'pending',  -- pending | completed | expired | cancelled
  created_by UUID, created_at, completed_at
)

-- A completed form: a reference to its PDF and the facts of the signing. No answers.
frm_submissions (
  id UUID PK, tenant_id, business_id, customer_id UUID NOT NULL,
  form_id UUID NOT NULL, group_id UUID NOT NULL, form_version INTEGER NOT NULL,
  form_name VARCHAR(200) NOT NULL, language VARCHAR(10),
  request_id UUID NULL, booking_id UUID NULL,
  completed_via VARCHAR(16) NOT NULL,     -- device | link | staff
  completed_by_user UUID NULL,            -- set when staff completed it on the customer's behalf
  signed BOOLEAN NOT NULL,                -- had an "I agree" + signature, both given
  signed_at TIMESTAMPTZ, ip_address INET, user_agent TEXT,
  storage_path VARCHAR(500) NOT NULL, size_bytes INTEGER NOT NULL,
  sha256 VARCHAR(64) NOT NULL,            -- hash of the stored PDF, for tamper evidence
  created_at
)
```

Indexes: `frm_forms (business_id, status)`, `frm_submissions (customer_id, group_id, signed_at DESC)`, `frm_requests (customer_id, status)`. Customer foreign keys cascade on delete, consistent with other customer records.

The answers are never written to the database. They exist only in the request that submits the form, long enough to draw the PDF.

### 1.4 The form definition

`definition` is an ordered list of items:

```ts
type FormItem =
  | { id: string; type: 'heading'; text: string }
  | { id: string; type: 'text'; text: string }                    // a paragraph, e.g. the waiver wording
  | { id: string; type: 'write_in' | 'date' | 'yes_no'; label: string; required: boolean }   // write_in: one multi-line text answer
  | { id: string; type: 'single_choice'; label: string; required: boolean; options: string[] }
  // A checkbox table: a label, a list of entries and 1-4 columns. Entries run down each column, then across.
  // The customer ticks the ones that apply. Related groups (e.g. Cardiovascular, Cancer) are separate tables.
  | { id: string; type: 'multi_choice'; label: string; required: boolean; options: string[]; columns?: number }
  | { id: string; type: 'agree'; label: string }                  // "I have read and agree…" — always required
  | { id: string; type: 'signature'; label: string };             // a signature line — always required
interface FormDefinition { items: FormItem[] }
```

It lives in `packages/shared` with a validator used by both the builder and the server. It checks known types, labels present, choices with at least two options, and `agree` and `signature` either both present or both absent. A form with them is a **signed** form.

### 1.5 Building forms (Business Setup > Templates)

The Templates tab's type list gains **Forms**. Choosing it shows the business's forms in the same list style the other templates use: name, language tag, Active / Inactive, plus Edit, Duplicate and Delete (archive). The editor behind it is a form builder (new `FormTemplateEditor` component), not the rich-text document editor.

- **Header settings:**
  - Name.
  - Language (blank means the default version).
  - Active.
  - "Renew after" (never, or a number of months).
  - "Applies to": before a first visit, and/or for chosen services (see 1.8).
- **Items:** An ordered list. Each item has a type picker, its label or text, Required (for answer fields) and options (for choices). Items can be moved up and down and removed. "Add" buttons cover each type.
- **Preview:** It shows the form exactly as the customer will see it.
- **Language versions:** "Add language version" copies the form into a new row with the same `group_id` and a chosen language, for the business to translate. The default version has no language set, and its settings ("applies to", "renew after") are the group's.
- **Saving:** Saving increases `version`. Submissions record the version signed, and the PDF shows exactly what was signed, so editing a form never changes a past signing.

### 1.6 Completing a form

All three ways use one customer-facing page, `/forms/:token` (public, outside the app layout, in the business's branding).

1. **On a device in the business.**
   - Staff choose **Fill in form** on the customer's profile, a booking or the check-in screen, then pick a form.
   - The server creates a `device` request valid for 1 hour, and the page opens on the same device.
   - Staff hand the device over. When the customer submits, the page shows "Thank you, please hand the device back" and nothing else.
2. **From a link.**
   - Staff choose **Send form**, pick a form and send it by email (SMS joins with gap 4).
   - The link is valid for 7 days.
   - Sending again cancels the earlier link for that form.
3. **By staff, on the customer's behalf.**
   - Used for forms without a signature, such as an intake form taken over the phone.
   - Staff fill it in inside DayStream, and the submission records the staff member as the person who completed it.
   - A signed form can't be completed by staff, because the signature must be the customer's own. Staff use the device or link ways instead.

The page:
- **Language:** It shows the version in the customer's preferred language if the group has one, otherwise the default. Other versions are offered as a language switch.
- **Fields:** It renders each item and validates required fields.
- **Signature:** It captures the signature on a canvas with a finger, stylus or mouse, with a Clear button. A drawn signature and the ticked "I agree" are both required before Submit is enabled.
- **Links:** A link that's expired, used or cancelled shows a plain "This link is no longer valid, ask the business for a new one."

### 1.7 The signed PDF

On submit, the server:

1. Validates the answers against the form version, and the signature image (PNG, at most about 200 KB).
2. Draws the PDF with pdfkit (already used for documents and the personal-data export):
   - The business name and logo header.
   - The form name, version and language.
   - Each question with its answer.
   - The waiver text, with "I agree" shown ticked.
   - The signature image, the customer's name, and the signing date and time in the business's time zone.
   - A footer with the submission reference, IP address and device, and "SHA-256 of this document is recorded by DayStream".
3. Saves it to `…/private/customers/{customerId}/forms/{submissionId}.pdf`.
4. Records the submission with the PDF's SHA-256 and marks the request completed.
5. Adds a timeline entry on the customer ("Form completed: Cold Plunge Waiver"), with no answers in it.
6. Discards the answers.

If storing the PDF fails, nothing is recorded and the customer is asked to try again. A submission never exists without its file.

### 1.8 Which forms apply, and what's missing

`applies` (`{ first_visit?: boolean; service_ids?: string[] }`) and `renew_after_months` describe when a form is needed. For a customer, optionally in the context of a booking, each active form group is:

- **Not needed:** It doesn't apply to this customer or booking.
- **Done:** A signed or completed submission exists for the group, and it's within `renew_after_months` if set.
- **Missing:** It applies and no submission exists.
- **Out of date:** It applies, and the latest submission is older than `renew_after_months`.

`first_visit` applies when the customer has no completed booking yet. A form with no rules is never required: staff simply use it when they choose.

The status is shown, never enforced:
- **Customer profile:** A Forms section with each applicable form's status, plus Fill in form and Send form.
- **Booking detail:** A "Forms: 1 missing" note.
- **Check-in screen:** A small badge on the customer's row.

Bookings and check-ins are never blocked.

### 1.9 Viewing, printing and emailing a copy

The customer profile's Forms section lists the customer's submissions: form, date, version, how it was completed, and signed or not. Each has three actions:

- **View:** Opens the PDF, streamed through an authenticated route, as uploaded documents are today.
- **Print:** Opens the same PDF for the browser's print dialog.
- **Email a copy:** Emails the PDF to the customer's address as an attachment. `email.service` gains an optional `attachments` field, which nodemailer supports. The email is recorded on the timeline.

Any staff member can see completed forms (`customers:read`). Building forms needs `settings:*`.

### 1.10 Anonymisation and personal-data export

`anonymizeCustomer` is extended, which also fixes what it misses today. In one database transaction it:

- Clears the personal fields it already clears, plus `phone_e164`, address, city, postal code, region, preferred language, `photo_path` and the link to a login.
- Deletes the customer's `frm_submissions`, `frm_requests`, `cus_documents` and `cus_data_exports` rows.
- Replaces the description of the customer's timeline entries (`cus_activities`) with "Removed when the customer was anonymised", keeping their dates and types.
- Deletes notes, as today.

After the transaction commits, the customer's whole folder (`…/private/customers/{customerId}/`) is deleted with `storage.deleteDirectory`, which removes the forms, documents, photo and exports and the folders themselves. The anonymised customer has no files, folders or references left.

**Deleting a customer** (the People page's "Delete permanently" today, and any later delete) does the same: the database rows go by cascade as now, and the customer's folder is deleted after the delete commits. Today deletion leaves the customer's files on disk with nothing pointing to them; this closes that.

If storage can't be reached at that moment, the customer's folder is recorded in a small `sys_storage_cleanup` queue table (path, reason, attempts) and a scheduled job retries it, so a temporary storage outage never leaves files behind.

The anonymise confirmation in the customer page is updated to list what is removed.

The personal-data export lists the customer's completed forms by name, date and version, as it lists uploaded documents.

### 1.11 API

All business routes require `business_id` (Critical Rule 3) and use the existing permission checks.

| Method | Path | Purpose |
|---|---|---|
| GET / POST | `/v1/forms` | List / create forms (`settings:*` to change) |
| GET / PUT / DELETE | `/v1/forms/:id` | Read / update (version +1) / archive |
| POST | `/v1/forms/:id/duplicate` | Copy as a new form |
| POST | `/v1/forms/:id/language-versions` | Add a language version to the group |
| GET | `/v1/customers/:id/forms` | Applicable forms with status, and submissions |
| POST | `/v1/customers/:id/forms/requests` | Start a device session or send a link (`{ group_id, channel, booking_id? }`) |
| POST | `/v1/customers/:id/forms/submissions` | Staff complete an unsigned form on the customer's behalf |
| GET | `/v1/customers/:id/forms/submissions/:sid/file` | The PDF |
| POST | `/v1/customers/:id/forms/submissions/:sid/email` | Email a copy to the customer |
| GET | `/v1/public/forms/:token` | The form to complete (public; the token is the key) |
| POST | `/v1/public/forms/:token` | Submit it (public; rate limited) |
| PUT / POST | `/v1/system-config/storage`, `/storage/test` | Existing routes: encrypt the secret, real connection test, clear the storage cache |

Every endpoint has its UI: the Templates tab, the customer profile, booking detail, check-in and the public form page.

### 1.11a Forms at self check-in (Requirement 3, criteria 4 to 10)

A customer checks in on the front-desk kiosk or from their own phone. Either way, check-in comes first and is never held back by a form; then the customer sees every form that applies to the visit and completes what is missing.

- **Kiosk screen (`/kiosk`).**
  - A public full-screen page for a tablet. It authenticates with the kiosk device's existing token. Staff register the tablet once under **Settings > Check-In Kiosk** (it acts straight away, like Processes), then open the link shown there, `/kiosk?token=…`, on the tablet; the page keeps the token in the browser and removes it from the address. The same tab lists the kiosks and switches one off.
  - The customer types a phone number or email address, or scans their booking QR code with a scanner that types the code. A name is never used.
  - A phone number matches a customer on its digits (with or without the country code); an email address matches exactly. Only people with a confirmed or already checked-in booking today are found, and if more than one person matches nothing is guessed: "Please see the front desk."
  - The page then shows a greeting, the visit, and the list of forms with ticks and **Fill in** buttons, then **Done**, which returns to the start. It also returns to the start after a period of inactivity.
  - If nothing is scheduled today under that phone number or email address, but the person has other confirmed or pending appointments from today to 60 days ahead (at most five), the kiosk says "Nothing is scheduled for today", lists them by service and date and time, and sends the person to the front desk. Nothing else about the person or the appointment is shown. If two people match, or the person has no upcoming appointments, the message is the plain "could not find an appointment" one.
- **Phone page (`/check-in/:code`).**
  - The code is a long random code on the booking (64 bits or more), carried in the link. It is a different code from the short booking QR code, which is too easy to guess for a public link.
  - The page shows the visit and an **I'm here** button, then the same list of forms. If the customer opens it before check-in opens, it says so. It works for a booking that is already checked in, to complete forms.
  - The link is added to each appointment reminder email, and staff can copy it from the booking page.
- **Forms.**
  - **Fill in** starts a device form request for that customer, booking and form (one use, valid for 1 hour) and opens the existing `/forms/:token` page. A `next` address brings the customer back to the kiosk or phone page afterwards, where the list shows the new tick. `next` is limited to the kiosk and check-in pages.
  - Requests are created when the customer taps **Fill in**, not when the list is shown, so showing the list never cancels a form someone is filling in.
- **Kiosk session.** After identifying a customer the server returns an encrypted, short-lived (30 minutes) session that names the booking. The kiosk sends it back to list forms and start one, so the customer is not asked again and the kiosk never holds anything but that session.
- **Security.** The public routes are rate limited. Responses carry only the first name, the service and time, and the forms; no contact details or ids. Every lookup is scoped to the kiosk's business or the code's booking.

### 1.12 Security

- **Link tokens:** 32 random bytes. Only their SHA-256 is stored. They expire after 1 hour (device) or 7 days (link), work once, and are cancelled when replaced.
- **Public routes:** Rate limited per IP and per token. Request bodies are size-limited, with the signature image capped. Answers are validated against the form definition, text lengths are capped, and nothing submitted is rendered as HTML.
- **Private files:** Never public. They're read only through authenticated routes that check `business_id` and `customer_id`. The `/storage` route refuses any path with a `private` segment.
- **The S3 secret:** It's encrypted at rest and never returned to the browser. Leaving the keys blank on AWS uses an IAM role, so no keys are stored at all.
- **Evidence for each signed form:** Signing time, IP address, device, form version and the PDF's SHA-256.

### 1.13 Build order

1. **Storage:**
   - Backend chosen from Configuration.
   - S3 implemented.
   - Encrypted secret.
   - Real connection test.
   - Public route streaming through storage.
   - `storagePaths`, with every writer switched to it.
2. **The one-time move script**, run with `--dry-run`, then for real.
3. **Migration 168 and the shared form definition** with its validator.
4. **The form builder** on the Templates tab.
5. **Requests and the public form page**, with signature capture.
6. **PDF generation and storage, submissions,** and the timeline entry.
7. **Status and actions:**
   - Forms on the customer profile, booking detail and check-in.
   - View, print and email a copy.
8. **Anonymisation, customer deletion and the personal-data export,** including the cleanup queue.
9. **Verification:**
   - Both storage backends.
   - A signed form end to end.
   - The move.
   - Anonymisation and deletion removing every file and folder.
   - No empty folders after deleting a single file.
---

## 2. Gap 2: Treatment charting

### 2.1 Approach

A chart is a form that staff fill in about a customer, not one the customer fills in. It reuses the form definition, the form builder and the PDF drawing from gap 1. What is new is that the answers are kept (encrypted), the chart belongs to a booking or a customer, it is restricted to clinical roles, every touch is audited, and it locks on sign-off with amendments afterwards.

### 2.2 Permission

- One new permission, `clinical:*`, covering both reading and writing (the permission check does not treat write as including read, so one permission avoids a half-access state). Migration 171 adds it to the system roles Tenant Owner, Business Owner and Manager (additive, like migration 135), and the tenant seed list gives it to new tenants.
- Therapist and trainer share the "Staff" role with reception, and there is no role editor. So the Staff role is not given the permission. Instead the job title decides: `hasClinicalAccess(user)` (`auth/clinical.ts`) returns true for a user holding `clinical:*`, or whose role on the user record is therapist or trainer. Reception never gets it. The charts routes use it as a guard before every route.
- The client `getPermissionsFromRole` is kept in step and the chart UI hides itself without access. The server is the authority.

### 2.3 Data model

Migration 171 (with the permission). Tables carry `tenant_id` and `business_id`. Like the forms tables, isolation is in the application (every query is scoped by `business_id`, and the route checks the business belongs to the caller's tenant); there are no database row-level policies on these tables.

- `frm_forms` gains `kind TEXT NOT NULL DEFAULT 'form'` (`form` or `chart`). Chart templates are listed on Business Setup > Templates under a new type **Charts** (shown to clinical roles only). The forms lists, outstanding-forms status and public form requests all ignore `kind = 'chart'`. The validator rejects `agree` and `signature` items in a chart (sign-off is the practitioner's click).
- `svc_services` gains `default_chart_group_id UUID NULL` (the group of the chart template suggested for the service; a group id because a template's id changes per version row).
- `chr_charts`: `id`, `tenant_id`, `business_id`, `customer_id`, `booking_id` (nullable), `form_id`, `form_name`, `form_version`, `definition_encrypted` (the template as it was when started, so later template edits change nothing), `answers_encrypted`, `status` (`draft` or `signed`), `created_by`, `created_at`, `updated_at`, `signed_by`, `signed_at`, `pdf_path`, `pdf_sha256`.
- `chr_amendments`: `id`, `tenant_id`, `business_id`, `chart_id`, `content_encrypted`, `created_by`, `created_at`. Append only.

Encryption uses `utils/encryption`, as customer notes do.

### 2.4 Lifecycle

- **Draft:** created from a template, against a booking or standalone. Answers are saved as the practitioner types and can be changed freely. Only drafts can be deleted, and only by their author or a manager.
- **Sign off:** one action by a user with `clinical:write`. It checks the answers with the shared validator, records name and time, draws the PDF with the existing PDF code (headed "Treatment chart", with the practitioner's name and the sign-off time), stores it in `{customer folder}/charts/`, then locks the chart. If the PDF cannot be stored, the chart stays a draft.
- **Locked:** the answers can no longer change by any route.
- **PDF:** the stored sign-off PDF is never replaced. Downloading a chart that has amendments draws a fresh PDF that includes them.
- **Amend:** any user with chart access adds a dated note to a signed chart. The original and the amendments are shown together, amendments below, oldest first.

### 2.5 Audit

Each of these writes to `usr_audit_log` with `logAuditStrict`, so the action is refused if the entry cannot be written: `chart.viewed` (opening one chart, and listing a customer's charts), `chart.created`, `chart.updated` (draft saves are written once per session of edits, not per keystroke), `chart.signed`, `chart.amended`, `chart.deleted`, `chart.pdf_downloaded`.

### 2.6 Where it appears

- **Booking edit/detail:** a Chart panel (clinical roles only). It offers the service's default template, or a choice of templates, and shows the booking's chart.
- **Customer profile:** a **Charts** tab listing the customer's charts newest first, with the previous chart's key answers shown when a new one is started. Standalone charts are started here.
- Customers never see charts, and the customer portal has no route to them.

### 2.7 Anonymisation, merge and export

- `anonymizeCustomer` deletes the customer's `chr_charts` and `chr_amendments` in its transaction, queues the chart PDFs for cleanup, and `deleteCustomerFolders` removes the `charts` folder.
- `customer-duplicates.service.ts` finds every table that references a customer, so charts move to the surviving customer on merge without a list entry; only its preview label (`Treatment charts`) is added.
- The personal-data export lists charts by date and template name, without the content.
- Existing customer notes are left alone.

### 2.8 API

All routes require `business_id` and clinical access.

- `GET /charts/customer/:customerId`, `GET /charts/booking/:bookingId`, `GET /charts/:id`
- `POST /charts` (customer, optional booking, template), `PUT /charts/:id` (draft only), `DELETE /charts/:id` (draft only; the author, or an owner or manager)
- `POST /charts/:id/sign`, `POST /charts/:id/amendments`, `GET /charts/:id/pdf`
- Chart templates reuse the form template routes with `kind=chart` (listing them needs clinical access; building them needs `settings:*`). `PUT /services/:id` accepts `default_chart_group_id`.

### 2.9 Build order

1. Migration 171, permission helper, shared validator change.
2. Chart service and routes with audit, then tests for access, locking and amendments.
3. Charts type on the Templates tab and the service default.
4. Customer Charts tab and booking Chart panel.
5. Sign-off PDF.
6. Anonymise, merge and export hooks.
7. Verification: access refused for reception, audit rows written, locked chart cannot change, anonymise removes rows and files.

---

## 3. Gap 3: Virtual waiting room

### 3.1 Scope

Criteria 14 to 19 of Requirement 3. Criteria 1 to 13 were built with gap 1 (design 1.11a). Customer SMS is not part of this gap: "ready for you" goes by email and on the customer's screen now, and SMS joins it when gap 4 provides a sender.

### 3.2 Data

Migration 174 adds to `apt_bookings`: `ready_at TIMESTAMPTZ` (when staff said "ready for you") and `started_at TIMESTAMPTZ` (when the session started). The status values already allow `in_progress`.

### 3.3 Status flow

`confirmed -> checked_in -> in_progress -> completed`. Lifecycle changes:
- `checked_in` may go to `in_progress` (start session), `completed` or back to `confirmed` (reset, which clears `checked_in_at` and `ready_at`).
- `in_progress` may go to `completed`. Checkout works from `checked_in` and `in_progress`.
- `startBooking` sets `started_at`; `markReady` (only while `checked_in`) sets `ready_at`.

### 3.4 Staff check-in through the check-in service

`PUT /bookings/:id/check-in` calls `completeCheckIn` (window rules, check-in record, audit, arrival alert) for a booking with a customer. If the rules refuse it, the answer is a 409 with code `CHECK_IN_REFUSED` and the reason; the screen asks "Check in anyway?" and repeats the call with `override: true` and the reason, which the record stores (`validated = false`, `override_reason`). A booking with no customer (a walk-in by name) has nothing to record against, so it keeps the plain status change and still appears on the waiting list.

### 3.5 Waiting list

`GET /bookings/waiting?business_id=` returns today's bookings in `checked_in`, oldest check-in first: id, customer name or walk-in name, service, practitioner, `checked_in_at`, `ready_at`, and the number of forms still to complete (from `countOutstandingForBookings`). "Today" is the business's own day. The panel and the Appointments list both refresh every 10 seconds (the list only while its first page is showing) and after any action. Each row has Ready for you, Start, Check-out and Reset. The row opens the booking.

### 3.6 Alerts

A new Inbox notification event `customer_arrived` (title "Ines has arrived", body service and time, link to Bookings). Defaults: owner, manager and front desk in the app, nobody by email; the booked practitioner is always included in the app alert (`alsoTo`). Settings > Inbox lists it with the other events so the business can change roles and email; each person can switch their own off. It fires from `completeCheckIn`, so kiosk, phone, QR and staff check-in all alert.

### 3.7 Customer screens

`selfView` gains `ready` (`ready_at` set while checked in) and `started` (`in_progress`). The phone page shows "Please come in" when ready and "Your appointment has started" when started, and polls every 5 seconds while checked in. The kiosk does the same through its session and does not time the screen out while the visit is waiting. "Ready for you" also emails the customer when they have an email address.

### 3.8 Bookings page

Two panes: the Waiting list panel (maximum height with its own scroll), then Appointments, which has From and To dates that start as today and are sent as `date_from` and `date_to`. Day boundaries use the business's time zone (the list query used the database's). Customers see their own bookings without either pane's staff features.

### 3.10 Getting the link to the customer

The personal check-in link (`/check-in/DSCI-...`) reaches the customer three ways:
- **Confirmation email:** the appointment template gets a **Check-in Link** placeholder (`check_in_link`) and fills the **Add to Calendar** placeholder (`calendar_links`), which until now resolved to nothing. Add to Calendar is Google and Outlook links; when the template uses it, an `invite.ics` is attached for Apple Calendar and others. A template without the placeholder gets neither. (`manage_link`, a page to view, change or cancel the appointment, is still empty: no such page exists yet.)
- **Reminder emails:** reminders are sent through the business's **Appointment Reminder** template (its own entry in the Document Type list: the Appointment placeholders plus **Time Until Appointment**, filled as "24 hours" or "2 hours", so the template writes "Your appointment is in {{reminder_lead}}"). A business that has not written one yet gets the plain reminder, which always carries the check-in link; the plain reminder is not a template and goes away when starter templates exist (gap 17). Reminder data carries the customer's name, the check-in link and the calendar links. Reminders are queued by a job that runs every 15 minutes (it had never been scheduled). It looks at confirmed appointments in the next 14 days, skips any that already have reminders pending or sent, cancels pending reminders for an appointment that was moved or is no longer confirmed (compared to the second), and queues one reminder per lead time that is still in the future. An appointment booked too close to its start for any reminder is covered by the confirmation email.
- **Staff Copy link:** unchanged.

Lead times come from `booking.reminder_hours` (a list of hours, at most five, each up to 336): the business's own value in `sys_business_configurations` first, then the tenant's, then the system default of 24 and 2. There is no screen for the business value yet.

### 3.11 Words on the customer screens, and the ready email

Nothing a customer reads on the check-in screens is written into the pages. The shared package holds the wording of every supported language (`CHECK_IN_TEXT_DEFAULTS`, keyed by language, so TypeScript will not compile until a newly supported language has a full set). The server answers every customer screen with the wording already chosen:
- **Language:** the customer's own language, then the business's default, then English (`languageFor`).
- **Business wording:** `apt_check_in_texts` (migration 176) holds, per business and language, only the pieces the business changed. A saved piece replaces the built-in wording; an empty one goes back to it. The visit (`selfView`) carries the finished wording and the language, and the kiosk status carries the entry screen's wording in the business's language. A page shows the built-in wording only until the server's arrives.
- **Editing:** Business Setup > Templates > **Check-In**: choose a language, see each piece with the built-in wording as the hint, and save (`GET`/`PUT /v1/checkin-texts`, business settings permission). Pieces that can include the customer's details accept `{{first_name}}`, `{{service_name}}` and `{{time}}`.
- **Not editable:** system messages (the kiosk "not set up" lines, generic failures, and the server's refusals such as "link no longer valid", which show before a business is known) are held per language in the same place but not offered for editing.
- **Ready for you email:** there is no separate template. The email is built from the same Check-In wording (the greeting, the "ready for you" message and one extra piece, the email subject), in the customer's language, and sent at once. The business changes it in the one place.

### 3.12 Which screen Bookings opens on

The calendar redesign made `/bookings` open the calendar for staff, which hid the Waiting list behind the List switch. Each business, and each person, now chooses:

- **Business default:** config key `bookings.default_view` (`calendar` or `list`, system default `calendar`) in `sys_business_configurations`, registered by migration 177. It is set under Settings > System > Bookings screen (`GET`/`PUT /v1/bookings-view`; reading is open to anyone of the business, saving needs the business settings permission).
- **Own choice:** `stf_profiles.bookings_default_view` (migration 177; NULL follows the business). It is set on the staff profile under Personal Information, "Bookings opens on", and saved with the profile (`PUT /v1/staff/:id`).
- **Opening Bookings:** `/bookings` for staff renders `BookingsHome`, which asks `GET /v1/bookings-view` (own choice, then business) and shows the calendar or the list; nothing shows until the answer arrives, so the other screen never flashes. `/bookings/calendar` and `/bookings/list` always show that screen, and the Calendar | List switch uses them, so switching never sends a person back to their default. Customers keep their list.

### 3.9 Build order

1. Migration 174, lifecycle changes (start, ready, reset), time-zone-correct date range.
2. Staff check-in through `completeCheckIn` with override.
3. Waiting list route and arrival alert event.
4. Bookings page panes.
5. Phone page and kiosk "Please come in", polling, ready email.
6. Verification live with the owner.

---

## 6. Gap 6: Scheduled events (Requirement 6)

Requirements: requirements.md, Requirement 6 (criteria 1-22). An appointment is requested by a customer; an event is started by the business, which sets the time and place and invites customers (owner, 3 Dec 2026). Everything that exists for events today is test data, so tables are changed in place and nothing is converted.

### 6.1 Stages

Each stage is usable on its own and is verified with the owner before the next.

| Stage | Delivers | Criteria |
|-------|----------|----------|
| 1. Foundation | Events belong to a business; categories; per-event settings (staff, place and resources, capacity, registration, check-in, free or ticket price); events on the Bookings calendar; staff and resource time taken, with clash checks; New Event and the event window; the staff Events pages removed | 3-9, 11-17 (ticket price only) |
| 2. Repeating | Schedules with several weekdays, sessions made ahead automatically, change or cancel one or later sessions | 10 |
| 3. Services | Booking Types kept, each with a short definition; staff needed only when Requires Dedicated Staff is ticked; Max Capacity and the resource's capacity both limit the people booked; open appointments get the room their service uses | 1, 2 |
| 4. Paying | One registration fee per person in place of ticket tiers; membership plans that include event admission; paying at the door through Checkout; promo codes; no word "ticket" | 9 |
| 5. Running | Event places in the check-in screens and kiosk; waiting-list offers sent, held and passed on; staff cancellations refunded; late-cancel and no-show rules; confirmations, reminders and change notices | 18-20 |
| 6. Customers | Events in the booking widget and on the business's website | 21 |

### 6.2 Data model

Migration-numbered changes to the existing `evt_*` tables (stage 1 unless noted). Every table keeps `tenant_id` with its RLS policy; the new columns are added `NOT NULL` once the test data is cleared.

```
evt_events                       one session: a single event, or one date of a schedule
  + business_id      UUID NOT NULL → sys_businesses     (criterion 12; was inferred from location or creator)
  + category_id      UUID → evt_categories               (replaces event_type_id)
  + place_kind       'location' | 'outside'
    location_id      the business's location, when place_kind = 'location'
  + place_name       TEXT    the outside place's name, e.g. "Riverside Park"
  + place_address    TEXT    optional
    capacity         INTEGER NULL = no limit             (criterion 6; today NOT NULL)
  + registration_required BOOLEAN NOT NULL DEFAULT true  (criterion 7)
  + check_in_required     BOOLEAN NOT NULL DEFAULT true  (criterion 8)
  + is_free          BOOLEAN NOT NULL DEFAULT true       (criterion 9; false: a registration fee per person, `fee_cents`, stage 4)
  + headcount        INTEGER NULL                         people counted at an event without registration
  + schedule_id      UUID → evt_schedules                 (stage 2; replaces recurrence_id)
  + occurs_on        DATE                                 the schedule's date this session is for (stage 2)
  + changed_from_schedule BOOLEAN DEFAULT false           edited on its own, so later schedule changes leave it (stage 2)
  - event_type_id, location_name, recurrence_id, series_id, series_order, min_attendees, custom_fields

evt_categories     (renamed from evt_types)   business_id, name, colour, display_order, status
                   a business's own categories, for reporting, filtering and the calendar colour (criterion 11)

evt_event_staff    (replaces evt_facilitators)   event_id, user_id → usr_users, role (e.g. 'lead', 'assistant')
                   user_id, as apt_bookings.staff_id, so one query finds a staff member's appointments and events

evt_event_resources  event_id, resource_id → res_resources      (criterion 5: rooms and equipment taken by the event)

evt_registrations  as today (status, group_size, checked_in_at, order_id, pay_at, hold_expires_at)
  + source           'registered' | 'door'      a person recorded at the door of an event without registration (criterion 7)
  + member_enrollment_id → mbr_enrollments      the membership that admitted the member (stage 4)

evt_ticket_tiers   removed in stage 4: one registration fee per person on the event (`fee_cents`)

evt_schedules      (stage 2; replaces evt_recurring_templates)
                   business_id, the event settings to copy (title, category, place, capacity, registration,
                   check-in, price, staff, resources, tiers), weekdays SMALLINT[] (0-6), every_weeks (1 = weekly),
                   start_time TIME, duration_minutes, starts_on DATE, ends ('never' | 'on' | 'after'),
                   ends_on DATE, ends_after INTEGER, made_until DATE, status

evt_series         removed: a fixed course of sessions is not in the requirements; a schedule that ends after N
                   sessions covers it
```

Event times are stored in UTC and shown and repeated in the business's time zone, as appointments are.

### 6.3 One business, one set of rules

- Every event query, route guard and RLS check uses `business_id` (criterion 12). `hostBusinessId()` in `customer-events.service.ts` is removed; tax, cancellation settings, refunds and payments read `evt_events.business_id`.
- Routes move under the Bookings permissions: staff who may see bookings see events (`bookings:read`), staff who may change bookings create and change them (`bookings:*`). The separate `events:*` permission and the `feature.events` module entry are retired for staff; customers keep their event pages (criterion 16).
- Queries filter by `business_id` (and the tenant) explicitly, as every service in the codebase does with `adminPool`; no service uses a row-level-security pool today, so events follow the same pattern.

### 6.4 Time taken: staff and resources

One helper, `busyTimes(businessId, from, to)` in a new `services/busy-times.service.ts`, returns every block of time a staff member or resource is taken: confirmed appointments (as the conflict queries in `booking.service.ts` and `availability.service.ts` read them today) and events not cancelled, through `evt_event_staff` and `evt_event_resources`.

- **Appointments** (criterion 14): availability (`getAvailabilityCombinations`) and the booking checks (`checkAndSaveBooking`, the staff and resource conflict queries) use `busyTimes`, so no appointment time is offered or saved over an event's staff or resources.
- **Events**: saving an event (or a schedule's sessions) checks its staff and resources against `busyTimes` and the location's opening hours. A clash is returned as a warning listing what clashes; staff can save anyway (criterion 14 warns, it does not refuse), and the warning is recorded in the event's history. Confirmed by the owner (Dec 2026, stage 3 testing): a clash with a resource or staff member stays a warning; staff manage it.
- An outside event takes its staff's time but no resource.
- An event that uses a resource takes all of it while it runs, whatever the event's capacity: no appointment can use the resource then (confirmed by the owner, Dec 2026, after the Zumba Class in the Gym case; it is the usual practice of class software, a class blocking its room). Considered and left for later, if businesses ask: an event taking only its capacity's places of a shared space, and releasing unregistered places a set time before the event.
- Its capacity is limited by that resource (criterion 6): at most what the resource holds, never no limit (the Zumba Class in the Gym takes up to 10). With several resources the limit is the one that holds the most, so a sound system (1) does not cap a class in the Gym. The server refuses a capacity above it or no limit when an event, a repeating event or its later sessions are saved (`assertCapacityFitsResources` in `event.service.ts`); the event window sets the capacity to the resource's when one is chosen, offers no No limit, and says what the resource holds.

### 6.5 The calendar

- `GET /bookings/calendar` returns an `events` list beside `bookings`: id, title, category and colour, start, end, place, staff ids, resource ids, capacity, registered and checked-in counts, status, registration and check-in settings, schedule id.
- **Day by staff**: an event is drawn in the column of each assigned staff member, like an appointment, with the category colour and "registered / capacity" (or "no limit").
- **Day by service**: events have an **Events** column of their own.
- **Events without staff** are drawn in a strip above the time grid in Day and Week views, so they never hide behind a staff column.
- **Week and Month** show event chips beside appointments.
- The service filter pills gain an **Events** pill and one per category, to show or hide them.
- An empty slot's "+" offers New Appointment or New Event, the event starting at that time and, in a staff column, with that staff member.

### 6.6 The event window

- **New Event** sits beside New Appointment on the Bookings page (calendar and list). It opens `/bookings/events/new`, and an event opens `/bookings/events/:id`, the same full-page pattern as an appointment (`AppointmentPage`), returning to where it was opened from.
- **Details**: title, category, date and times, place (a location with optional resources, or an outside place), staff, capacity or no limit, registration required, check-in, free or paid with its ticket prices, description and image. Check-in starts on when registration or payment is required, and cannot be off while payment is taken at the door (criterion 8).
- **Who's coming**: registrations with their status, paid or not, checked in; Register a customer; Check in; Take payment (Checkout, as today); Cancel; Transfer; Export. For an event without registration: a headcount and "Add a person" (a registration with source 'door').
- **Waiting list**, **Messages** (to everyone registered), **History** (changes, as an appointment's).
- **Actions**: Publish, Unpublish, Cancel event (with the refund preview that exists today), Delete and Restore.
- The good parts of today's Events pages are moved into this window: the change notice with its refund window, the cancel preview, ticket tiers, transfer and export. `pages/Events.tsx`, `EventCreate.tsx` and `EventDetail.tsx` are removed with the staff `/events` routes; event categories are managed in Business Setup next to service categories.

### 6.7 Repeating (stage 2)

- A schedule repeats on chosen weekdays every N weeks, from a start date, never ending, until a date or after a number of sessions (criterion 10).
- A daily job (`event_schedules` in `jobs/job-registry.ts`) makes the sessions up to 12 weeks ahead, in the business's time zone, copying the schedule's settings, staff, resources and ticket tiers, and moves `made_until` forward. Saving a schedule makes its first sessions at once.
- **This session**: changing or cancelling one session marks it `changed_from_schedule`. **This and later**: changes the schedule from that date (splitting it in two when its earlier sessions differ) and remakes the later sessions that have no registrations; sessions with registrations are changed in place and their people told (the change notice of 6.6).
- Cancelling a schedule from a date cancels its later sessions, with the refunds of a cancelled event.
- Built (Dec 2026): `evt_schedules` (migration 204) keeps the settings to copy as `settings` (JSONB), with `staff`, `resource_ids`, `tiers` and the rule; `evt_events` gains `schedule_id`, `occurs_on` and `changed_from_schedule`, one session per schedule and date. Repeat is set in the event window: the saved event becomes the first session (`POST /events/schedules` with `from_event_id`); `POST /events/schedules/preview` lists the sessions of the next 12 weeks with their clash warnings before saving.
- Sessions start as drafts, as a single event does; Publish, Unpublish, Cancel and Save ask "this session" or "this and later sessions" (`scope`). Publishing "this and later" also makes the schedule's future sessions published; sessions remade by a "this and later" change come as the session changed is (published when it is).
- A session deleted on its own is never made again. "This and later" splits the schedule when it has earlier sessions (the old one ends the day before; "after N sessions" carries on with those left), moves later sessions nobody registered for to the new days (removing those no longer on the pattern), and changes sessions with people registered in place on their own date, listing those whose time or place changed so their people can be told.

### 6.8 Services (stage 3)

Owner's direction (Dec 2026, stage 3): the four Booking Types stay, Group included; nothing is replaced. Stage 3 makes the existing settings work as the owner reads them and explains each type.

- **Definitions**, in a help button (?) next to the Booking Type label where it is chosen (Service Details, Add service), in English and Spanish:
  - **Individual**: one customer at a time with a staff member, for example a massage.
  - **Shared**: several customers, each with their own booking, at the same time, up to Max Capacity, for example a trainer with up to 3 bookings.
  - **Group**: one booking for a party of several people, up to Max Capacity, for example a family lesson.
  - **Resource**: a room or piece of equipment booked on its own, for example access to a gym; set the resource in the service's availability rules.
  - **Requires Dedicated Staff** (under the definitions): when checked, a staff member is needed and is busy for the whole appointment; unchecked, no staff member is needed for the service.
- **Staff**: Requires Dedicated Staff ticked means a staff member is needed and is busy for the whole appointment; unticked means no staff member is needed, whatever the type. Availability, the booking checks, the calendar's staff columns and counts, the staff working list and New Appointment decide this from the checkbox instead of from the Resource type (every existing service already matches: Resource services are unticked, the others ticked). The booking checks hold a Shared or Group staff member to this too: their other appointments and events refuse the booking, while the other people of the same session do not (Shared: the same service at the same moment; Group: at the same start time). Before stage 3 the booking checks only did this for Individual services; availability already did it for all.
- **Resources**: the rooms and equipment named in a service's availability rules, where the owner sets them; the Resources page requirements keep working as they do. Each person takes one place, and a resource's capacity limits every service using it (the Gym holds 10 across Personal Training and Private Gym Access).
- **People**: Max Capacity limits a service's people at the same time beside its resource's capacity. Today a Resource service's Max Capacity is ignored and only the room counts; it now applies. An Individual service without staff still takes one customer at a time. A new service starts with Requires Dedicated Staff ticked, except a Resource service (Add service and service templates), so a room booked on its own needs no staff unless the business ticks it. One module (services/booking-type-rules.ts) holds these rules for availability, the booking checks and the calendar.
- **Migration 205**: a Resource service whose Max Capacity is above what its rooms hold is lowered to what they hold (Fire & Ice 4 → 1; nothing more could be booked before); open appointments of a service whose availability rules name one room, with no room recorded, get that room (Personal Training and Private Gym Access appointments booked before the Gym was added). Raising a Max Capacity is the business's choice, so the migration does not do it: Private Gym Access stays at 1 (owner), and Float Therapy was set to 3 in the development data by hand, its Float Tank holding 3.
- **Not in stage 3**: a service that takes the whole resource (Private Gym Access keeping everyone else out of the Gym); with the existing settings, Private Gym Access takes one Gym place and one booking of it at a time (owner: the existing settings are enough for now). Group issues in the appointment process, to be raised by the owner.

### 6.9 Paying (stage 4)

Owner's direction (Dec 2026, stage 4): a simple price, one registration fee per person per event; no ticket tiers, no pricing rules, no packages for events, and no word "ticket" anywhere. A paid event is paid with the business's payment methods, or is free for a member whose plan includes event admission. This replaces the class passes, packages and membership credits first planned here.

- **The fee**: `evt_events.fee_cents INTEGER` (cents, per person), required above 0 for a paid event (`is_free = false`) and null for a free one; publishing a paid event needs it. A repeating event's sessions copy it (`evt_schedules.settings`), and "this and later" can change it. The event window's Ticket prices list becomes one **Registration fee** field (the design system's `CurrencyInput`).
- **Ticket tiers removed**: `evt_ticket_tiers`, `evt_registrations.ticket_tier_id`, the waiting list's tier, `evt_schedules.tiers`, the tier routes (`/:id/tickets`) and `event-tickets.service.ts`, and per-tier quantities; the event's capacity is the only limit. Who may register moves from the tiers to the event (below). Existing tier data is test data: migration 206 sets each paid event's fee from its lowest tier price, then drops the tiers.
- **Membership admission**: `mbr_plans.includes_event_admission BOOLEAN NOT NULL DEFAULT false`, a checkbox on the membership plan ("Includes event admission"). A customer with an active enrollment in such a plan at the event's business registers for any of its paid events without paying for themselves; there is no limit and no per-event opt-out (owner). The enrollment is kept on the registration (`evt_registrations.member_enrollment_id`) for the history and reports.
- **What a registration costs**: the fee × its people, less one fee when the member is admitted by their membership (a group of 3 with a member pays 2 fees). One order line (`item_type = 'event'`, unit price the fee, quantity the people charged), paid online when registering, at reception or at Checkout as today; refunds work on that line as they do now. A member registering alone has nothing to pay and is confirmed at once.
- **At the door**: checking in a registration with its fee unpaid opens Checkout for its event line, as Take payment does today; a member admitted by their membership is just checked in. A person added at the door of a paid event without registration is a registration with its fee to pay.
- **Promo codes** apply to the event line like any other order line.
- **Who can register** (owner, Dec 2026): a setting of the event, not of its price: `evt_events.who_can_register` = `everyone` (default), `members` (an active membership at the business, any plan) or `first_time` (no earlier visit or purchase there). It applies to free and paid events alike. In the event window it is the first field of section 3, renamed **Who, when and where**. A customer who may not register is told why and cannot register themselves; staff can still register them. Migration 206 sets it from each event's tiers (`members` or `first_time` when all its tiers had that rule, else `everyone`).
- **Wording**: "registration fee" in every staff and customer screen, message and email; the event email templates' `ticket` placeholder becomes `fee` (the system templates and their translations).

### 6.10 Running (stage 5)

- **Check-in**: today's registrations of events with check-in appear in the check-in screens, the kiosk and the customer's phone check-in beside their appointments (criterion 17).
- **Build order** (owner, Dec 2026): 5a check-in screens and staff cancellations refunding like a customer's; 5b waiting-list offers; 5b-2 the Reservation Payment Rule, the waiting-list emails and accepting an offer from a link; 5c late-cancel and no-show fees; 5d messages and the jobs at each business's local night. Each part is checked live before the next.
- **Part 5b-2: payment rule, waiting-list emails and accepting an offer** (owner, Dec 2026; criteria 18, 18a), after 5b and before 5c:
  - **Reservation Payment Rule** on a paid event: `evt_events.payment_rule` with the service options (`no_card` default, `card_required`, `charge_at_booking`, migration 178's values), beside the registration fee in the event window. The two card rules need the business to take payments online, as for services. The customer no longer chooses online or reception: the rule decides. `no_card`: registered, the fee paid at reception or Checkout. `card_required`: a card is saved when registering (or accepting), the fee paid at reception; the card is the one 5c's fees are charged to. `charge_at_booking`: the fee charged when registering; staff registering someone take it at Checkout at once. A member admitted by their membership is never charged.
  - **Waiting list and money** (owner): joining the waiting list never charges or takes a card. The rule applies only when the person accepts an offer.
  - **Accepting from a link**: the offer email carries a personal link (as the check-in link: long, random, valid only while the offer lasts; `apt_check_in_qr_codes.code_type = 'waitlist_offer'` with the entry). It opens a public page with the event, the people, the fee and until when the place is held, and one action following the rule: Accept (pay at reception); Accept with a card (saved, not charged); Pay and accept; or Accept with nothing to pay (a free place or a member admitted). "No thanks" gives the place to the next person. Accepting registers them as taking the offer in the app does.
  - **Templates** (Business Setup → Templates, each with a starter and the event placeholders): **Event Waiting List Joined** (waiting, not registered, their position), **Event Waiting-List Offer** (held until when, with an `{{offer_link}}` Accept placeholder), **Event Waiting List Closed** (no place came free).
  - **Paid events always register and check in** (owner, Dec 2026): a paid event always has registration and check-in (the switches are locked on, migration 211 set existing paid events); a free event may have both, either or neither. In the event window Price is section 5, before Places and registration (6), as Paid or Free decides what section 6 offers. In who's coming, Check in on a place with its fee still to pay opens Checkout, and paying checks the person in (`evt_registrations.check_in_on_payment`); a smaller **Pay now** takes the fee without checking in (paying before the day), on trial with the owner. A place still to pay shows one badge, To pay.
  - **Closing**: when an event starts, the entries still waiting or offered are closed (`expired`) and those people get Event Waiting List Closed, once. Done by the waiting-list job.
- **Waiting list** (criterion 18): when a place opens on a **paid** event, the next person gets an email and in-app offer and their place is held by their waiting-list entry (`status = 'notified'` until `expires_at`; live offers count against the capacity like registrations, so nobody else can take the places). The next people in line are offered in turn while their whole group fits; a group that does not fit stops the line. The hold is set on the event (`evt_events.offer_hold_hours`, default 4) and never runs past the event's start. They take it by paying online or choosing to pay at reception; a member admitted by their membership is confirmed when they accept. A job passes an offer not taken to the next person. On a **free** event the next person is given the place at once (confirmed) and told, with no step to accept. The group size is kept on the waiting-list entry.
- **Fees on the event** (owner, Dec 2026: like a service variant's no-show fee, so a business applies them to some events and not others) (criterion 19): `evt_events.late_cancel_fee_cents` with `late_cancel_hours` (from how many hours before the start it applies), and `evt_events.no_show_fee_cents`; fixed amounts, both optional (null: none), set in the event window with the design system's `CurrencyInput`. A repeating event's sessions copy them, and "this and later" changes them. There is no business-level default; the hidden `svc_cancellation_policies` table is not used for events.
  - **Late cancellation** (within `late_cancel_hours` of the start): a paid registration is refunded less the late-cancel fee (never more than was paid); one with nothing paid gets a "Late-Cancel Fee" order, charged to the customer's saved card or left open to collect, as the appointment no-show fee is.
  - **No-show**: a job marks the people not checked in as no-shows after an event with check-in ends, never for an event without check-in. A person who paid up front is only marked: they are not charged again and nothing is refunded (owner). The no-show fee applies only to a person who paid nothing up front (a free event, or a fee still to pay at reception): staff charge or waive it for each person from who's coming, as with an appointment's No-show (a "No-Show Fee" order, to the saved card or left open). Example: fee $50, late-cancel fee $20: a late cancellation is refunded $30; a no-show who paid the $50 keeps no refund and pays nothing more.
  - **Members** admitted by their membership are never charged either fee (owner); a registration admitted by a membership has neither fee, for the people with them too.
  - **Paid events only** (owner, Dec 2026; migration 213): a free event has neither fee (the fields are hidden). The no-show fee only for a paid event whose Reservation Payment Rule is "Taken but not charged for reservation", so a no-show paid nothing up front and their card is held. The late-cancel fee only with a rule that takes a card ("Taken but not charged" or "Charged at reservation"; migration 214): "Not required for reservation" has no way to charge it, so the fees are hidden with that rule. Nobody is a no-show before the event ends (they may arrive late); charging is always staff's decision.
  - **As built** (migration 212): a refund keeps the late-cancel fee with `refundOrderLines({ keepCents })` (the event line returned, refunded less the fee, the order left partly refunded); a fee charged is an order with one fee line (`item_type = 'no_show_fee'`, "Late-Cancel Fee" or "No-Show Fee", no tax, 4600), to the card held for the place or the default card, else open. Staff cancelling see the fee and choose Apply or Waive; a business cancelling an event refunds in full; after a date, time or place change no fee applies. **No-show as for an appointment** (owner, Dec 2026; migration 215 removed the no-show job): nobody is marked automatically. Each person in who's coming has Check in, Cancel and, once the event has ended and they did not check in, No-show. No-show opens the appointment's fee choice (the fee and the card it would go to; charge it or not) and marks them; an unpaid order of the place is voided. The fee is offered only when it applies (a paid event holding a card, nothing paid up front, not a member admitted). The fields are in section 5 (Price), the no-show fee only while check-in is on.
- **Staff cancellation**: refunds through the same path as a customer's (`cancelOwnRegistration`, generalised). As with appointments, staff decide whether the late-cancel fee applies: they see what it would keep (or charge) and apply it or waive it, the waived case being a full refund.
- **The same buttons as an appointment** (owner, Dec 2026: consistency, so the same-looking buttons do the same thing): each person in who's coming who has not checked in has exactly the Bookings list's appointment buttons, the shared `ActionBtn` with the same text and rules: **Check-in** (on an event with check-in; opens Checkout first when the fee is unpaid), **Cancel** (cancelled straight away; the late-cancel fee applies as an appointment's cancellation policy does, the refund where the business set it) and **No-show** (any time, red with "More than 15 minutes late" from 15 minutes after the start; the same No-show window, `NoShowModal`, with the fee choice). Pay now, Copy check-in link and Transfer were removed with their routes (`/registrations/:rid/self-link`, `/registrations/:rid/transfer`, `/registrations/:rid/cancel-preview`); the check-in link goes in the event emails (part 5d).
- **Messages** (part 5d, as built; criterion 20): every event email goes through the email queue with an event email template (a business template, else the system starter, else the plain email), and none for an event without registration (`queueEventEmail` returns early).
  - Confirmation, place reserved and cancelled: queued where the registration changes, as before. The confirmation, place-reserved and reminder emails carry the personal check-in link on an event with check-in (`{{check_in_link}}`, added to the starters by migration 216); on an event without check-in the line holding the link is left out of the email.
  - Reminders: the `event_reminders` job (every 15 minutes, `runEventReminders`) sends an Event Reminder at each of the hosting business's Appointment reminders times (Settings → System, `reminderHoursFor`). Each time is sent once (`evt_registrations.reminded_hours`, marked before sending); several times due at once give one email; a time already past when the person registered is not sent (as an appointment booked late); someone who switched reminders off gets none (`canContact(..., { reminder: true })`); people already checked in are skipped.
  - Staff messages and change notices: the Messages panel and the change notice after a new date, time or place call `sendAdHoc`, which queues an Event Message (`{{message_subject}}`, `{{message_body}}`, written as text with line breaks kept) to each confirmed or pending registration and keeps the record with how many it went to (`evt_communications.recipient_count`). The route needs a subject and a message. Event Message is covered by the transactional switch, as an appointment's reschedule.
  - The unfinished messages in `event-communications.service.ts` (confirmation, reminder, preparation, follow-up, cancellation notice with `TODO`s) were removed; nothing called them.
- **Job timing** (part 5d): `event_schedules` runs hourly; with `nightly`, each schedule is done once a night on the first run from 02:00 in its business's time zone (`evt_schedules.nightly_run_on` holds that local date; a run that fails is tried the next hour). The waiting-list offers and reminders jobs run every 15 minutes, which needs no local timing.

### 6.11 Customers (stage 6)
- **Agreed with the owner (Dec 2026)**: consistent across all offerings. An event gets the same "Copy widget snippet" button as a service, package or membership; the business pastes it into its own website and it opens the DayStream booking widget. That is the website part of criterion 21: the CMS pages are not shown publicly by DayStream, so there is no CMS events block. Retail products stay in-person only (gap 7, 15 Nov 2026), so they get no snippet.
- **Customer's event pages**: already read events by business with the new place, capacity, free or paid and waiting list. An event without registration shows "No need to register, just come" and no Register button, and the server refuses a customer's registration for it (`NO_REGISTRATION`). The event's payment rule was missing from what the page receives; it is now sent, so the page asks for a card when the rule takes one. The registration panel (`EventRegisterPanel`) is shared by the customer's event page and the widget: the same wording, rules and buttons, each reaching the server through its own API client.
- **Snippets** (the same `<button data-daystream-product="…" data-daystream-action="…">` as the other offerings, copied by `CopyWidgetSnippetButton`):
  - In the event window, beside the title: `data-daystream-product="<event id>" data-daystream-action="register"`. For a session of a repeating event the id is the schedule's, and the widget lists its upcoming sessions (a single session's button would stop working once it has passed).
  - On the Bookings list and calendar beside New Event ("Copy events snippet", a small window to choose and copy): all events (`data-daystream-product="events"`) or one category (`data-daystream-product="<category id>"`), `data-daystream-action="events"`.
  - `daystream-widget.js` needs no change: it already passes the product id and action to `/booking-widget`.
- **Public widget routes** (`/api/v1/widget`, the same business checks as the other widget routes, no sign-in to look): `GET /business/:business_id/events?category_id=&schedule_id=` lists the business's published upcoming events (date, time, place, category, price, places left, whether registration is needed); `GET /business/:business_id/events/:event_id` gives one event as a visitor sees it (fee, payment rule, tax, cancellation terms). Only that business's published events are shown; a draft, cancelled or past event is not found.
- **Registering from the widget**: signed in (the widget's existing sign-in and customer details steps, which make the customer record at the business), then the same registration as the customer's event page: who may register, the number of people, the payment rule (pay online now, hold a card, or pay at reception), member admission, and the waiting list when full. The server calls the existing registration code, not a copy of it; the confirmation and other event emails go as from the customer's page.
- **Widget steps for events**: Events (the list, grouped by category, with category chips for all events; skipped when the snippet is for one event) → Event (date, place, places left, price; "just come" with no button when there is no registration) → Sign in → Your details → Register (the shared panel: number of people, totals with tax, the payment rule's card or online payment, the waiting list when full, a place offered from it) → Confirmation (registered, place reserved to pay at reception, or on the waiting list).

### 6.12 Build order for stage 1

1. Migration: the `evt_events` columns, `evt_categories`, `evt_event_staff`, `evt_event_resources`; the removed columns and tables; test data cleared.
2. Server: business scope and Bookings permissions on every event route; `busyTimes` used by availability, booking checks and event saving; `GET /bookings/calendar` with events.
3. Client: the calendar drawing events; New Event and the event window with the moved parts of the Events pages; categories in Business Setup; the staff Events pages, route and menu entry removed.
4. Tests: business scope, clash checks both ways, the calendar's events, registration and check-in settings.

## 7. Gap 7: Retail inventory (Requirement 7)

In-person sales only: stock is counted per product (or variant) and location, changed only through recorded movements, and valued at average cost.

### 7.1 Data model

```sql
-- migration 180 (all new tables: tenant_id NOT NULL, business_id NOT NULL, RLS)
ALTER TABLE prd_merchandise          ADD COLUMN track_stock BOOLEAN NOT NULL DEFAULT false,
                                     ADD COLUMN cost_cents INTEGER, ADD COLUMN barcode VARCHAR(64),
                                     ADD COLUMN supplier_id UUID REFERENCES fin_vendors(id);
ALTER TABLE prd_merchandise_variants ADD COLUMN cost_cents INTEGER, ADD COLUMN barcode VARCHAR(64);

-- one row per stock item (a product without variants, or a variant) and location
CREATE TABLE inv_stock (
  id, tenant_id, business_id, location_id, merchandise_id, variant_id NULL,
  on_hand INTEGER NOT NULL DEFAULT 0,
  avg_cost_cents INTEGER NOT NULL DEFAULT 0,
  reorder_level INTEGER, reorder_qty INTEGER,
  updated_at,
  UNIQUE (location_id, merchandise_id, variant_id)
);

-- every change; never updated or deleted
CREATE TABLE inv_movements (
  id, tenant_id, business_id, location_id, merchandise_id, variant_id NULL,
  qty_change INTEGER NOT NULL,                 -- + in, - out
  reason VARCHAR(20) NOT NULL CHECK (reason IN ('sale','refund_restock','refund_write_off','receive',
         'adjust','count','transfer_in','transfer_out','opening')),
  adjust_reason VARCHAR(40),                   -- damaged, lost, used in a service, found, correction
  unit_cost_cents INTEGER,
  order_item_id UUID, po_line_id UUID, count_id UUID, transfer_id UUID,
  note TEXT, created_by UUID, created_at
);

-- migration 182: purchase orders; account 1300 Inventory seeded for every business
CREATE TABLE inv_purchase_orders (id, tenant_id, business_id, po_number (PO-0001), vendor_id, location_id,
  status ('draft','sent','partly_received','received','closed','cancelled'), expected_on DATE, note, sent_at, created_by, created_at, updated_at);
CREATE TABLE inv_po_lines (id, tenant_id, business_id, po_id, merchandise_id, variant_id NULL,
  qty_ordered, qty_received DEFAULT 0, qty_billed DEFAULT 0, unit_cost_cents);
ALTER TABLE inv_movements ADD COLUMN po_line_id;   -- a receipt says which order line it came in on
ALTER TABLE fin_bills ADD COLUMN purchase_order_id; -- a bill says which order it bills
-- migration 181: transfers
CREATE TABLE inv_transfers (id, tenant_id, business_id, from_location_id, to_location_id, note, created_by, created_at);
ALTER TABLE inv_movements ADD COLUMN transfer_id;

ALTER TABLE fin_orders ADD COLUMN location_id UUID REFERENCES sys_locations(id);  -- where the sale happens
```

- `inv_stock.on_hand` is kept with each movement in the same transaction (row lock), so it always equals the sum of movements.
- `prd_merchandise` has no `tenant_id` today; the new tables have it, as AGENTS.md requires.

### 7.2 Stock changes

- **Sale:** when an order is completed, each tracked product line writes a `sale` movement at the order's location at the stock item's average cost (in the same transaction as completion). An order's location is the booking's location, else the one chosen at Checkout (a business with one location: that one).
- **Refund:** the refund screen asks per product line "Back into stock" or "Write off"; `refund_restock` adds it back at the cost it was sold at, `refund_write_off` records it with no stock change.
- **Receiving:** each received line writes `receive` and updates average cost: `new avg = (on_hand × avg + qty × unit cost) / (on_hand + qty)` (on hand below zero counts as zero).
- **Adjust, count, transfer:** an adjustment writes `adjust` with its reason; a transfer writes `transfer_out` and `transfer_in` at the source's average cost and arrives at once (no stock in transit).
- **Count (owner, 18 Nov 2026: on the product's Stock card, no separate count sessions):** Count lists the product's options at a location with on hand; each count entered that differs sets on hand to it (`count`, the first one `opening`); empty boxes are not changed.
- **Never more than is on hand (owner, 15 Nov 2026):** adding a tracked product, or raising its quantity, is limited to what is on hand at the order's location less what is already on the order's other lines for it; the answer says it was limited. None on hand: the line is refused. Completing the order checks again under the stock row lock (stock may have changed since); if a line no longer fits, the order is not completed and staff are told which line to reduce. Stock never goes below zero through a sale.

### 7.3 Checkout

- The product picker and each product line show "n in stock" at the order's location (per variant), coloured when at or below the reorder level.
- A quantity above what is on hand is limited to it, with "Only 3 in stock, 3 added" on the line; an item with none on hand is shown as Out of stock and cannot be added.
- The order shows its location; a business with several locations chooses it (default: the booking's, else the primary).

### 7.4 Screens

- **Product page:** Track stock, cost, barcode, supplier; a Stock card per location and option (on hand, average cost, reorder level and quantity) with its history and Change stock, Reorder, Count and Transfer buttons.
- **No separate Inventory page (owner, 18 Nov 2026):** stock is managed on each product's Stock card: Change stock and Reorder per row; Count and Transfer (with more than one location) for the whole product; History. The low-stock list is a report (Reports > Inventory > Low Stock), and an automated process sends the low_stock notification (owner, 19 Nov 2026).
- **Purchase orders (Accounting > Purchase Orders, next to Vendors and Bills):** a list (order, date, vendor, deliver to, expected, status, received of ordered, total, to bill) and an order page `/accounting/purchase-orders/:id` (`new` for a new one). A draft is edited there: vendor, delivery location (when there are several), expected date, a note for the vendor, and lines of tracked products (products the vendor supplies listed first; an option must be chosen; unit cost starts at the option's or product's cost price; the quantity starts at its reorder quantity at the delivery location, else 1, and can be changed; owner, 19 Nov 2026). Save draft; Email to vendor (needs the vendor's email) or Mark as sent. The email uses the business's Purchase Order template (Settings > Templates, document type `purchase_order.sent`; owner, 18 Nov 2026): placeholders for the business, vendor name and contact, PO number, order and expected dates, delivery location and address, order total, note, and the details table (product with unit cost, quantity, amount). Without an active template a built-in layout is sent. Replies go to the template's reply-to, else the business email. A sent order is received (Receive: arrived quantity per line, at most what is still to come, and its unit cost), in one go or in parts; Create bill makes a vendor bill for what was received and not yet billed (due by the vendor's payment terms; vendor invoice number optional), shown on the order. The bill is approved when it is created, so it can be paid straight away (owner, 19 Nov 2026). Cancel order (nothing received) or Close order (partly received: the rest is not coming).
- **Notifications:** a `low_stock` event in Settings > Inbox (default: owners and managers, bell and email). An automated check every 15 minutes (with the reminder job) tells the business once when an item is at or below its reorder level, in one message listing every item that has newly fallen low (product, option, location when there are several, on hand, reorder level and quantity); an item is told about again only after it has been restocked above its level (`inv_stock.low_notified_at`, migration 183).

### 7.5 Accounting and reports

- Accounts: 1300 Inventory (migration 182); 5100 Inventory Adjustments, 3900 Opening Balance Equity and its heading 3000 Equity (migration 183); seeded for every business. Stock is carried at cost: a purchase order's bill Dr 1300 / Cr 2100 Accounts Payable (one entry per bill, through the existing bill posting; stock received and not yet billed is on hand but not yet on the books). A sale: Dr 5000 Cost of Goods Sold / Cr 1300 at the average cost it was sold at, as lines of the order's journal entry. Returned to stock on a refund: Dr 1300 / Cr 5000 at the cost it was sold at; written off: nothing more (its cost stays in 5000). Opening stock: Dr 1300 / Cr 3900. Counts and adjustments: stock found Dr 1300 / Cr 5100, stock gone Dr 5100 / Cr 1300, at cost. Transfers stay in 1300 and post nothing. Each stock posting other than a sale is its own entry (reference `inventory_movement`) in the same transaction as the movement; a missing account is logged and the posting skipped.
- Reports, in their own Inventory category (owner, 19 Nov 2026), through the report framework (filters, grouping, totals, CSV and PDF export): **Stock on Hand & Value** (as of today, shown in place of From and To and not chosen (owner, 19 Nov 2026); on hand and average cost are rebuilt from the stock history up to that day, so the report could later be run for a past date; always grouped by location with a subtotal per location and no Group by options: product, variant, on hand, reorder at, cost price, average cost, stock value at average cost, retail price, retail value, margin per item and %, the margin using the average cost, else the cost price); **Low Stock** (as of today, grouped by location like Stock on Hand & Value, no SKU or supplier: items at or below their reorder level, with reorder quantity, what is still to come on sent purchase orders, and the reorder cost); **Stock Movements** (date range, From and To kept; grouped by location like Stock on Hand & Value: every movement with its date, reason, change, unit cost, value, on hand after and who; no time, reference or note columns (owner, 19 Nov 2026)). Product cells link to the product page; order references to the receipt. The report framework gained a fixed grouping (`groupBy` on a report: rows are always shown and exported in those groups, with no Group by options) and hidden columns (carried on the rows for grouping, not shown or exported).

### 7.6 Build order

1. Migration 180, stock service (movements, average cost, locks), product fields and the product Stock tab, opening stock by count.
2. Sale and refund movements; Checkout quantity on hand, warnings and order location.
3. Count and transfer on the product's Stock card.
4. Purchase orders, receiving, bills (migration 182; Accounting > Purchase Orders).
5. Low-stock notification; accounting postings (migration 183).
6. Inventory reports: Stock on Hand & Value (cost price, average cost, stock value, retail value, margin) and Stock Movements.
7. Verification live with the owner.

---

## 14. Gap 14: Tips (Requirement 14)

A tip is money the customer gives the staff who served them. It is charged with the sale, never counted as a sale, and owed to staff until it is handed over (cash) or paid in payroll (electronic).

### 14.1 Data model

```sql
-- migration 185
ALTER TABLE fin_orders ADD COLUMN tip_amount INTEGER NOT NULL DEFAULT 0 CHECK (tip_amount >= 0),
                       ADD COLUMN tip_refunded_cents INTEGER NOT NULL DEFAULT 0,
                       ADD COLUMN tip_split JSONB;            -- a split set by hand: [{user_id, amount_cents}]
-- each staff member's share of a paid tip
CREATE TABLE fin_tip_shares (id, tenant_id, business_id, order_id, user_id,
  amount_cents, refunded_cents DEFAULT 0,
  electronic BOOLEAN,                 -- card / direct debit / wallet / gift card: paid through payroll
  status ('owed','handed_over','paid','pool','allocated'), pay_period_id NULL, paid_cents, paid_at,
  from_pool_share_id NULL,           -- a staff share made by sharing out a pool share (migration 187)
  created_at, updated_at);
-- migration 187: user_id NULL for a pool share; CHECK ((user_id IS NULL) = (status IN ('pool','allocated')))
-- account 2700 Tips Payable (liability), seeded for every business
-- settings (sys_business_configurations): tips.enabled (false), tips.default_percent (15), tips.max_percent (30, migration 189),
--   tips.on_manual (true), tips.split ('value' | 'even'), tips.base ('before_tax' | 'after_tax', migration 186)
```

- `fin_orders.total_amount` stays the sale total. What the customer pays is `total_amount + tip_amount`, so every sales figure (Sales by Item, Revenue, Reconciliation's Sales, commission) leaves tips out by itself.

### 14.2 Checkout

- With tipping on, Checkout shows a Tip panel above the payment: a slider from No tip to the business's highest percentage of the total (after discounts; before tax by default, or including tax, as the business chose), in 1% steps, showing the percentage and the amount; and a typed amount; then the total to pay. A new order starts at the business's default percentage and that tip is put on the order; moving the slider saves where it is let go; no tip is kept as 0% so the default is not put back (owner, 23 Nov 2026; migration 189 replaces `tips.percentages` with `tips.default_percent` and `tips.max_percent`). `PUT /checkout/orders/:id/tip { tip_cents, split? }` stores it on the open order; a cash or other manual payment with a tip is refused when the business allows tips on card only.
- A suggested percentage is sent as `percent` and the server works the tip out from it; `fin_orders.tip_percent` keeps it (migration 188; NULL for a typed amount). Every change that recalculates the order's totals (a line added, changed or removed, a promo) calls `refreshOrderTip`, as does a change to the order's credit: a percentage tip is worked out again, an order with no lines has no tip, and a split by hand is dropped when the tip or the staff change (owner, 23 Nov 2026).
- Who gets it is shown under the tip: the staff on the order's lines (a line's credit, else the order's), shared by the value of their lines or evenly, as the business chose; Change opens a split by hand (amounts that must add up to the tip).
- The payment takes `total_amount + tip_amount` in every path: a saved card or bank account, a gift card, a walk-in's one-time card (the PaymentIntent is created for the sum), and cash, transfer and check (recorded).
- On completion the shares are written: `electronic` for card, direct debit, wallets and gift card, else handed over at the time (status `handed_over`).
- The receipt (screen, PDF and email) shows each item before tax, then Tax and Tip as lines of their own with no quantity, then the total paid (owner, 22 Nov 2026).

### 14.3 Accounting

- The order's journal entry debits Cash (or Gift Card Liability) for sale + tip and credits 2700 Tips Payable for the tip. A tip handed over in cash: Dr 2700 / Cr 1100 when the order is completed.
- Payroll: when a pay run is calculated, each staff member's electronic tips collected in the period and not yet in a finalised run are a `tips` line of gross pay (a staff member with tips but no pay rule still gets an entry). Finalising the run marks those shares `paid` with the pay period; the payroll journal debits 2700 for the tips part of gross pay instead of the wages account.
- A refunded tip: Dr 2700 / Cr Cash; each share's `refunded_cents` takes its part (in the same proportions); a share already paid in payroll, or handed over in cash, goes below zero on what is owed, and the next pay run takes it off (Cr 2700 in the payroll entry).

### 14.4 Refunds

- The refund window lists the tip as its own line (amount left to refund); it can be refunded alone or with product lines. Refunding product lines never touches the tip.

### 14.5 Settings and report

- Settings > Payment Methods > Tips: on or off, where the tip slider starts and its highest percentage, whether they are of the total before or including tax, tips on cash and manual payments (yes / card only), how a tip is shared (by service value / evenly).
- Reports > Staff > Tips (date range): per staff member, tips collected (electronic, cash), refunded, paid (handed over and in payroll) and owed, with a detail of each tip (order, date, method, share).

### 14.6 Tip pool

- An order paid with a tip and no staff member on it writes one share with `user_id` NULL and status `pool` (owner, 22 Nov 2026). A cash pool tip stays in the till; its order entry makes no Dr 2700 / Cr 1100.
- Accounting > Payroll > Tip Pool shows what is waiting (electronic and cash) and shares it for a date range (`start` optional, `end` required, the business's local days):
  - `hand`: an amount per staff member; the amounts must add up to the pool for the dates.
  - `hours`: each pool tip among the staff clocked in on its day (`computeDailyHours` from `clk_events`), by their minutes worked that day.
  - `even`: each pool tip evenly among the staff clocked in on its day.
  - By the clock, a tip from a day nobody was clocked in stays in the pool, and the preview lists those days.
- `GET /checkout/tip-pool` (summary and staff), `POST /checkout/tip-pool/plan` (preview, nothing changes; `unassigned_cents` shows what is still to give out by hand) and `POST /checkout/tip-pool/share`, all `settings:*`.
- Sharing, in one transaction: each part becomes a staff share of the same order with the tip's own date and `from_pool_share_id`: electronic `owed` (into the next pay run), cash `handed_over`. The pool share becomes `allocated`. Cash shared out posts one entry Dr 2700 / Cr 1100 (`reference_type 'tip_pool'`). A pool share that changed after the preview (a refund) stops the share with a conflict.
- Refunds skip `allocated` pool shares and come off the staff shares made from them. Payroll reads staff shares only (`user_id IS NOT NULL`).
- The Tips report has a Tip pool section: each pool tip with its amount, refunded, shared out and waiting. Shared-out parts are already in the staff sections, so the pool section is not added to them.

### 14.7 A service paid at reservation

- The service stays on the order that paid it (the reservation order); the visit's order holds only what is sold at the visit and the tip, so nothing is posted twice (owner, 23 Nov 2026). The alternative, copying the service onto the visit's order as a prepaid line with a credit, was rejected: every report, commission, stock, journal and refund path would have to skip those lines.
- `prepaid-order.service.ts`: the reservation order is another completed (or refunded) order of the same booking holding the booking's service line. `getOrder` returns it as `prepaid` (number, date, method, totals, lines with their staff).
- Checkout shows a read-only Paid at reservation card above the items: its lines, Paid amount and a link to its receipt. No edit or remove; refunds stay on that order.
- Tip: the suggested percentages are of the visit's total plus the reservation order's (not when refunded); the staff on its lines share the tip with the visit's (`tipOrders` in `tips.service.ts`). With no lines of its own, a visit keeps its tip.
- Paying: with nothing else sold and no tip, Finish appointment (as before). With a tip, the visit's order is paid for the tip alone; its journal entry is Dr Cash / Cr 2700 only.
- Receipt (screen, PDF and email, one builder `orderReceiptRows`): the reservation order's lines before tax, the visit's lines, Tax, "Paid at reservation (ORD-…)" taking off what was paid then, the Tip; the total is what was paid at the visit.

### 14.8 Build order

1. Migration 185, settings, tips service (shares, split), Checkout tip panel and payment, receipt.
2. Journal, refunds, payroll, Tips report.
3. Tip pool (migration 187): pool shares, Tip Pool screen, sharing by hand or by the clock, report section.
4. The tip follows the order (migration 188); a service paid at reservation shown at the visit and tipped on (14.7).
5. Verification live with the owner.

---
## 15. Service add-ons (Requirement 15)

An add-on enhances a service and adds no time. It is added on the service like an option: a name, a description and a price; a service has as many as needed (owner, 24 Nov 2026, replacing a shared list of ad hoc and product add-ons built first). Staff and customers choose them with the service; each becomes its own line on the price, the order and the receipt.

### 15.1 Data model (migrations 196 and 197)

```sql
-- a service's add-ons (tenant_id, business_id NOT NULL, RLS)
CREATE TABLE svc_addons (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL, business_id UUID NOT NULL,
  service_id UUID NOT NULL REFERENCES svc_services(id),
  name VARCHAR(200) NOT NULL, description TEXT,
  price INTEGER NOT NULL CHECK (price >= 0),           -- cents
  display_order INTEGER NOT NULL DEFAULT 0,
  status VARCHAR(20) NOT NULL DEFAULT 'active',          -- 'archived' when deleted on the service
  created_by, created_at, updated_at
);
-- what an appointment has: name and price as they were when chosen (criterion 5)
CREATE TABLE apt_booking_addons (
  id, tenant_id, business_id, booking_id, addon_id REFERENCES svc_addons(id),
  name VARCHAR(200) NOT NULL, price INTEGER NOT NULL,
  status VARCHAR(20) NOT NULL DEFAULT 'active',          -- 'removed'
  created_by, created_at, removed_by, removed_at
);
ALTER TABLE fin_order_items ADD COLUMN booking_addon_id UUID REFERENCES apt_booking_addons(id);
-- fin_order_items.item_type gains 'add_on' (invoice, credit-note and debit-note lines keep their own types)
ALTER TABLE pkg_package_items ADD COLUMN addon_id UUID REFERENCES svc_addons(id);  -- item_type 'add_on'
```

- Migration 196 made a shared list with product add-ons and per-service prices; migration 197 moved each add-on onto its service with its price and dropped the product columns and the per-service price table (only test data existed).
- An add-on is chosen at most once per appointment, quantity 1, also on a group or shared booking.
- Deleting an add-on on the service archives it: it is no longer offered; appointments that have it keep it at their price.

### 15.2 Choosing add-ons

- The appointment window shows the service's add-ons under the option as chips with prices. Changing the service drops the add-ons of the old service and says which. One already paid (at reservation) cannot be taken off; it is refunded from the order like any paid line.
- The booking widget shows them after the option, as checkboxes with prices.
- Create and update booking take `addons: string[]`; the server checks each is an active add-on of the booking's service and copies name and price into `apt_booking_addons`. Add-ons chosen when booking are set before the confirmation email is queued.
- Each change is written to the appointment history: "Add-ons: none → Hot stones".

### 15.3 Price and order lines

- The price quote adds a line per add-on under the service, so New Appointment, the payment step and the widget show the same numbers.
- `openBookingOrder` (via `syncAddonLines`) adds one `item_type 'add_on'` line per add-on after the service line, with `booking_addon_id`, credited to the booking's staff member, taxed with the service's tax category, which is kept on the line for any later recalculation.
- An open order follows the appointment's add-ons; removing an add-on's line at Checkout takes it off the appointment ("Removed at Checkout"). When the service was paid at reservation, add-ons not on that order go on the visit's order.
- 'add_on' lines post to Service Revenue (4100) and are refunded like service lines; revenue, staff performance, recognised revenue and commission count them with services.

### 15.4 Memberships and packages (criterion 6)

- A membership never pays an add-on.
- A package item can be an add-on of a service (shown as "Hot stones (Massage)"). The benefit engine has a third target, `itemType 'add_on'`, packages only.
- When the appointment's order is opened, and whenever its add-on lines change, each add-on line is paid from the package the appointment is held against, if that package includes the add-on and has some left (`payAddonsFromBookingPackage`); otherwise it is charged. The price shown while booking shows the same.

### 15.5 Screens

- **Service Details → Add-ons**: rows like the options, each with its name, price and description; Add Add-on opens name, description and price; edit and delete per row; saved with the page's Save changes.
- **Appointment window**: add-on chips under the option; the price summary lists them.
- **Calendar card and Bookings list**: "Massage + Hot stones".
- **Receipt**: each add-on as a line after the service. **Appointment emails**: the service name reads "Massage + Hot stones".
- **Package screen**: an included item can be an add-on.

### 15.6 API

| Method | Path | Purpose |
|--------|------|---------|
| GET | `/v1/services/:id/addons?business_id=` | The service's add-ons |
| PUT | `/v1/services/:id/addons?business_id=` | Save them: `[{ addon_id?, name, description, price }]` in order; without `addon_id` is new, left out is deleted |
| GET | `/v1/addons?business_id=` | The business's add-ons with their service (package items) |
| POST, PUT | `/v1/bookings`, `/v1/bookings/:id`, `/v1/widget/booking` | `addons: string[]` |

---
## 17. Starter templates (Requirement 17)

The platform keeps system templates, one set for every business. Platform administrators build them in a Templates tab of System Configuration, with the same editor as a business's Document Templates page. A business sees them read only and duplicates one to make its own copy. A business with no active template of its own for a document type sends with the system template for it (owner, 24 Nov 2026).

### 17.1 Data model (migration 198)

```sql
-- the platform's templates: platform configuration, like sys_system_configurations (no tenant;
-- read and written only through the platform administrators' routes)
CREATE TABLE sys_document_templates (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  artifact_type VARCHAR(40) NOT NULL,        -- the same catalog keys as pay_document_branding
  name VARCHAR(120) NOT NULL,
  language VARCHAR(10),                      -- kept for later; English only for now
  is_active BOOLEAN NOT NULL DEFAULT false,
  selection_rules JSONB,
  logo_url TEXT, color_primary VARCHAR(9), color_secondary VARCHAR(9),   -- normally left empty
  sender_name VARCHAR(120), reply_to VARCHAR(255),                       -- normally left empty
  subject_template TEXT, body_template TEXT,
  footer_text TEXT, footer_link_text VARCHAR(120), footer_link_url TEXT,
  created_by UUID, updated_by UUID, created_at, updated_at
);
CREATE INDEX ON sys_document_templates (artifact_type, is_active);

-- a business copy remembers the system template it came from (shown as "Copied from ...")
ALTER TABLE pay_document_branding ADD COLUMN copied_from_system_id UUID REFERENCES sys_document_templates(id) ON DELETE SET NULL;
```

- The same columns as `pay_document_branding`, so one editor and one renderer serve both.
- Branding and sender fields on a system template are normally empty: the renderer already treats an empty field as "use the business's branding / the platform default", so a system template looks like the business that sends it.

### 17.2 Which template is used (criterion 4)

`selectTemplate(businessId, type, language)` keeps its order for the business's own active templates (language match, then no language, then the first). When the business has none for the type, it takes the active system template for the type (the same language order). Only then does the plain fallback apply. Placeholders are filled from the queued data and the sending business, as today.

The Appointment Reminder's plain fallback (with the check-in link) stays for a business that has no template and no active system template.

### 17.3 The five new document types (criterion 5)

Added to the shared catalog with their placeholders and samples, and to the sending path so they render through templates like the others:

| Key | Label | Placeholders (besides business and customer) |
|-----|-------|------|
| `booking.reschedule` | Appointment Rescheduled | service, previous date and time, new date and time, staff, booking reference, add to calendar, check-in link |
| `event.registration_confirmed` | Event Registration | event, when, location, fee (was ticket; spec 51 gap 6 stage 4), booking reference |
| `event.registration_reserved` | Event Place Reserved | event, when, location, fee (was ticket; spec 51 gap 6 stage 4), booking reference, amount to pay |
| `event.registration_cancelled` | Event Registration Cancelled | event, when, booking reference, refund |
| `customer.task_reminder` | Task Reminder | task, task details, due date |

- The reschedule notification is queued with the full appointment data (as the confirmation is), plus the previous start time, so its template has the customer, staff and links.
- With neither a business nor a system template, these five keep today's plain email.

### 17.4 Screens

- **System Configuration → Templates** (platform administrators): the Document Templates screen in a system mode: the document type list, the template list, New Template, Edit, Duplicate, Delete, Preview with sample values, Active. Saving goes to the system routes.
- **Business Setup → Templates**: the business's templates as today, then **System templates** for the chosen type, each marked "System", with View (the editor read only), Preview and **Duplicate**. Duplicate opens a new business template filled from it ("Copy of ...", not active until the business activates it, `copied_from_system_id` set). A note says which template the business's emails use for the type now: its own, or the system template.

### 17.5 API

| Method | Path | Purpose |
|--------|------|---------|
| GET | `/v1/admin/system-config/document-templates?artifact_type=` | System templates (platform administrators) |
| POST, PUT, DELETE | `/v1/admin/system-config/document-templates[/:id]` | Create, edit, delete (platform administrators) |
| GET | `/v1/payments/document-templates/system?business_id=&artifact_type=` | The active system templates, read only, for a business's Templates page |
| POST | `/v1/payments/document-templates/from-system/:id?business_id=` | Duplicate a system template into the business |

### 17.6 Starter wording (criterion 6)

Migration 198 loads one starter system template per document type (16), in plain, friendly English with the placeholders in place, not active. The platform administrator reviews, changes and activates them on the Templates tab.

### 17.7 As built (24 Nov 2026)

- A system template on a business's Templates page has Preview (the template with sample values) and Duplicate; there is no separate read-only editor, as the preview shows the whole template.
- The renderer now formats dates and times in the business's time zone (it used the server's), found while checking the starters.
- The starter wording avoids sentences that read badly when a business has not filled in its phone or address.

### 17.8 Forms, charts and check-in wording (criteria 7 to 9, migration 199)

- `sys_form_templates (kind 'form'|'chart', name, language, definition JSONB, is_active, ...)`: built on System Configuration → Templates with the business's form builder in system mode (no "when this form is needed" box: services and renewal are each business's). `GET/POST/PUT/DELETE /v1/admin/system-config/forms`.
- A business's Forms and Charts lists show the active system ones read only (`GET /v1/forms/system`), with Preview (the form rendered, disabled) and Duplicate (`POST /v1/forms/from-system/:id`): its own form or chart template, not active, applying to nothing, `frm_forms.copied_from_system_id` set. A system form never applies to a business by itself.
- `sys_check_in_texts (language, texts)`: the platform's wording. A screen uses the built-in wording, then the platform's, then the business's own (`resolveTexts`). The business's Check-In editor shows the platform's wording as each piece's default (`defaults` on `GET /v1/checkin-texts`). `GET/PUT /v1/admin/system-config/check-in-texts`.

### 17.9 Build order

1. Migration 198 (table, copy link, starter templates); system template service and routes.
2. `selectTemplate` falls back to the system template; the five document types in the catalog and the sending path; the reschedule notification's full data.
3. System Configuration → Templates tab (the editor in system mode).
4. Business Templates page: system templates read only, View, Preview, Duplicate; which template is used.
5. Verification live with the owner.

---
## 18. Appointment history (Requirement 18)

Everything that happens to an appointment is kept in one place, shown to staff on the appointment, and cannot be changed (owner, 23 Nov 2026).

### 18.1 Data model (migration 192)

The status history table becomes the appointment's history:

```sql
ALTER TABLE apt_booking_status_history
  ALTER COLUMN to_status DROP NOT NULL,
  ADD COLUMN event      VARCHAR(12) NOT NULL DEFAULT 'status',  -- created | status | changed | payment
  ADD COLUMN changes    JSONB,         -- [{ field, from, to }]: names, not ids; times as ISO
  ADD COLUMN details    JSONB,         -- a payment: { kind: order | paid | refunded | fee, order_id, order_number, amount_cents, method, fee }
  ADD COLUMN actor_type VARCHAR(10),   -- staff | customer | system
  ADD COLUMN source     VARCHAR(20),   -- staff | widget | customer_portal | self_check_in | import | job | system
  ADD COLUMN job        VARCHAR(80);   -- an automatic job's name
```

- Existing rows: a creation (no previous status), a move ("Rescheduled") or a status change; by a staff member when one was recorded, else the system. `source` stays empty: shown as "before full history".
- A trigger refuses any update or delete, except removing entries with their appointment (a cascade) and anonymising (`app.history_anonymise = 'on'` for that transaction only).
- Entries are written with `clock_timestamp()`, so entries of one request keep their order.

### 18.2 Who and where

- `booking-history.service.ts`. An app-level middleware gives each request its context; who is read when an entry is written (after sign-in): a customer's own login, the booking widget, the customer link or self check-in is the customer; a signed-in staff member is staff; else the system. Where comes from the path: `/v1/widget` widget, `/v1/public/check-in` self check-in, `/v1/profile/customer` and other public links customer link, `/v1/import` import, else staff screen.
- `runAsJob(name, fn)` runs a job's work as the system with its name; the automatic no-shows record their rule ("Marked No-Show automatically: not checked in 15 minutes after the start").

### 18.3 What is recorded

- Created (`booking.service`), every status change (`transitionStatus`, check-in, walk-in check-in, both automatic no-shows, a recurring series or occurrence cancelled, completed at Checkout).
- Field changes: a snapshot before and after (`snapshotBooking`, `recordChanges`) in the appointment edit and Reschedule: time, service, option, staff, location, resource, people, price, notes, customer.
- Payments (criterion 5): Checkout opened (the appointment's order), paid (amount, method), refunded, no-show fee charged. A late-cancellation fee is worked out but not charged anywhere yet, so there is nothing to record for it.
- Fixed with it: a payment confirmed the appointment whatever its status, which undid a check-in (checked in → confirmed), so a paid appointment was never completed. Confirming now applies only to a pending appointment.

### 18.4 Showing it

- `GET /v1/bookings/:id/history` (staff with `bookings:read`; not a customer's own login): newest first, each with when, who (name, the customer, or System and its job), where, what happened in plain words, each field before → after, and the reason.
- The appointment window (edit and view) has a History section, closed until opened.

### 18.5 Anonymising

- When a customer is anonymised, in the same transaction: their appointments' entries keep times, statuses, staff and payments; reasons are removed and the notes and customer values of changes are cleared.
### 18.6 Long-term storage (migrations 193 and 194)

So the table does not grow without end (owner, 23 Nov 2026): recent history stays in the database; the history of long-past appointments moves to file storage (the S3 bucket chosen on Configuration > Storage, or the local folder in development), one JSON file per appointment at `…/businesses/{b}/private/booking-history/{year}/{booking}.json` (private: never served publicly).

- Job `booking_history_archive`, one per tenant (migration 194; owner, 23 Nov 2026): not per business (it would be forgotten or not understood), not one run for the platform (it would fall in some businesses' opening hours). Daily at the time the tenant chooses in its time zone, for all its businesses; `config: { months: 12, batch: 500 }`. Every tenant starts with it on at 03:00 in the tenant's time zone, and a new tenant gets it when created. It moves appointments finished (completed, cancelled, no-show) whose end is more than `months` ago.
- The tenant's Processes page has an Appointment History Storage card: run time, time zone, months, on or off, next and last run, how many appointments have their history in the database and in files, Save and Run now (`GET`/`PUT /v1/bookings/history-storage`, `POST /v1/bookings/history-storage/run-now`, tenant level, `settings:*`). The file is written and read back first; only then are the rows removed (`app.history_archive = 'on'` for that transaction) and `apt_bookings.history_archive_path` / `history_archived_at` set. A failure leaves the rows where they are, for the next run.
- An archived appointment changed later (a late refund): the new entry is in the table, shown with the archived ones, and added to the same file at the next run.
- The History section reads the file and the table together; nothing looks different.
- Anonymising a customer also rewrites their appointments' files without reasons, notes and their name. A bucket with S3 Object Lock in compliance mode would refuse that rewrite: use versioning (or governance mode) on the bucket instead.
- A retention period after which files are removed is not set (a business and legal decision).
## 19. Paying with a membership or package (Requirement 19)

One place decides what a customer's memberships and packages cover, holds the allowance for a booking, and counts it as used at payment. New Appointment, the payment step, the price shown while booking and Checkout all use it.

### 19.1 What counts

- **Memberships** are the `mbr_*` model: an active enrollment (`mbr_enrollments`, `status = 'active'`, `cancelled_at IS NULL`) of a plan whose plan items (`mbr_plan_items`) include the service, for any option (`variant_id` empty) or for the option booked. Each item allows `quantity_per_period` uses per `access_frequency` window: `daily` (the calendar day), `weekly` (Monday to Sunday), `monthly` (a month counted from the membership's start day, which is the membership term for a monthly plan) or `unlimited`. The window is the one the appointment falls in, in the business's time zone. Product items cover products at Checkout the same way.
- **Packages** are an active purchase (`pkg_purchases`, not expired on the appointment day) with an item for the service (any option, or the one booked) or the product. Sessions items use 1 per person; minutes items use the appointment's length.
- The reads of the old `mem_*` tables (the booking payment step, membership pricing rules) are replaced by this.

### 19.2 Holding and using an allowance

A new table records each use, so it can be counted, shown, moved and given back:

```sql
-- the next free migration number
CREATE TABLE pay_benefit_uses (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id     UUID NOT NULL,
  business_id   UUID NOT NULL,
  customer_id   UUID NOT NULL,
  kind          VARCHAR(12) NOT NULL CHECK (kind IN ('membership', 'package')),
  enrollment_id UUID REFERENCES mbr_enrollments(id),   -- membership
  plan_item_id  UUID REFERENCES mbr_plan_items(id),
  purchase_id   UUID REFERENCES pkg_purchases(id),     -- package
  package_item_id UUID REFERENCES pkg_package_items(id),
  booking_id    UUID REFERENCES apt_bookings(id),
  order_item_id UUID REFERENCES fin_order_items(id),
  quantity      INTEGER NOT NULL DEFAULT 1,             -- sessions or items
  minutes       INTEGER,                                -- a minutes package
  window_start  DATE, window_end DATE,                  -- a membership's allowance window
  status        VARCHAR(10) NOT NULL CHECK (status IN ('held', 'used', 'released')),
  created_at    TIMESTAMPTZ DEFAULT NOW(), updated_at TIMESTAMPTZ DEFAULT NOW()
);  -- RLS on tenant_id, as every table
```

- **Left** = allowance − (held + used) in the window (membership) or in total (package).
- **Booking made** with a membership or package: a `held` row for the booking.
- **Paid** (Checkout completed, or paid at reservation): the row becomes `used`, linked to the order line. A package use also writes its `pkg_redemptions` row and a membership use adds to `mbr_usage.quantity_used`, so the existing reports and the customer's timeline stay right.
- **Cancelled** booking: `held` becomes `released`. A refund of the order line releases a `used` row and removes its redemption.
- **Changed** at Checkout (another membership or package, or a normal method): the old row is released and, where one is chosen, a new one held.

### 19.3 API

- `GET /v1/bookings/benefits?business_id&customer_id&service_id&variant_id&start_time&participants`: every membership and package of the customer, each marked as covering the booking or not (with the reason: used up this week, expired, not for this option), with used, allowance, left and the window end or expiry.
- `POST /v1/bookings` and `PUT /v1/bookings/:id` take `benefit: { kind, enrollment_id | purchase_id, item_id } | null`; the server checks it covers the booking and holds it in the same transaction as the booking.
- Checkout: `PUT /v1/checkout/orders/:id/items/:itemId/benefit` sets or clears the benefit of a line (the service line of a booking, a product line); the line's price becomes zero (a discount recorded with the benefit's name, as now).
- `payment-quote` and the price shown while booking take the same `benefit` and return the lines with it applied.

### 19.4 Screens

- **New Appointment, as soon as a customer is chosen:** the Price box lists the customer's memberships and packages that cover what is booked, with used and left. "Pay with membership or package" is first and preselected on the one that runs out soonest; the customer's other covering memberships and packages, and "Pay normally", can be picked instead. Ones that do not cover it are shown greyed with the reason.
- **Reservation Payment Rules:** with a membership or package chosen the service costs nothing, so the reservation is saved without the payment step: "Charged at reservation" has nothing to charge, and "Taken but not charged" does not ask for a card (owner, 23 Nov 2026; this replaces keeping a card for extras and fees). The allowance is held now and counted as used at Checkout.
- **Checkout:** each covered line shows "Paid with ⟨name⟩ (n left after this)" and a Change control: another covering membership or package, or a normal method. Lines not covered are paid as usual.
- **Receipt:** covered lines show the membership or package that paid them.

### 19.5 As built (23 Nov 2026)

- Migration 190 `pay_benefit_uses`, as 19.2, plus `order_id`, and `redemption_id` / `mbr_usage_id` (what a use added when used, removed when it is given back).
- `benefits.service.ts`: `benefitOptions` (what covers, sorted: covering first, then the one that runs out soonest), `holdBenefit` (an advisory lock per allowance), `markUsed`, `releaseUse`; bookings: `setBookingBenefit`, `recheckBookingBenefit` (after a change of service, option, time, people or customer: kept if it still covers, else given back and the answer says why); orders: `attachBookingBenefit` (the booking's hold pays its service line when the order opens), `setLineBenefit`, `useForOrder` (on payment), `releaseForOrderItem` (a removed line; a booking's hold goes back to the booking), `releaseForOrder` (a voided order).
- A booking already used, or paying its open order's line, keeps its choice: saving it again changes nothing; another choice is made on the line at Checkout.
- Cancelling gives back what was held or used for the booking; a no-show gives back only what was held (owner to confirm). A refunded product line paid with a benefit gives back what it used (no money moves).
- The price shown while booking (`pricing.service.ts`, rules for members of some plans) reads `mbr_enrollments`; the payment step's old `mem_*` and single-package logic is replaced by the chosen benefit.
- The line keeps its normal `unit_price`; the benefit is its discount, noted "Paid with ⟨name⟩", as the journal already books discounts.
- Added in testing with the owner (23 Nov 2026):
  - A package sold at Checkout is given to the customer when the order is paid (one purchase per package on the line, `pkg_purchases.order_item_id`, migration 191, which also gave the packages already sold without one). The intro-offer check is not made again after payment.
  - The customer's Packages tab: each package bought, what it includes, used / booked / left, and each use with its appointment and order (`GET /v1/packages/purchases/customer/:id/usage`).
  - With a membership or package chosen, New Appointment saves without the payment step and no card is required (19.4).
  - The default is a covering membership first, then the package that expires soonest, then Pay normally; it follows the day, time and option until staff choose one.
  - Only what can be used is listed: expired or used-up packages, paused or ended memberships are left out; a membership cancelled to end at the close of its period covers until then.
  - Allowances are counted on the appointment's day: before a time is chosen, the day chosen; a line added at an appointment's Checkout, the appointment's day; a rescheduled appointment's hold moves with it.
  - Checkout: the appointment's own service line cannot be removed; services can be added as lines.
- Not in this build: a plan's member price (`discount_services_pct`) and the customer booking widget (it pays normally).

### 19.6 Tips on what a membership or package paid (Requirement 19, criteria 10 and 11)

- A line paid with a benefit keeps its normal price on the line (`unit_price`; the benefit is its discount), so the tip base uses `unit_price × quantity` for it, plus the tax it would have had when the tip setting is including tax; the split by value uses the same normal value (owner, 23 Nov 2026).
- The tip is paid by the order's normal payment method; with nothing else to pay, the order is paid for the tip alone (as design 14.7).
- Paid at reservation (design 14.7) shows a benefit-paid line as "Paid with ⟨name⟩" and the tip follows the rule above.

### 19.7 Build order

1. A migration (the next free number) and the benefits service (what covers, held / used / released), replacing the `mem_*` reads.
2. Benefits endpoint; booking create / update hold the chosen benefit; cancel releases it.
3. New Appointment price box with the choice; payment step and quote follow it.
4. Checkout: benefit per line, change, used on completion; refund releases.
5. Receipt lines; verification live with the owner.

## 20. Features per business, set by the tenant (Requirement 20)

Agreed with the owner on 6 Dec 2026. A module is used by a business only when four levels have it on; each level gives only what it has.

### 20.1 The modules

| Key | Module | Menu items | Also hides (for the business and its customers) |
|---|---|---|---|
| `module.inbox` | Inbox | Inbox; the customer's Messages | Settings > Inbox; the unread count |
| `module.schedule` | Schedule | Schedule | |
| `module.accounting` | Accounting | Accounting (books, invoices, accounts payable, payroll pages) | Reports: the Accounting category and Payroll summary |
| `module.marketing` | Marketing | Marketing | Setting up campaigns and automations; the Marketing reports. Phase 43 renames it Campaigns (`module.campaigns`), and its recurring campaigns are paused while it is off, an exception to what carries on (owner, 7 Dec 2026; Phase 43 requirement 7.4) |
| `module.website` | Website | Website (CMS) | |
| `module.time_clock` | Time clock | Time Clock, Timesheets, My Hours | The Clock PIN on Profile; the Timesheet report |
| `module.community` | Community | Community (staff and customers) | |
| `module.services` | Services | Offerings > Services | New appointments for services (staff and widget), service snippets |
| `module.products` | Products | Offerings > Products | Products at Checkout, the Inventory reports, purchase orders |
| `module.memberships` | Memberships | Offerings > Memberships | Selling memberships, the membership widget snippet, the Memberships reports |
| `module.packages` | Packages | Offerings > Packages | Selling packages, the package widget snippet |
| `module.promotions` | Promotions | Offerings > Promotions | Setting up promotions (those already running keep applying, codes included) |

Always shown: Dashboard, People, Bookings, Offerings (its page, with the tabs in use), Reports, Business Setup, Settings. The exact pages, server routes and Checkout parts each module hides are listed with the build and checked one by one.

### 20.2 Data model (migration 217)

- `sys_feature_flags` gains `kind` (`module` or `flag`, default `flag`), `label`, `parent_key` (`offerings` for the Offerings tabs, else null) and `display_order`. The twelve modules are added as `kind = 'module'`, on for the platform except Community.
- The platform level is `sys_feature_flags.enabled`.
- The tenant level is `sys_feature_flag_overrides` (one row per tenant and module; `enabled` = given), with `updated_by` and `updated_at` added. For a module, no row means not given (a module never falls back to the platform setting).
- The business level is a new table `sys_business_modules`: `id`, `tenant_id`, `business_id`, `flag_id`, `granted` (given by the tenant), `in_use` (the owner's choice, true when given), `updated_by`, `created_at`, `updated_at`; unique `(business_id, flag_id)`; RLS by `tenant_id`.
- Today's tenants and businesses: every module except Community is given to every tenant and every business and in use, so nothing changes for them. New tenants and businesses get no rows, so no switchable module until given.
- The flags replaced by modules (`feature.memberships`, `feature.packages`, `feature.community`) are removed; the other flags stay on Feature Flags as technical switches.

### 20.3 The rule

- Available to a business: platform on, given to its tenant, and given to the business.
- In use: available and `in_use`.
- Taking a module away at a level changes no row below it: the lower levels' choices are kept and come back when the module is given back.
- A level can only give what it has: the server refuses giving a tenant a module that is off for the platform, and a business one its tenant does not have.

### 20.4 Service and API

`modules.service.ts`: the module list, what a business has and uses (cached briefly, cleared on every change), the setters for each level, the Apply lists (set exactly the ticked tenants or businesses, in one transaction) and what carries on when a module is switched off (counts per module, for example active memberships, packages with sessions left, promotion codes in force). Every change is written to the audit trail.

Routes (`/api/v1/modules`, `tenantContext` on all):
- `GET /mine?business_id=`: the modules in use for the active business (any signed-in user of it, customers included).
- System administrator (`*:*`): `GET /platform` (modules, platform state, how many tenants have each); `PUT /platform/:key`; `GET /platform/:key/tenants` (every tenant: name, country, status, has it); `PUT /platform/:key/tenants` (`tenant_ids`, the exact list); `GET` and `PUT /tenants/:tenantId` (one tenant).
- Tenant (tenant persona, `settings:*`): `GET /tenant` (modules given to the tenant, how many businesses have each); `GET` and `PUT /tenant/:key/businesses`; `GET` and `PUT /businesses/:businessId` (one business of the tenant).
- Business (`settings:*`, `business_id` required): `GET /business` (modules given, in use, and what would carry on); `PUT /business/:key` (`in_use`).

Refusing new use: one `requireModules()` middleware in front of the API (`middleware/require-module.ts`), for each module's own routers (for example `/v1/inbox`, `/v1/schedule`, `/v1/marketing`, `/v1/cms`, `/v1/clock`, `/v1/community`, `/v1/merchandise`, `/v1/memberships`, `/v1/packages`, `/v1/promotions`), answering 403 `MODULE_OFF` with the module's name for the business of the request. Only changes are refused (POST, PUT, PATCH, DELETE); reads stay open and the screens hide them. Also refused: a new appointment without Services (`POST /v1/bookings`), a product, membership or package line at Checkout, and booking, buying a package or a membership in the widget (whose product list and snippets leave out what is not in use). Allowed, as they wind down or use what is in force: cancelling, pausing, resuming a membership and changing its card; using a package's sessions; receiving, billing and closing a purchase order; unsubscribing and delivery reports; a live website's forms; shared tax categories. Jobs (renewals, posting to the books) are not routes and carry on. In tests the checks are off unless a test switches them on (`setModuleChecks`), because tests make businesses without modules.

### 20.5 Screens

- **Configuration > Feature Flags** (system): the modules first (the Offerings tabs under Offerings), each with its platform switch and an **Apply** button; the technical flags below, as today.
- **Apply list** (one shared window for tenants and for businesses, `ApplyModal`): ticked where the module is given; search (for tenants by name, alias or territory, which stands in for the country or region: tenants have no country field); a status filter; Select all and Unselect all for the rows shown; Save asks "Switch on for N, off for M?" first.
- **Tenants > a tenant's window**, new **Features** tab: each module with a switch (given or not); a module off for the platform is shown greyed with the reason.
- **Tenant Settings** (`/admin/tenant-settings`), new **Features** tab: the modules the tenant has, how many of its businesses have each, and **Apply** (businesses).
- **Businesses > a business's window**, new **Features** tab: each module the tenant has, with a switch (given or not).
- **Settings** (`/settings`), new **Features** tab: the modules the business has been given, each with an on/off switch; switching one off first says what will carry on.
- The client loads `/modules/mine` with the user and again when the active business changes; the menu, the dashboard, the Offerings tabs, Checkout, the customer's pages and the widget use it. A system administrator or tenant viewing a business sees what that business sees.

### 20.6 Build order

1. Migration and the modules service, with tests of the rule.
2. Routes, the audit trail and `requireModule` on the module routers.
3. Feature Flags with Apply; the tenant's Features tab.
4. Tenant Settings > Features with Apply; the business window's Features tab.
5. Settings > Features; menus, dashboard, Offerings tabs, Checkout, customer pages and widget following the modules in use.
6. Verification live with the owner.
