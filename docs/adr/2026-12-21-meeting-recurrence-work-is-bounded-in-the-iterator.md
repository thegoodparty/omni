---
title: Bound meeting recurrence work inside the iterator
status: active
decided_by: [agent]
date: 2026-12-21
code: ['#4662']
scope:
  - packages/gp-api/src/meetings/util/meetingRecurrence.util.ts
  - patches/rrule+2.8.1.patch
---

# Bound meeting recurrence work inside the iterator

## Decision

Keep `rrule` as the recurrence engine and patch the pinned release to let
the meeting reader bound candidate search. Charge for work even when no
date matches, and stop projection when the next period cannot overlap the
requested window. Validation treats a search that runs out of budget as
inconclusive; projection serves no partial calendar. The stored artifact
continues to be the source of truth and is never rewritten by a read.

## Context

Validation and projection run on the API thread. A rule for February 30
searched through year 9999, even when the caller requested only one date
or supplied a short window. The rule was in a validation corpus that twice
exceeded the CI heartbeat budget. Sparse calendars and legacy exceptions
still need the installed engine's calendar semantics.

## Alternatives rejected

- **Cap the result count or set an early end date at the call site.** The
  unpatched iterator examines the bound only when a candidate matches.
- **Use a fixed validation horizon.** No date in the horizon is not proof
  that a sparse recurrence is empty.
- **Replace the calendar iterator.** Reimplementing the existing filtering,
  timezone and exception behavior adds more compatibility risk than an
  opt-in budget in the pinned dependency.

## Revisit if

The upstream engine can bound both matching and nonmatching work, or a
stored rule needs a projection beyond the supported work budget.
