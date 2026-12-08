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
destructive apply. It finds every root whose `main.tf` holds a
`terraform_remote_state` block naming this root's backend key, and refuses the
apply when the plan removes an output those readers name.

IT KEYS ON OUTPUTS, NOT ON "THIS PLAN HAS A DELETE". A consumed root can and
should still delete resources its reader never touches — an SNS subscription, an
IAM policy, a log group, a replaced task definition. Refusing those would block
the ordinary cleanup that the module comments in this repo recommend, and a gate
that fires on normal work is one people route around.

**What the check covers, and what it does not.** It reads CONFIG only: a
producer cannot be emptied while another root's `main.tf` still names an output
it declares. That catches the ordinary retirement.

It does NOT catch the same-release case, and this is stated rather than papered
over: if the consumer's PR removes the read and the producer's PR empties in the
same release, HEAD names nothing and the check passes while the deployed consumer
is still reading. That remains a documented ordering rule, not an enforced one.

An earlier version also consulted each consumer's applied state to close that
gap, and was cut for making things worse. A consumer's `terraform_remote_state`
state records the producer's ENTIRE output map, not the outputs it uses, so the
gate refused removals of outputs nobody read — and unclearably, because the
reader's next refresh re-records the same map. Worse, once it fired it WEDGED
prod: `shared-infra` applies after `wait-all` on the producer batch, `wait-all`
stops on a failed apply, so the consumer never applied, its state never dropped
the read, and every later release was refused the same way. A gate whose failure
mode is "prod deploys stop until a human intervenes" is worse than the ordering
rule it enforces.

The rule remains in the docs and is the reviewer's job. What is enforced is the
common case, by a fixture test (`ci-check-consumed-root.test.sh`) in the PR job.

Removing the backend block along with the config is the one way to lose the
resources silently: with no state there is nothing to diff, so terraform plans
nothing and the objects are orphaned rather than deleted. `ci-check-root-coverage.sh`
separately fails a PR that deletes a root directory while its apply and reverify
steps remain in `release.yml`, so those come out in the same PR as the directory.

**The readers today**, so the shape is not hypothetical: `{dev,prod}/shared-infra`
read `alert-filter`, `ddhq-matcher-fargate` and (dev) `serve-analyze-fargate`, and
`{dev,prod}/autopilot-bot` reads `autopilot-agent-fargate`.

**One of those pairs applies in the same parallel batch**, and the gate cannot
help it. `prod/shared-infra` is ordered after its producers by a separate step,
but `prod/autopilot-bot` and `prod/autopilot-agent-fargate` are both
`background: true` in that batch with no ordering between them, in dev and prod
alike.

What that means in practice: emptying `autopilot-agent-fargate` IS refused by the
gate, because `autopilot-bot`'s config still names its outputs. What is not
covered is a release containing both the PR that removes that read and the PR
that empties the root: HEAD then names no reader, the gate passes, and the two
apply concurrently. The fix if it ever bites is to move `autopilot-bot` after its
producer the way `shared-infra` already is.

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
in the apply log line, not in a PR comment, and nothing pauses there.

That is tolerable in part because **every stateful resource in a prod root
carries `prevent_destroy`**: the two dedup tables (`alert-filter`,
`autopilot-bot`) and all five buckets (`agent-run-inputs`, `alb`, `case-scout`,
`ddhq-matcher-fargate`, `serve-analyze-fargate`).

**Know exactly what that buys, because it is narrower than it sounds.** Verified
against terraform rather than assumed: `prevent_destroy` refuses a REPLACE — the
rename or `for_each` key change that recreates the resource and drops its
contents — and it does so at plan time with "Instance cannot be destroyed". It
does NOT refuse a dependency destroy, and it does NOT fire when the resource
block is removed from the configuration, which is exactly what emptying a root
does. A deliberate teardown still passes. So it closes the accidental-replacement
hole and nothing else.

The rule this leaves: **a new stateful resource in a prod root gets
`prevent_destroy` in the same PR that creates it.** It stops the accident; a
deliberate teardown is a reviewed diff, which is where that decision belongs.

The consumed-root check covers exactly one other failure mode: a reader losing an
output. **It only sees readers inside Terraform.** gp-api reads three gp-ai
bucket names from its own Pulumi config — `serve-analyze-data-<env>`,
`case-scout-<env>` and the DDHQ matcher's — and `prod-gp-api` and `prod-gp-ai`
are independent jobs in `release.yml` with no ordering between them. Nothing
checks that pair, in either direction, by any mechanism. A gp-ai teardown that
empties one of those bucket-owning roots will not be stopped here, and gp-api
will not fail at deploy time either: it will keep running against a name that no
longer exists, which is the 2026-11-12 shape again.

**What actually stops it today: nothing in the release train, and very little in
AWS either.** None of the three buckets sets `force_destroy` (checked), so
terraform's delete of a bucket that still holds objects fails at the AWS call —
`BucketNotEmpty` at apply time, after the release has already gone red. That is a
failure, not a guard, and it does not protect a bucket that happens to be empty.

**And emptying a root does not trip `prevent_destroy` at all** — that block stops
a replacement, not a removal, as tested and recorded above.

The honest position is that this is a prose guarantee, and the 2026-11-12
post-mortem is what a prose guarantee looks like once it fails. It is listed here
rather than fixed because the fix is a cross-service check that reads gp-api's
Pulumi config for bucket names gp-ai owns, and building one inside a PR about
deletes is how the last nine review rounds went. If a gp-ai bucket teardown ever
matters, that check is the work: it belongs in its own PR, with its own tests, and
it should name the three buckets above rather than discovering them.

## What this makes stale in earlier records

Two merged records were written when `ci-apply-root.sh` refused any plan
containing a delete, and each says so as the reason for leaving resources in AWS
behind `removed { lifecycle { destroy = false } }`:

- `2026-11-23-the-shared-slack-notifier-is-decommissioned.md`
- `2026-11-23-gp-ai-pipeline-failures-go-to-the-swarm.md`

Their statements about the guard are now false. **They are left byte-identical
rather than edited**, per `docs/adr/AGENTS.md`: a merged record is superseded, not
rewritten, and the rule exists so a reader can trust that a record says what was
decided at the time. This record is the supersession for the guard both of them
relied on.

What changes for them in practice: the leftovers they describe — the orphaned SNS
subscriptions and invoke permissions in the alert-filter, autopilot-bot,
autopilot-agent-fargate, ddhq-matcher-fargate and serve-analyze-fargate modules,
and the dev case-scout resources — can now be taken by setting `destroy = true`
in an ordinary PR instead of waiting for an admin.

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
