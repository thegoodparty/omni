---
title: The priority chat and Chief of Staff lead with what was heard at any read
status: superseded
decided_by: [bryclevgp]
date: 2026-12-14
code: ['#4539']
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
  - 2026-12-14-what-was-heard-shows-at-any-read.md
superseded_by: 2026-12-15-priority-results-page-leads-with-the-outcome.md
---

# The priority chat and Chief of Staff lead with what was heard at any read

## Decision

Behind `serve-citizen-panels`, a priority's results show what was heard as
soon as anyone answered, whatever the read, and the read is a label on
them, never a gate. That now holds in the conversations as on the page.

- **The results page** is unchanged from the record this supersedes: the
  themes, where people answered from and who it is hearing from at any
  read, under "This is a good read" or "Not a good read yet" with what it
  is still short of; Get answers beside it while the read is short; the
  rail and phone strip lead with "See what we heard"; a Serve text send
  linked to a priority opens this same page from the outreach drawer.
- **The priority chat** reads `read_outreach_feedback` and says three
  things, in order: the top themes (at most three, with how many people
  raised each), the trade-off (where people split), and one line on how
  good the read is (the groups to hear from next and that it may not
  reflect all of the place, or that the civic panel is short of its goal).
  Then it stops. It never presses for more answers or a good read
  unprompted; Get answers does that. A step is recorded confirmed or
  revised on what came back only with a good read or a short civic panel.
- **`read_outreach_feedback`** returns the words and themes whatever the
  read; it has no held-back mode.
- **The Chief of Staff** follows the same order for a priority.

The rest of `2026-11-23-a-short-civic-panel-can-be-asked.md` stands, as the
superseded record said.

## Context

Bryan, 2026-12-14, after Omar Peña's Fulshear waste vendor results came in:
the priority chat should lead with what we heard, themes one to three, the
trade-offs and a caveat on the read, then stop, not push for a
representative sample. Jared's PDF report, cut to its summary, is the
model. The record this supersedes already opened the page and left the
agent holding back until its prompt was reworked; this is that rework.

## Alternatives rejected

- **Keep the agent's hold-back while the page shows everything.** The
  official sees themes on the page and hears "too early" in the chat, two
  answers to one question.
- **Lead with what was heard, then offer outreach for the missing groups.**
  That is the push for a representative sample the official asked to stop.
