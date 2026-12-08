terraform {
  # >= 1.7 for `use_lockfile`, which every backend in this repo uses.
  required_version = ">= 1.7.0"

  required_providers {
    aws = {
      source  = "hashicorp/aws"
      version = "~> 6.0"
    }
  }

  # NO RESOURCE BLOCKS, ON PURPOSE, and that is the whole design.
  #
  # `terraform destroy` against a configuration that declares nothing means
  # "delete every managed object in this state". The state file is therefore the
  # only list of what gets removed, and there is no second copy of that list in
  # this repo to drift away from it. A root that re-declared the resources would
  # have to keep them identical to the module it is deleting forever, and the
  # day it drifted the destroy would either revert a change or fail.
  #
  # WHAT THAT COSTS: a plain `terraform apply` here deletes the same things, so
  # this directory is only ever driven by `scripts/ci-destroy-root.sh`, which
  # refuses to run anything but a checked `-destroy` plan. Nothing else points
  # at it.
  #
  # IT IS NOT UNDER environments/, deliberately. Everything in there is assumed
  # to be an apply root, and ci-check-root-coverage.sh fails any PR that adds a
  # root without an "apply <env>/<root>" step in release.yml. This root must
  # never have one, so it lives here and that check does not see it.
  #
  # `key` is supplied at init by that script (`-backend-config=key=...`), not
  # written here, because the same directory is pointed at two different states
  # in sequence: the filter's own, and shared-infra's for the four load
  # balancer objects that belong to the filter but were always written by that
  # root. The script's allowlist is the only thing deciding which, so a stray
  # `terraform init` in this directory cannot silently pick one.
  backend "s3" {
    bucket       = "goodparty-terraform-state-us-west-2"
    region       = "us-west-2"
    use_lockfile = true
    encrypt      = true
  }
}

provider "aws" {
  region = "us-west-2"
}
