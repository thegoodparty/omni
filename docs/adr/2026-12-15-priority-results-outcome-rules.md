---
title: A priority's outcome and signal are decided in gp-api from the answers alone
status: active
decided_by: [bryclevgp]
date: 2026-12-15
code: ['#4558']
scope:
  - packages/gp-api/src/priorities/util/priorityOutcome.util.ts
  - packages/contracts/src/priorities/PriorityResults.schema.ts
supersedes: []
superseded_by:
---

# A priority's outcome and signal are decided in gp-api from the answers alone

## Decision

The results response says what a priority's answers came to, so every
surface that shows it (the results page, and later the agents) agrees:

- `not_enough` while the answers in all are under the district's
  `answersNeeded` floor, the same floor the read status uses. Only the total
  floor: a group or area short of answers never makes it `not_enough`.
- `clear` when a choice question's top option holds at least 60% of the
  answers that gave an option (60/40 or better), or an open-ended question's
  top theme was raised by at least a third of respondents; it names that
  option or theme.
- `split` otherwise.

The overall signal reuses the theme cards' labels over the read status's
major groups: `strong` when every major group has three answers, `some` when
at least half do, `low` when fewer. `not_enough` has no signal. Who is
still missing is listed under any outcome and never changes it.

## Context

The redesigned top of the Serve results page leads with the outcome. The
existing good read answers a different question (have we heard every group),
so a priority could read "every group heard" with no answer ahead, or have a
clear answer before every group was heard.

## Alternatives rejected

- **Let gaps hold the outcome back.** It hides a clear answer behind who has
  not answered yet; the gaps are shown beside it instead.
- **Decide it in the webapp.** The agents read the same results and would
  each need their own copy of the rule.
