variable "environment" {
  description = "Environment name (dev, prod)"
  type        = string
}

variable "vpc_id" {
  description = "VPC ID for ECS tasks"
  type        = string
}

variable "private_subnet_ids" {
  description = "Private subnet IDs for ECS tasks"
  type        = list(string)
}

variable "ecr_repository_url" {
  description = "ECR repository URL for gp-ai-projects Docker images"
  type        = string
}

variable "docker_image_tag" {
  description = "Immutable, SHA-pinned image tag (e.g. serve-analyze-a1b2c3d). No default on purpose: CI always passes it, and a default silently ships the wrong image — these modules previously defaulted to *-prod tags, so a dev root that omitted the variable would have deployed the prod image."
  type        = string
}

variable "sqs_queue_arn" {
  description = "ARN of SQS queue for poll issue analysis events"
  type        = string
}

variable "sqs_queue_url" {
  description = "URL of SQS queue for poll issue analysis events"
  type        = string
}

variable "failure_notification_email" {
  description = "Email address to receive ECS task failure notifications"
  type        = string
  default     = ""
}

variable "swarm_alert_forwarder_lambda_arn" {
  description = "ARN of the swarm alert forwarder Lambda to subscribe to the failure topic (empty disables swarm alerts)"
  type        = string
  default     = ""
}

variable "enable_swarm_alert_forwarder" {
  description = "Whether to subscribe the forwarder to the failure topic. A count can only depend on plan-time-known values, and this ARN is a computed attribute of a Lambda in the same apply, so the gate is this boolean rather than the ARN itself."
  type        = bool
  default     = false
}

resource "aws_s3_bucket" "pipeline_data" {
  bucket = "serve-analyze-data-${var.environment}"

  tags = {
    Name        = "V1 Pipeline Data"
    Environment = var.environment
  }

  # DELIBERATE DELETION REQUIRES A CODE CHANGE, which is the point. The release
  # train now applies destroys unattended, so a rename or a `for_each` key change
  # is enough to delete and recreate this and drop what it holds. This is the
  # only stop that does not depend on somebody reading a plan in a log nobody
  # reads: terraform refuses the destroy itself, and removing this line is a
  # reviewed diff. See
  # docs/adr/2026-12-08-terraform-destroys-apply-from-the-release-train.md
  lifecycle {
    prevent_destroy = true
  }
}

resource "aws_s3_bucket_server_side_encryption_configuration" "pipeline_data" {
  bucket = aws_s3_bucket.pipeline_data.id

  rule {
    apply_server_side_encryption_by_default {
      sse_algorithm = "AES256"
    }
    bucket_key_enabled = true
  }
}

resource "aws_s3_bucket_public_access_block" "pipeline_data" {
  bucket = aws_s3_bucket.pipeline_data.id

  block_public_acls       = true
  block_public_policy     = true
  ignore_public_acls      = true
  restrict_public_buckets = true
}

resource "aws_cloudwatch_log_group" "pipeline" {
  name              = "/ecs/serve-analyze-${var.environment}"
  retention_in_days = 30

  tags = {
    Environment = var.environment
  }
}

resource "aws_iam_role" "task_execution_role" {
  name = "serve-analyze-task-execution-${var.environment}"

  assume_role_policy = jsonencode({
    Version = "2012-10-17"
    Statement = [
      {
        Action = "sts:AssumeRole"
        Effect = "Allow"
        Principal = {
          Service = "ecs-tasks.amazonaws.com"
        }
      }
    ]
  })
}

resource "aws_iam_role_policy_attachment" "task_execution_role_policy" {
  role       = aws_iam_role.task_execution_role.name
  policy_arn = "arn:aws:iam::aws:policy/service-role/AmazonECSTaskExecutionRolePolicy"
}

# Secrets Manager access for task execution role
resource "aws_iam_role_policy" "task_execution_secrets_access" {
  name = "secrets-manager-access"
  role = aws_iam_role.task_execution_role.id

  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [
      {
        Effect = "Allow"
        Action = [
          "secretsmanager:GetSecretValue"
        ]
        Resource = "arn:aws:secretsmanager:${data.aws_region.current.region}:${data.aws_caller_identity.current.account_id}:secret:AI_SECRETS_${upper(var.environment)}-*"
      }
    ]
  })
}

