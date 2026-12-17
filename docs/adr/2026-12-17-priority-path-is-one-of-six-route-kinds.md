---
title: A priority's path is one of six route kinds, stored on its status
status: active
decided_by: [bryclevgp]
date: 2026-12-17
code: ['#4638']
scope:
  - packages/contracts/src/priorities/PriorityStatus.schema.ts
  - packages/gp-api/src/priorities/services/priorityStatus.service.ts
  - packages/gp-api/src/chats/general/priority-flow/priorityFlow.prompt.ts
supersedes: []
superseded_by:
---

# A priority's path is one of six route kinds, stored on its status

## Decision

The Path step settles on one route, stored as `PriorityStatus.route`:
`budget`, `land_use`, `ordinance`, `council_goal`, `program` or
`partnership`. The agent writes it through `update_priority_status`, and the
tool refuses to settle The path without one. `Priorities - Plan Completed`
carries it as `route`, so we can count which outcomes officials choose.

The list follows where a council member's vote is shaped by constituent
input: budget priority-setting, comprehensive plan and zoning decisions,
agenda and goal setting, and ordinances that set ongoing rules. Program and
partnership stay because they are real ways an office gets something done.

## Context

The path was free text in the step summary ("the ordinance, the budget line,
the program, the partnership"), so nothing could count outcomes, and land
use and council goal setting were missing as routes even though they are
two of the highest-leverage moments for constituent input. Each route has
its own decisive moments, which the prompt names so the agent aims a check
before them rather than at the final vote.

## Alternatives rejected

- Keep the route as free text in the summary. Nothing could count it, and
  the agent was free to settle on a wish.
- A route per step or on the step object. Only The path has one, and a
  status-level field keeps the step schema unchanged.
- Casework and oversight as route kinds. Neither is a priority: casework goes
  to the city's service request system, oversight to staff data or a hearing.

## Revisit if

Officials keep settling on a route none of the six describes, or the UI
starts showing the route and needs per-route detail (a date, a body, a link).
