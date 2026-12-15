---
title: The priority results page leads with the outcome and its signal, not the good read
status: superseded
decided_by: [bryclevgp]
date: 2026-12-15
code: ['#4562']
scope:
  - packages/gp-webapp/app/dashboard/priorities/[priorityId]/**
  - packages/gp-webapp/app/dashboard/issue-capture/**
  - packages/gp-webapp/app/dashboard/outreach/v2/OutreachDetailsDrawer.tsx
  - packages/gp-api/src/priorities/services/priorityResults.service.ts
  - packages/gp-api/src/chats/general/priority-flow/priorityFlow.prompt.ts
  - packages/gp-api/src/chats/general/priority-flow/priorityFlow.handler.ts
  - packages/gp-api/src/chats/general/chat-tools/readOutreachFeedback.tool.ts
  - packages/gp-api/src/chats/general/chief-of-staff/services/chiefOfStaffPrompt.ts
  - packages/gp-api/src/dashboardCards/services/dashboardCards.service.ts
  - packages/contracts/src/priorities/PriorityResults.schema.ts
  - packages/gp-webapp/app/dashboard/contacts/citizens-panel/**
supersedes:
  - 2026-12-14-priority-chat-leads-with-what-was-heard.md
superseded_by: 2026-12-15-priority-read-is-named-by-its-signal.md
---

# The priority results page leads with the outcome and its signal, not the good read

## Decision

Behind `serve-citizen-panels`, the results page still shows what was heard
at any read, but its top no longer carries the good read. It leads with the
question asked, who was asked, responded and opted out, then what the
answers came to (`overview.outcome`, rules in
`2026-12-15-priority-results-outcome-rules.md`) with the overall signal as
the theme cards' Strong, Some or Low signal badge, the answer split, and
who we still need to hear from. "This is a good read" / "Not a good read
yet" is gone from this page; the signal badge replaces it. Grow your civic
panel, on every outcome, replaces Get answers here and opens the civic
panel page with `?priority=<id>`. Results served without `overview` keep
the old top without the good-read line.

Everything else in the record this supersedes stands: the rail and phone
strip lead with See what we heard; the priority chat and the Chief of
Staff lead with the top themes, the trade-off and one line on the read,
then stop; `read_outreach_feedback` has no held-back mode.

## Context

Bryan approved the redesigned page top on 2026-12-15. The good read answers
whether every group was heard, not what people said, so a page could read
"This is a good read" with no answer ahead.

## Alternatives rejected

- **Show the good read beside the signal.** Two measures of the same thing
  on one card, which can disagree.
- **Keep Get answers on the results page.** It leaves the page for the
  chat; growing the civic panel is the way to fill the gaps the page names.