resource "aws_iam_role" "task_role" {
  name = "serve-analyze-task-${var.environment}"

  assume_role_policy = jsonencode({
    Version = "2012-10-17"
    Statement = [
      {
        Action = "sts:AssumeRole"
        Effect = "Allow"
        Principal = {
          Service = "ecs-tasks.amazonaws.com"
        }
      }
    ]
  })
}

resource "aws_iam_role_policy" "task_s3_access" {
  name = "s3-access"
  role = aws_iam_role.task_role.id

  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [
      {
        Effect = "Allow"
        Action = [
          "s3:GetObject",
          "s3:ListBucket"
        ]
        Resource = [
          aws_s3_bucket.pipeline_data.arn,
          "${aws_s3_bucket.pipeline_data.arn}/input/*",
          "${aws_s3_bucket.pipeline_data.arn}/feedback-input/*"
        ]
      },
      {
        Effect = "Allow"
        Action = [
          "s3:PutObject"
        ]
        Resource = [
          "${aws_s3_bucket.pipeline_data.arn}/output/*",
          "${aws_s3_bucket.pipeline_data.arn}/events/*"
        ]
      }
    ]
  })
}

resource "aws_iam_role_policy" "task_sqs_access" {
  name = "sqs-access"
  role = aws_iam_role.task_role.id

  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [
      {
        Effect = "Allow"
        Action = [
          "sqs:SendMessage",
          "sqs:GetQueueUrl"
        ]
        Resource = var.sqs_queue_arn
      }
    ]
  })
}

resource "aws_security_group" "ecs_tasks" {
  name        = "serve-analyze-ecs-tasks-${var.environment}"
  description = "Security group for V1 Pipeline ECS tasks"
  vpc_id      = var.vpc_id

  egress {
    from_port   = 0
    to_port     = 0
    protocol    = "-1"
    cidr_blocks = ["0.0.0.0/0"]
  }

  tags = {
    Name        = "V1 Pipeline ECS Tasks"
    Environment = var.environment
  }
}

resource "aws_ecs_task_definition" "pipeline" {
  family                   = "serve-analyze-${var.environment}"
  network_mode             = "awsvpc"
  requires_compatibilities = ["FARGATE"]
  cpu                      = "4096"
  memory                   = "16384"
  execution_role_arn       = aws_iam_role.task_execution_role.arn
  task_role_arn            = aws_iam_role.task_role.arn

  runtime_platform {
    operating_system_family = "LINUX"
    cpu_architecture        = "ARM64"
  }

  container_definitions = jsonencode([
    {
      name  = "serve-analyze"
      image = "${var.ecr_repository_url}:${var.docker_image_tag}"

      logConfiguration = {
        logDriver = "awslogs"
        options = {
          "awslogs-group"         = aws_cloudwatch_log_group.pipeline.name
          "awslogs-region"        = data.aws_region.current.region
          "awslogs-stream-prefix" = "ecs"
        }
      }

      secrets = [
        {
          name      = "GEMINI_API_KEY"
          valueFrom = "arn:aws:secretsmanager:${data.aws_region.current.region}:${data.aws_caller_identity.current.account_id}:secret:AI_SECRETS_${upper(var.environment)}:GEMINI_API_KEY::"
        },
        {
          name      = "SERVE_API_KEY"
          valueFrom = "arn:aws:secretsmanager:${data.aws_region.current.region}:${data.aws_caller_identity.current.account_id}:secret:AI_SECRETS_${upper(var.environment)}:SERVE_API_KEY::"
        },
        {
          name      = "BRAINTRUST_API_KEY"
          valueFrom = "arn:aws:secretsmanager:${data.aws_region.current.region}:${data.aws_caller_identity.current.account_id}:secret:AI_SECRETS_${upper(var.environment)}:BRAINTRUST_API_KEY::"
        }
      ]

      environment = [
        {
          name  = "API_URL"
          value = var.environment == "prod" ? "https://ai.goodparty.org/serve/messages" : "https://ai-${var.environment}.goodparty.org/serve/messages"
        },
        {
          name  = "ENVIRONMENT"
          value = var.environment
        },
        {
          name  = "SQS_QUEUE_URL"
          value = var.sqs_queue_url
        },
        {
          name  = "S3_OUTPUT_BUCKET"
          value = aws_s3_bucket.pipeline_data.id
        }
      ]
    }
  ])

  tags = {
    Environment = var.environment
  }
}

