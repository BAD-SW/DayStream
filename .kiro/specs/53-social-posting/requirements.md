# Phase 53: Social Posting - Requirements

## Overview

Small businesses are expected to post regularly on social media, but each network has its own app, and posting the same news to three accounts means doing it three times. Standalone tools such as Buffer and Hootsuite solve the repetition. They cannot help with what to say, because they do not know what is happening in the business.

DayStream does know. This phase adds a module, Social Studio, where a Business connects its social media accounts, writes one post for all of them, and lets the system draft posts when something happens in the business. The business chooses, per trigger, whether a drafted post waits for review or is published automatically.

## Goals

- A Business publishes one post to all its connected accounts in one step
- A Business that does not know what to write gets a draft suited to each network
- New services, events, promotions, membership options, packages and products are announced without extra work
- The Business stays in control: review is the default, automatic publishing is its choice
- The Business sees how each post performed without leaving DayStream

## Glossary

- **Network**: A social media service: Facebook, Instagram, LinkedIn, X or Pinterest
- **Social_Account**: One account of the Business on one Network, for example its Facebook Page. A Business may connect more than one Social_Account per Network
- **Social_Post**: One piece of content created in DayStream, published to one or more Social_Accounts
- **Publication**: One Social_Post on one Social_Account, with its own status, text and counts
- **Trigger**: A kind of business activity that can produce a Social_Post, for example "New service"
- **Trigger_Setting**: A Business's choices for one Trigger: on or off, the Social_Accounts, and the Posting_Mode
- **Posting_Mode**: Either Review (the drafted post waits for a person) or Automatic (the drafted post is published without review)
- **Review_Queue**: The list of drafted Social_Posts waiting for a person to publish or discard them
- **Post_Counts**: The numbers a Network reports for a Publication: likes or reactions, comments, shares or reposts, and views or impressions

## Requirements

### Requirement 1: The Module

**User Story:** As a platform, tenant or business administrator, I want Social Posting to be a module that can be switched on or off, so that only businesses that want it see it.

#### Acceptance Criteria

1. THE system SHALL provide Social Posting as a module that can be enabled and disabled at the system, tenant and business levels, in the same way as the other modules
2. WHEN the module is off for a Business, THE system SHALL hide its screens and refuse its endpoints for that Business
3. WHEN the module is switched off, THE system SHALL stop all automatic posting for that Business and SHALL keep its posts, history and connections so that switching it on again resumes where it left off
4. THE system SHALL give the module its own area in the business sidebar, separate from Campaigns
5. THE system SHALL let every business-persona user of the Business create, edit and publish Social_Posts
6. THE system SHALL restrict connecting and disconnecting Social_Accounts and changing Trigger_Settings to users with `settings:*`
7. THE system SHALL not give customers any access to the module

### Requirement 2: Connecting Social Accounts

**User Story:** As a business owner, I want to connect the social media accounts my business uses, so that DayStream can post to them for me.

#### Acceptance Criteria

1. THE system SHALL let a Business connect Social_Accounts on Facebook (Pages), Instagram (Business and Creator accounts), LinkedIn (company Pages), X and Pinterest
2. THE system SHALL connect a Social_Account through the Network's own sign-in and permission screen, and SHALL never ask for or store the account's password
3. THE system SHALL store the access the Network grants encrypted, and SHALL never show it in the UI or write it to logs
4. THE system SHALL show, for each Network, what the Business needs before connecting (for example, that Instagram requires a Business or Creator account linked to a Facebook Page)
5. THE system SHALL let a Business connect more than one Social_Account on the same Network
6. THE system SHALL show each connected Social_Account with its name, picture, Network and status: Connected, Needs reconnecting or Disconnected
7. WHEN a Network withdraws or expires DayStream's access to a Social_Account, THE system SHALL mark it Needs reconnecting, notify the Business's owners and managers, and let them reconnect it in one step
8. THE system SHALL let a Business disconnect a Social_Account, and SHALL keep the history of Publications already made to it
9. THE system SHALL let a Business give each Social_Account a short label of its own (for example "Main page" or "Downtown studio")
10. THE system SHALL record connecting, reconnecting and disconnecting a Social_Account in the audit log

### Requirement 3: Writing a Post

**User Story:** As a business user, I want to write one post and choose which accounts it goes to, so that I do not have to write it on every network.

#### Acceptance Criteria

