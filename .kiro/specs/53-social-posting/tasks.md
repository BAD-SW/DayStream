# Phase 53: Social Posting - Tasks

## Overview

This phase is specified but not scheduled. The breakdown below is at section level; it is detailed when the phase is picked up, after its design.md is written. Requirement numbers refer to requirements.md.

## Task Status Legend

- ✅ **Complete**: Task is finished and verified
- 🟡 **In Progress**: Task is currently being worked on
- 📋 **Planned**: Task is defined but not started
- ⏸️ **Blocked**: Task is waiting on dependencies
- ❌ **Cancelled**: Task is no longer needed

---

## 0. Before Starting

### 0.1 Readiness
- [ ] Confirm the requirements with the product owner, including the open questions in requirements.md
- [ ] Settle the module's place in the sidebar
- [ ] Register DayStream as a developer on each Network: Meta (with business verification), LinkedIn, Pinterest, X
- [ ] Write design.md: schema, Network connections, publishing and retry, Trigger job, counts job, image handling

## 1. Module (Requirement 1)
- [ ] Add the module switch at system, tenant and business levels
- [ ] Add the sidebar area and protect the routes

## 2. Social Accounts (Requirement 2)
- [ ] Connect, reconnect and disconnect through each Network's sign-in
- [ ] Encrypted storage of Network access
- [ ] Connection status and reconnect notifications

## 3. Writing and Drafting (Requirements 3, 4, 8)
- [ ] Post editor with account selection, per-Network text and previews
- [ ] Draft it for me for social posts
- [ ] Images: upload, linked item image, checks and resizing per Network

## 4. Publishing (Requirement 5)
- [ ] Publish to each Social_Account separately, with status, reasons and retry

## 5. Triggers and Review (Requirements 6, 7)
- [ ] Trigger_Settings screen
- [ ] Background job that drafts posts from business activity
- [ ] Review_Queue and automatic publishing

## 6. History and Counts (Requirement 9)
- [ ] Post history with filters
- [ ] Background job that fetches and stores Post_Counts

## 7. Verification
- [ ] Tests for each requirement
- [ ] Live check on each Network with DayStream's own test accounts
- [ ] Record the screen recordings and submit for approval: Meta app review, LinkedIn Standard tier, Pinterest Standard access
- [ ] Live check with a business's own accounts once each approval is granted