resource "aws_iam_role" "lambda_trigger" {
  name = "serve-analyze-lambda-trigger-${var.environment}"

  assume_role_policy = jsonencode({
    Version = "2012-10-17"
    Statement = [
      {
        Action = "sts:AssumeRole"
        Effect = "Allow"
        Principal = {
          Service = "lambda.amazonaws.com"
        }
      }
    ]
  })
}

resource "aws_iam_role_policy_attachment" "lambda_basic" {
  role       = aws_iam_role.lambda_trigger.name
  policy_arn = "arn:aws:iam::aws:policy/service-role/AWSLambdaBasicExecutionRole"
}

resource "aws_iam_role_policy" "lambda_step_functions_trigger" {
  name = "step-functions-trigger"
  role = aws_iam_role.lambda_trigger.id

  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [
      {
        Effect = "Allow"
        Action = [
          "states:StartExecution"
        ]
        Resource = aws_sfn_state_machine.pipeline.arn
      }
    ]
  })
}

resource "aws_lambda_function" "pipeline_trigger" {
  filename         = "${path.module}/lambda-trigger/lambda-trigger.zip"
  source_code_hash = filebase64sha256("${path.module}/lambda-trigger/lambda-trigger.zip")
  function_name    = "serve-analyze-trigger-${var.environment}"
  role             = aws_iam_role.lambda_trigger.arn
  handler          = "index.handler"
  runtime          = "nodejs24.x"
  timeout          = 60

  environment {
    variables = {
      STATE_MACHINE_ARN    = aws_sfn_state_machine.pipeline.arn
      ECS_CLUSTER_NAME     = aws_ecs_cluster.pipeline.name
      TASK_DEFINITION_ARN  = aws_ecs_task_definition.pipeline.arn
      SUBNET_IDS           = join(",", var.private_subnet_ids)
      SECURITY_GROUP_ID    = aws_security_group.ecs_tasks.id
      S3_OUTPUT_BUCKET     = aws_s3_bucket.pipeline_data.id
      SNS_TOPIC_ARN        = aws_sns_topic.pipeline_failures.arn
      ENVIRONMENT          = var.environment
    }
  }

  tags = {
    Environment = var.environment
  }
}

resource "aws_lambda_permission" "allow_s3" {
  statement_id  = "AllowExecutionFromS3"
  action        = "lambda:InvokeFunction"
  function_name = aws_lambda_function.pipeline_trigger.function_name
  principal     = "s3.amazonaws.com"
  source_arn    = aws_s3_bucket.pipeline_data.arn
}

resource "aws_s3_bucket_notification" "pipeline_trigger" {
  bucket = aws_s3_bucket.pipeline_data.id

  lambda_function {
    lambda_function_arn = aws_lambda_function.pipeline_trigger.arn
    events              = ["s3:ObjectCreated:*"]
    filter_prefix       = "input/"
    filter_suffix       = ".csv"
  }

  lambda_function {
    lambda_function_arn = aws_lambda_function.pipeline_trigger.arn
    events              = ["s3:ObjectCreated:*"]
    filter_prefix       = "feedback-input/"
    filter_suffix       = ".csv"
  }

  depends_on = [aws_lambda_permission.allow_s3]
}

resource "aws_ecs_cluster" "pipeline" {
  name = "serve-analyze-${var.environment}"

  setting {
    name  = "containerInsights"
    value = "enabled"
  }

  tags = {
    Environment = var.environment
  }
}

data "aws_region" "current" {}
data "aws_caller_identity" "current" {}

output "cluster_name" {
  value = aws_ecs_cluster.pipeline.name
}

output "task_definition_arn" {
  value = aws_ecs_task_definition.pipeline.arn
}

output "lambda_function_arn" {
  value = aws_lambda_function.pipeline_trigger.arn
}

output "lambda_function_name" {
  value = aws_lambda_function.pipeline_trigger.function_name
}

output "s3_bucket_name" {
  value = aws_s3_bucket.pipeline_data.id
}

output "security_group_id" {
  value = aws_security_group.ecs_tasks.id
}

resource "aws_sns_topic" "pipeline_failures" {
  name = "serve-analyze-pipeline-failures-${var.environment}"

  tags = {
    Name        = "Pipeline Failures"
    Environment = var.environment
  }
}

