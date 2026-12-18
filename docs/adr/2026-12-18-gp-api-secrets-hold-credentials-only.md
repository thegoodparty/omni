---
title: GP_API_DEV and GP_API_PROD hold credentials only; everything else is a task-definition env var
status: active
decided_by: [swain]
date: 2026-12-18
code: ['#4680']
scope:
  - packages/gp-api/deploy/**
supersedes: []
superseded_by:
---

# GP_API_DEV and GP_API_PROD hold credentials only; everything else is a task-definition env var

## Decision

A key in `GP_API_DEV` or `GP_API_PROD` must be a credential. Hostnames, URLs,
bucket names, vendor account and warehouse ids, Slack channel and user ids,
publishable keys, feature flags and numeric settings live in
`environmentVariables` in `packages/gp-api/deploy/index.ts`, where they are
visible in the task definition, and are in the secret nowhere.

The rule is enforced where the secret is read: `infra-cli.ts` already warns
about keys the secret holds that `gp-api-secret-keys.ts` does not declare, and
a key removed from that list is no longer injected. Ctrl+F a value in the task
definition rather than opening Secrets Manager.

## Context

After the December 2026 Grafana Pyroscope leak every key in both secrets was
audited. Of 106 keys, 52 were not secrets: 31 that code reads (all Slack
channel ids, the contentful space id, the Databricks hostname and warehouse
path, `CLERK_PUBLISHABLE_KEY`, `PUBLIC_API_URL`, several boolean flags) and 21
that nothing reads at all. Carrying them in Secrets Manager put
non-credentials in the one place that needs an admin to change and a break-glass
to read, and made "what is exposure if this leaks" impossible to answer by
looking at the secret.

## Alternatives rejected

- **Leave them and document which are not sensitive.** The secret stays a mix,
  so every future audit repeats this work and every reader has to classify by
  hand.
- **Move them to Pulumi config (`pulumi config set`).** Config lives in the
  stack file and in Pulumi state; the task definition already carries plain
  env vars, and `index.ts` holds other non-secret values the same way.

## Revisit if

A non-secret value needs to differ per stack without a code change, or the task
definition's size approaches the ECS 8 KB env limit. The 31 moved keys add about
900 bytes on top of 85 existing env vars.