1. THE system SHALL let a user write a Social_Post with text and, optionally, one or more images
2. THE system SHALL select all Connected Social_Accounts by default and SHALL let the user change the selection
3. THE system SHALL show a preview of the Social_Post as it will look on each selected Network
4. THE system SHALL let the user change the text for one Network without changing it for the others
5. THE system SHALL show each Network's text length limit and SHALL not allow publishing while any selected Network's text is over its limit
6. WHEN a selected Network requires an image (Instagram, Pinterest) and the Social_Post has none, THE system SHALL say so and SHALL not publish to that Network until an image is added or the Network is unselected
7. THE system SHALL let the user save a Social_Post as a draft and return to it later
8. THE system SHALL let the user link the Social_Post to an item of the Business (a service, event, promotion, membership plan, package or product), and SHALL then offer that item's booking or buying link and its image

### Requirement 4: Draft It for Me

**User Story:** As a business user who is not sure what to write, I want the system to draft the post for me, so that I only need to check it.

#### Acceptance Criteria

1. THE system SHALL draft a Social_Post from a short description typed by the user, from a linked item of the Business, or from both
2. THE system SHALL write a separate version for each selected Network, suited to that Network's length, style and use of hashtags
3. THE system SHALL write the draft in the Business's default language
4. THE system SHALL use only facts from the input and the Business's own data (names, dates, prices, links), and SHALL not invent offers, prices or dates
5. THE system SHALL let the user edit, redraft or discard the draft
6. THE system SHALL let a Business set a short description of its tone (for example "friendly and upbeat") that every draft follows
7. THE system SHALL record the use of the drafting service against the Business in the same way as Campaigns' Draft it for me

### Requirement 5: Publishing

**User Story:** As a business user, I want to publish a post to all chosen accounts at once, so that my news appears everywhere at the same time.

#### Acceptance Criteria

1. THE system SHALL publish a Social_Post to every selected Social_Account when the user chooses Post now
2. THE system SHALL publish to each Social_Account separately, so that a failure on one does not stop the others
3. THE system SHALL show the status of each Publication: Publishing, Published or Failed, with the Network's reason for a failure in plain language
4. THE system SHALL let the user retry a Failed Publication, and edit it before retrying
5. WHEN a Publication is Published, THE system SHALL keep its link on the Network and show it with the Social_Post
6. THE system SHALL not publish the same Social_Post to the same Social_Account twice
7. THE system SHALL record who published each Social_Post and when

### Requirement 6: Triggers

**User Story:** As a business owner, I want posts drafted automatically when something happens in my business, so that my accounts stay active without extra work.

#### Acceptance Criteria

1. THE system SHALL provide these Triggers:
   - New service: a service is made active and bookable online
   - New event: an event or class date is created and published
   - Event reminder: a published event or class date is a set number of days away
   - New promotion: a promotion becomes active, including seasonal promotions with a date range
   - New membership option: a membership plan is made active
   - New package: a package is made active
   - New product: a product is made active
2. THE system SHALL let a Business turn each Trigger on or off, and SHALL have every Trigger off until the Business turns it on
3. THE system SHALL let a Business choose, for each Trigger, the Social_Accounts it posts to and its Posting_Mode
4. THE system SHALL set the Posting_Mode of each Trigger to Review until the Business changes it
5. THE system SHALL let a Business set, for the Event reminder Trigger, how many days before the event the reminder is drafted, and SHALL draft the reminder whether or not a New event post was made for that event
6. THE system SHALL let a Business exclude a single item from Triggers (for example a private event or a staff-only service)
7. THE system SHALL check for Trigger activity in a background job, and SHALL draft at most one Social_Post per item and Trigger
8. THE system SHALL not draft a Social_Post for an item that is no longer valid when the job runs (archived, ended, fully booked or private)
9. THE system SHALL draft each Social_Post as in Requirement 4, using the item and the item's image when it has one

### Requirement 7: Review and Automatic Publishing

**User Story:** As a business owner, I want to check drafted posts before they go out, or let them go out by themselves once I trust them, so that I decide how much control I keep.

#### Acceptance Criteria

1. WHEN a Trigger's Posting_Mode is Review, THE system SHALL place the drafted Social_Post in the Review_Queue and notify the Business's users
2. THE system SHALL let a user edit, publish or discard a Social_Post in the Review_Queue
3. WHEN the item behind a Social_Post in the Review_Queue stops being valid (the event has passed, the promotion has ended, the item is archived), THE system SHALL remove the Social_Post from the Review_Queue and say why
4. WHEN a Trigger's Posting_Mode is Automatic, THE system SHALL publish the drafted Social_Post without review and SHALL show it in the post history marked as published automatically
5. WHEN an automatic Social_Post requires an image on a Network and has none, THE system SHALL publish to the other Social_Accounts and SHALL place the missing Publication in the Review_Queue
6. WHEN a Social_Account Needs reconnecting, THE system SHALL hold that Social_Account's automatic Publications in the Review_Queue rather than drop them
7. THE system SHALL show the Business's users a sample of what a Trigger would post, before the Business turns Automatic on

