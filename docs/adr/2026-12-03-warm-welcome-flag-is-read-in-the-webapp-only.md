---
title: The warm welcome's flag is read in the webapp only, and gp-api keys its rules on the welcome's own data
status: active
decided_by: [agent]
date: 2026-12-03
code: ['#4066']
scope:
  - packages/gp-webapp/app/shared/experiments/serveWarmWelcomeFlag.ts
  - packages/gp-webapp/app/serve/onboarding/warmWelcome/WarmWelcomeFlow.tsx
  - packages/gp-api/src/electedOffice/electedOffice.controller.ts
  - packages/gp-api/src/electedOffice/util/electedOffice.util.ts
supersedes: []
superseded_by:
---

# The warm welcome's flag is read in the webapp only, and gp-api keys its rules on the welcome's own data

## Decision

`serve-warm-welcome` is read in one place: `WarmWelcomeGate` in gp-webapp.
Off, the gate hands everyone the stepper and reads nothing of its own. gp-api
never evaluates the flag. Where it treats a welcome office differently, it
reads something only the welcome writes: the `warm-recap` step its Done
stores (finishing without term dates, reading as held with no end date), a
stated first meeting, a saved Civic Panel plan, a focus pick.

So with the flag off for someone, gp-api behaves for them as it did before
the welcome, without a second flag read that could disagree with the first.

## Context

The welcome was built to ship with no flag. On Dec 3, 2026 Olly Farshi asked
for it to go behind one so it can be merged and tested live before winners
see it. Two of its gp-api rules applied to every office a win created, which
would have changed them for winners who never see the welcome.

A flag gp-api evaluates cannot be forced by the browser tests: the override
cookie reaches the webapp only, so a preview follows whatever dev targets.

## Alternatives rejected

- **Read the flag in gp-api too.** Two reads of one flag can disagree for one
  request, the welcome's browser tests would depend on dev's targeting, and
  every welcome route would need the check.
- **Leave the gp-api rules as they were, for every win office.** That changes
  behavior for winners without the flag.
- **Have the webapp tell gp-api the flag is on.** A client-sent switch is not
  a rule; the stored step is already there and says the same thing.

## Revisit if

The flag is removed (the `warm-recap` rules then stand on their own), or a
welcome rule appears that cannot be told from the office's own data.
