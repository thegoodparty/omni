---
title: gp-ui usage anomalies are not routed to the swarm
status: superseded
decided_by: [agent]
date: 2026-12-09
code: ['#4405']
scope:
  - packages/vercel-config/**
supersedes: []
superseded_by: 2026-12-11-gp-ui-usage-anomalies-page-at-high.md
---

# gp-ui usage anomalies are not routed to the swarm

## Decision

`packages/vercel-config` monitors gp-ui for 5xx errors and nothing else. It has
no gp-ui usage monitor, and one is not added back until Vercel's usage trigger
can filter by environment or deployment. candidate-sites keeps its own usage
monitor, at high severity.

## Context

A `usage_anomaly` trigger accepts only the metrics field, so a floor set on a
project applies to every deployment of it, previews included. gp-ui's usage
series is 92.6% preview traffic: six Playwright shards of the end-to-end suite
run against each pull-request preview and dev, 1,347,560 of the 1,455,000
requests in the 24 hours to 2026-12-09T17:00Z.

The medium floor this replaces needed 95,653 requests per quarter-hour, 22x the
busiest production quarter-hour of that day, so only a pile-up of test runs
could reach it. On 2026-12-09 twelve concurrent runs crossed three meters in
one quarter-hour and filed four Bugs tickets (ENG-11873 to ENG-11876) for
traffic no visitor generated, while that same window carried no 5xx.

## Alternatives rejected

- **Keep the medium floor.** Medium is what filed the four tickets, and the
  floor cannot see a real traffic event either: production's busiest
  quarter-hour is 4.6% of the threshold.
- **Raise the floor to high.** The largest quarter-hour of that day scored the
  same 5.7 of 10 as the incident did, so a high floor would most likely have
  stayed silent on the same event while still claiming to watch gp-ui.
- **Filter preview traffic out of the trigger.** Not available: the provider's
  `usage_anomaly` filter has no environment, deployment or branch condition.

## Consequences

Vercel still records gp-ui's usage anomalies in Observability, and Vercel's own
`ar_default` monitor still emails team owners at high severity and up. A real
gp-ui traffic event now reaches nobody through the Delegate swarm, which is the
price of removing the false paging; the 5xx monitor, which is what a visitor
actually feels, stays on gp-ui and candidate-sites at medium.

## Revisit if

Vercel lets a usage trigger filter by environment or deployment, or gp-ui's
preview traffic stops dominating its usage series.
