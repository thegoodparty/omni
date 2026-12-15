---
title: A priority's results show what was heard at any read, labeled with how good the read is
status: superseded
decided_by: [bryclevgp]
date: 2026-12-14
code: ['#4533']
scope:
  - packages/gp-webapp/app/dashboard/priorities/[priorityId]/**
  - packages/gp-webapp/app/dashboard/issue-capture/**
  - packages/gp-webapp/app/dashboard/outreach/v2/OutreachDetailsDrawer.tsx
  - packages/gp-api/src/priorities/services/priorityResults.service.ts
  - packages/gp-api/src/chats/general/priority-flow/priorityFlow.prompt.ts
  - packages/gp-api/src/chats/general/priority-flow/priorityFlow.handler.ts
  - packages/gp-api/src/chats/general/chief-of-staff/services/chiefOfStaffPrompt.ts
  - packages/gp-api/src/dashboardCards/services/dashboardCards.service.ts
  - packages/contracts/src/priorities/PriorityResults.schema.ts
  - packages/gp-webapp/app/dashboard/contacts/citizens-panel/**
supersedes:
  - 2026-11-23-a-short-civic-panel-can-be-asked.md
superseded_by: 2026-12-14-priority-chat-leads-with-what-was-heard.md
---

# A priority's results show what was heard at any read, labeled with how good the read is

## Decision

Behind `serve-citizen-panels`, the priority results page shows its themes,
where people answered from and who it is hearing from as soon as anyone
answered, whatever the read. The read is a label above them ("This is a
good read" or "Not a good read yet", what it is still short of, and that
what people said so far may not reflect all of the place), never a gate.
Get answers sits beside it while the read is short. The priority rail and
phone strip lead with "See what we heard" once a check is out, and Get
answers is the second action. A Serve text send linked to a priority opens
this same page from the outreach drawer, so Priorities and Outreach show
one view.

The rest of `2026-11-23-a-short-civic-panel-can-be-asked.md` stands
unchanged: a warranted check is recommended and started through the
managed civic panel; an exhausted civic panel with at least 30 members is
asked with one warning that it is short of its goal; `shortCivicPanel`
keeps its info `Alert` on the results page. The priority agent still holds
back themes before a good read until its prompt is reworked to lead with
what was heard.

## Context

An official's results came in half uploaded. The results page and rail
showed a seat chart and "34 of the 100 answers we need" and hid every
theme, so the official saw work and no answers. Bryan decided on
2026-12-14 that the official needs to see what was heard, whether it is a
good read, where answers came from and a download, without waiting for a
complete panel.

## Alternatives rejected

- **Keep the hold-back and make the read clearer.** The official still sees
  no answers, which was the complaint.
- **Show themes only once most groups are heard.** A second threshold to
  explain, and still nothing on the first upload.
