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
  route53_zone_id   = var.route53_zone_id
  alb_dns_name      = module.alb.alb_dns_name
  alb_zone_id       = module.alb.alb_zone_id
}

data "terraform_remote_state" "ddhq_matcher" {
  backend = "s3"

  config = {
    bucket = "goodparty-terraform-state-us-west-2"
    key    = "ddhq-matcher-fargate/prod/terraform.tfstate"
    region = "us-west-2"
  }
}

resource "aws_lb_target_group" "ddhq_matcher" {
  name        = "ddhq-matcher-${var.environment}"
  target_type = "lambda"

  tags = {
    Name        = "ddhq-matcher-${var.environment}"
    Environment = var.environment
    Purpose     = "DDHQ Matcher Lambda Target Group"
  }
}

resource "aws_lb_target_group_attachment" "ddhq_matcher" {
  target_group_arn = aws_lb_target_group.ddhq_matcher.arn
  target_id        = data.terraform_remote_state.ddhq_matcher.outputs.lambda_function_arn
  depends_on       = [aws_lambda_permission.ddhq_matcher_alb_invoke]
}

resource "aws_lambda_permission" "ddhq_matcher_alb_invoke" {
  statement_id  = "AllowExecutionFromALB"
  action        = "lambda:InvokeFunction"
  function_name = data.terraform_remote_state.ddhq_matcher.outputs.lambda_function_name
  principal     = "elasticloadbalancing.amazonaws.com"
  source_arn    = aws_lb_target_group.ddhq_matcher.arn
}

resource "aws_lb_listener_rule" "ddhq_matcher_valid" {
  listener_arn = module.alb.https_listener_arn
  priority     = 10

  action {
    type             = "forward"
    target_group_arn = aws_lb_target_group.ddhq_matcher.arn
  }

  condition {
    path_pattern {
      values = ["/match/hubspot-ddhq"]
    }
  }

  condition {
    http_header {
      http_header_name = "x-api-key"
      values          = [var.serve_api_key]
    }
  }

  tags = {
    Name        = "ddhq-matcher-valid-${var.environment}"
    Environment = var.environment
  }
}

resource "aws_lb_listener_rule" "ddhq_matcher_invalid" {
  listener_arn = module.alb.https_listener_arn
  priority     = 15

  action {
    type = "fixed-response"

    fixed_response {
      content_type = "application/json"
      message_body = jsonencode({
        error = "Forbidden"
        message = "Invalid or missing API key"
      })
      status_code = "403"
    }
  }

  condition {
    path_pattern {
      values = ["/match/hubspot-ddhq"]
    }
  }

  tags = {
    Name        = "ddhq-matcher-invalid-${var.environment}"
    Environment = var.environment
  }
}

# THE ALERT FILTER'S FOUR LOAD-BALANCER OBJECTS ARE RETIRED.
#
# They are released here rather than deleted, and the distinction is the whole
# hand-off. `removed { lifecycle { destroy = false } }` drops a resource from
# terraform's state without destroying the live object. The four belong to the
# alert filter, and the release train's `ci-destroy-root.sh` step destroys them
# alongside the filter's own twelve — while they are still declared here, which
# is why that step runs before this apply rather than after it.
#
# WHY NOT LET THEM BE DELETED HERE. `ci-apply-root.sh` refuses any plan with a
# delete, and that guard is deliberate and stays. Releasing them here means this
# apply reports "no longer managed, not destroyed" — zero destroys, which is
# exactly what the guard allows — and the teardown root then owns the deletion
# under a checked plan. Neither root needs a manual step.
#
# `destroy = true` would delete them in this apply, which the guard refuses, and
# which would also break the release the moment the Lambda's own root had not
# yet released its state. So: forget now, destroy in the teardown step.
#
# ORDER IN THE RELEASE TRAIN: the teardown step runs BEFORE this apply, not
# after, and that ordering is load-bearing. The destroy finds its targets by
# address in this root's state, so it can only delete these four while they are
# still declared here. If this apply went first, the `removed` blocks below
# would drop them from state without deleting them in AWS, and the destroy
# would then find nothing to remove — leaving four load-balancer objects
# running with no state entry and no config line pointing at them.
#
# Emptying them first, then applying, means these `removed` blocks describe
# addresses the destroy already deleted. Terraform accepts that silently, which
# is what makes a SECOND release report nothing to do on both sides.
removed {
  from = aws_lb_target_group.alert_filter
  lifecycle {
    destroy = false
  }
}

removed {
  from = aws_lb_target_group_attachment.alert_filter
  lifecycle {
    destroy = false
  }
}

removed {
  from = aws_lambda_permission.alert_filter_alb_invoke
  lifecycle {
    destroy = false
  }
}

removed {
  from = aws_lb_listener_rule.alert_filter
  lifecycle {
    destroy = false
  }
}

output "alb_dns_name" {
  value       = module.alb.alb_dns_name
  description = "DNS name of the shared ALB, which the Route53 records alias"
}