resource "aws_sns_topic_subscription" "pipeline_failures_email" {
  count     = var.failure_notification_email != "" ? 1 : 0
  topic_arn = aws_sns_topic.pipeline_failures.arn
  protocol  = "email"
  endpoint  = var.failure_notification_email
}

resource "aws_cloudwatch_event_rule" "ecs_task_failed" {
  name        = "serve-analyze-task-failed-${var.environment}"
  description = "Capture ECS task failures for serve-analyze pipeline"

  event_pattern = jsonencode({
    source      = ["aws.ecs"]
    detail-type = ["ECS Task State Change"]
    detail = {
      clusterArn = [aws_ecs_cluster.pipeline.arn]
      lastStatus = ["STOPPED"]
      containers = {
        exitCode = [{
          "anything-but" = 0
        }]
      }
    }
  })

  tags = {
    Environment = var.environment
  }
}

resource "aws_cloudwatch_event_rule" "ecs_task_failed_to_start" {
  name        = "serve-analyze-task-failed-to-start-${var.environment}"
  description = "Capture ECS task startup failures (image pull, resource issues, etc.)"

  event_pattern = jsonencode({
    source      = ["aws.ecs"]
    detail-type = ["ECS Task State Change"]
    detail = {
      clusterArn = [aws_ecs_cluster.pipeline.arn]
      lastStatus = ["STOPPED"]
      stopCode   = ["TaskFailedToStart"]
    }
  })

  tags = {
    Environment = var.environment
  }
}

resource "aws_cloudwatch_event_target" "send_to_sns" {
  rule      = aws_cloudwatch_event_rule.ecs_task_failed.name
  target_id = "SendToSNS"
  arn       = aws_sns_topic.pipeline_failures.arn

  input_transformer {
    input_paths = {
      taskArn       = "$.detail.taskArn"
      stoppedReason = "$.detail.stoppedReason"
      exitCode      = "$.detail.containers[0].exitCode"
      clusterArn    = "$.detail.clusterArn"
      time          = "$.time"
    }

    input_template = <<EOF
{
  "alarm": "🔴 Serve-Analyze Pipeline Failed - ${var.environment}",
  "pipeline": "Campaign Message Analysis",
  "environment": "${var.environment}",
  "cluster": <clusterArn>,
  "taskArn": <taskArn>,
  "stoppedReason": <stoppedReason>,
  "exitCode": <exitCode>,
  "time": <time>,
  "logs": "https://console.aws.amazon.com/cloudwatch/home?region=${data.aws_region.current.region}#logsV2:log-groups/log-group/$252Fecs$252Fserve-analyze-${var.environment}",
  "s3_bucket": "${aws_s3_bucket.pipeline_data.id}",
  "description": "Serve-Analyze pipeline failed during execution. Check CloudWatch logs for detailed error information."
}
EOF
  }
}

resource "aws_cloudwatch_event_target" "send_startup_failure_to_sns" {
  rule      = aws_cloudwatch_event_rule.ecs_task_failed_to_start.name
  target_id = "SendToSNS"
  arn       = aws_sns_topic.pipeline_failures.arn

  input_transformer {
    input_paths = {
      taskArn       = "$.detail.taskArn"
      stoppedReason = "$.detail.stoppedReason"
      stopCode      = "$.detail.stopCode"
      clusterArn    = "$.detail.clusterArn"
      time          = "$.time"
    }

    input_template = <<EOF
{
  "alarm": "🔴 Serve-Analyze Task Failed to Start - ${var.environment}",
  "pipeline": "Campaign Message Analysis",
  "environment": "${var.environment}",
  "cluster": <clusterArn>,
  "taskArn": <taskArn>,
  "stoppedReason": <stoppedReason>,
  "stopCode": <stopCode>,
  "time": <time>,
  "logs": "https://console.aws.amazon.com/cloudwatch/home?region=${data.aws_region.current.region}#logsV2:log-groups/log-group/$252Fecs$252Fserve-analyze-${var.environment}",
  "s3_bucket": "${aws_s3_bucket.pipeline_data.id}",
  "description": "Serve-Analyze task failed to start. Common causes: image pull failure, resource constraints, or configuration issues."
}
EOF
  }
}

resource "aws_sns_topic_policy" "pipeline_failures" {
  arn = aws_sns_topic.pipeline_failures.arn

  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [
      {
        Effect = "Allow"
        Principal = {
          Service = ["events.amazonaws.com", "states.amazonaws.com"]
        }
        Action   = "SNS:Publish"
        Resource = aws_sns_topic.pipeline_failures.arn
      }
    ]
  })
}

