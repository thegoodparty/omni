---
title: A win office finishes the warm welcome without term dates, and only the holder confirms its term
status: active
decided_by: [agent]
date: 2026-11-30
code: ['#4066']
scope:
  - packages/gp-api/src/electedOffice/electedOffice.controller.ts
  - packages/gp-api/src/electedOffice/util/electedOffice.util.ts
  - packages/gp-api/src/campaigns/util/eligibility.util.ts
  - packages/gp-api/prisma/schema/electedOffice.prisma
  - packages/gp-webapp/app/serve/onboarding/**
  - packages/gp-webapp/app/dashboard/shared/ElectedOfficeTermDatesModalController.tsx
supersedes: []
superseded_by:
---

# A win office finishes the warm welcome without term dates, and only the holder confirms its term

## Decision

`PUT /v1/elected-office/:id` no longer needs both term dates to stamp
`onboardingCompletedAt` on an office a win created (`campaignId` set) when
the save carries the warm welcome's last step (`onboardingStep:
'warm-recap'`), so the welcome, which has no term step, can finish for every
winner it opens for. Every other completion keeps the rule, a win office
finishing from the stepper included: no completion without both dates.

Nothing fills a term in for the holder. The rule from
`2026-10-28-win-offices-start-unfinished.md` stands: no term is worked out
from a term length, an election date or a first meeting date. The only
prefill is the winner's own BallotReady office-holder record
(`WinTermService.forWinner`). `ElectedOffice.termConfirmedAt` records the
holder saying the dates are right (`termConfirmed: true` on the PUT, user
sessions only, both dates required). The dashboard asks every winner who
finished the welcome until it is set, prefilled when BallotReady had the
term, and asks any finished office missing a date.

A win office that finished the welcome with no end date is held:
`deriveIsActive` answers for the API's `isActive`, the org list's status and
order, and eligibility. It reads the stored `warm-recap` step, so an office
that finished any other way and has no end date stays inactive, as before.

This is the outcome of Bryan Levine's review of #4066 on Nov 30, 2026
(https://github.com/thegoodparty/omni/pull/4066#pullrequestreview-6116107908).
The first version of this change, decided by Olly Farshi on Nov 25, started
the term on the first meeting the winner confirmed and derived its end from
the seat's term length. Bryan asked for that to go and for every winner to
confirm their term, on the dashboard if not in the welcome.

## Context

The warm welcome has no term step. Measured on Nov 25, 3 of 2,795 offices
created for winners found from election results had both dates, so a welcome
that needed them would open for almost nobody.

The term decides when someone is up for re-election and when they have left
office and should lose access to the tools, so it has to be right. A first
meeting is not the start of a term.

## Alternatives rejected

- **Open the welcome only for offices that already have both dates.** Almost
  no winner would see it.
- **Add a term step to the welcome.** The design has no such step, and the
  ask does not have to live there.
- **Start the term on the first meeting and derive the end from the term
  length.** Built first, then removed: it sets a term nobody confirmed, from a
  date that is not the start of the term.
- **Treat a BallotReady prefill as confirmed.** It is matched by position and
  name, and the holder has not seen it.
- **Relax the rule for every office a win created.** Built first. Once the
  welcome went behind `serve-warm-welcome` (Olly Farshi, Dec 3, 2026) it
  would also have changed the rule for winners without the flag, who finish
  from the stepper, and made any finished win office with no end date read
  as held.

## Revisit if

The welcome gains a term step, or term dates start arriving from a source the
holder does not need to check.
