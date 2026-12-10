# Phase 43: Campaign Capabilities - Design Document

**Date**: December 7, 2026
**Status**: ✅ Complete (built 7 to 10 Dec 2026)
**Dependencies**: Phase 16, Phase 41, Phase 44, Phase 46, Phase 47, Phase 51 (gaps 4 and 20)

---

## Overview

A campaign is Who + When + What + How, with Responses after sending (requirements.md). The business owner fills in the four parts on one campaign page; DayStream works out each run's list, sends each customer the right version on their channel, and collects what comes back.

What Phase 16 built is kept only where it already does the right thing: consent and reachability (`contactability.service.ts`, `mkt_communication_preferences`, `consent.service.ts`). Its campaign tables, pages, mock adapters and stub job are replaced (section 9).

---

## Table of Contents

1. [The campaign](#1-the-campaign)
2. [Who: from a sentence to a list](#2-who-from-a-sentence-to-a-list)
3. [When: fixed and recurring runs](#3-when-fixed-and-recurring-runs)
4. [What: campaign templates](#4-what-campaign-templates)
5. [How: channels and providers](#5-how-channels-and-providers)
6. [Responses: opt-outs, replies, results](#6-responses-opt-outs-replies-results)
7. [Data model](#7-data-model)
8. [Screens and API](#8-screens-and-api)
9. [What happens to Phase 16's campaigns](#9-what-happens-to-phase-16s-campaigns)
10. [Open decisions](#10-open-decisions)
11. [Build order](#11-build-order)

---

## 1. The campaign

```
Campaign (one business)
├── Who      sentence + criteria (JSON) → the list, worked out at each run
├── When     fixed (send_at | now) or recurring (starts_at, every N unit, ends_at?, resend?)
├── What     a campaign template: a version per channel, each with a version per language
├── How      channels used + default channel; each customer's preferred channel decides
└── Runs     one per send: matched, sent, delivered, failed … and one delivery per customer
```

Statuses: `draft` → `scheduled` (fixed, waiting) or `active` (recurring) → `paused` ↔ `active`; `completed` (fixed sent, or recurring past its end); `archived`. A draft can be previewed and test-sent; nothing goes to customers before it is scheduled or active.

## 2. Who: from a sentence to a list

### 2.1 The pipeline (owner's design)

```
"Women who bought a 5-pack and have 1 session left"
        │
Step 1  Language model, structured output: only criteria from the catalog (JSON Schema)
        │   { "gender": "female", "package": { "name": "5-pack", "sessions_left": 1 } }
Step 1b Check: every criterion known, every value valid; else ask ("What do you mean by VIP?")
        │   ↺ the exchange (section 2.1b) until every part is matched
        │
Step 2  Query builder (DayStream, parameterised SQL) + guardrails it always adds:
        │   business_id = the business; consent for the customer's channel; reachable on it;
        │   not archived, merged or anonymised; the resend rule (section 3)
        │
Step 3  Preview: "Matched 14 customers" + pills ("Women", "5-pack", "1 session left"),
            each pill changeable or removable; a preview list; the count by channel
```

- The model receives the sentence and the catalog (names, types, allowed values), never customer data (requirement 1.7). Its answer is validated against the catalog's JSON Schema; anything outside it is refused.
- The campaign keeps `audience_prompt` (the sentence), `audience_criteria` (the validated JSON) and `audience_query` (the parameterised query built from it, with its parameters). The model is called only when the sentence is entered or changed; every later preview and every run of a recurring campaign re-uses the stored query (owner, 7 Dec 2026). Pills are the criteria shown in words; changing a pill rebuilds the query from the criteria, without the model.
- Single customers can be added or removed by hand (`cmp_campaign_members`: `included` or `excluded`), kept for later runs. An added customer still needs consent and reachability on their channel; a removed one stays out until put back.

### 2.1b The exchange with the language model

The business and the language model talk until the audience is clear (owner, 7 Dec 2026: an important part of the product, and a differentiator):

1. The business types the sentence.
2. The model answers in one structured form: the criteria it could match, and for anything it could not, a question with suggested choices (for example "What do you mean by VIP? Customers who spent over a set amount · Customers with an active membership · Something else").
3. The criteria understood so far appear as pills at once; the question appears under them.
4. The business answers by choosing a suggestion or typing; the model is called again with the sentence, the exchange so far and the answer.
5. Repeat until every part is matched and nothing is asked; then the count and the preview appear, and the business confirms. Only then is the query built and stored.

- The model can only return criteria (from the catalog), questions and suggested choices, and the parts it cannot express (`unsupported`); anything else in its answer is refused.
- It asks only when the answer would change the criteria: never to confirm what the business wrote, nor to suggest workarounds (such as creating tags). A part no criterion can express is returned as unsupported and shown once ("Not available as a criterion yet, so left out: ..."), not asked about again (owner, 8 Dec 2026, after "customers without a birth date" led to repeated questions). It never sees customer data, only the sentence, the exchange and the catalog.
- The exchange (`audience_exchange`: each question, the choices offered and the answer) is kept with the campaign; changing the sentence later starts from it.
- A long exchange is not cut off, but after a few rounds the screen also offers editing the pills directly.

### 2.1a The language model, switchable

`llm.service.ts` with one interface (`toCriteria(sentence, exchange, catalog)` returning criteria and questions, `draftMessage(brief, channel, language)`) and a provider per adapter: **GroqCloud** first, **Google AI Studio** as the fallback when the first fails or times out (owner, 7 Dec 2026). The providers, their order and models are platform settings (Configuration), so they can be changed without touching campaigns; the keys stay in the environment (`GROQ_API_KEY`, `GOOGLE_AI_API_KEY`), never in the database (owner, 8 Dec 2026). Starting models: Groq `openai/gpt-oss-120b` (a sentence in about a second, 8 Dec 2026), Google `gemini-flash-lite-latest` (`gemini-flash-latest` was overloaded or too slow on the free plan, and the 2.5 models are closed to new accounts), both on their free plans (no payment method, so nothing can be charged). Each business may make 100 language-model requests a day; each request and answer is capped in length, with a timeout. Every answer is validated against the catalog's JSON Schema whichever provider gave it.
- The same sentence may also say the channel or topic ("send a WhatsApp message … about an upcoming event"): the model may return `channel` and `topic`, used to suggest the How and the first draft (section 4.4).

### 2.2 The criteria catalog (the go-live list, owner 7 Dec 2026; more fields are added later as needed)

| Group | Criterion | Values |
|---|---|---|
| Profile | gender, age (range), birthday (today, this week, this month, in N days), language, customer since (before/after a date or N days), lifecycle stage, tags; a detail missing or recorded (date of birth, gender, email, phone, postal address; owner, 8 Dec 2026) | from the customer record |
| Location | city, region / state / province, postcode (or prefix), country | from the customer's address |
| Visits | last visit (more/less than N days ago, never), number of visits in a period, first visit (N days ago), a service or category booked, staff member seen, upcoming appointment (yes/no) | appointments |
| Purchases | total spent (in a period), bought a product, service, category, gift card; last purchase (N days ago) | orders |
| Memberships | has an active membership (any, a plan), membership ends or renews in N days, membership cancelled in a period; the card an active membership is paid with expires in N days or has expired (owner, 8 Dec 2026; `pay_payment_methods.exp_month` and `exp_year`, valid to the end of the month, active cards only) | memberships |
| Packages | has a package (any, a package), sessions left (=, ≤ N), package expires in N days | packages |
| Events | registered for an event or category, attended, on a waiting list | events |
| Location of service | visited a location of the business | appointments |

"Western New York" style places: the model may return a list of regions or postcodes for a named area; the preview shows the list it chose so the owner can correct it. Only customers with an address can match a location criterion.

The catalog is `packages/shared/src/campaigns/criteria.ts` (each criterion's fields and their types: a choice, choices, a number of days, an amount in cents, the business's own things by id, texts, languages) with `validateCriteria`, used by the screen, the server and, from part 4b, the language model's answer. The data each criterion reads (confirmed 8 Dec 2026):

- Visits: `apt_bookings`, a visit being `completed` or `checked_in`; a service booked counts any booking not cancelled or a no-show; an upcoming appointment is `pending` or `confirmed` in the future. "Last visit more than N days ago" needs at least one visit (never-visited customers are "Never visited").
- Purchases: `fin_orders` that are `completed`, `partially_refunded` or `refunded`, the amount spent being the total less refunds (items and tips), in cents; a purchase of an item counts only while not fully refunded.
- Memberships: `mbr_enrollments` (`active`, `paused`, `cancelled`), its end or renewal being `current_period_end`. Packages: `pkg_purchases` that are `active` and not expired, sessions left being the session items less their redemptions. Events: `evt_registrations` (registered, attended: checked in or confirmed and over) and `evt_waitlist`.
- Gender is free text in customer records: the usual spellings (F, female, woman, mujer; M, male, man, hombre) count as women or men; any other value as "other".
- Birthdays and ages use the business's own day (its time zone).

### 2.3 The query builder

`campaign-audience.service.ts`; campaigns and their preview in `campaigns.service.ts`, under `/api/v1/campaigns` (with `/audience/options` for the business's own names and `/audience/customers` to add someone by hand).

- One SQL fragment per criterion, parameterised (no text from the model is put into SQL), combined with AND (OR within one criterion's values).
- The stored query (`audience_query`) holds the SQL condition and its parameters (the business first, then its time zone); it is built when the campaign is saved, and the preview builds it from what is on screen, saved or not.
- The preview gives the customers matched, those who would receive it by channel, and those left out with the reason: not agreed on that channel, no email or phone for it, an address marked undeliverable, no postal address (post), removed by hand. Post has no separate agreement: a postal address is needed.
- Guardrails always added: `c.business_id = $business`, `c.status = 'active'`, and reachability and consent for the channel each customer would receive (section 5.1) through the existing contactability rules, with `purpose = 'marketing'`.
- Consent is checked again for each customer at the moment their message is sent (requirement 7.1).

## 3. When: fixed and recurring runs

- **Fixed**: `send_at` (business time zone) or now. One run.
- **Recurring**: `starts_at`, `every_value` + `every_unit` (`minutes`, `hours`, `days`, `weeks`, `months`), optional `ends_at`. `next_run_at` is worked out after each run (months: the same day and time each month).
- **Resend**: `resend_to_previous` (boolean, recurring only). When false, the list leaves out anyone who has a delivery from this campaign that was sent.
- **Pause / resume**: paused campaigns are skipped by the job; resuming sets the next run from now.
- **Switching** fixed ↔ recurring: allowed while not completed; runs and deliveries already made are kept.
- **Marketing switched off** for the business (Phase 51 gap 20; requirement 7.4): its recurring campaigns are paused automatically (`paused_reason = 'module_off'`) and a fixed campaign due while it is off is held, not sent. When Marketing is switched back on they stay paused or held, shown as "Paused when Marketing was switched off", until the owner resumes, reschedules or sends each one, so nothing goes out unexpectedly. The `campaign_runs` job checks the module before each run as well.
- **Built (8 Dec 2026)**, `campaign-schedule.service.ts` and `campaign-runs.service.ts` (migrations 221 and 222):
  - Starting needs the Who saved and a template with a version, in the business's main language, for each channel the campaign uses; until then Schedule and Start say what is missing (owner, 8 Dec 2026).
  - Each customer gets the version in their language, or in the business's main language when there is none in theirs; agreement and address are checked again for each customer as their message is sent.
  - The audience's placeholders take what the criteria name when they name one, else the soonest to end or the next coming; for packages, the one with the fewest sessions left (owner, 8 Dec 2026).
  - Pace: at most 100 emails a minute per business, the rest the next minute (owner, 8 Dec 2026); a minute's sending stops after 40 seconds and goes on the next minute.
  - Until part 7 only email is sent: customers whose channel is SMS, WhatsApp or post are recorded as not sent (`skipped`, `channel_not_connected`), and the campaign page warns (owner, 8 Dec 2026).
  - Pausing stops a run under way; resuming carries on. `paused_reason` says why: `owner`, `module_off` or `sending_off`.
  - Recurring campaigns run at most every 15 minutes (owner, 8 Dec 2026, replacing the earlier "no minimum"): choosing minutes sets 15, and less is refused (also by a database check, migration 223).
  - A send that reaches nobody is not recorded as a run; the campaign keeps `last_checked_at` and the page says "Last checked …: nobody new to send to" (migration 223 removed the empty runs already recorded). A fixed campaign with nobody to send to is completed.
  - **Completed is not closed** (owner, 8 Dec 2026: "one time doesn't truly mean one time"): a completed campaign can still be changed, given a new date and time (a fixed one is then sent again to everyone it reaches, those who received it before included) or a new schedule (a recurring one past its end), and run now. Only an archived campaign is locked until restored.
  - **Run now** (owner, 8 Dec 2026), the same for both kinds: a run at once, outside the schedule, which stays as it was; the first deliveries within the pace are sent straight away. Not while the campaign is paused or archived, a run of it is under way, or Campaigns or campaign sending is off.
  - The page shows the 5 latest sends; **View all sends** opens them 20 a page. Matched: who the run reached (agreed and reachable, less those who already received it when it does not send again); Sent: accepted by the email server; Failed: refused (bounced) or an error; Not sent: deliberately not sent (channel not connected, agreement or address gone by then, no version); Waiting: prepared, not yet sent (the pace, or paused).
- **Settings > Processes > Campaigns** (owner, 8 Dec 2026): the old per-business Campaigns process (`campaign_dispatch`, a placeholder that sent nothing) and its time-of-day schedule are removed; each campaign sends at its own time. In its place a **Send campaigns** switch (`campaigns.sending`, on by default) for campaign sending in general: off, nothing is sent; recurring campaigns skip their runs and go on from their next time when it is back on; a fixed campaign that comes due is held (`sending_off`) until the owner resumes or reschedules it.
- **The job** `campaign_runs` (platform job, every minute: a new `every_minute` frequency for the scheduler, owner 7 Dec 2026, so any "every N minutes" is kept): it starts each campaign whose `next_run_at` has come: it runs the stored query (section 2), makes the deliveries, and sends them within each provider's limits. A run that starts late (the server was down) runs once, not once per missed time; a run still sending when the next is due delays the next.

## 4. What: campaign templates

### 4.1 Templates and versions

```
Campaign template (business)
└── Channel version: email | sms | whatsapp | post
    └── Language version: en | es | …   subject (email), body, attachments
```

- Kept apart from document templates (requirement 3.1), in their own tables and screen, but built from the same parts: the rich text editor (`RichTextEditor`), placeholders, link handling and the business's branding (logo, colours) for email and post.
- A campaign chooses a template; it uses the channel versions it needs. A template may be shared by several campaigns.
- **Branding on the template** (owner, 7 and 8 Dec 2026), as on document templates: a logo and a primary and secondary colour, set on the template only (`cmp_templates.logo_url`, `color_primary`, `color_secondary`), shared by its email and post versions; there is no option to follow the business's own logo or colours. The logo is optional (an image link, https, or an upload); without one the header shows the business's name. The colours start as the document-template defaults (#1A1A1A and #C9A96E). A logo is a link, so templates that link to the same image address all change when that image is replaced.
- Templates are listed on Campaigns > Templates (new, copy, archive, restore) and opened on their own page, `/campaigns/templates/:id`: the name, description and branding, then a tab per channel and, inside it, the business's languages (`sys_businesses.languages`).

### 4.1a The editor, images and links

- Email and post bodies use `RichTextEditor` with media switched on (`allowMedia`); document templates keep it switched off and are unchanged.
- **Images are containers** (owner, 7 Dec 2026): inserted from an upload or a link (https), shown as a block the business selects to resize (width as a share of the message, 10 to 100%) and align (left, centre, right), replace or remove. Stored as `<img src width style>` (the width also as pixels of the 600-pixel message, for email programs that ignore percentages), with alternative text.
- **Links**: text can be made a link (https, http, mailto, tel).
- Uploaded body images are public (email programs fetch them): `businesses/{b}/public/campaigns/{templateId}/{uuid}.{ext}` (PNG, JPEG, GIF, WebP, up to 5 MB each). Attachments are private: `businesses/{b}/private/campaigns/{templateId}/{uuid}.{ext}` (PDF, PNG, JPEG; 5 MB in total per version), read by the server when sending.
- The server cleans every body before saving (an allow-list: the editor's formatting tags, `a` with a safe `href`, `img` with `src`, `alt`, `width` and a width and alignment style; nothing else), whatever the client sends.

### 4.1b Preview and test send

- The preview is made by the server with the renderer used for sending (`campaign-render.service.ts`), from what is on screen, saved or not, so it shows exactly what will arrive: the branded email (logo or name header, the colours, the body, the unsubscribe footer); an SMS with its STOP line, characters and parts; a WhatsApp bubble with its image or document; the post page on an A4 sheet.
- The email version's test send uses the same render with the sample values and goes through the business's email connection, marked as a test. SMS and WhatsApp test sends, WhatsApp approval (versions show "Not submitted" until then) and the post PDF come with Twilio and post (section 11, part 7).

### 4.2 Placeholders

The document-template placeholder machinery, with a campaign catalog: customer (`customer_first_name`, `customer_name`, …), business (`business_name`, address, phone, email), and the campaign's criteria context (`sessions_left`, `package_name`, `membership_name`, `membership_ends`, `last_visit_date`, `next_appointment`, `event_name` …), filled from the row that matched. A placeholder that is empty for a customer disappears with its line, as the check-in link does in event emails.

The catalog is in `packages/shared/src/campaigns/catalog.ts` (token and group). The business placeholders are its name, address, phone and email; DayStream holds no business website address, and a booking link waits for book-and-pay links (Phase 51 gap 5). The customer's address is a placeholder for the post address block. Only context placeholders take their line when empty; an empty name or other detail is left blank. The catalog's each placeholder's label, description and sample value are in the campaigns translations, so the preview's sample data is in the language shown. Placeholders are inserted with chips, as on document templates. The criteria-context placeholders show their samples in the preview from part 3 and are filled for real once the audience is built (part 4).

### 4.3 Channel rules

| Channel | Content | Rules shown in the editor |
|---|---|---|
| Email | subject, rich body, images in the body, attachments (PDF, images; a few MB in total) | size; the unsubscribe footer is added automatically |
| SMS | plain text only | characters and parts counter; "Reply STOP to stop" added automatically |
| WhatsApp | text, optionally one image or document | must be a template approved by Meta (through the business's Twilio account); only placeholders vary; approval status shown (pending, approved, rejected) |
| Post | letter or card layout, images | A4 / Letter; the customer's address block in place for window envelopes |

### 4.3a Preview with sample data

As on Business Setup > Templates: each channel and language version has a Preview, filled with each placeholder's sample value (from the campaign placeholder catalog, like the document catalog's `sample`). Email shows the rendered message with branding and the unsubscribe footer; SMS shows the text with its character count and parts and the STOP line; WhatsApp shows the message bubble with its image or document; post shows the printed page (the PDF). A test send (section 8) sends the same preview to the business's own address or number.

### 4.4 The first draft

**Draft it for me** is optional; a business that writes its own message is never asked for anything more (owner, 7 Dec 2026).

- To use it, the business fills in **"What is this campaign about?"** (required only for a draft), for example "20% off any massage until Friday" or "invite them to our open day on 14 March". When the Who sentence already says the purpose ("… about an upcoming event"), the box starts with it for the business to complete.
- The model receives that line, the audience in words (the pills, never customer data), the channel and language, the business's name and type, and the placeholders it may use; it returns a subject and body for each channel and language the campaign needs, keeping each channel's rules (section 4.3).
- The business can ask for changes in its own words ("make it shorter", "friendlier", "mention free parking"), and gets a new draft each time, as with the audience exchange (section 2.1b).
- The draft is a starting point: the business edits it, and it is used only once saved as the template's version.
- Built (8 Dec 2026): the campaign page's **What** section chooses the template, shows which channel and language versions are written or missing, and holds the "about" line (saved with the campaign as `about`; a topic from the Who sentence fills it when empty). `campaign-draft.service.ts`, `POST /api/v1/campaigns/:id/draft` and `/draft/save`.
- One language at a time (owner, 8 Dec 2026: a business may offer 10, 20 or more): What has a Language list (each option saying whether its versions are written, drafted or missing); the version badges, Draft it for me, changes and saving apply to the language chosen, one request each; drafts are kept per language while the business flips between them. Besides the line and the audience (criteria as data), the model gets the business's name and up to 15 of its active services (DayStream holds no business type). It must not invent prices, dates or facts beyond the brief, and may use only catalog placeholders (others are removed).
- For email and post the model writes plain paragraphs (lines starting with "- " become a list) and DayStream builds the HTML: asking for HTML inside JSON made the model's answer fail. SMS and WhatsApp are plain text within their limits.
- Each draft can be edited in place before it is saved (owner, 8 Dec 2026: often quicker than asking for a change): email a subject and the message editor, post the message editor, SMS and WhatsApp a text box with their counts. A change request starts from the edited text; images and attachments are added in the template.
- The draft is for the channels and the type on screen, saved or not (owner, 10 Dec 2026: How had only Post while the saved campaign still had Email, and the draft came out for Email).
- Saving puts the drafts into the campaign's template, a new one named after the campaign when it has none; a version already written is replaced only when the business confirms, keeping its attachments.

## 5. How: channels and providers

### 5.1 The channel each customer gets

`preferred_channel` on the customer (new; email, sms, whatsapp, post; empty = none). Each customer gets the campaign on their preferred channel when the campaign has a version for it, else on the campaign's default channel; one channel per customer. Reachability and consent are for that channel, at list time and at send time.

### 5.1a Marketing and Non-marketing campaigns (owner, 10 Dec 2026)

Closes the open question of 8 Dec 2026 (consent by type). Requirement 4.5 to 4.8 and 7.1.

| | Marketing (default) | Non-marketing |
|---|---|---|
| What for | promotions, offers, events | service messages: a card about to expire, changed opening hours, a class cancelled |
| Channels | email and post only | email, SMS, WhatsApp, post |
| Who receives it | customers who agreed to marketing on the channel (`category = 'marketing'`) | everyone reachable on the channel who has not stopped service messages there (`category = 'service'`, given unless switched off; no prior agreement needed) |
| The way to stop | preference link and one-click header (email), STOP (SMS), STOP (WhatsApp) | the same; a stop from a Non-marketing message switches off `service` on that channel |
| WhatsApp template category | not used | UTILITY (Meta reclassifies a promotional one) |
| Draft it for me | as today | told it is a service message: no offers, prices or promotional wording |

- `cmp_campaigns.purpose` (`marketing` / `service`, default `marketing`), set on the campaign page beside its name with a short explanation: "You are responsible for labelling a campaign honestly: a Non-marketing campaign must not promote." It can be changed until the campaign is first sent (then locked).
- Channels: a Marketing campaign's channel list and default offer only email and post; changing the type to Marketing removes SMS and WhatsApp (with a confirm). Each customer gets their preferred channel when the campaign has it, else the default (section 5.1, unchanged).
- Consent: `service` is a new consent category, given by default (as `reminders`): `contactability.service.ts` refuses with `service_off` when it is switched off. Campaign runs check `marketing` for Marketing and `service` for Non-marketing, at list time and at send time.
- Stops: the preference page and one-click link carry the category (`?category=service`); a Non-marketing SMS or WhatsApp STOP switches off `service` on that channel, START gives it back; a Marketing email stop stays as today. The preference page shows both kinds per channel ("Offers and news", "Service messages").
- WhatsApp: versions are submitted as UTILITY. The block on US numbers (Meta's, on marketing templates) no longer applies, since WhatsApp is only used by Non-marketing campaigns.
- Existing campaigns become Marketing; the owner archives his test campaigns that use SMS or WhatsApp (owner, 10 Dec 2026).
- Migration 226: `purpose`, and nothing else (consent rows for `service` are created only when a customer switches it off).
- Built (10 Dec 2026): the type as a choice under the campaign's name, with its explanation and the honesty note, disabled once sent (`has_runs`); How offers only email and post for Marketing. A Marketing campaign saved with SMS or WhatsApp is refused; one left from before the types is not ready (`channel_not_allowed`). The audience and the runs check `marketing` or `service` consent; an SMS or WhatsApp STOP (and Twilio's 21610) switches off both kinds on that channel, START gives both back. A Non-marketing email's one-click header carries `category=service`. The preference page has "Offers and news" and "Service messages", each per channel; Stop all stops both.

### 5.2 Providers, connected by the business

`msg_provider_connections`, with encrypted secrets as for card processors (`utils/encryption`): one connection per business and channel (`business_id`, `channel`), with a provider, its settings and its secrets. For email the provider is `smtp` (the business's own account) or `daystream` (DayStream's email server, provided to the business by a system administrator only; the business can replace it with its own account but not change it). A tenant-level connection, for tenants sending to their businesses and providing a connection to them, is deferred to Phase 52, Requirement 6 (owner, 7 Dec 2026).

| Channel | First provider(s) | Notes |
|---|---|---|
| Email | plain SMTP only (owner, 7 Dec 2026): the business's own account (any provider that offers SMTP: Amazon SES, SendGrid, Mailgun, Microsoft 365, Google Workspace), or DayStream's server where DayStream provides it to the business | the business's own, or DayStream's provided to it by a system administrator; tenant level in Phase 52, Requirement 6 (owner, 7 Dec 2026) |
| SMS | Twilio (the business's account and number or messaging service) | more providers later behind the same adapter interface |
| WhatsApp | Twilio (the business's WhatsApp sender, approved templates) | the same Twilio account as SMS and as the Inbox (gap 4) |
| Post | none: DayStream produces the PDFs | |

The adapter interface (`send`, `status`, `inboundWebhook`) is one per channel; providers plug in behind it, as payment processors do. The connections are set on Settings > Integrations (section 8).

### 5.2a SMS through Twilio (part 7a; owner, 9 Dec 2026)

Gap 4 is no longer waiting for David: the owner builds it, and decisions are taken here. Part 7a sends campaign SMS and handles what comes back; replies reach the Inbox with gap 4 (section 6).

**Connection** (Settings > Integrations, SMS): provider `twilio`, the business's own account. `config_json` holds the Account SID and the sender: a phone number (E.164) or a Messaging Service SID (`MG…`). The Auth Token is the secret, encrypted as for email. Saving checks the SID and token with Twilio; **Send a test** texts a number the business enters. Twilio's official `twilio` npm package is used (it also checks webhook signatures).

**Sending** (`sms` in `campaign-send.service.ts`):
- To the customer's `phone_e164`; a phone that is not in E.164 is not sent (`no_contact_point`).
- The body is the SMS version rendered with the placeholders, plus the stop line in the customer's language ("Reply STOP to stop").
- Pace: 60 SMS a minute per business (one a second, a US long code's usual rate); Twilio queues beyond that.
- A status callback address is given when `API_PUBLIC_URL` is set (in development, a tunnel such as Cloudflare Tunnel or ngrok). Without it, deliveries stay `sent`.
- Twilio's answers at sending:
  - 21610 (the number replied STOP to this sender): the customer's SMS marketing consent is withdrawn (method `keyword_reply`) and the delivery fails with "Customer has opted out", so an opt-out is caught even without callbacks.
  - 21211, 21614 (not a valid or not a mobile number): `phone_deliverability = 'invalid'`, as bad email addresses are marked.
  - Others: the delivery fails with Twilio's message.

**Webhooks** (public, `/api/v1/public/twilio/:connectionId/status` and `/inbound`): each request's `X-Twilio-Signature` is checked against the connection's Auth Token and the exact address; anything else is refused (403).
- Status: `delivered` sets `delivered_at`; `undelivered` and `failed` fail the delivery with Twilio's error code (30005 and 30006, unknown or landline number, also mark the phone invalid).
- Inbound: the customer is found by `phone_e164` within the connection's business.
  - STOP, STOPALL, UNSUBSCRIBE, CANCEL, END, QUIT, REVOKE, OPTOUT: SMS marketing consent withdrawn (method `keyword_reply`), counted as an unsubscribe on the latest SMS sent to them in the last 60 days. Twilio itself sends the confirmation and blocks further texts.
  - START, UNSTOP: the customer has asked to receive texts again; SMS marketing consent is recorded again (method `keyword_reply`; owner, 9 Dec 2026). YES is not taken as agreement: it is a common answer to a campaign's question.
  - HELP: answered by Twilio; not recorded.
  - Any other text is a reply, kept in `cmp_replies` against the latest SMS delivery to that customer in the last 30 days (or with no delivery when none), and shown on the campaign's Results until gap 4 brings it into the Inbox.
  - The answer is an empty TwiML `<Response/>`, so DayStream never texts back.

**Results**: Delivered (SMS only) and Replies join the totals, each opening who (a reply shown with the customer).

**Built (9 Dec 2026)**: `twilio-gateway.ts` (the only code that calls Twilio), the SMS connection in `messaging-connections.service.ts` and `SmsConnectionSettings.tsx` (Settings > Integrations, below email, with the incoming-messages address to copy into the Twilio console), `sendCampaignSms` in `campaign-send.service.ts`, `twilio-webhooks.service.ts` and `/api/v1/public/twilio/:connectionId/status` and `/inbound`, migration 224 (`cmp_replies`). A number not in E.164 is not sent (`invalid_phone`). On a trial account the test uses Twilio's example text `sms_marketing_promotions` and campaign texts fail with `twilio_trial`; the account type is read when the connection is saved.

**Trial accounts** (Twilio, Dec 2026): a trial sends only Twilio's own example texts, only to up to 5 verified numbers in the sign-up country, for 30 days. The connection, its test, the callbacks and STOP can be checked on a trial; campaign texts need an upgraded account with its own number (in the US, a toll-free number with toll-free verification, or a local number with A2P 10DLC registration). Automated tests use a fake Twilio client, never the network.

### 5.2b WhatsApp through Twilio (part 7b; draft for the owner, 9 Dec 2026)

Twilio's WhatsApp Business Platform, on the same Twilio account as SMS. Checked against Twilio's documentation (Dec 2026): the Sandbox, the trial, and the Content API.

**WhatsApp's rules that shape the design**
- A message the business starts (a campaign) must use a template Meta has approved. Free-form text is allowed only within 24 hours of the customer's last message to the business, which a campaign cannot count on. So every campaign WhatsApp message is an approved template.
- Templates are created and submitted through Twilio's Content API: create the content (`POST /v1/Content`, returns an `HX…` id), submit it to WhatsApp with a name and category (`POST /v1/Content/{sid}/ApprovalRequests/WhatsApp`), read the outcome (`GET …/ApprovalRequests`). Submitted content cannot be edited; a change is new content and a new approval.
- Variables are numbered (`{{1}}`, `{{2}}`), not named.
- Each business needs its own WhatsApp sender: a number registered with WhatsApp through Twilio (WhatsApp Self Sign-up, with a Meta Business account). Meta's checks can take days.
- Meta charges per marketing message, on top of Twilio's fee; Meta also limits how many different customers a new sender may message a day, raised as it is used.

**What the Sandbox and the trial allow** (so what can be checked live now)
- The Sandbox: a shared Twilio number (+1 415 523 8886); only phones that sent its "join" code receive messages (for 3 days); one message every 3 seconds; only Twilio's three example templates for business-initiated messages; custom templates need a registered sender. Incoming messages and status callbacks work.
- A trial: only to verified numbers, and only Twilio's example templates (a `ContentSid` from the Try out WhatsApp page).
- So on the trial the connection, a test, incoming messages, STOP and replies can be checked (the last three with a public address); submitting templates and campaign messages need an upgraded account with a registered sender. Automated tests use the fake Twilio gateway.

**Connection** (Settings > Integrations, WhatsApp, below SMS): uses the SMS connection's Twilio account (one account per business, as the Inbox will, gap 4); only the WhatsApp sender (E.164) is entered. No SMS connection: "Connect SMS (the Twilio account) first". Send a test sends one of Twilio's example templates, whose `ContentSid` the business pastes from Twilio's Try out WhatsApp page (only needed on a trial or Sandbox); on an upgraded account it sends the business's own approved test template when it has one.

**Templates: approval** (Campaigns > Templates, the WhatsApp version):
- The version's text uses DayStream's named placeholders as on other channels. **Submit for approval** turns them into numbered variables in order of appearance (keeping the map, with each placeholder's sample value as Meta's example), creates the content in the version's language, and submits it in category MARKETING with a name from the template and language.
- The version shows its approval status: Not submitted, Pending, Approved, Rejected (with Meta's reason). Statuses are read again by the campaign runs job, at most every 15 minutes per pending version, and by a **Check now** button.
- Editing a submitted version makes it Not submitted again (owner, 10 Dec 2026).
- Readiness (section 3) counts a WhatsApp version only when Approved. A customer's language is used when its version is approved, else the main language's.
- Meta's rules shown in the editor and checked before submitting: at most 1,024 characters; not starting or ending with a placeholder; no two placeholders side by side.

**Sending**: to `whatsapp:+…` from `whatsapp:<sender>`, with the approved `ContentSid` and the customer's values for the numbered variables (`contentVariables`). E.164 required as for SMS. Pace 60 a minute per business (the Sandbox: one every 3 seconds). Twilio's errors at sending: the customer is not on WhatsApp or the number is wrong (marked as for SMS, codes confirmed when built); the customer has stopped marketing messages from the business (opt-out, as Twilio's 21610 for SMS); Meta's daily limit reached (failed, tried again with the next run).

**Webhooks**: the same signed status and inbound addresses as SMS, for the WhatsApp connection (the inbound address is set on the WhatsApp sender in Twilio). Status `delivered` and `read` set Delivered. Inbound: `From` is `whatsapp:+…`; STOP and START words change WhatsApp marketing consent (WhatsApp has no carrier keywords, so DayStream's own handling is the only one); other messages are replies, kept against the latest WhatsApp delivery as for SMS. DayStream does not answer.

**Data**: `cmp_template_versions` gains `provider_variables` (the numbered map) and `approval_checked_at`, `approval_reason`; `approval_status` gains `not_submitted`. Migration 225.

**Built (10 Dec 2026)**
- `twilio-gateway.ts` (`sendWhatsApp`, `submitWhatsAppTemplate`, `fetchWhatsAppApproval`), the WhatsApp connection in `messaging-connections.service.ts` and `WhatsAppConnectionSettings.tsx` (below SMS; sender, a template id for the test, the incoming-messages address), `campaign-whatsapp-templates.service.ts` (numbering, Meta's rules, submit, Check now, the job's check every 15 minutes), `sendCampaignWhatsApp`, and the WhatsApp channel on the same signed webhooks. Migration 225.
- The business's own details (name, address, phone, email) are written into the template when submitted; only the customer's and the audience's placeholders become numbered variables. A missing value is sent as a dash (a fixed template cannot drop the line, and WhatsApp refuses an empty variable).
- Meta blocks WhatsApp marketing templates to US (+1) numbers since 1 April 2025 (Twilio changelog): such customers are not sent ("whatsapp_us_blocked") rather than charged and failed. Superseded by section 5.1a: WhatsApp is used only by Non-marketing campaigns, submitted as UTILITY, to which the block does not apply.
- Twilio errors at sending: 63003 and 63024 (not an active WhatsApp user) fail as "not_on_whatsapp", leaving the phone marked as working for SMS; 63049 (Meta chose not to deliver a marketing message) as "meta_not_delivered".
- Text only: the editor no longer offers an image or document for WhatsApp.

**Decisions (owner, 10 Dec 2026)**
1. Text only in 7b; the one image or document of section 4.3 comes later (WhatsApp media must be at a public address Twilio can fetch).
2. Editing a submitted or approved version makes it Not submitted again; WhatsApp is not sent in that language until the new text is approved.
3. Read receipts count as Delivered; there is no Read total.

### 5.2c Replies into the Inbox (part 7d, with Phase 51 gap 4; owner, 10 Dec 2026)

Texts and WhatsApp messages become Inbox conversations with the customer (requirement 6.3; gap 4 requirement 4.1 and 4.2), on the business's Twilio connections (sections 5.2a and 5.2b).

**Incoming** (the signed inbound webhook):
- From a known customer (matched by `phone_e164` within the business): the message is added to their Inbox conversation (`receiveMessage`: reopened, unread, staff notified as for email). A reply to a campaign is also still counted in the campaign's Results (`cmp_replies`).
- STOP, START and HELP change consent as today and are not added to the Inbox.
- From an unknown number: a new lead is created with that number (People, stage Lead) and the message goes into the lead's conversation, flagged as a new lead (owner, 10 Dec 2026).
- Messages Twilio retries (the same `MessageSid`) are added once.

**Replying from the Inbox**:
- The reply box offers SMS and WhatsApp when the business has those connections and the customer has a phone number in E.164; the channel the customer last wrote on is chosen first.
- SMS: free text, sent through `sendSms`, with no STOP line (it is a conversation, not a campaign); delivery status from the same status webhook shows on the message (sent, delivered, failed).
- WhatsApp: free text only within 24 hours of the customer's last WhatsApp message (WhatsApp's customer service window). After that the WhatsApp option is closed with a note: "WhatsApp only allows a reply within 24 hours of the customer's last message".
- An SMS or WhatsApp reply goes to a customer who stopped messages on that channel only if they wrote first in the last 24 hours (they asked for an answer); otherwise the channel is closed with the reason.

**Campaign messages in the thread**: each campaign email, text and WhatsApp message sent to a customer is shown in their conversation, collapsed, as booking emails are (`recordAutomatic`), so staff see what a reply answers. Letters are not.

**Email replies to campaigns**: left for later (owner, 10 Dec 2026, as on 8 Dec 2026): reading the sending mailbox is not built; replies go to the reply-to address as now.

**Data**: `inbox_messages` gains `provider_message_id` (Twilio's id, for status updates and for adding a retried message once). Migration 228.

**Built (10 Dec 2026)**: `inbox.service.ts` (`connectedChannels`, `replyBlock`: not connected, no mobile, WhatsApp's window closed, stopped; SMS and WhatsApp in `sendMessage`; `receiveMessage` adds a message with Twilio's id once; `updateProviderStatus`), `sendWhatsAppText` for replies, the inbound webhook adding the message to the Inbox (a new lead through `findOrCreatePerson`, source "inbound message", lead source "Incoming SMS" or "WhatsApp"), the status webhook updating Inbox messages too, and campaign emails, texts and WhatsApp messages recorded in the thread (`recordAutomatic`). In the Inbox the reply box offers SMS and WhatsApp when connected, each closed with its reason when it cannot be used; a sent text shows "delivered"; the channel filter includes SMS and WhatsApp. "Stopped" means service messages switched off on that channel (a STOP switches off both kinds).

### 5.3 Post

A post run produces the list (CSV) and one PDF (pdfkit, as invoices and signed forms) with one personalised letter or card per customer, ready to print. The deliveries are marked "produced"; the business marks the run "posted" if it wants the date recorded.

**Part 7c (owner, 10 Dec 2026)**
- **Letters made at the run**: each post delivery is filled when the run reaches it (the customer's placeholders, the address block) and kept with the delivery (`letter_html`, `address`), so a later change to the customer does not change what was printed. The delivery is `produced`, counted as Sent in Results.
- **Downloads**, on each send in Results that has letters: **Download letters (PDF)**, one letter per customer, each starting on a new page, in the order of the list; **Download list (CSV)** (name, address lines, postal code, city, language); and **Mark as posted** (`cmp_runs.posted_at`, `posted_by`), shown as "Posted on …".
- **Paper and window** chosen from the business's time zone (`America/…` → US Letter, otherwise A4), changeable at download (`?size=a4|letter`). The PDF is drawn from the kept letters each time, so either size can be downloaded.
  - A4: the address block at 20 mm from the left and 50 mm from the top, 80 mm wide (a DL window envelope, DIN 5008).
  - US Letter: 0.875 in from the left and 2 in from the top, 4 in wide (a #10 window envelope, letter folded in three).
  - The message starts below the window area; the letterhead (logo or the business's name, and the template's line colour) above it.
- **Formatting**: DayStream draws the template's HTML with pdfkit itself (no headless browser): paragraphs, headings, bold, italic, underline, lists, line breaks and images (from DayStream's storage or an https link); anything else is kept as text.
- **Stopping letters**: post needs no prior agreement (as is usual for letters in the US and the EU), but customers can opt out. Every letter ends with a short line: "To stop letters from <business>, visit <preference link>". The preference page shows Post among the channels, for both offers and service messages; Marketing letters are not sent to a customer who switched off offers by post, Non-marketing letters to one who switched off service messages by post.
- **Migration 227**: `cmp_deliveries.letter_html`; `cmp_runs.posted_at`, `posted_by`; `post` allowed as a consent channel.
- **Built (10 Dec 2026)**: `campaign-letters.service.ts` (the HTML read with `htmlparser2` and drawn with pdfkit; `lettersPdf`, `lettersCsv`, `markPosted`), `GET /api/v1/campaigns/:id/runs/:runId/letters.pdf?size=` and `letters.csv`, `POST …/posted`. The kept address is the customer's address lines (street; postal code and city), so the CSV has Name, Address, Postal code and city, Language. On the preference page, Post is on until switched off (offers and service messages alike). Letters open in Results under the send ("Letters": the count, Download letters, A4, US Letter, Download list, Mark as posted / Posted on … Undo).
- **Staff see the choices (owner, 10 Dec 2026)**: the customer's Preferences tab has a grid, "Campaigns, channel by channel": email, SMS, WhatsApp and post, each with Offers and news and Service messages. It replaces the old Email and SMS Marketing switches (the same store); Push, Booking reminders and Transactional emails stay below it. Turning offers on by email, SMS or WhatsApp asks how the person agreed; offers by post and service messages do not. Every change goes into the consent history ("Recorded by staff"). `GET /api/v1/customers/:id/consent` gives `service` per channel and post's offers as on unless switched off; `PUT` accepts `post` and `service`.

## 6. Responses: opt-outs, replies, results

- **Unsubscribe**: every email has a footer link and a `List-Unsubscribe` header (one-click) with a signed, personal token; it opens a public preference page (no sign-in) where the customer stops this channel or all marketing. SMS "STOP" and WhatsApp opt-outs arrive through Twilio's inbound webhook. Each updates `mkt_communication_preferences` through `consent.service.ts` with its source.
- **Replies**: Twilio inbound messages and replies to campaign emails become Inbox conversations with the customer (Phase 47 / gap 4). Until gap 4 connects Twilio to the Inbox, replies are kept with the delivery and shown on the campaign's results.
- **Results**: per run and in total: matched, sent, delivered, failed, opened and clicked (email: DayStream's open pixel and link redirect), unsubscribed, bounced (email over plain SMTP: only what the SMTP server refuses at sending; bounce emails arriving later are not read, owner 7 Dec 2026; SMS and WhatsApp: Twilio's status callbacks). Each figure opens the list of customers.
- **Built (8 Dec 2026)**: a Results section on the campaign page, below How: the totals across all sends (matched, sent, failed, not sent, unsubscribed; tests not counted), each opening who is behind it, 20 a page, with the reason for those not sent or failed; the sends list (the 5 latest, View all sends) moved there from When. `GET /api/v1/campaigns/:id/results` and `/results/people?kind=`.
  - An unsubscribe from the preference link or the one-click header counts for the latest message sent to that customer on that channel in the last 60 days.
  - An address the email server says does not exist (550 to 553, 5.1.x, "user unknown") marks the customer's email as not working (`email_deliverability = 'invalid'`), so later campaigns leave it out ("Address marked as undeliverable").
  - Left for later (owner, 8 Dec 2026): open and click tracking (when added, for one-time promotions only, off by default); reading the sending mailbox for late bounces and replies; "Delivered" for email. Delivered comes for SMS and WhatsApp with part 7.

## 7. Data model

New tables, all with `tenant_id` and `business_id`, RLS by tenant (next free migration number):

| Table | Holds |
|---|---|
| `cmp_campaigns` | name, status, `audience_prompt`, `audience_exchange` JSONB (questions, choices, answers), `audience_criteria` JSONB, `audience_query` JSONB (SQL and parameters), `schedule_kind` (fixed / recurring), `send_at`, `starts_at`, `every_value`, `every_unit`, `ends_at`, `resend_to_previous`, `next_run_at`, `paused_reason`, `template_id`, `channels` (array), `default_channel`, `created_by`, timestamps |
| `cmp_templates` | name, status, description, `logo_url` (optional), `color_primary`, `color_secondary` (the template's own), timestamps |
| `cmp_template_versions` | `template_id`, `channel`, `language`, `subject`, `body`, `attachments` (files in storage), `provider_template_id` and `approval_status` (WhatsApp), timestamps |
| `cmp_runs` | `campaign_id`, `started_at`, `finished_at`, status, counts (matched, sent, delivered, failed, opened, clicked, unsubscribed, bounced) |
| `cmp_campaign_members` | `campaign_id`, `customer_id`, `kind` (`included` or `excluded`), `added_by`, timestamps |
| `cmp_deliveries` | `run_id`, `campaign_id`, `customer_id`, `channel`, `language`, `address`, status (pending, sent, delivered, failed, bounced, produced), `provider_message_id`, `sent_at`, `delivered_at`, `opened_at`, `clicked_at`, `unsubscribed_at`, `error` |
| `msg_provider_connections` | `business_id`, `channel` (one per business and channel), `provider` (`smtp`, `daystream`, `twilio`), settings, encrypted secrets, status, last test |
| `cmp_replies` (part 7a) | `delivery_id` and `campaign_id` (when matched), `customer_id` (when found), `channel`, `from_address`, `body`, `provider_message_id`, `received_at` |

`cus_customers` gains `preferred_channel`.

## 8. Screens and API

**One main page, Campaigns** (owner, 7 Dec 2026): everything of the campaign tool is under one menu item, so access is given with one permission. "Marketing" is renamed **Campaigns** everywhere (the menu, the module of Phase 51 gap 20, the permission), because the tool is about reaching customers, not only brand promotion.

- **Campaigns** (`/campaigns`, main menu), with tabs:
  - **Campaigns**: the list (name, Who in words, When, status, last and next run, results) and New campaign. A campaign's page has four sections, in the order Who, How, What, When (owner, 10 Dec 2026: the channels decide which versions What needs, and When checks that they are written), with its Results below them:
    1. **Who**: the sentence box, the exchange, the pills, the count and the preview (with adding and removing single customers).
    2. **When**: Fixed (date and time, or Send now) or Recurring (start, every [N] [unit], optional end, "send again to people who already received it").
    3. **What**: choose or create a template; the versions the campaign's channels need, with what is missing; Draft it for me; Preview; Send a test.
    4. **How**: the channels used and the default; how many customers will get each channel.
    - Actions: Save draft, Schedule / Start, Pause, Resume, Archive.
  - **Templates**: the campaign templates, each with its channel and language versions, the editor and the preview.
- **Settings > Integrations** (business): the email (SMTP), SMS and WhatsApp (Twilio) connections, each with a test, beside the Stripe connection (owner, 7 Dec 2026). The Inbox (Phase 51 gap 4) uses the same SMS and WhatsApp connections.
- **The public preference page** (from the unsubscribe link).
- **The customer's profile** (People): the preferred channel, with the communication preferences.
- **Leads**: the Leads tab of today's Marketing page moves to **People**, where leads and customers are already one list (owner, 7 Dec 2026); it follows the People permission, not Campaigns.
- **The module**: `module.marketing` of Phase 51 gap 20 becomes `module.campaigns` ("Campaigns"), switched on or off at every level like the others; the permission `marketing:*` becomes `campaigns:*`.
- API under `/api/v1/campaigns` (campaigns, `POST /audience/interpret`, `POST /audience/preview`, runs, results), `/api/v1/campaign-templates`, `/api/v1/messaging-providers`, and public `/api/v1/public/campaign-preferences/:token` and provider webhooks (Twilio status and inbound, email open and click).

## 9. What happens to Phase 16's campaigns

- Kept: consent and preferences, reachability (`contactability.service.ts`), the consent history.
- Not used: segments (People > Segments). Campaigns do not use saved segments; each list is curated from the campaign's sentence (owner, 7 Dec 2026).
- Replaced: `mkt_campaigns`, `mkt_campaign_recipients`, `mkt_message_templates`, the campaign pages, `marketing-campaigns.service.ts`, the mock adapters and the `campaign_dispatch` stub. Nothing was ever sent through them; their rows are left in place, no longer shown, and removed in a later clean-up.
- Retired with the campaigns: sequences (Phase 16's automations); recurring campaigns cover the welcome, birthday and follow-up cases, and anything of value is brought into the new workflow later (owner, 7 Dec 2026).

## 10. Decisions

Taken with the owner (7 Dec 2026):

1. **Language model**: switchable; GroqCloud first, Google AI Studio as the fallback (section 2.1a). Used only to turn the sentence into criteria (and to draft a message); the query built from the criteria is re-used for recurring runs.
2. **Email for a business**: the business enters its own connection, or a system administrator provides DayStream's server to it (section 5.2). Tenant-provided connections: Phase 52, Requirement 6.
3. **Single customers** can be added to and removed from the list (section 2.1).
4. **Shortest interval**: no 15-minute limit; the job runs every minute (section 3).
5. **Email over plain SMTP only**; bounces only as refused at sending (section 6).
7. **Phase 16 sequences**: retired (section 9).
6. **Saved segments**: not a criterion. Each campaign's list is curated from its own sentence, so a business does not build up many similar saved segments over time.
8. **The criteria catalog**: the table in section 2.2 is the go-live list; more customer and transaction fields are added later as needed.
9. **Who may use campaigns**: anyone with Marketing, for now; finer roles may come later.

Taken with the owner (9 Dec 2026):

10. **Gap 4**: no longer waiting for David; the owner builds it. Part 7 is split into 7a SMS, 7b WhatsApp and 7c post, each checked live.
11. **Twilio**: the official `twilio` npm package; webhooks with signature checks, a tunnel for live checks in development, and Twilio's opted-out error at sending treated as an opt-out (section 5.2a).

## 11. Build order

1. Data model, providers (email first: DayStream's server and SMTP), sending one delivery, unsubscribe and the preference page.
2. Templates: channel and language versions, the editor, placeholders, attachments; test send.
3. Who: the catalog, the query builder and the preview with pills; then the language model and the draft.
4. When: fixed and recurring runs, the job, pause and resume, resend rule.
5. Results: deliveries, open and click tracking, the results screen.
6. SMS and WhatsApp through Twilio (with gap 4), post PDFs.
7. Each part checked live with the owner before the next.
