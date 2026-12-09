terraform {
  required_version = ">= 1.7.0"

  required_providers {
    aws = {
      source  = "hashicorp/aws"
      version = "~> 6.0"
    }
  }

  backend "s3" {
    bucket       = "goodparty-terraform-state-us-west-2"
    key          = "ddhq-matcher-fargate/prod/terraform.tfstate"
    region       = "us-west-2"
    use_lockfile = true
    encrypt      = true
  }
}

provider "aws" {
  region = "us-west-2"

  default_tags {
    tags = {
      Project = "ddhq-matcher"
    }
  }
}

# THIS ROOT IS BEING RETIRED, and an empty configuration is how that happens.
#
# `terraform apply` against a config that declares nothing destroys every managed
# object in this state. The state file is the only list of what goes, so there is
# no second copy here to drift from it, and this file deliberately does not
# re-list them: the S3 output bucket, its encryption/versioning/lifecycle/public
# access settings, the log group, the two CloudWatch alarms, the three IAM roles
# with their policies, the security group, the task definition, the ECS cluster,
# the Lambda trigger and its role and policy, the failures SNS topic with its
# policy and subscribers, and the EventBridge rule and target.
#
# THE backend BLOCK AND THE provider BLOCK STAY, and neither is cosmetic:
#
#   * without `backend "s3"` there is no state to diff, terraform plans nothing,
#     and those resources are silently ORPHANED instead of destroyed — they keep
#     running, invisible to terraform and to anyone reading the config;
#   * without `provider "aws"` the destroy would run in whatever region the
#     runner defaults to, against resources that live in us-west-2.
#
# PRECONDITION, and it cannot be checked from this file: terraform reads a
# bucket's `force_destroy` from STATE at destroy time, not from any configuration
# in the apply that destroys it. The flag should therefore already be true in
# this root's state, written by the release-train apply of the PR that pulled the
# matcher off the ALB.
#
# If that apply has not run, ci-apply-root.sh refuses this destroy rather than
# letting it halt on BucketNotEmpty with the cluster, Lambda and SNS topic already
# gone. That guard has two exits, and only one of them survives the PR that
# deletes this directory:
#
#   1. apply a release that still instantiates the module, which writes the flag;
#   2. empty the bucket, all versions AND delete markers, after which the guard
#      lets the delete through. This is the durable one.
#
# Check the flag directly before merging:
#
#   terraform -chdir=<this root> state pull \
#     | jq -r '.resources[] | select(.type=="aws_s3_bucket")
#              | .instances[].attributes.force_destroy'
#
# The next PR deletes this directory and the step names that deploy it. The
# directory has to outlive the destroy by one release, because
# ci-check-root-coverage.sh fails a root directory with no apply step and an
# apply step whose directory is gone.
