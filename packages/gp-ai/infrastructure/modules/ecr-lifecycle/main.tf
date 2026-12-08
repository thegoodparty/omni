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
# A description is a console hint, not documentation. AWS caps one at 255
# characters and rejects the whole policy at apply time when any is longer, a
# limit neither terraform validate nor plan enforces. The counts themselves are
# argued in docs/adr/2026-12-07-gp-ai-projects-retention-is-terraform.md, the
# module reaches AWS as this file and nothing else, and
# ci-check-ecr-retention.sh fails a description over the cap.
#
# One rule covers both autopilot variants: `autopilot-agent-` is a prefix of
# `autopilot-agent-playwright-`, and ECR rejects two rules with overlapping
# prefixes in the same storage class.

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
