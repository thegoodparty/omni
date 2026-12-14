---
title: candidate-sites usage alerts are recorded, not filed as swarm tickets
status: active
decided_by: [agent]
date: 2026-12-14
code: ['#4522']
scope:
  - packages/vercel-config/**
supersedes: []
superseded_by:
---

# candidate-sites usage alerts are recorded, not filed as swarm tickets

## Decision

`candidate-sites-usage-anomalies` keeps its `high` floor and loses its
`-delegate-swarm` webhook link, so a usage anomaly on candidate-sites stays in
Observability and files no ticket. `ar_default` still emails the team owners at
high severity and up. The monitor itself, the 5xx monitor on both projects
(medium) and gp-ui's usage monitor (high, linked) are unchanged.

## Context

Vercel's `usage_anomaly` trigger filters on the meter name only, so a monitor's
severity floor is its one lever, and the floor scores relative lift, not volume.
candidate-sites carries about 2.9k requests an hour, mostly machine traffic, so
its largest deviations are crawls.

The same synthetic Pixel-6 crawler has walked the fleet every one to three days
since 2026-12-03: 5,405 requests in the peak quarter hour on 12-03, then 4,530,
4,213, 3,685 (ENG-11870) and 3,901 (ENG-11895). The 12-14 run — 3,283 requests
across 251 of 944 sites, all 200s, 67% cache hits, no 5xx, 3.7 minutes of
function compute — scored 11.04σ and 7.5 of 10, which is high, and filed a
ticket. Three quiet days had narrowed the baseline spread from 352 to 288, so a
burst 28% smaller than 12-03's reached a floor the larger ones did not.
ENG-11870 closed on "a larger burst pages again"; the score follows the spread,
not the burst.

## Alternatives rejected

- **Raise the floor again.** Today's crawl already outnumbers the burst
  ENG-11870 treated as an incident, so any line that admits real growth admits
  this crawl, and any line that stops this crawl hides real growth.
- **Delete the monitor, as #4405 did to gp-ui's.** Nothing would record
  candidate-sites usage for a person to read, and a real traffic event would
  reach only `ar_default`'s owner email.
- **Block the crawler at the firewall.** It spread across 11 client addresses
  behind one TLS fingerprint, and only one of the ten busiest was in 12-09's top
  ten, so an IP block or a per-address rate limit binds nothing; the busiest
  address sent about one request a second. Its only stable attribute is the
  synthetic Pixel 6 / Chrome 114 user agent, which real Chrome 114 visitors also
  send. Blocking would save 3.7 minutes of compute and could deny a visitor.

## Consequences

A genuinely large candidate-sites usage event reaches a person through
`ar_default`'s owner email rather than a swarm ticket. Alerts stay recorded in
Observability. The monitor carries `protect: true`; its link did too, and a
protected resource cannot be deleted, so the removal takes two PRs: the first
drops the link's protection, the second deletes the link.

## Revisit if

Vercel lets a usage trigger filter by environment, deployment, user agent or
path, so a rule can tell the crawler from visitors; or a candidate-sites usage
event that harmed a visitor is recorded and reaches nobody.
