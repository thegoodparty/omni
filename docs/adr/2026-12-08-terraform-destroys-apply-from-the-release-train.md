---
title: Terraform destroys and replaces apply from the release train
status: active
decided_by: [swain]
date: 2026-12-08
code: ['#4339']
scope:
  - packages/gp-ai/infrastructure/scripts/ci-apply-root.sh
  - packages/gp-ai/infrastructure/scripts/ci-plan-root.sh
  - packages/gp-ai/infrastructure/environments/**
supersedes: []
superseded_by:
---

# Terraform destroys and replaces apply from the release train

## Decision

`ci-apply-root.sh` no longer refuses a plan containing a delete or a replace. It
applies the plan and prints it: a count line always, and the full `terraform show`
of the plan whenever either count is non-zero, so a destructive change is
readable in the job log next to the apply that made it.

Retiring a resource is therefore an ordinary PR. Empty the root's configuration,
or drop one resource from it, and the release train removes the infrastructure.
No second script, no allowlist, no console session.

## Retiring a root that another root reads

Emptying a root is ordinary only when nothing consumes it. A root whose outputs
another root reads through `terraform_remote_state` has to go in two releases,
consumer first:

1. **Remove the consumer's use of it** in one PR, and merge.
2. **Empty the producer** in the next, keeping its `backend "s3"` block.

**The order is enforced in code, not just written down here.**
`scripts/ci-check-consumed-root.sh` runs in `ci-apply-root.sh` before every
destructive apply. It derives the reader set two ways — every root whose
`main.tf` holds a `terraform_remote_state` block naming this root's backend key,
and every root whose **applied state** still records that key — and refuses the
apply when the plan removes an output those readers still name.

TWO SOURCES, because either alone has a hole. Config catches a dependency
declared but not yet applied. State catches the same-release case: if the
consumer's PR and the producer's PR merge before one release, HEAD no longer
names the key and a config-only check would pass while the deployed consumer is
still reading it — then the producer batch applies before `shared-infra` and the
Lambda dies before the rule is removed. That is the 2026-11-12 shape: treating a
merged consumer PR as proof the deployed side is compatible.

IT KEYS ON OUTPUTS, NOT ON "THIS PLAN HAS A DELETE". A consumed root can and
should still delete resources its reader never touches — an SNS subscription, an
IAM policy, a log group, a replaced task definition. Refusing those would block
the ordinary cleanup that the module comments in this repo recommend, and a gate
that fires on normal work is one people route around.

A prose-only rule is what the 2026-11-12 post-mortem found after it failed, so
the rule has a mechanism and a fixture test
(`ci-check-consumed-root.test.sh`) that runs in the PR job.

Removing the backend block along with the config is the one way to lose the
resources silently: with no state there is nothing to diff, so terraform plans
nothing and the objects are orphaned rather than deleted. `ci-check-root-coverage.sh`
separately fails a PR that deletes a root directory while its apply and reverify
steps remain in `release.yml`, so those come out in the same PR as the directory.

**The readers today**, so the shape is not hypothetical: `{dev,prod}/shared-infra`
read `alert-filter`, `ddhq-matcher-fargate` and (dev) `serve-analyze-fargate`, and
`{dev,prod}/autopilot-bot` reads `autopilot-agent-fargate`.

**Why the order is not optional.** Prod `shared-infra` reads
`lambda_function_arn` and `lambda_function_name` from `alert-filter` and
`ddhq-matcher-fargate` state to build an ALB target group, attachment, invoke
permission and listener rule, using direct `.outputs.*` access with no `try()`.
It applies in the same job, after those roots. Empty a producer in one release
and three things break at once: its apply destroys the live Lambda, the ALB rule
is left forwarding to a target group whose function no longer exists, and
`shared-infra`'s plan then fails on the missing output attribute — which blocks
every later prod gp-ai release, not just the retired root's.

**Prod is not planned at PR time.** `gp-ai.yml` plans dev roots only; prod roots
are re-planned after their apply. So a prod destroy or replace is first visible
in the apply log line, not in a PR comment. This decision accepts that rather
than adding a prod plan job: the review for a prod teardown is the PR itself and
the apply log beside it. The consumed-root check above is what makes that
acceptable, because the one case where the log is too late is now refused
before the apply instead of reported after it.

## Context

The guard read: "Destroys and replaces never apply unattended... the operator
reads the plan and applies by hand." The first half is enforceable; the second
was never true. Nobody reads a terraform plan inside a CI log, and the PR-time
plan comment shows counts, which is not a review — so the guard bought no
scrutiny while making one ordinary operation impossible.

What it actually cost, twice:

- **The shared Slack notifier teardown** (`2026-11-23`) had to drop its orphaned
  subscriptions and invoke permissions from state with `removed { destroy = false }`
  and leave a human to delete them. That ADR records the workaround as the plan.
- **The alert filter teardown** is the same shape, larger. Twelve resources in
  one root and four ALB objects in another could not be removed by the train at
  all, which forced a bespoke destroy script with its own hardcoded allowlist,
  account check and plan verification — several hundred lines duplicating safety
  terraform already has, written only to get around a `fail` on a non-zero count.

A guard that has to be routed around by hand every time it matters is not a
control. It is a standing invitation to delete things in the console, which is
the one path with no plan, no diff and no record.

## Alternatives rejected

- **Allow deletes only for roots carrying a committed allowlist of addresses.**
  Keeps a second description of every retired root in the repo, and the file
  rots. The plan is already the description of what will happen.
- **Require a label or a `vars` switch to permit a destructive apply.** The
  switch becomes the thing people flip when the train is blocked, and it says
  nothing about which resources are affected.
- **Keep the guard and destroy from a separate workflow.** Moves the problem.
  The workflow still needs its own allowlist, because it is still not reading
  the plan.

## Revisit if

A destructive apply lands that nobody meant. The answer then is a check that
reads the plan for the resource types that cannot be recreated (buckets with
objects, tables with data, anything holding state) rather than a blanket refusal
of every delete — which is what this record replaces.
