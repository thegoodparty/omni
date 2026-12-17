---
title: The election read cap pages on refusals that persist, not on the size of a wave
status: active
decided_by: [agent]
date: 2026-12-17
code: ['#4636']
scope:
  - packages/gp-api/deploy/components/alerting/route-alerts.ts
  - packages/gp-api/docs/observability.md
supersedes: [2026-12-08-read-shed-is-marked-and-paged-once.md]
superseded_by:
---

# The election read cap pages on refusals that persist, not on the size of a wave

## Decision

`machine-read-shed` no longer pages above a floor of refusals in ten minutes. It
pages when the cap has refused at least one machine read in about four
consecutive ten-minute windows (threshold 0, `for: 30m`). Everything else in the
2026-12-08 record still holds: the refusal is marked on its completion line, the
route rules exclude it, and the shed is one fleet-wide rule, not one per route.

## Context

The 1,500 floor paged on a harmless 1,761-refusal wave on 2026-12-17 (ENG-11943).
Raising it was proposed and rejected, because volume is not what made a wave
harmful:

- The harmful reference, 5,072 refusals on 2026-12-01, predates the bounded
  waiting room. That day, parked requests starved the event loop and ECS
  replaced 21 tasks. Refusals are now immediate and cheap.
- The benign 2026-12-17 wave refused at about 58 a second, faster than
  2026-12-01's ~42.
- A fixed ten-minute window can split a two-minute wave in half (~2,536), so a
  floor safe against that split sits within 1.5x of a benign wave.

What made 2026-12-01 harmful was task replacement, and that already pages
through `gp-api-fleet-down` and the synthetic probe rule. The one failure only
this rule can see is the one the earlier record named: a wedged cap refusing
every machine read indefinitely while every human-facing signal stays green.
Every measured wave was over within one or two windows. A wedge is not.

## Alternatives rejected

- **Floor of 3,000.** Can miss a split harmful wave, and leaves 1.7x headroom
  over a benign one that is still growing.
- **Floor of about 2,200.** Avoids the split, but sits within 1.25x of a benign
  wave and 1.15x of half a harmful one.
- **Delete the rule.** Leaves a wedged cap with no alert at all.
- **A one-minute window every minute.** Removes the split but costs 6x the
  Loki reads for a signal nobody acts on within minutes.

## Revisit if

Machine traffic turns out to be bursty enough that a wedged cap sees quiet
windows (each one resets `for`), or a crawl wave is measured lasting longer than
30 minutes without harm.
