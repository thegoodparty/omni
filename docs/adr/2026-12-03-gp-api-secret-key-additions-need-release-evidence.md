---
title: gp-api secret key additions need release evidence before merge
status: active
decided_by: [agent]
date: 2026-12-03
code: ['#4255']
scope:
  - .github/workflows/gp-api.yml
  - .github/workflows/release.yml
  - packages/gp-api/deploy/check-pr-secret-keys.ts
  - packages/gp-api/deploy/infra-cli.ts
supersedes: []
superseded_by:
---

# gp-api secret key additions need release evidence before merge

## Decision

The dev and prod deploys publish the key names from their existing live
secret check as separate GitHub Actions artifacts. The required gp-api PR
check looks at the latest inventory from a main push release for each
environment where the PR adds a key. It blocks the addition if the key is
absent or the inventory is unavailable. Pull requests still have no
`GetSecretValue` access. The deploy still checks the live secret.

## Context

[ENG-11830](https://app.clickup.com/t/17tnw2bnde6) blocked the release train
when a PR declared dev keys before they existed in Secrets Manager. The PR
listed the write as a merge prerequisite, but the first live check ran after
the merge. Secrets Manager's metadata API does not list the keys inside a JSON
secret value.

A release must observe a new key before its declaration can merge. The
inventory expires after seven days and cannot detect changes made after it
was published. Remove declarations and deploy before deleting live keys.

## Alternatives rejected

- **Read the secret in PR CI.** AWS returns the whole value, including keys
  unrelated to the PR. Do not grant that access.
- **Rely on PR instructions.** Review cannot infer that someone completed
  the write. It was already a documented prerequisite when #4186 merged.

## Revisit if

The write-only provisioning plan lands, or waiting for a release to observe
new keys becomes a recurring bottleneck.
