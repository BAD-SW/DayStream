# Phase 43: Campaign Capabilities - Requirements

## Overview

A campaign is a way for a business to automate its outreach to customers through email, SMS, WhatsApp or post. It is not meant to compete with full marketing platforms: the people using it are business owners, not data scientists or marketing automation experts, so every part is kept simple. A campaign is set up in four parts (owner, 7 Dec 2026):

- **Who** is the business reaching out to
- **When** is it reaching out
- **What** is it reaching out about (the message)
- **How** is it reaching out (the channel)

and a fifth, **Responses**: what happens after sending (opt-outs, replies, results).

**Current state** (confirmed in the code, 7 Dec 2026): Phase 16 built campaign pages (create a campaign for a segment, preview its audience, test-send, schedule, send), consent and reachability rules, segments, templates and sequences in the database. Nothing is actually sent: the email and SMS adapters only write to the server log, and the job meant to send scheduled campaigns does nothing. Sent messages carry no unsubscribe link, nothing is tracked, there is no template editor, and sequences have no engine. The owner set this aside (7 Dec 2026) because it does not match the model below; what is reused is decided in the design.

## Goals

- Let a business owner reach the right customers by describing them in plain English
- Send once or on a schedule, without the owner learning a marketing tool
- Send each customer the message in their channel and language, personalised
- Respect consent and each channel's rules, and show what came of each campaign

## Requirements

### Who

#### Requirement 1: The Audience from a Sentence

**User Story**: As a business owner, I want to type who I want to reach in my own words, so that I do not have to build filters.

##### Acceptance Criteria

1. THE system SHALL let the business describe the audience in a sentence (for example "all customers who haven't visited us in the last 60 days and live in Western New York", or "women who bought a 5-pack and have 1 session left").
2. THE system SHALL turn the sentence into criteria from a fixed list DayStream knows (profile, communication preferences, visits, purchases, memberships, packages, events, location, birthday and the like), using a language model that returns only those criteria; THE system SHALL NOT let the model write a database query.
3. WHEN the sentence asks for something DayStream cannot match, THE system SHALL say so and ask what was meant, and SHALL NOT guess. THE system SHALL let this be an exchange between the business and the language model, about the audience only: each question offering choices where it can, the business answering by choosing or typing, the criteria understood so far shown as pills at each step, and the exchange going on until every part of the sentence is matched (owner, 7 Dec 2026: an important part of the product). THE system SHALL keep the exchange with the campaign, so that a later change starts from what was agreed, and SHALL build the query only once the business confirms the pills and the count.
4. THE system SHALL build the query from the criteria itself, and SHALL always limit it to the business and to customers who can be reached on, and have agreed to, the channel they would receive the campaign on (Requirement 7); archived, merged and anonymised people SHALL never be included.
5. THE system SHALL show the criteria as plain-language pills the business can change or remove, with the number of customers matched and a preview of them, updated as the pills change, before anything is sent.
6. THE system SHALL use the language model only to turn the sentence into criteria, when the sentence is entered or changed; THE system SHALL keep the criteria and the query built from them with the campaign, and SHALL re-use that query at each run of a recurring campaign, without the model, so that each run reaches whoever matches at that moment.
8. THE system SHALL let the business add single customers to the list and remove single customers from it, kept with the campaign for its later runs; a customer added by hand SHALL still need to be reachable on, and have agreed to, their channel.
9. THE system SHALL let the language model provider be changed without changing the campaigns, and SHALL use a second provider when the first does not answer (GroqCloud first, Google AI Studio as the fallback, owner 7 Dec 2026).
7. THE system SHALL NOT send any customer's personal data to the language model: only the sentence and the list of criteria.

### When

#### Requirement 2: Fixed and Recurring Campaigns

**User Story**: As a business owner, I want to send a campaign once on a date, or again and again on a schedule, so that a Christmas card goes out on its day and a welcome or a weekly promotion keeps going by itself.

##### Acceptance Criteria

1. THE system SHALL let a campaign be fixed: sent at a date and time in the business's time zone, or now.
2. THE system SHALL let a campaign be recurring: a start date and time, then every N units, the unit chosen from Minutes, Hours, Days, Weeks and Months, with an optional end date.
3. THE system SHALL let the business pause and resume a recurring campaign, and switch a campaign between fixed and recurring, keeping what it has already sent.
4. THE system SHALL let a recurring campaign say whether people who already received it are sent it again (a weekly promotion) or not (a welcome).
5. THE system SHALL let campaigns that follow an event in a person's life (a birthday, a time since their first visit) be recurring campaigns whose criteria name that event (for example a daily campaign for "birthday is today").
6. THE system SHALL send when the business set the campaign to send, without quiet hours of its own.

