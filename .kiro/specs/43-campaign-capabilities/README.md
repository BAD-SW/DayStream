# Phase 43: Campaign Capabilities

**Status**: ✅ Complete (10 Dec 2026). Left for later: email open and click tracking, reading the sending mailbox (late bounces, email replies), WhatsApp images and documents; SMS and WhatsApp live sending waits for an upgraded Twilio account
**Dependencies**: Phase 16 (Marketing Automation), Phase 41 (Email Server), Phase 44 (Language Support), Phase 46 (People Foundation), Phase 47 (Inbox), Phase 51 gap 20 (modules per business)

---

## Documents

- **[requirements.md](./requirements.md)** - Campaigns as Who, When, What, How and Responses, agreed with the owner (7 Dec 2026)
- **[design.md](./design.md)** - Audience from a plain-English sentence, schedules, campaign templates, channels and providers, responses
- **[tasks.md](./tasks.md)** - Open decisions, then the build in stages

---

## Overview

A campaign automates a business's outreach to its customers by email, SMS, WhatsApp or post. It is deliberately simple: business owners are not marketing experts, so they describe who they want to reach in a sentence, choose when, write (or have drafted) the message, and DayStream sends it on each customer's channel.

The owner set aside what Phase 16 built for campaigns (7 Dec 2026): this phase is designed from the owner's own model. Phase 16's consent and reachability rules are kept; its campaign pages and sending (which never sent anything) are replaced.

**Core Features**:
- Who: a plain-English sentence turned into known criteria, shown as editable pills with a count and a preview
- When: fixed (a date and time, or now) or recurring (every N minutes, hours, days, weeks or months), paused and resumed
- What: campaign templates per channel and language, with placeholders, attachments and a drafted first version
- How: the customer's preferred channel when the campaign has it, else the campaign's default; the business's own provider accounts
- Responses: opt-outs, replies into the Inbox, and results

---

**Last Updated**: December 10, 2026
