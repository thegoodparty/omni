---
title: gp-ui usage anomalies page the swarm at high severity
status: superseded
decided_by: [swain]
date: 2026-12-11
code: ['#4405']
scope:
  - packages/vercel-config/**
supersedes: [2026-12-09-gp-ui-usage-anomalies-are-not-monitored.md]
superseded_by: 2026-12-30-gp-ui-usage-alerts-do-not-file-tickets.md
---

# gp-ui usage anomalies page the swarm at high severity

## Decision

`packages/vercel-config` keeps a gp-ui usage monitor linked to the Delegate
swarm webhook, and its floor is `high`. It is not deleted, and it does not go
back to `medium`. candidate-sites keeps the same high floor, and the 5xx error
monitor on both projects stays at medium.

## Context

Vercel's `usage_anomaly` trigger accepts only the metrics field, so a floor set
on a project applies to every deployment of it, previews included. gp-ui's
usage series is 92.6% preview traffic: six Playwright shards of the end-to-end
suite run against each pull-request preview and dev, 1,347,560 of the 1,455,000
requests in the 24 hours to 2026-12-09T17:00Z.

At `medium` on 2026-12-09, twelve concurrent test runs crossed three meters in
one quarter-hour and filed four Bugs tickets (ENG-11873 to ENG-11876) for
traffic no visitor generated, while that window carried no 5xx. The floor that
made it reachable was 95,653 requests per quarter-hour, 22x the busiest
production quarter-hour of that day, so the alert could not have come from
visitors either.

#4405 answered that by deleting the monitor, leaving gp-ui's usage unmonitored
altogether. Raising the floor keeps the monitor watching at the bar Vercel's own
`ar_default` already pages at, and the swarm ticket is what turns that into a
ticket.

## Alternatives rejected

- **Delete the monitor (what #4405 did).** Nothing watches gp-ui's usage again
  until Vercel offers a preview filter, so a real traffic event reaches only the
  owner emails `ar_default` sends, not a ticket anyone is on rotation for.
- **Keep the medium floor.** Medium is what filed the four tickets, and it
  cannot see a real traffic event either: production's busiest quarter-hour is
  4.6% of the threshold.
- **Filter preview traffic out of the trigger.** Not available: the provider's
  `usage_anomaly` filter has no environment, deployment or branch condition.

## Consequences

A CI pile-up that scores high still files a ticket, which is the false positive
that remains; it should be rarer, because reaching high takes a much larger
swarm-wide burst than reaching medium did. A gp-ui traffic event large enough to
score high reaches the swarm, and `ar_default`'s owner emails fire on the same
bar rather than the swarm ticket being the only route. Usage alerts below high
are still recorded in Observability.

## Revisit if

Vercel lets a usage trigger filter by environment or deployment, or a high
severity CI pile-up files a ticket again.
