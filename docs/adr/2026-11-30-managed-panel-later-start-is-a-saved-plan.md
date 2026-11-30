---
title: A managed civic panel start more than 30 days out is a saved plan, not an enrollment
status: active
decided_by: [agent]
date: 2026-11-30
code: ['#4066']
scope:
  - packages/gp-api/prisma/schema/managedCivicPanelPlan.prisma
  - packages/gp-api/src/contacts/services/managedCivicPanelPlan.service.ts
  - packages/gp-api/src/contacts/services/managedCivicPanel.service.ts
  - packages/contracts/src/people/ManagedCivicPanel.schema.ts
supersedes: []
superseded_by:
---

# A managed civic panel start more than 30 days out is a saved plan, not an enrollment

## Decision

The first send of a managed civic panel stays at most 30 days out, as
`2026-11-17-managed-panel-first-wave-on-the-chosen-day.md` says. When an
official picks a day further out than that, the choice is kept in its own
table, `managed_civic_panel_plan`: one row per office with the invite, the
consent version, the day and who saved it
(`GET/PUT/DELETE /v1/contacts/civic-panel/managed/plan`, a day up to 365
days out). A plan is not an enrollment. Nothing is drawn, sent or scheduled
from it, and no job, card or funding check reads it. The panel starts only
when the official approves through the existing approval once the day is
within 30 days, and that approval deletes the plan in its own transaction.

## Context

The Serve welcome offers "After I'm sworn in" as the day the first invites
go out, and most local terms start more than 30 days after a November
election. A change on this branch had raised the first-send limit to 90
days. Bryan Levine, who decided the 30-day rule, reviewed #4066 on Nov 30,
2026, asked for the 30-day cap back, and gave as one option saving the
choice and having the official confirm the panel once their start date is
within 30 days. Olly Farshi, the design owner, accepted that the same day.
This record is how that option is built; the table and its shape are the
agent's choice.

## Alternatives rejected

- **A first send up to 90 days out.** The change this replaces. It kept a
  `building` enrollment waiting for months, and the reviewer of the 30-day
  rule asked for it back.
- **A `planned` status on `ManagedCivicPanel`.** Every reader of that table
  (the wave job's fan-out, the home cards, the summary's goal, the funding
  gate, the Chief of Staff's tools) would need to leave planned rows out,
  and one missed reader would treat a plan as an approved panel.
- **Keeping the choice in the browser.** It would be gone on another device,
  and the server could never tell the official the day had come.
- **Approving from the plan on a schedule.** The approval is the official's
  consent to texts in their name; a job giving it weeks later is not that.

## Revisit if

The 30-day limit on a first send changes, or a plan needs to do anything on
its own (a reminder, a card): that reader should be added on purpose, here.
