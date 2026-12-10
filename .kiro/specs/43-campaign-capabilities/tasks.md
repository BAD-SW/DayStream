# Phase 43: Campaign Capabilities - Tasks

## Overview

Requirements and design first, with the owner; then the open decisions of design section 10; then the build in the order of design section 11, each part checked live with the owner before the next.

## Task Status Legend

- ✅ **Complete**: Task is finished and verified
- 🟡 **In Progress**: Task is currently being worked on
- 📋 **Planned**: Task is defined but not started
- ⏸️ **Blocked**: Task is waiting on dependencies
- ❌ **Cancelled**: Task is no longer needed

---

## 1. Requirements & Design

### 1.1 Discovery
- [x] ✅ Confirm current state (Phase 16: campaign pages, segments, consent and reachability built; nothing sent, mock adapters, scheduling stub, no unsubscribe, tracking or template editor; sequences without an engine)
- [x] ✅ The owner's model agreed (7 Dec 2026): Who, When, What, How, and Responses; what Phase 16 built is set aside
- [x] ✅ Requirements written (requirements.md)
- [x] ✅ Design written (design.md)
- [x] ✅ Owner reviewed the requirements and the design (7 Dec 2026)

### 1.2 Open decisions (design section 10)
- [x] ✅ The language model: switchable, GroqCloud first, Google AI Studio as the fallback; the query re-used for recurring runs
- [x] ✅ Email connections like card processors (the business's own, or provided by DayStream or the tenant)
- [x] ✅ Single customers can be added and removed
- [x] ✅ No shortest interval: the job runs every minute (changed 8 Dec 2026: recurring campaigns at most every 15 minutes)
- [x] ✅ Email over plain SMTP only
- [x] ✅ Saved segments are not a criterion (each list is curated from its sentence)
- [x] ✅ Phase 16 sequences retired
- [x] ✅ The criteria catalog: design 2.2 at go-live, more fields later
- [x] ✅ Anyone with Campaigns, for now (one main page, one permission)
- [x] ✅ Marketing renamed Campaigns, its own module at every level; connections on Settings > Integrations; Leads moved to People

## 2. Sending and providers
- [x] ✅ Marketing renamed Campaigns: the main menu item and page with tabs (Campaigns, Templates), the module (`module.campaigns`) and the permission (`campaigns:*`); Leads moved to People
- [x] ✅ Migration: campaigns, templates, versions, runs, deliveries, provider connections, the customer's preferred channel
- [x] ✅ Providers: email over SMTP (the business's own, or DayStream's provided by a system administrator); Settings > Integrations; the tenant level moved to Phase 52, Requirement 6 (owner, 7 Dec 2026)
- [x] ✅ Sending one delivery; unsubscribe link and header; the public preference page
- [x] ✅ Tests and live check with the owner (7 Dec 2026: email connection and test send checked; the preference page to be checked with the first real campaign)

## 3. Templates (What)
- [x] ✅ Campaign templates with channel and language versions, the editor, placeholders, attachments, channel rules, and a preview of each version with sample data
- [x] ✅ Branding on the template (its own logo, optional, and colours; no business option)
- [x] ✅ Images as resizable containers (upload or link) and links in the editor; the server cleans every body
- [x] ✅ Test send (email; SMS and WhatsApp with part 7)
- [x] ✅ Tests and live check with the owner (8 Dec 2026: a version on every channel, each previewed, and an email test sent)

## 4. Audience (Who)

### 4.1 Campaigns and their audience, without the language model (4a)
- [x] ✅ Campaigns tab: the list, New campaign, the campaign page with its name, Who and How, archive and restore
- [x] ✅ The criteria catalog, the query builder with its guardrails, the stored query, the preview with pills and counts by channel and reasons left out
- [x] ✅ Adding and removing single customers
- [x] ✅ How: the channels used and the default channel
- [x] ✅ Tests and live check with the owner (8 Dec 2026)

### 4.2 The language model (4b)
- [x] ✅ The language model (switchable: GroqCloud, then Google AI Studio; order and models in Configuration, keys in the environment; 100 requests a day per business): interpreting the sentence, checking its answer, the exchange with the business (questions with choices, answers, pills at each step) until the audience is clear; the stored query re-used for runs
- [x] ✅ Criteria added from the live check: a detail missing or recorded; the card on a membership expiring or expired; parts no criterion can express shown once, not asked about
- [x] ✅ Tests and live check with the owner (8 Dec 2026)

### 4.3 Draft it for me (4c)
- [x] ✅ What on the campaign page: the template chosen, the versions written or missing, the "about" line
- [x] ✅ Draft it for me: the "What is this campaign about?" line (required only for a draft), a subject and body per channel and language, changes asked in the business's own words
- [x] ✅ One language at a time (a Language list) and drafts editable in place before saving
- [x] ✅ Tests and live check with the owner (8 Dec 2026)

## 5. Schedules (When)
- [x] ✅ Fixed and recurring runs, the campaign runs job (every minute), pause, resume, switching, the resend rule
- [x] ✅ Campaigns switched off for a business: recurring campaigns paused and fixed ones held, staying so until the owner resumes, reschedules or sends each one
- [x] ✅ Sending: readiness, each customer's language, agreement checked again, the audience's placeholders, 100 a minute per business, channels not connected recorded as not sent
- [x] ✅ Settings > Processes: the old Campaigns process removed; a Send campaigns switch in its place
- [x] ✅ From the live check: Run now for both kinds; at most every 15 minutes; the 5 latest sends with View all sends; empty sends not recorded (last checked instead); a completed campaign can be sent again; date and time as separate fields
- [x] ✅ Tests and live check with the owner (8 Dec 2026; the stop date of a recurring campaign still to be tried by hand)

## 6. Results (Responses)
- [x] ✅ Results on the campaign page: totals across all sends (matched, sent, failed, not sent, unsubscribed), each opening who is behind it, a page at a time
- [x] ✅ The sends list moved from When into Results (the 5 latest, View all sends)
- [x] ✅ Unsubscribes counted for the campaign they came from; an address the email server says does not exist marked as not working
- [x] ❌ Email open and click tracking - left for later (owner, 8 Dec 2026): one-time promotions only, off by default
- [x] ❌ Reading the sending mailbox for late bounces and replies, and "Delivered" for email - left for later (owner, 8 Dec 2026)
- [x] ✅ Tests and live check with the owner (8 Dec 2026; the owner is still testing, accepted as complete)

## 7. SMS, WhatsApp and post
- [x] ✅ Decisions (owner, 9 Dec 2026): gap 4 built by the owner, not waiting for David; split into 7a, 7b and 7c; the official `twilio` package; webhooks with signature checks and a tunnel for live checks (design 5.2a)

### 7a. SMS through Twilio
- [x] ✅ The SMS connection on Settings > Integrations: Account SID, Auth Token, sender; checked on save; Send a test
- [x] ✅ Sending campaign SMS: E.164 numbers, the stop line, 60 a minute, opted-out and invalid numbers marked
- [x] ✅ Status and inbound webhooks with signature checks: delivered and failed, STOP and START, replies kept with the delivery
- [x] ✅ Results: Delivered and Replies
- [x] ✅ Tests and live check with the owner (9 Dec 2026, Twilio trial: the connection saved and a test text received; campaign texts wait for an upgraded account, and status, STOP and replies for a public address; covered by tests)

### 7b. WhatsApp through Twilio
- [x] ✅ Design drafted (design 5.2b): the sender on the SMS connection's Twilio account, templates approved through Twilio's Content API, the Sandbox and trial limits
- [x] ✅ Owner's answers (10 Dec 2026): text only for now; an edited version goes back to Not submitted; read receipts count as Delivered
- [x] ✅ The WhatsApp connection on Settings > Integrations and its test
- [x] ✅ Submitting WhatsApp versions for approval, the status in the template editor, Check now and the job
- [x] ✅ Sending campaign WhatsApp messages with approved templates; webhooks for WhatsApp (delivered, STOP and START, replies)
- [x] ✅ Tests and live check with the owner (10 Dec 2026, Twilio trial: a WhatsApp version created and saved; submitting for approval and sending wait for an upgraded account with a registered sender; covered by tests)

### 7b-2. Marketing and Non-marketing campaigns (owner, 10 Dec 2026; design 5.1a)
- [x] ✅ Decisions: Marketing by email or post with marketing consent; Non-marketing on every channel, no prior agreement, a way to stop kept; honesty note and service-only drafts; WhatsApp as UTILITY; existing campaigns archived by the owner
- [x] ✅ The type on the campaign (migration 226), locked once sent; channels limited for Marketing
- [x] ✅ The `service` consent category: checked for Non-marketing, switched off by its stops, shown on the preference page
- [x] ✅ Draft it for me for Non-marketing; WhatsApp versions submitted as UTILITY, the US block removed
- [x] ✅ Tests and live check with the owner (10 Dec 2026)

### 7c. Post
- [x] ✅ Decisions (owner, 10 Dec 2026; design 5.3): letters made at the run and kept; A4 or US Letter from the time zone, window positions for DL and #10 envelopes; no prior agreement, a stop line on every letter and Post on the preference page
- [x] ✅ Letters made at the run (migration 227), counted as Sent
- [x] ✅ The PDF (letterhead, address in the window, the message's formatting and images, the stop line) and the CSV list
- [x] ✅ Results: Download letters, Download list, Mark as posted
- [x] ✅ Post on the preference page; the opt-out checked for letters
- [x] ✅ From the live check (owner, 10 Dec 2026): the customer's Preferences tab shows offers and service messages for email, SMS, WhatsApp and post, for staff to see and change
- [x] ✅ From the live check (owner, 10 Dec 2026): Draft it for me writes for the channels and type on screen; the campaign page in the order Who, How, What, When, Results; the Who list in a scrolling box; "not connected" shown only for channels really without a connection
- [x] ✅ Tests and live check with the owner (10 Dec 2026: letters on A4 and US Letter, the list, Mark as posted, the stop line and the Consent tab)

### 7d. Replies into the Inbox (Phase 51 gap 4; design 5.2c)
- [x] ✅ Design drafted (design 5.2c)
- [x] ✅ Owner's answers (10 Dec 2026): a new lead for an unknown number; email replies left for later
- [x] ✅ Incoming texts and WhatsApp messages into the customer's conversation (migration 228); STOP, START and HELP kept out
- [x] ✅ Replying by SMS and WhatsApp from the Inbox (WhatsApp's 24-hour window; delivery status on the message)
- [x] ✅ Campaign messages shown in the customer's thread
- [x] ✅ Tests and live check with the owner, and close the phase (10 Dec 2026, Twilio trial: campaign messages in the thread and the reply options checked on screen; incoming messages and replies by SMS and WhatsApp covered by tests until there is a public address and an upgraded account)

---

**Status**: ✅ Complete
**Last Updated**: December 10, 2026
