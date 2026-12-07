---
title: Prod calls the Scale to Win main account; dev keeps the sandbox
status: active
decided_by: [tomer-tgp]
date: 2026-12-07
code: ['#PRNUM']
scope:
  - packages/gp-api/src/shared/util/appEnvironment.util.ts
  - packages/gp-api/deploy/index.ts
  - packages/gp-api/deploy/gp-api-secret-keys.ts
  - packages/gp-api/src/vendors/vendorDriftProbe.service.ts
  - packages/gp-api/src/vendors/scaleToWin/**
supersedes: [2026-12-01-dev-calls-the-scale-to-win-sandbox.md]
superseded_by:
---

# Prod calls the Scale to Win main account; dev keeps the sandbox

## Decision

Prod holds the main account's three S2W keys in `GP_API_PROD` and copies the
main account's seven zone templates. Dev keeps the sandbox account's keys in
`GP_API_DEV`, its `LIVE_VENDORS=scaleToWin` switch and the sandbox's
templates. `templates.config.ts` picks the set by `IS_PROD_DEPLOY`. Previews,
local runs and tests stay on the in-process mock with no keys. Prod still
sends no panel wave through the API until `S2W_PANEL_WAVE_API_ENABLED` and the
`serve-panel-wave-agent` flag turn it on.

## Context

Scale to Win enabled API access on the main account on 2026-12-07, which was
the earlier record's "Revisit if". The sandbox run proved copy, load, the skip
counts and the stop path; preview, start and send need `campaigns:send`, which
only the main account's key holds. The main account's templates were copied
from the team's own `{Serve-Civic Panel} TEMPLATE test`, so they keep its
response scripts.

## Alternatives rejected

- **Move dev back to the mock.** Dev would lose the one place the real API is
  exercised before prod.
- **Point dev at the main account too.** Dev's sweep would build real
  campaigns in the account staff send from, and dev's test data would reach
  it.
- **Template ids from an env var.** Seven ids per environment in a secret or
  task definition, with no review, for values that are not secret.

## Revisit if

Scale to Win retires the sandbox, or prod needs templates per organization.