### Requirement 8: Images

**User Story:** As a business user, I want to add pictures to posts, including photos taken at an event, so that my posts get noticed.

#### Acceptance Criteria

1. THE system SHALL let a user add images from their device to a Social_Post
2. THE system SHALL offer the image of a linked item when it has one
3. THE system SHALL let a user create a Social_Post about an event that has already taken place, linked to that event, with photos from it
4. THE system SHALL check each image against each selected Network's size and format limits, and SHALL resize or convert it where it can, before publishing
5. THE system SHALL store images in the Business's own storage, scoped to the Business

### Requirement 9: Post History and Counts

**User Story:** As a business owner, I want to see what was posted and how each post did, so that I learn what works for my business.

#### Acceptance Criteria

1. THE system SHALL list the Business's Social_Posts, newest first, with their text, image, Social_Accounts, status, who published them and whether they were published automatically
2. THE system SHALL let a user filter the list by Social_Account, Network, status and Trigger
3. THE system SHALL fetch the Post_Counts of each Published Publication from its Network and store the counts in DayStream
4. THE system SHALL refresh the Post_Counts in a background job that runs at a set frequency, at a set time of day, or both, configured by the platform administrator
5. THE system SHALL stop refreshing a Publication's Post_Counts a set number of days after publishing, configured by the platform administrator, and SHALL keep the last counts after that
6. THE system SHALL show the Post_Counts for each Publication, the totals for each Social_Post, and when the counts were last refreshed
7. THE system SHALL store counts only, and SHALL not store the content of comments or the names of people who reacted
8. WHEN a Network does not report a count, THE system SHALL show the count as not available rather than zero

---

## Dependencies

- Phase 51: Competitive Gaps - the module switches at system, tenant and business level (gap 20)
- Phase 43: Campaigns - the drafting service and its usage records (Draft it for me)
- The phases that own services, events, promotions, memberships, packages and products - the Trigger sources

## Success Criteria

- A Business connects three Social_Accounts and publishes one Social_Post to all three with a single Post now
- Turning on the New service Trigger and activating a service produces a drafted Social_Post in the Review_Queue
- With Automatic chosen, the same activity publishes without anyone opening DayStream
- A failure on one Network leaves the other Publications published and the failed one retryable
- Post_Counts appear in DayStream for published posts on every Network that reports them

## Out of Scope

- Posting at a chosen future time and a posting calendar - posts go out on Post now or from a Trigger
- Repeating posts (for example every Monday) - not wanted for now
- Storing or answering comments and messages - counts only; a later phase could bring them into the Inbox
- Video, stories and reels - images and text first
- Paid advertising - a different product
- Generating images with AI - images come from the Business
- Separate permissions for writing and publishing - anyone in the Business may publish for now
- TikTok, Google Business Profile and other Networks - candidates for a later addition

## Notes

- The module is named Social Studio (owner, 10 Dec 2026). Where it sits in the sidebar is not settled; Requirement 1 only fixes that it is outside Campaigns.
- The count refresh is a platform setting, not a business one, because DayStream pays for or is rate-limited on the calls: X charges per post read, and every Network limits calls per app.
- This phase does not conflict with Phases 16 and 20, which list social posting as out of their own scope.
- Each Network must approve DayStream before it can publish for businesses other than DayStream's own test accounts: Meta app review with business verification for Facebook and Instagram, LinkedIn's Community Management API (Development tier, then Standard tier), and Pinterest's Standard access. X needs no review but charges per call (pay-per-use since February 2026). Each Network lets an unapproved app work fully with its developer's own test accounts, so the integration is built and tested first, then submitted with screen recordings of it working. Businesses must also meet each Network's own conditions (for example a Facebook Page, an Instagram Business or Creator account).
- Pinterest's developer guidelines are reported to restrict storing data returned by its API. Whether storing Post_Counts is allowed for Pinterest is to be checked in design; if not, Pinterest counts are fetched when shown rather than stored.
- "Enter account details" is done through each Network's sign-in screen (Requirement 2.2); no Network allows a password to be given to another service.
- In Campaigns, "Post" means printed letters. The UI of this module says "social post" so the two are not confused.
- Open questions: the default number of days for the Event reminder Trigger; the default count refresh schedule and how many days after publishing it stops; whether seasonal promotions need anything beyond a promotion with a date range.

---

**Status**: 📋 Planned
**Dependencies**: Phase 51, Phase 43
**Next Phase**: To be decided
