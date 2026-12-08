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
