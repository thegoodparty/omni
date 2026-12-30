---
title: gp-ui usage alerts are recorded, not filed as swarm tickets
status: active
decided_by: [agent]
date: 2026-12-30
code: ['#TBD']
scope:
  - packages/vercel-config/**
supersedes: [2026-12-11-gp-ui-usage-anomalies-page-at-high.md]
superseded_by:
---

# gp-ui usage alerts are recorded, not filed as swarm tickets

## Decision

`gp-ui-usage-anomalies` keeps its `high` floor and loses its
`-delegate-swarm` webhook link, so a usage anomaly on gp-ui stays in
Observability and files no ticket. `ar_default` still emails the team owners at
high severity and up. The monitor itself and the 5xx monitor on both projects
(medium, linked) are unchanged.

## Context

Vercel's `usage_anomaly` trigger filters on the meter name only, so a monitor's
severity floor is its one lever, and the floor scores relative lift against a
baseline shaped by our own end-to-end suite. gp-ui's usage series is 92.6%
preview traffic: six Playwright shards run against every PR preview and dev,
1,347,560 of the 1,455,000 requests in the 24 hours to 2026-12-09T17:00Z.

On 2026-12-30 three stacked PR previews ran the suite together (ENG-12026): 99.2%
of the 15-minute alert bucket was preview traffic, 99.1% landed on those three
previews, and there were zero 5xx. Function invocations reached 15,120 (33x,
z 14.73) and CDN requests 34,703 (45x, z 16.34), clearing high. One full preview
run already clears the high floor's level, so serializing CI or tuning the floor
cannot separate our suite from visitors; the trigger cannot filter preview
deployments. This is the revisit condition the superseded ADR named.

## Alternatives rejected

- **Switch gp-ui bot protection from log to challenge.** In the alert bucket log
  mode marked 0.5% of requests for challenge and allowed the other 99.5%,
  including all 30,314 gp-e2e and all 4,073 axios requests. The suite cannot pass
  a challenge, so it would need a bypass rule, as candidate-sites has.
- **Per-IP or per-ASN rate limit.** 18 GitHub runner IPs carried the preview
  traffic and two cloud networks carried 99.1%, so a limit would hit our own CI.
- **Raise the floor or delete the monitor.** Volume is not the lever: the 12-30
  burst was smaller than three below-high bursts since 12-11. Deleting the
  monitor would leave nothing recording gp-ui usage in Observability.
- **Lower the floor.** Medium is what filed four CI tickets on 12-09.

## Consequences

A genuinely large gp-ui usage event reaches a person through `ar_default`'s
owner email rather than a swarm ticket. Alerts stay recorded in Observability.
The monitor and its link carry `protect: true`, so the removal takes two
applies: one drops the protection, the next deletes the link.

## Revisit if

Vercel lets a usage trigger filter by environment or deployment; or a gp-ui
usage event that harmed a visitor is recorded and reaches nobody.
