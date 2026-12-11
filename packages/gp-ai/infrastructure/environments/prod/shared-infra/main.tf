terraform {
  required_version = ">= 1.0"
  required_providers {
    aws = {
      source  = "hashicorp/aws"
      version = "~> 6.0"
    }
  }

  backend "s3" {
    bucket = "goodparty-terraform-state-us-west-2"
    key    = "shared-infra/prod/terraform.tfstate"
    region = "us-west-2"

    use_lockfile = true
    encrypt      = true
  }
}

provider "aws" {
  region = var.aws_region

  default_tags {
    tags = {
      Project = "ai-projects"
    }
  }
}

module "alb" {
  source = "../../../modules/alb"

  environment       = var.environment
  vpc_id            = var.vpc_id
  public_subnet_ids = var.public_subnet_ids
  certificate_arn   = var.certificate_arn
  api_key           = var.serve_api_key
}

module "route53" {
  source = "../../../modules/route53"

  custom_domain_name = var.custom_domain_name
  route53_zone_id    = var.route53_zone_id
  alb_dns_name       = module.alb.alb_dns_name
  alb_zone_id        = module.alb.alb_zone_id
}

output "alb_dns_name" {
  value       = module.alb.alb_dns_name
  description = "DNS name of the shared ALB, which the Route53 records alias"
}

# gp-ai-projects' retention. The repository itself is console-managed (see the
# module's header), so this root owns only its lifecycle policy — the same class
# of account-wide, environment-less resource as the ALB and its DNS records,
# which is why it belongs here rather than in any one environment's root.
#
# The policy is applied by the release train like everything else in this root.
# The first apply expires about 5,000 images; see the ADR
# (docs/adr/2026-12-07-gp-ai-projects-retention-is-terraform.md).
module "ecr_lifecycle" {
  source = "../../../modules/ecr-lifecycle"
}
