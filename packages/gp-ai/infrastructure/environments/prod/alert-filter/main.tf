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
    key          = "alert-filter/prod/terraform.tfstate"
    region       = "us-west-2"
    use_lockfile = true
    encrypt      = true
  }
}

provider "aws" {
  region = "us-west-2"

  default_tags {
    tags = {
      Project = "alert-filter"
    }
  }
}

# THIS ROOT IS BEING RETIRED, and an empty configuration is how that happens.
#
# `terraform apply` against a config that declares nothing destroys every managed
# object in this state — all twelve, in one release. The state file is the only
# list of what goes, so there is no second copy here to drift from it, and this
# file deliberately does not re-list them.
#
# THE backend BLOCK AND THE provider BLOCK STAY, and neither is cosmetic:
#
#   * without `backend "s3"` there is no state to diff, terraform plans nothing,
#     and the twelve resources are silently ORPHANED instead of destroyed — they
#     keep running, invisible to terraform and to anyone reading the config;
#   * without `provider "aws"` the destroy would run in whatever region the
#     runner defaults to, against resources that live in us-west-2.
#
# What it removes: the Lambda (alert-filter-prod), its IAM role and two policies,
# the log group and metric filter, the two CloudWatch alarms, the dedup table,
# and the failures SNS topic with its policy. Nothing else reads any of them —
# the ALB route that did was removed in the previous PR.
#
# The next PR deletes this directory and the two step names that deploy it. The
# directory has to outlive the destroy by one release, because
# ci-check-root-coverage.sh fails a root directory that has no apply step and an
# apply step whose directory is gone.
