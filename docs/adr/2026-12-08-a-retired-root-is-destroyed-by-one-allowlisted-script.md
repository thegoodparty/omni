---
title: A retired root is destroyed by one allowlisted script in the release train
status: active
decided_by: [swain]
date: 2026-12-08
code: ['#4338']
scope:
  - packages/gp-ai/infrastructure/scripts/ci-destroy-root.sh
  - packages/gp-ai/infrastructure/teardown/**
  - packages/gp-ai/infrastructure/environments/**
  - .github/workflows/release.yml
supersedes: []
superseded_by:
---

# A retired root is destroyed by one allowlisted script in the release train

## Decision

`ci-apply-root.sh` refuses every plan containing a delete or a replace, and it
keeps doing that. A retired root is destroyed instead by
`ci-destroy-root.sh`, which runs from the same release train and is the only
thing in this repo that may delete infrastructure unattended.

It is not a destroy switch. The root, the state keys, the account, the region
and every address that may be destroyed are hardcoded in the script's own
`case` arm; there is no argument or environment variable that widens them. It
runs `terraform destroy` and never `terraform apply`, plans with `-destroy`,
refuses any plan containing a create or an update, and applies the saved
planfile it just checked.

The root itself (`infrastructure/teardown/<name>/`) declares no resources. An
empty configuration plus `-destroy` means "delete every managed object in this
state", so the state file is the only list of what goes and there is no second
copy in the repo to drift. It lives outside `environments/` on purpose: everything
there is assumed to be an apply root, and `ci-check-root-coverage.sh` fails a PR
that adds one without an apply step — which is exactly the step a teardown root
must never have.

## Context

Destroying anything was impossible from CI. The guard in `ci-apply-root.sh` is
correct — nobody reads an unattended destroy plan — but it left the alert
filter's retirement with no automated path. The alternative was deleting eleven
Lambda-side objects and four load-balancer objects through the console, which is
how a teardown gets half done and leaves an orphan that nothing owns.

The four load-balancer objects made this harder than a single root. They live in
`shared-infra/prod` because that root builds the ALB, so neither root could
delete them: shared-infra's apply refuses deletes, and the filter's root does not
hold them. Adopting them into a teardown root does not work either — terraform
`import` blocks are ignored by `-destroy`, verified locally, so a second root
can never see them. So the script runs `-target` destroys against shared-infra's
own state, naming exactly four addresses and nothing else.

**Order is load-bearing.** The teardown step runs before `apply prod/shared-infra`.
The same commit stops declaring those four objects in shared-infra, using
`removed { lifecycle { destroy = false } }`. If the apply ran first it would
forget them — out of state, still in AWS — and the destroy, which finds its
targets by address in that state, would have nothing to delete. Running the
destroy first empties them while they are still declared, and the apply that
follows simply finds the addresses already gone.

## Alternatives rejected

- **Let `ci-apply-root.sh` allow deletes for one flagged root.** One flag in a
  shared script is one typo from every root accepting deletes.
- **A general `terraform destroy` job.** No allowlist, no account check, and the
  same job could be pointed anywhere.
- **Import the four objects into the teardown root.** Imports do not run on
  `-destroy`; the plan comes back empty and the objects are silently left behind.
- **Delete them in shared-infra's apply with `destroy = true`.** `ci-apply-root.sh`
  refuses the plan, so the release would fail rather than the teardown working.
- **Delete them by hand once.** The step this replaces, and the one that leaves
  the next teardown in the same position.

## Revisit if

A second feature is retired. Adding it is a new `case` arm and a new teardown
root — if that starts to feel like duplication, the answer is a stricter shared
shape for the arm, not a flag that turns the allowlist off.
