---
title: Advisory PR reviewers run from the trusted base in Omni
status: active
decided_by: [agent]
date: 2026-12-17
code: [] # Set to the implementation PR when opened.
scope:
  - .github/workflows/pr-review.yml
  - packages/pr-review/**
supersedes: []
superseded_by:
---

# Advisory PR reviewers run from the trusted base in Omni

## Decision

Use a dedicated trusted-base GitHub Actions workflow and an Omni-local AI SDK
runner. The workflow supplies pinned PR base and head SHAs as data, never
checking out or executing the head. Store the versioned result in an Actions
artifact and surface the current revision in one advisory PR comment. Human-
confirmed corrections live as versioned case data alongside the reviewer.

Use the native Claude Messages API on Bedrock, following gp-api's US
inference profile and SigV4 setup. GitHub OIDC assumes Omni's existing
trusted-main deploy role with an inference-only session policy. Pass the
temporary session credentials only to the reviewer process, without the
OIDC request token. Manual smoke evals use the same workflow and credentials
from `main`. A local replay uses the same Bedrock adapter, signed by the
developer's existing AWS credential chain.

## Context

The design system reviewer needs the Omni styleguide and rulebook and must be
able to review PRs that change the reviewer itself. It uses a model credential
and a PR comment token. The pilot needs linked results and a reviewable feedback
loop to measure both false blocks and misses before considering a merge gate.

## Alternatives rejected

- Extend Delegate's required reviewer: this couples an advisory experiment and
  its Omni-specific rules to the merge gate and its deployment lifecycle.
- Run the workflow from the PR revision: that would let the change under review
  modify executable code in the credentialed job.
- Call Anthropic directly: this needs a stored provider key in CI. Bedrock
  gives the workflow short-lived credentials and uses the same inference
  route as the deployed gp-api Claude models.
