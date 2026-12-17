---
title: A priority's thread picks back up when its results come in, opening on how many answered
status: active
decided_by: [bryclevgp]
date: 2026-12-16
code: ['#4624']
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
  - packages/contracts/src/chats/ChatCard.schema.ts
supersedes:
  - 2026-12-15-priority-read-is-named-by-its-signal.md
superseded_by:
---

# A priority's thread picks back up when its results come in

## Decision

Everything in `2026-12-15-priority-read-is-named-by-its-signal.md` stands
(the read is named by its signal everywhere; the chat leads with the
themes and the trade-off, then the signal line, then stops), except two
things, behind `serve-citizen-panels`:

- **Answers the thread has not heard about start a turn.** On open, the
  priority page sends one hidden `resultsInMessage(ids)` turn for the
  sends in the read status's `answeredOutreachIds` that no results in or
  report back turn has named. On that turn only, the agent's first
  sentence is how many answered (not the top theme), and it ends on one
  question about what is next instead of stopping, offering back any work
  it offered while waiting.
- **The home "Your results are in" card opens the conversation**
  (`?results=<outreachId>`), not the results page. With the flag off the
  page sends no turn for it.

## Context

Bryan, 2026-12-16, on Dan Wallace's priority: its thread ended on "while
you're waiting on replies, want to work on the method?" and What we heard
had responses, but nothing told the agent. The agent should know and ask
him what is next.

## Alternatives rejected

- **gp-api writes the turn when results land** (a job runs the agent with
  nobody present). Answers wait for the official either way; it adds a
  background agent run, its cost and idempotency, for no earlier read.
- **A marker in the thread the official taps.** Still waits on them, and
  the thread already knows what to say.
- **Count answers instead of sends to decide what is new.** Answers trickle
  in on calls and doors, so every open would retell the same results.

## Revisit if

Officials should hear about results without opening the priority: that
is the gp-api-written turn above, with a notification.
