---
title: A priority's read is named by its Strong, Some or Low signal, from the results overview's rule
status: superseded
decided_by: [bryclevgp]
date: 2026-12-15
code: ['#4564']
scope:
  - packages/gp-webapp/app/dashboard/priorities/[priorityId]/**
  - packages/gp-webapp/app/dashboard/issue-capture/**
  - packages/gp-webapp/app/dashboard/outreach/v2/OutreachDetailsDrawer.tsx
  - packages/gp-webapp/app/dashboard/contacts/citizens-panel/**
  - packages/gp-api/src/priorities/services/priorityResults.service.ts
  - packages/gp-api/src/priorities/util/priorityGroupRead.util.ts
  - packages/gp-api/src/priorities/util/priorityOutcome.util.ts
  - packages/gp-api/src/chats/general/priority-flow/priorityFlow.prompt.ts
  - packages/gp-api/src/chats/general/priority-flow/priorityFlow.handler.ts
  - packages/gp-api/src/chats/general/chat-tools/readOutreachFeedback.tool.ts
  - packages/gp-api/src/chats/general/chief-of-staff/services/chiefOfStaffPrompt.ts
  - packages/gp-api/src/dashboardCards/services/dashboardCards.service.ts
  - packages/contracts/src/priorities/PriorityResults.schema.ts
supersedes:
  - 2026-12-15-priority-results-page-leads-with-the-outcome.md
superseded_by: 2026-12-16-priority-thread-picks-back-up-when-results-come-in.md
---

# A priority's read is named by its Strong, Some or Low signal

## Decision

Everything in `2026-12-15-priority-results-page-leads-with-the-outcome.md`
stands (the results page leads with the outcome and its signal, the chat
leads with the themes and the trade-off, then stops), except how the read
is named everywhere else. The priority page, the home report back card, the priority chat and the Chief of Staff
name the results overview's signal (Strong, Some or Low, from
`signalOf` in `priorityOutcome.util.ts`), never a good read or not. The
chat's last line is the signal line (`PRIORITY_SIGNAL_LINES`).

`groupReadStatus` computes `signal` on the read status with the same
`outcomeOf` and `signalOf` the overview uses, so every read-status consumer
(the read-status route, the results response, both chat contexts and the
home cards) carries the same value as the overview without a second rule.
`good` stays on the read status as the agent's "Heard enough" gate (a step
is recorded confirmed or revised only then or on a short civic panel) and
for analytics; no screen shows it.

## Context

The results page redesign (Strong, Some or Low on the page top) left the
priority page, the home card and the chats saying "This is a good read" or
"Not a good read yet" about the same answers: two measures of one read.

## Alternatives rejected

- **Each surface derives the signal from `groupsHeard` itself.** Five
  copies of a rule that has to agree with the overview, including the
  floor that makes it null.
- **Read the overview on every surface.** The overview needs the results
  service's full read and sends; the read status is already served
  everywhere the signal is needed.
