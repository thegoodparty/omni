---
title: A by-design read shed is marked on its completion line and paged once, not per route
status: superseded
decided_by: [agent]
date: 2026-12-08
code: ['#4346', '#4362']
scope:
  - packages/gp-api/deploy/components/alerting/**
  - packages/gp-api/src/observability/logging/logger-module.ts
  - packages/gp-api/deploy/components/alerts.ts
supersedes: []
superseded_by: 2026-12-17-read-cap-pages-on-persistence-not-volume.md
---

# A by-design read shed is marked on its completion line and paged once, not per route

## Decision

The election read cap's refusal (`503` + `Retry-After`, "come back later") is not
a route error, and the alerting layer now knows that from the answer itself
rather than from a status code. Two things change, and both depend on the other.

The `Request completed` line carries the reply's `Retry-After` as
`response_retryAfter`, written by the pino response serializer in
`logger-module.ts`, and both generated route rules exclude it
(`response_retryAfter = ""`). A real `503` from the same routes still pages on its
first occurrence, and `HttpExceptionFilter` remains the only writer of
`Retry-After` in the service — so the invariant is "a reply that tells the caller
when to come back is not a fault", not "these status codes are quiet".

A second rule, `machine-read-shed`, counts the cap's own refusal line across every
route with no route label, over ten minutes, evaluated every ten minutes, and
pages above 1,500 refusals. One crawl wave is one page.

## Context

On 2026-12-08 a gp-marketing crawl wave (594 refusals on 11 routes between
09:53Z and 10:02Z) fired the per-route `route-errors` rule once per route: eleven
prod pages for behaviour working as designed. Those refusals were 91% of the 652
lines the same routes logged in 24 hours, so no volume floor separates the shed
from the faults it buries, and excluding `503` outright would hide every real
server error. The refusal and the fault arrived on the same counted line with the
same status, and the rule's only lever was to page on everything or nothing
(ENG-11848).

## Alternatives rejected

- **Rule shape only: give the eight cap-gated controllers the ratio-with-floor
  shape already used for the two public controllers.** No code change, but it
  loses single-error detection on exactly the routes the cap gates, which is the
  property the estate deliberately keeps (one qualifying error pages, within a
  minute).
- **Exclude `503` from the generated rules.** Same loss, for every route, not
  just the gated ones.
- **A volume floor on the per-route rules.** Measured above: the wave is the
  volume, so any floor that hides it also hides a real single error.
- **Exclude refusals by caller (`user = "vercel:gp-marketing:production"`).** Hides
  a genuine 500 the crawl itself hits, which is the case the alert exists for.
- **Rely on the exception line instead of the completion line.** Loki cannot join
  the two, so the refusal's identity has to be on the line the rule already counts.

## Revisit if

Anything but the read cap starts answering with `Retry-After` (it would be
silently excluded from the route rules), or a third shed wave shows the 1,500
floor is wrong: the floor is one observation of a benign wave and one of a harmful
one, and `routeShedAlerts` asks for the next wave's peak to be recorded there.

Two couplings are worth knowing before anyone moves this. The mark reaches the
completion line through `res.getHeaders()` on the raw response, which is the same
seam `response.bytes` has always used: it needs a plugin to have written the header
before Fastify flushes it, and `@fastify/helmet` does that in every real boot (a
bare Fastify app logs no `retryAfter`), so the field is verified in prod, not in a
unit test. And the hand-written `public-person-profiles-error-ratio`, the one
hand-written 5xx rule on a cap-gated controller, applies the same mark to both
halves of its ratio (ENG-11850): a refused read is neither a failure nor a lookup
the route tried to serve, so it is out of the denominator as well as the
numerator, where it would otherwise dilute real errors arriving with a wave. It
was replayed against prod before the change by joining each `Machine read
refused` line to its completion line by `requestId`, since no line carries the
mark until this deploys. The cost is that a wedged cap refusing every machine
read is now visible only to `machine-read-shed`, above its floor.