resource "aws_iam_role" "step_functions" {
  name = "serve-analyze-step-functions-${var.environment}"

  assume_role_policy = jsonencode({
    Version = "2012-10-17"
    Statement = [
      {
        Action = "sts:AssumeRole"
        Effect = "Allow"
        Principal = {
          Service = "states.amazonaws.com"
        }
      }
    ]
  })
}

resource "aws_iam_role_policy" "step_functions_ecs" {
  name = "ecs-execution"
  role = aws_iam_role.step_functions.id

  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [
      {
        Effect = "Allow"
        Action = [
          "ecs:RunTask"
        ]
        Resource = [
          aws_ecs_task_definition.pipeline.arn,
          "${aws_ecs_task_definition.pipeline.arn}:*"
        ]
        Condition = {
          ArnEquals = {
            "ecs:cluster" = aws_ecs_cluster.pipeline.arn
          }
        }
      },
      {
        Effect = "Allow"
        Action = [
          "ecs:StopTask",
          "ecs:DescribeTasks"
        ]
        Resource = "arn:aws:ecs:${data.aws_region.current.region}:${data.aws_caller_identity.current.account_id}:task/${aws_ecs_cluster.pipeline.name}/*"
        Condition = {
          ArnEquals = {
            "ecs:cluster" = aws_ecs_cluster.pipeline.arn
          }
        }
      },
      {
        Effect = "Allow"
        Action = [
          "ecs:TagResource"
        ]
        Resource = "arn:aws:ecs:${data.aws_region.current.region}:${data.aws_caller_identity.current.account_id}:task/${aws_ecs_cluster.pipeline.name}/*"
      },
      {
        Effect = "Allow"
        Action = [
          "iam:PassRole"
        ]
        Resource = [
          aws_iam_role.task_execution_role.arn,
          aws_iam_role.task_role.arn
        ]
      },
      {
        Effect = "Allow"
        Action = [
          "events:PutTargets",
          "events:PutRule",
          "events:DescribeRule"
        ]
        Resource = "*"
      },
      {
        Effect = "Allow"
        Action = [
          "sns:Publish"
        ]
        Resource = aws_sns_topic.pipeline_failures.arn
      }
    ]
  })
}

resource "aws_sfn_state_machine" "pipeline" {
  name     = "serve-analyze-pipeline-${var.environment}"
  role_arn = aws_iam_role.step_functions.arn

  definition = templatefile("${path.module}/step-function-definition.json", {
    sns_topic_arn = aws_sns_topic.pipeline_failures.arn
  })

  tags = {
    Environment = var.environment
  }
}

output "sns_topic_arn" {
  value       = aws_sns_topic.pipeline_failures.arn
  description = "SNS topic for pipeline failure notifications"
}

output "state_machine_arn" {
  value       = aws_sfn_state_machine.pipeline.arn
  description = "Step Functions state machine ARN"
}

# Subscribe the swarm alert forwarder if provided
resource "aws_sns_topic_subscription" "swarm_alert_forwarder" {
  count     = var.enable_swarm_alert_forwarder ? 1 : 0
  topic_arn = aws_sns_topic.pipeline_failures.arn
  protocol  = "lambda"
  endpoint  = var.swarm_alert_forwarder_lambda_arn
}

resource "aws_lambda_permission" "allow_sns_invoke_swarm_forwarder" {
  count         = var.enable_swarm_alert_forwarder ? 1 : 0
  statement_id  = "AllowSNSInvokeFromPipelineFailures-${var.environment}"
  action        = "lambda:InvokeFunction"
  function_name = var.swarm_alert_forwarder_lambda_arn
  principal     = "sns.amazonaws.com"
  source_arn    = aws_sns_topic.pipeline_failures.arn
}

# Slack used to be the destination for these failures; the swarm triages them as
# bugs now. The old subscription was forgotten here rather than unsubscribed,
# because the release train then refused any plan that deletes; that rule is
# retired, so it stays in AWS only until someone sets destroy = true. It still
# delivers to shared-slack-notifier, which no longer exists, so nothing reads
# it. See
# docs/adr/2026-12-08-terraform-destroys-apply-from-the-release-train.md.
removed {
  from = aws_sns_topic_subscription.shared_slack_notifier

  lifecycle {
    destroy = false
  }
}
