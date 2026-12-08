# The gp-ai-projects image repository's retention policy.
#
# WHY THIS IS A MODULE AND NOT an aws_ecr_lifecycle_policy in one root:
# gp-ai-projects is the one resource here with no environment dimension. It used
# to be managed manually in the console, and its lifecycle policy was applied by
# hand alongside that — which is why the repository had 5,300 images and 11 TiB
# when this module was written, growing about 20 GiB a day, while the four
# policies an engineer had added by hand named services that no longer existed
# and missed the two that did.
#
# The repository stays console-managed (six roots look it up with
# `data.aws_ecr_repository`, so no root owns its existence). What a root CAN own
# is its retention, and prod/shared-infra does, because that root already holds
# the account-wide resources no single environment owns: the shared ALB and its
# Route53 records.
#
# The rules live in lifecycle-policy.json rather than in HCL so the exact
# document that reaches AWS is the one in this file, reviewable as JSON diff,
# with no interpolation between the two.
#
# WHY THE DESCRIPTIONS ARE SHORT, and where the reasoning went. ECR caps each
# rule's `description` at 255 characters and rejects the whole policy otherwise
# — `InvalidParameterException: ... is too long (length: 578, maximum allowed:
# 255)` — which failed prod/shared-infra's apply on 2026-12-08 and blocked every
# later prod gp-ai release. Three rules carried their full rationale inline and
# were 578, 302 and 261 characters. The numbers and the reasoning are load
# bearing, so they moved here rather than being deleted.
#
# The depth figures are a STALL BUDGET, not a rollback budget. gp-ai.yml pushes
# one image per main commit and the release train pins the newest; a frozen or
# failing train leaves prod on an older tag while new ones keep arriving, and
# nothing caps that stall. So the count is how long prod may sit on an old SHA
# before its pinned image expires and the next task launch fails with
# CannotPullContainerError. 400 autopilot-agent images is the base variant and
# its Playwright sibling interleaved (about 200 each, about 10 days of main
# pushes); one rule covers both because `autopilot-agent-` is a prefix of
# `autopilot-agent-playwright-` and ECR rejects duplicate prefixes in one
# storage class. 300 serve-analyze and 300 ddhq-matcher are each about 18 days.
# ddhq-matcher has not run since 2026-04 but gp-ai.yml still pushes it per main
# commit and a prod task definition pins the newest, so its depth is the same
# stall budget rather than a measure of use.
#
# `ci-check-ecr-retention.sh` enforces the 255 limit now, so this cannot silently
# regress.

variable "repository_name" {
  description = "Name of the console-managed ECR repository whose retention this owns."
  type        = string
  default     = "gp-ai-projects"
}

# Read-only, so a destroyed root cannot take the repository with it. Removing
# this module must leave every image in place; deleting 5,300 images is not
# something a plan should be able to do because a root was retired.
data "aws_ecr_repository" "this" {
  name = var.repository_name
}

# The only resource this module manages: the repository's retention, never the
# repository.
resource "aws_ecr_lifecycle_policy" "this" {
  repository = data.aws_ecr_repository.this.name

  policy = file("${path.module}/lifecycle-policy.json")
}

output "repository_arn" {
  value       = data.aws_ecr_repository.this.arn
  description = "ARN of the repository whose retention this manages."
}
