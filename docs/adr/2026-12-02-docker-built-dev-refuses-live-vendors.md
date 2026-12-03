---
title: Dev and preview keep compliance vendors mocked
status: active
decided_by: [swain]
date: 2026-12-02
code: ['#4201']
scope:
  - packages/gp-api/src/shared/util/appEnvironment.util.ts
  - packages/gp-api/src/main.ts
  - packages/gp-api/deploy/index.ts
supersedes: []
superseded_by:
---

# Dev and preview keep compliance vendors mocked

## Decision

A deployed dev or preview API fails to start with `VENDOR_MODE=live`, or with
`peerly`, `vercel` or `route53` in `LIVE_VENDORS`. The startup check runs before
the server listens. Prod is untouched. Dev can still route the Scale to Win
sandbox or other unrelated vendors through `LIVE_VENDORS`.

It is gated on `IS_PROD` (`NODE_ENV=production`, which only the Docker build
pins) as well as on the non-prod deploy environment, so a local process is
untouched: `scripts/email-dev-e2e.ts` runs with
`OTEL_SERVICE_ENVIRONMENT=dev VENDOR_MODE=live` against real dev SES, and a
local server with the same env still boots.

## Context

The compliance setup evaluator was about to carry its own per-run vendor
assertion. That duplicates deployment configuration in the eval path, and
every later eval that spends money would repeat it. Dev and preview already
state the answer: mocks only, with the Scale to Win sandbox the one documented
exception.

Deployment defaults alone did not enforce that policy. A dev task or a PR
preview could still be configured to use live vendors. Failing startup keeps
that API unavailable before it can handle any request.

## Alternatives rejected

- **A per-run check in the eval path.** Puts a deployment invariant in every
  eval that touches a vendor, and leaves the rest of the deploy unprotected.
- **Logging the misconfiguration instead of throwing.** A boot that logs and
  continues reaches the live vendor anyway, and nobody reads the line.
- **Gating on `OTEL_SERVICE_ENVIRONMENT` alone.** It is `dev` on a laptop too,
  which would break the local scripts that legitimately set `VENDOR_MODE=live`
  against real dev SES.
