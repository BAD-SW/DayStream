# Phase 53: Social Studio

**Status**: 📋 Planned (not scheduled: may come before Phase 52)
**Dependencies**: Phase 51 (Competitive Gaps: modules), Phase 43 (Campaigns: Draft it for me)

---

## Documents

- **[requirements.md](./requirements.md)** - Connected social accounts, one post to many accounts, posts drafted from business activity, post counts
- **[tasks.md](./tasks.md)** - Section-level task breakdown, detailed after design.md

---

## Overview

A business with several social media accounts posts the same news to each one separately today. This phase lets the business connect its accounts once, write one post, and publish it to all of them at the same time. Each network gets the post in a form that suits it.

DayStream also knows when something worth posting about happens in the business: a new service, an upcoming event, a promotion, a new membership option, package or product. When one of these happens, the system drafts a post about it. For each trigger the business chooses whether the draft waits for review or is published automatically.

The module stands on its own and is not part of Campaigns. It can be switched on and off at the system, tenant and business levels.

**Core Features**:
- Connect Facebook, Instagram, LinkedIn, X and Pinterest accounts
- One post, published to every chosen account with "Post now"
- Drafts written by the system, from typed input or from business activity
- Review before publishing, or automatic publishing, chosen per trigger
- Post history with counts (likes, comments, shares, views) kept in DayStream

---

**Last Updated**: December 10, 2026
