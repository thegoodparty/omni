---
title: gp-ai-projects retention is Terraform, and every built prefix has a rule
status: active
decided_by: [agent]
date: 2026-12-07
code: ['#4336']
scope:
  - packages/gp-ai/infrastructure/modules/ecr-lifecycle/**
  - packages/gp-ai/infrastructure/environments/prod/shared-infra/**
  - .github/workflows/gp-ai.yml
  - packages/gp-ai/infrastructure/scripts/ci-check-ecr-retention.sh
---

# gp-ai-projects retention is Terraform, and every built prefix has a rule

## Decision

The `gp-ai-projects` ECR repository's lifecycle policy is Terraform, in
`modules/ecr-lifecycle`, instantiated by `prod/shared-infra`. The repository
itself stays console-managed; only its retention is code. Every tag prefix
`gp-ai.yml` builds has a rule, and the policy is the one place retention is
decided.

`prod/shared-infra` owns it because that root already holds the account-wide
resources no single environment owns (the shared ALB, its Route53 records).
Retention has the same shape: one repository, one policy, no dev/prod split.

A count must exceed one release's worth of pushes for any prefix still being
built, and the number is a **stall budget, not a rollback budget**. `gp-ai.yml`
rebuilds every service on every main push and the release train pins the newest
tag on the prod task definition, so N images is N pushes of tolerance for prod
sitting on an old SHA. Nothing caps that stall: `vars.PROMOTION_FROZEN` has no
time limit, and a failing train can leave prod behind indefinitely. If the pinned
tag falls out of the newest-N window, ECR expires it and the next task launch
fails with `CannotPullContainerError` on the live serve-analyze path.

So the live prefixes keep 19 days of pushes (`serve-analyze-`, `ddhq-matcher-`
at 300) and autopilot keeps 11 (400 across both variants). The first version of
this policy kept 5 `ddhq-matcher-` images — about 30 hours — which a review
correctly refused.

`ci-check-ecr-retention.sh` fails the PR that adds a service to the build matrix
without a rule covering its prefix, and fails one that shrinks a live prefix
under 100 images.

## Context

The policy was applied by hand in 2026, and drifted from reality. When this
change was written the repository held 5,304 images and 11.5 TiB, growing about
20 GiB a day at roughly $700/month of storage. The hand-written rules kept 300
of `broker-`, `pmf-engine-`, `serve-analyze-`, `ddhq-matcher-` and
`engineer-agent-` — three of those services were torn down, and two of the four
services still building (`autopilot-agent`, `autopilot-agent-playwright`) had no
rule at all, which is where the growth came from.

Nothing connected the workflow that builds images to the policy that expires
them, so adding a service silently added an unbounded prefix.

## Alternatives rejected

- **Managing the repository in Terraform too.** Six roots resolve it with
  `data.aws_ecr_repository` precisely so no root owns its existence. Making one
  root own it invites a plan that replaces or deletes it, and takes every image
  in the account with it.
- **A new root of its own.** `environments/<env>` is keyed by environment, and
  this resource has none. A root under neither env breaks
  `ci-check-root-coverage.sh`, which enumerates those two directories and
  expects an apply and a reverify step for each.
- **Expiring only by age.** gp-ai.yml rebuilds all four services on every main
  push, so age and count are interchangeable here; count is what the existing
  hand-written rules used, and it makes the surviving stall window a number
  someone can read off the policy.
- **A mutable `<service>-deployed` tag that no rule matches.** It would keep the
  image prod runs, but only while the train is running well enough to move the
  tag. The failure mode this protects against is precisely the train not running,
  so it would be absent exactly when it is needed. Sizing the windows is the
  version that fails safe.
- **A smaller autopilot count.** 30 per variant is under two days at 21 builds a
  day, which is shorter than the window the ECS circuit breaker needs to revert a
  crash-on-boot. 200 catches both variants together (~100 each, 5.3 days).
- **Expiring the torn-down services entirely.** A prefix nothing builds could be
  dropped to zero, but pmf-engine, broker and engineer-agent keep five images
  each on purpose: the teardowns were recent, and five is the rollback if one
  turns out to have been wrong. They cost 42 GiB between them.

## Revisit if

A service starts building images outside `gp-ai.yml`, or a prefix needs a
different retention from everything built alongside it.