### What

#### Requirement 3: Campaign Templates

**User Story**: As a business owner, I want to write a message once, personalise it and reuse it, so that each campaign is quick to set up and every customer gets a message with their own details.

##### Acceptance Criteria

1. THE system SHALL keep campaign templates apart from the document templates of Business Setup > Templates, and SHALL let the business create, change, copy and archive them.
2. THE system SHALL let a campaign template have a version for each channel (email, SMS, WhatsApp, post), so that, for example, a birthday message has four versions.
3. THE system SHALL let each channel version have a version per language, as document templates do, and SHALL send a customer their language, or the business's language when there is none.
4. THE system SHALL personalise each message with placeholders: the customer's details, the business's, and the details the campaign's criteria relate to (for example sessions left, membership name, last visit date).
5. THE system SHALL let an email version include images in the message and attachments (for example a birthday card), a WhatsApp version an image or a document, a post version images; an SMS version SHALL be text only.
6. THE system SHALL keep each channel's rules (for example an SMS's length, and WhatsApp's requirement that a business-initiated message uses a template approved by Meta beforehand), and SHALL show the business where a version does not meet them.
7. THE system SHALL offer a first draft of a message from the campaign's description, for each channel and language, for the business to change before use (through the same language model provider as Requirement 1).
8. THE system SHALL let the business preview each channel and language version filled with sample data, as document templates are previewed: an email as it would arrive (with the business's branding and the unsubscribe footer), an SMS with its length and parts, a WhatsApp message with its image or document, and a post version as its printed page (owner, 7 Dec 2026).

### How

#### Requirement 4: The Channel for Each Customer

**User Story**: As a business owner, I want each customer to receive the campaign the way they prefer, so that it reaches them.

##### Acceptance Criteria

1. THE system SHALL let a campaign have one or more channels and a default channel.
2. THE system SHALL let each customer have a preferred channel in their profile.
3. THE system SHALL send each customer the campaign on their preferred channel when the campaign has it, else on the campaign's default channel, on one channel only.
4. THE system SHALL leave out of the list, when it is put together, a customer who cannot be reached on that channel or has not agreed to it (Requirement 1).
5. THE system SHALL let each campaign be Marketing (promotions, offers, events) or Non-marketing (service messages such as a card about to expire or a change of opening hours), chosen by the business, Marketing by default, and changeable only until the campaign is first sent (owner, 10 Dec 2026).
6. THE system SHALL send Marketing campaigns by email or post only: each customer on their preferred channel when it is email or post, else on the campaign's default channel, which is email or post.
7. THE system SHALL let Non-marketing campaigns use every channel (email, SMS, WhatsApp, post).
8. THE system SHALL show, beside the type, that the business is responsible for labelling a campaign honestly, and SHALL draft Non-marketing messages without offers or promotional wording.

#### Requirement 5: Providers, Paid by the Business

**User Story**: As a business owner, I want to use my own email, SMS and WhatsApp accounts, so that I control and pay for my own sending.

##### Acceptance Criteria

1. THE system SHALL let each business connect its own provider accounts for its channels on Settings > Integrations, beside its card processor, and keep their details safely; each business SHALL pay its providers directly.
2. THE system SHALL send a business's campaign email through the business's own email account (plain SMTP), or through an account DayStream provides to that business, as card processors are provided (DayStream's email server is used for testing, and may be offered to businesses for a monthly charge).
3. THE system SHALL support Twilio first for SMS and WhatsApp, and SHALL allow more providers to be added later.
4. THE system SHALL stay within each provider's own sending limits.
5. FOR post, THE system SHALL produce the list and one print-ready PDF per customer, personalised, for the business to print; putting them in envelopes and mailing them is outside DayStream.

### Responses

#### Requirement 6: Opt-Outs, Replies and Results

**User Story**: As a business owner, I want customers to be able to stop my messages, to see their replies, and to know what my campaign achieved.

##### Acceptance Criteria

1. THE system SHALL give every message a way to stop receiving them (an unsubscribe link and header in email, "reply STOP" in SMS, WhatsApp's opt-out), and SHALL update the customer's communication preferences when they use it.
2. THE system SHALL let a customer manage their preferences from the unsubscribe link without signing in, through a link that is personal and cannot be guessed.
3. THE system SHALL bring a customer's reply to a campaign by SMS, WhatsApp or email into the Inbox as a conversation with that customer.
4. THE system SHALL show, for each campaign and each run, how many were matched, sent, delivered and failed, and for email opened and clicked, with unsubscribes and bounces, and SHALL let the business see who.

#### Requirement 7: Rules That Always Apply

**User Story**: As a business owner, I want campaigns to stay within the law and my customers' wishes without my thinking about it.

##### Acceptance Criteria

1. THE system SHALL only send a Marketing campaign to customers who have agreed to marketing on the channel used, and a Non-marketing campaign to customers who have not stopped service messages on the channel used, checked at the moment each message is sent (owner, 10 Dec 2026: Non-marketing needs no prior agreement).
2. THE system SHALL keep each campaign, template, provider account and result within its business, and SHALL put the whole campaign tool under one main menu item, Campaigns (with tabs), so that access is given with one permission (for now anyone with Campaigns; finer roles may come later). Marketing is renamed Campaigns (owner, 7 Dec 2026).
3. THE system SHALL record who created, changed, scheduled, paused and sent each campaign.
4. THE system SHALL make Campaigns a module of its own, switched on or off at every level (Phase 51 gap 20: platform, tenant, business, the business's own choice). WHEN it is off for a business, THE system SHALL hide campaigns, refuse new ones, and pause the business's recurring campaigns automatically, so that nothing is sent while it is off (owner, 7 Dec 2026).

---

## Dependencies

- Phase 16: consent and reachability rules (kept); the earlier campaign pages (replaced); saved segments (not used: each campaign's list is curated from its sentence, owner 7 Dec 2026)
- Phase 41: DayStream's email server
- Phase 44: languages
- Phase 46: people, consent and communication preferences
- Phase 47 and Phase 51 gap 4: the Inbox, where replies arrive; SMS and WhatsApp share the business's Twilio account
- Phase 51 gap 20: modules per business (Marketing, and DayStream email for the business)

## Success Criteria

- A business owner sends a campaign from a sentence without help, and it really arrives
- A recurring campaign (birthday, welcome, weekly promotion) runs by itself on its schedule
- Each customer gets the message in their channel and language, and can stop it
- The owner sees what each campaign achieved

## Out of Scope

- Competing with full marketing platforms (journeys, scoring, A/B testing, send-time optimisation) - kept simple on purpose (owner, 7 Dec 2026)
- Mailing post (envelopes, stamps, print-and-mail services) - DayStream produces the PDFs only
- Push notifications - not a channel here
- Paying providers on the business's behalf - each business pays its own
- Email open and click tracking (part of requirement 6.4) - left for later (owner, 8 Dec 2026); when added, only for one-time promotional campaigns, off by default, switched on by the business for that campaign
- "Delivered" for email and email replies (parts of requirements 6.3 and 6.4) - plain SMTP cannot tell either; reading the sending mailbox (late bounces, replies) is left for later (owner, 8 Dec 2026)

## Notes

- Language model: GroqCloud first, Google AI Studio as the fallback, switchable (owner, 7 Dec 2026). It only receives the sentence and the criteria catalog, never customer data.
- Email is sent over plain SMTP only (owner, 7 Dec 2026): bounces are known only where the SMTP server refuses a message at sending.
- Phase 16's sequences are retired with its campaigns; anything worth keeping is brought into the new workflow later (owner, 7 Dec 2026).
- WhatsApp campaign messages need templates approved by Meta, and each business needs its own WhatsApp Business account and number.
- Phase 51 gap 4 (two-way SMS and WhatsApp) is built by the owner rather than waiting for David (owner, 9 Dec 2026). Until it brings replies into the Inbox (requirement 6.3), SMS replies are kept with the campaign and shown on its results.
- A Twilio trial account sends only Twilio's own example texts to verified numbers; real campaign texts need an upgraded account and, in the US, a registered number (toll-free verification or A2P 10DLC).
- Campaign types (owner, 10 Dec 2026; closes the question raised on 8 Dec 2026): Marketing campaigns by email or post with marketing consent; Non-marketing campaigns on every channel, to everyone who has not stopped service messages on it. Every message still carries a way to stop; a stop from a Non-marketing message stops service messages on that channel.

---

**Status**: 🟡 In Progress
**Dependencies**: Phase 16, Phase 41, Phase 44, Phase 46, Phase 47, Phase 51
**Next Phase**: TBD
