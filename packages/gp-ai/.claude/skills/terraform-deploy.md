---
name: terraform-deploy
description: Use when deploying a gp-ai-projects code or infra change to an environment (dev/prod), or when you need to know what a merge deploys automatically versus what needs a Terraform apply. Covers the release train's dev/prod stages and the break-glass manual apply.
---

You are deploying a change to the gp-ai services. Read this before assuming a merge
deployed your code.

## What deploys automatically vs. needs Terraform

`gp-ai.yml` builds an image per service on every push to `main`, tagged
`<service>-<sha>`. `release.yml` then applies each Terraform root pinned to that
tag — dev on merge, prod after the commit's E2E is green on dev. So:

| Component                                       | How its code goes live                                                                     | Action on a code change                |
| ----------------------------------------------- | ------------------------------------------------------------------------------------------ | -------------------------------------- |
| **A service image** (`serve/`, `hubspot_ddhq_match/`, `autopilot/`) | `gp-ai.yml`'s build matrix pushes the SHA tag; the release train's apply repoints the task definition at it | **Automatic.** Merge and let the train run. |
| **Any `*.tf` change** (IAM, SG, task def cpu/mem/env, new resources) | Terraform state, applied by the release train                                             | **Automatic.** Merge and let the train run. |
| **A new root or image**                         | Needs both a `release.yml` apply/reverify pair and an `gp-ai.yml` plan step                | Add both; `ci-check-root-coverage.sh` fails the PR if you don't. |

The release train is the only deploy path. Manual applies are break-glass.

## Break-glass apply

Run from a checkout of the **commit you mean to deploy** — `archive_file` and the
Dockerfile hash both read local source, so a stale checkout ships stale code.

```bash
git fetch origin && git reset --hard origin/main

# Bridge AWS creds into Terraform. The README says AWS_PROFILE=work, but a
# typical local setup authenticates the `default` profile via a login helper
# (~/.aws/login/). The aws CLI resolves those creds; Terraform's provider does
# not read them and fails with `No valid credential sources found` (then tries
# EC2 IMDS and times out). Per-shell, since each invocation is a fresh shell.
eval "$(aws configure export-credentials --format env)"
aws sts get-caller-identity      # expect account 333022194791

cd infrastructure/environments/<env>/<root>   # e.g. dev/serve-analyze-fargate
terraform init -input=false
terraform plan -input=false -out=tfplan       # REVIEW before applying
terraform apply -input=false tfplan
```

**Always review the plan.** A clean image-tag deploy is the task definition with
only the image (and its revision) changing. If the plan shows IAM/SG/S3/networking
changes you did not intend, STOP — your checkout has drift or other unapplied
changes; surface it before applying.

Each environment is independent state (S3 backend key `<root>/<env>/terraform.tfstate`).
Applying dev does not touch prod.

**No root refills a secret value.** `ci-plan-root.sh` runs on a role that cannot
read secret values, by design (`docs/adr/2026-10-28-gp-ai-terraform-plans-read-no-secret-values.md`),
so a plan that shows a secret value changing means the state has drifted from what
the apply role wrote — stop and investigate rather than letting the apply overwrite
a clickops value.

## Quick reference

- Image matrix and per-service Dockerfile: `.github/workflows/gp-ai.yml` (§ `Resolve Dockerfile`).
- Apply/reverify steps and their pinned tags: `.github/workflows/release.yml`.
- Root ↔ CI coverage guard: `infrastructure/scripts/ci-check-root-coverage.sh`.
- Deployed-state verification: `infrastructure/scripts/ci-verify-deployed.sh` (newest `ACTIVE` revision per RunTask family must be on the SHA).
- Provider is region-only (no hardcoded `profile`), so default creds via the bridge above work.
