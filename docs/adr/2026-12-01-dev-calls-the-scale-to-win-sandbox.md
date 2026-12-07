---
title: Dev calls the Scale to Win sandbox; prod holds no S2W keys yet
status: superseded
decided_by: [tomer-tgp]
date: 2026-12-01
code: ['#4186']
scope:
  - packages/gp-api/src/shared/util/appEnvironment.util.ts
  - packages/gp-api/deploy/index.ts
  - packages/gp-api/deploy/gp-api-secret-keys.ts
  - packages/gp-api/src/vendors/scaleToWin/**
  - packages/gp-api/src/vendors/vendorDriftProbe.service.ts
supersedes: []
superseded_by: 2026-12-07-prod-calls-the-scale-to-win-main-account.md
---

# Dev calls the Scale to Win sandbox; prod holds no S2W keys yet

## Decision

gp-api on dev calls the real Scale to Win API with the sandbox account's
keys. Every other vendor on dev stays mocked. The switch is `LIVE_VENDORS`, a
comma list of vendor names that gp-api reads only when
`OTEL_SERVICE_ENVIRONMENT` is `dev`; dev sets it to `scaleToWin`.
`VENDOR_MODE` stays `mock` on dev, so `VENDOR_CRONS_ENABLED` stays true and
the `s2wPanelWaveSweep` schedule keeps running there. The three S2W keys live
in `GP_API_DEV` only. Previews, local runs and tests use the in-process
mock. Prod holds no S2W keys until the main account has API access.

## Context

On 2026-11-24 we decided dev would never call Scale to Win: the client was
mock-only outside prod and the keys were prod-only. That decision lived in
`src/vendors/scaleToWin/AGENTS.md`, not in an ADR. On 2026-12-01 Scale to Win
said API access is not enabled on the main account, and offered a sandbox
account to build against. Building end to end has to happen there first.

## Alternatives rejected

- **`VENDOR_MODE=live` on dev.** Turns Peerly, CallHub, Vercel, Route53 and
  SES live on dev too, and closes `VENDOR_CRONS_ENABLED`, which stops the
  sweep we need to test.
- **A Scale to Win specific flag.** Works, but the next vendor that gets a
  sandbox would add another one. One list keyed by the vendor names
  `vendorBaseUrl` already takes costs no more.
- **Sandbox keys on preview too.** A preview runs any open pull request's
  code, and the sandbox has a single shared rate limit.

## Revisit if

Scale to Win enables API access on the main account. Prod then gets the main
account's keys, and dev can keep the sandbox or move back to the mock.
