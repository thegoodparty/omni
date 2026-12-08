---
title: Test mode runs only on non-prod deploys
status: active
decided_by: [tomer-tgp]
date: 2026-12-08
code: ['#4360']
scope:
  - packages/gp-api/src/testMode/**
  - packages/gp-webapp/app/dashboard/shared/testMode/**
supersedes: []
superseded_by:
---

# Test mode runs only on non-prod deploys

## Decision

`canUseTestMode` requires `IS_NON_PROD_DEPLOY`, so every Test mode route
403s in prod and `GET /v1/test-mode/access` answers `allowed: false`, which
hides the sidebar item. Test organizations put staff into arbitrary product
states, and in prod those states land in analytics next to real users. Keeping
the tool on dev and preview keeps prod data clean and keeps the testing tool
apart from the product.

## Context

The staff test mode TDD (ClickUp doc `2ky4jq2q-145653`) shipped Test mode to
prod behind a flag so the team could iterate. Exclusions kept test orgs out of
HubSpot, eligibility and agent dispatch, but not out of product analytics.
`IS_NON_PROD_DEPLOY` is a fail-closed allowlist (`preview`, `dev`): an unset
or unexpected deploy env denies.

## Alternatives rejected

- Filter test orgs out of every analytics event in prod: each new event would
  need the filter, and one missed event pollutes the data.
- `!IS_PROD_DEPLOY`: an unset or misspelled env would open Test mode in prod.

## Revisit if

Staff need a prod-only state (real vendor approvals, real people data) that
dev cannot reproduce, and analytics can exclude test orgs at the source.
