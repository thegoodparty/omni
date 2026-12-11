# Infrastructure

AWS infrastructure for the GoodParty.org AI platform using **ECS Fargate** for compute with **Application Load Balancer** for HTTP triggers and **S3 Events** for automated processing.

## Architecture Philosophy

This infrastructure is designed for **scalable AI pipeline processing**:
- ECS Fargate tasks for message classification, clustering, and analysis
- Dual trigger modes: HTTP API (via ALB) and S3 file uploads
- Serverless cost model: Pay only when pipelines run
- Production-grade monitoring with failure alerts via SNS and email
- Shared infrastructure (ALB, ECR, Route53) across all AI services

## Shared Resources

### ECR Repository
- **Name**: `gp-ai-projects`
- **URL**: `333022194791.dkr.ecr.us-west-2.amazonaws.com/gp-ai-projects`
- **Region**: us-west-2
- **Purpose**: Shared Docker image repository for all AI projects
- **Management**: manual (AWS console). Orphaned from Terraform on 2026-08-10 —
  it is the one resource here with no environment dimension, so it belongs to no
  env's deploy. Six roots used to read its state; they now resolve the repo live
  via `data.aws_ecr_repository`, which needs no state and no hardcoded account id.
- **Retention**: `prod/shared-infra` owns the repository's lifecycle policy,
  through `modules/ecr-lifecycle`. The repository stays console-managed; only its
  retention is code. Every prefix `gp-ai.yml` builds has a rule, so an image is
  never kept forever because someone forgot one. Change the rules in
  `modules/ecr-lifecycle/lifecycle-policy.json` — a tag prefix with no rule is a
  leak, and the policy is the only thing that bounds the repository's size.

### Terraform State Bucket
- **Name**: `goodparty-terraform-state-us-west-2`
- **Region**: us-west-2
- **Features**: Versioning enabled, encryption enabled, public access blocked
- **Purpose**: Centralized Terraform state storage for all GoodParty infrastructure

### AWS Account
- **Account ID**: `333022194791`
- **Primary Region**: us-west-2
- **Profile**: `work` (in `~/.aws/config`)

## Directory Structure

```
infrastructure/
├── environments/                    # Environment-specific deployments
│   ├── dev/
│   │   ├── serve-analyze-fargate/  # Dev pipeline deployment
│   │   └── shared-infra/           # Dev ALB + Route53
│   ├── qa/
│   │   ├── serve-analyze-fargate/  # QA pipeline deployment
│   │   └── shared-infra/           # QA ALB + Route53
│   └── prod/
│       ├── serve-analyze-fargate/  # Prod pipeline deployment
│       └── shared-infra/           # Prod ALB + Route53
│
├── modules/                        # Reusable Terraform modules
│   ├── serve-analyze-fargate/      # ECS Fargate pipeline module
│   │   ├── main.tf                 # ECS cluster, task definition, Lambda trigger
│   │   └── lambda-trigger/         # TypeScript Lambda for ALB/S3 triggers
│   ├── swarm-alert-forwarder/      # Lambda forwarding prod failure topics to the
│   │                              #   Delegate swarm webhook (standard-webhooks)
│   ├── alb/                        # Application Load Balancer module
│   │   ├── main.tf
│   │   ├── variables.tf
│   │   └── outputs.tf
│   └── route53/                    # Route53 DNS module
│       ├── main.tf
│       ├── variables.tf
│       └── outputs.tf
│
├── deploy.sh                       # Deployment script
└── README.md                       # This file
```

## Architecture Overview

### Dual-Trigger ECS Fargate Architecture

```
                      Trigger Options
                           ↓
        ┌──────────────────┴──────────────────┐
        │                                      │
    HTTP POST                              S3 Upload
  (via ALB)                               (CSV file)
        │                                      │
        ↓                                      ↓
   Route53 DNS                           S3 Event
        ↓                                      ↓
Application Load Balancer              S3 Notification
        ↓                                      ↓
  x-api-key auth                        Lambda Permission
        ↓                                      │
        └──────────────┬───────────────────────┘
                       ↓
            Lambda Trigger Function
           (TypeScript, dual-mode handler)
                       ↓
          Starts ECS Fargate Task
          (4 vCPU, 16 GB RAM)
                       ↓
        Pipeline Container Executes:
        - Message consolidation
        - AI classification (Gemini)
        - Multi-cluster analysis
        - DynamoDB upload (via API)
                       ↓
         Results uploaded to S3
         (output/ directory)
                       ↓
          EventBridge monitors task
                       ↓
     Failure alerts → SNS → email, and (prod) the
                 swarm alert forwarder
```

**Current Services:**
- ✅ `/serve/messages/process` - V1 pipeline HTTP trigger (production)
- ✅ S3 input uploads - Automatic pipeline execution (production)
- 🔜 `/ml/*` - Machine learning inference (planned)
- 🔜 `/analytics/*` - Data analytics API (planned)

### Infrastructure Layers

**Shared Resources (Deploy Once):**
- **ECR Repository**: Docker images for all AI projects (`gp-ai-projects`)
- **Application Load Balancer**: HTTPS endpoint with x-api-key auth
- **Route53**: DNS records (ai-dev.goodparty.org, ai.goodparty.org)

**Per-Environment Resources:**
- **ECS Cluster**: Fargate cluster for pipeline tasks
- **S3 Bucket**: Input/output data storage
- **Lambda Trigger**: Handles ALB and S3 events
- **SNS Topic**: Pipeline failure notifications
- **Swarm Alert Forwarder** (prod only): Lambda that posts those failures to the
  Delegate swarm webhook, so the swarm triages them as bugs
- **EventBridge Rules**: Task failure monitoring
- **IAM Roles**: ECS execution and task roles
- **Security Groups**: ECS task network access

## CI guard: simulated apply-time IAM permissions

`terraform plan` in CI runs on the pull-request role (`github-actions-preview-deploy`),
not the deploy role (`github-actions-pulumi-deploy`) that apply uses, and `plan` never
calls the mutating IAM/service APIs that `apply` does — so a missing permission only
surfaces post-merge, on the release train's real
`terraform apply`. `scripts/ci-simulate-apply-perms.sh` closes that gap: it reads
every dev root's plan JSON (written by `ci-plan-root.sh` alongside the human-readable
plan), maps each planned create/update/delete to the IAM actions and (predicted)
resource ARN `apply` will call, and runs those through
`aws iam simulate-principal-policy` against the deploy role. Any action that isn't
`allowed` fails the PR's `gp-ai` check with a table of exactly what's missing.

The resource type → IAM action/ARN table lives in `scripts/simulate_apply_perms.py`
and only covers resource types gp-ai's terraform actually creates today; an
unmapped type logs a visible "no action mapping, skipped" line instead of silently
passing — extend the table there as new resource types show up. Where the real ARN
depends on something AWS only assigns at apply time (a random secret suffix, an
ECS task-definition revision, an ALB's generated ID), the check simulates against
`*` (or the narrowest real ARN shape available) rather than guessing.

**Fail-open, by design:** if the simulate call itself comes back `AccessDenied` —
meaning the CI runner lacks `iam:SimulatePrincipalPolicy` /
`iam:GetContextKeysForPrincipalPolicy` on its own role — the guard prints a loud
warning and exits 0. It must never brick every PR because of its own bootstrap
permission; grant those two actions on `github-actions-pulumi-deploy` to itself to
turn the guard on for real. Any other error (bad input, a role that doesn't exist)
is NOT treated as fail-open and fails the job.

**Create/update denials block the PR; delete-side denials only warn.** In
practice, simulating `ecs:DeregisterTaskDefinition` on every task-definition
replace (i.e. every routine image-tag deploy, across all six Fargate
services) comes back denied even though the release train's real `apply`
performs it successfully every day. The working theory is that the deploy
role's actual grant depends on IAM condition keys (e.g. a resource tag)
`simulate-principal-policy` can't evaluate without the real runtime context,
so it conservatively denies — an empirical false-positive risk specific to
delete-side actions, not something we've observed on create/update. Since the
actual incidents that motivated this guard (three autopilot slices,
2026-09-13) were all missing create/update permissions, not deletes, the
verdict is split: a denial on a `create` or `update`-sourced action still
fails the PR, while a denial that comes ONLY from a `delete`-sourced action
(a pure delete, or the delete-half of a replace) is printed in the same table
but as a `::warning::`, and does not fail the job. See
`Verdict.create_side` in `simulate_apply_perms.py` for the exact rule.

**`iam:PassRole` is resource-scoped to the role, not the thing being
created.** `aws_ecs_task_definition` sets `execution_role_arn` and
`task_role_arn`, and `RegisterTaskDefinition` calls `iam:PassRole` for both —
but that permission's `Resource` is the role ARN, not the task-definition
ARN every other action on that resource gets simulated against. Checking it
against the task-definition ARN would never match any real `PassRole`
statement and would be a permanent false blocker, so it's simulated against
`*` instead (see `ACTIONS_FORCED_TO_STAR`).

Run `python3 infrastructure/scripts/simulate_apply_perms.py --self-test` (stdlib
only, no `uv run` needed; it's wired as the first step of
`ci-simulate-apply-perms.sh`, so a regression here fails the PR before the
real AWS calls run) for a self-contained check of the mapping/verdict/
fail-open logic against canned plan JSON — no AWS credentials required. Its
own output is captured and neutralized (`self-test> ` prefix, every `::`
broken up) so its canned `::warning::`/`::error::` scenarios never appear as
real workflow-command annotations in a CI job log.

## CI: a transient provider download is retried, a real error is not

`terraform init` is cold on every CI run — no root commits its `.terraform`
directory and nothing caches providers — so each of the 15 environment roots
re-downloads its providers on every release train (7 in the dev job, 8 in the
prod one). All 15 need `hashicorp/aws`, whose 6.71.0 package alone is 167 MiB:
about 2.5 GB per train. Terraform retries the registry *discovery* call itself,
but a provider *package* download gets one attempt, so one connection reset from
`releases.hashicorp.com` fails init and, through `wait-all`, the whole dev deploy:
run 44006719139 (ENG-11669) lost `dev/autopilot-agent-fargate` and
`dev/autopilot-bot` to two resets 40s apart while every sibling root in that job
installed the same providers fine. Prod is not promoted until a human re-runs the
train, because `release-retry.sh` correctly refuses to re-run a job that applies
Terraform.

`scripts/ci-tf-init.sh` (sourced by `ci-apply-root.sh` and `ci-plan-root.sh`) now
retries init up to 3 times with backoff, and only on a network signature:
`connection reset by peer`, `connection refused`, `i/o timeout`, `TLS handshake
timeout`, a DNS failure, a registry/CDN `502`/`503`/`504`, or terraform's own
`giving up after N attempt(s)`. Everything else — a provider source that does not
exist, a version that does not exist, a checksum mismatch, a backend that answers
with an error (`AccessDenied`, a missing bucket, an unparseable state), a missing
variable — fails on the first attempt exactly as before, so a real failure still
short-circuits `wait-all`. A *transport* failure while reading the S3 backend is
retried like any other network error; init holds no lock, so there is nothing to
half-apply. Bounded at three attempts and ~15s of backoff: a registry that is down
for longer still fails the train rather than stalling it.

Run `bash packages/gp-ai/infrastructure/scripts/ci-tf-init.sh --self-test` for the
classification and attempt-count checks; the `terraform-plan` job runs it before
touching AWS. Its calls discard stdout, so the canned `::warning::` each retried
attempt emits never shows up as a real annotation in the job log.

### Why this retries instead of caches

The retry is a mitigation. It stops one flaky CDN read from failing a release; it
does not remove the ~2.5 GB of cold downloads per train. A shared provider cache
would, and it is deliberately not here, because none of the shapes is safe on
these runners:

- `TF_PLUGIN_CACHE_DIR` exported for the job is the obvious one-liner, and
the dev job runs 6 inits at once, the prod job 7, the PR plan job 7. HashiCorp's
own CLI-config docs: *"The plugin cache directory is not guaranteed to be
concurrency safe. The provider installer's behavior in environments with multiple
terraform init calls is undefined."* Undefined behaviour in the step this change
exists to make reliable is a bad trade.
- Warming the cache with one sequential init first would be safe only while every
root needs exactly the provider set already in the cache. It does not: 5 roots
also need `hashicorp/archive` and 2 need `hashicorp/random`, and each root pins
`~> 6.0` in its own `.terraform.lock.hcl`, so the first root to bump a version
falls back to a concurrent download — undefined again, and silently.
- A cache persisted across runs (`actions/cache`, or an S3-backed
`provider_installation` mirror) is the only shape that pays back between trains,
and this repo already moved its Docker layer cache out of the Actions cache
because the Actions cache evicts entries under load and a missing blob failed the
build. A cache miss would then be a new way to fail the release.

If this needs to go further, the safe path is a pre-populated mirror built once
per runner and mounted read-only, so concurrent inits only ever read. Not this
PR.

## Deployment Workflow

### Prerequisites
- AWS CLI configured with `work` profile
- Terraform 1.0+ installed
- Docker for building pipeline images
- Node.js 24 for Lambda builds
- Access to `goodparty.org` hosted zone and `*.goodparty.org` certificate
- AWS Secrets Manager secrets: `AI_SECRETS_DEV`, `AI_SECRETS_PROD`

### Complete Deployment (First Time)

#### Step 1: ECR Repository — nothing to deploy

The `gp-ai-projects` repository
(`333022194791.dkr.ecr.us-west-2.amazonaws.com/gp-ai-projects`) already exists and
is managed manually in the console, not by Terraform. It is the one resource here
with no environment dimension, so it belongs to no env's deploy. Skip to step 2.

#### Step 2: Build and Push Docker Image
```bash
cd serve/v1_pipeline

# Build for ARM64 (Fargate ARM64 is cheaper)
docker buildx build --platform linux/arm64 -t serve-analyze-dev -f Dockerfile ../..

# Tag for ECR
ECR_REPO=333022194791.dkr.ecr.us-west-2.amazonaws.com/gp-ai-projects
docker tag serve-analyze-dev:latest ${ECR_REPO}:serve-analyze-dev

# Login and push
aws ecr get-login-password --region us-west-2 --profile work | \
  docker login --username AWS --password-stdin ${ECR_REPO}
docker push ${ECR_REPO}:serve-analyze-dev
```

#### Step 3: Deploy serve-analyze-fargate
```bash
cd infrastructure/environments/dev/serve-analyze-fargate

# No tfvars to create — terraform.auto.tfvars is committed and loaded
# automatically. Do not hand-write terraform.tfvars here.

AWS_PROFILE=work terraform init
AWS_PROFILE=work terraform apply
```

**What this creates:**
- ECS Cluster: `serve-analyze-dev`
- S3 Bucket: `serve-analyze-data-dev`
- Lambda Function: `serve-analyze-trigger-dev`
- SNS Topic: `serve-analyze-pipeline-failures-dev`
- EventBridge Rules: Task failure monitoring

#### Step 4: Deploy Shared Infrastructure (ALB + Route53)
```bash
cd infrastructure/environments/dev/shared-infra

# No tfvars to create — terraform.auto.tfvars is committed and loaded
# automatically. Do not hand-write terraform.tfvars here.

AWS_PROFILE=work terraform init
# The listener rules need SERVE_API_KEY, which the root takes as a variable
# rather than reading AI_SECRETS_DEV itself. CI sets it in ci-apply-root.sh.
export TF_VAR_serve_api_key=$(AWS_PROFILE=work aws secretsmanager get-secret-value \
  --secret-id AI_SECRETS_DEV --query SecretString --output text | jq -r .SERVE_API_KEY)
AWS_PROFILE=work terraform apply
```

**What this creates:**
- ALB: `ai-dev` load balancer
- Target Group: `serve-analyze-dev`
- Listener Rules: `/serve/messages/process` with x-api-key auth
- Route53 Record: `ai-dev.goodparty.org` → ALB

#### Step 5: Verify Deployment

**Test HTTP Trigger:**
```bash
curl -X POST https://ai-dev.goodparty.org/serve/messages/process \
  -H "Content-Type: application/json" \
  -H "x-api-key: YOUR_API_KEY" \
  -d '{
    "csvS3Path": "s3://serve-analyze-data-dev/input/test.csv"
  }'
```

**Test S3 Trigger:**
```bash
# Upload CSV file
aws s3 cp test-data.csv s3://serve-analyze-data-dev/input/test-campaign.csv --profile work

# Watch logs
aws logs tail /ecs/serve-analyze-dev --follow --profile work
```

## Environment Configuration

### Development
- **Domain**: `ai-dev.goodparty.org`
- **ALB**: `ai-dev` load balancer
- **ECS Cluster**: `serve-analyze-dev`
- **Lambda Trigger**: `serve-analyze-trigger-dev`
- **S3 Bucket**: `serve-analyze-data-dev`
- **Docker Image**: `serve-analyze-dev`
- **DynamoDB Table**: `serve-message-v1-dev`

### Production
- **Domain**: `ai.goodparty.org`
- **ALB**: `ai-prod` load balancer
- **ECS Cluster**: `serve-analyze-prod`
- **Lambda Trigger**: `serve-analyze-trigger-prod`
- **S3 Bucket**: `serve-analyze-data-prod`
- **Docker Image**: `serve-analyze-prod`
- **DynamoDB Table**: `serve-message-v1-prod`

## Authentication

### HTTP Trigger (via ALB)
- **Auth**: API Key in `x-api-key` header (required)
- **Validation**: ALB listener rules validate key before Lambda invocation
- **403 Response**: Invalid/missing API key returns 403 Forbidden

```bash
# HTTP POST trigger
curl -X POST https://ai-dev.goodparty.org/serve/messages/process \
  -H "Content-Type: application/json" \
  -H "x-api-key: YOUR_API_KEY_HERE" \
  -d '{
    "csvS3Path": "s3://serve-analyze-data-dev/input/campaign.csv",
    "environment": "production",
    "anonymizeKeywords": ["keyword1"]
  }'
```

### S3 Trigger (Automatic)
- **Auth**: Not required (S3 event notifications are internal)
- **Access Control**: S3 bucket is private, only Lambda can trigger
- **Upload**: Any CSV file uploaded to `input/` triggers a poll run automatically; `feedback-input/` is gp-api's memo drop and runs as `constituent_feedback`

```bash
# S3 upload trigger (no API key needed)
aws s3 cp campaign-data.csv s3://serve-analyze-data-dev/input/campaign.csv
# Pipeline starts automatically
```

## ALB Configuration

**Load Balancer Features:**
- **API Key Validation**: Enforced at ALB listener rule level before Lambda invocation
- **Target Type**: Lambda function (triggers ECS Fargate tasks)
- **SSL/TLS**: HTTPS with certificate from ACM (*.goodparty.org)
- **Path**: `/serve/messages/process` (fixed path, not wildcard)
- **Health Checks**: Not applicable (Lambda invokes ECS tasks on-demand)

**Target Group Configuration:**
```hcl
target_type = "lambda"
target_id   = Lambda ARN (serve-analyze-trigger-dev)
```

**Listener Rules:**
1. **Priority 10**: Valid requests with x-api-key → Forward to Lambda
2. **Priority 15**: Invalid requests without key → 403 Forbidden

**Why ALB + Lambda + Fargate:**
- **Unified Entry Point**: Single HTTPS endpoint for all AI services
- **Authentication at Edge**: ALB validates API keys before Lambda invocation
- **Serverless Scaling**: Fargate tasks scale to zero when idle
- **Cost Efficient**: No idle costs, pay per task execution
- **Easy Service Addition**: Add new paths without infrastructure duplication

## Deployment Frequency

### Docker Image Updates (Most Common ~5-10 minutes)
```bash
# Build new image
cd serve/v1_pipeline
docker buildx build --platform linux/arm64 -t serve-analyze-dev -f Dockerfile ../..

# Push to ECR
ECR_REPO=333022194791.dkr.ecr.us-west-2.amazonaws.com/gp-ai-projects
docker tag serve-analyze-dev:latest ${ECR_REPO}:serve-analyze-dev
aws ecr get-login-password --region us-west-2 | \
  docker login --username AWS --password-stdin ${ECR_REPO}
docker push ${ECR_REPO}:serve-analyze-dev

# ECS will use new image on next task launch
```

### Lambda Code Updates (Rare ~2 minutes)
```bash
cd infrastructure/modules/serve-analyze-fargate/lambda-trigger
npm install && npm run build
zip -r ../lambda-trigger.zip .

cd infrastructure/environments/dev/serve-analyze-fargate
AWS_PROFILE=work terraform apply  # Updates Lambda function
```

### Infrastructure Updates (Occasional ~5-10 minutes)
```bash
cd infrastructure/environments/dev/shared-infra
AWS_PROFILE=work terraform apply  # ALB/Route53/listener rules; needs TF_VAR_serve_api_key (Step 4)

cd infrastructure/environments/dev/serve-analyze-fargate
AWS_PROFILE=work terraform apply  # ECS cluster/S3/SNS/EventBridge
```

### When to Update Infrastructure
- **Shared ALB**: Adding new services, changing API keys, SSL certificates
- **Fargate Module**: Changing task resources (CPU/memory), environment variables, monitoring
- **Docker Image**: Code changes in pipeline (most frequent)

## Monitoring & Observability

### CloudWatch Logs
- **Lambda Trigger**: `/aws/lambda/serve-analyze-trigger-{env}`
- **ECS Tasks**: `/ecs/serve-analyze-{env}`
- **Retention**: 30 days (configurable per environment)


### CloudWatch Metrics
- **ALB**: Request count, target response time, 4xx/5xx errors
- **Lambda Trigger**: Invocations, errors, duration
- **ECS**: Running tasks, CPU/memory utilization, task failures
- **S3**: Object uploads to input/

### Failure Monitoring (Configured)
- **EventBridge Rule**: Captures ECS task failures (exit code ≠ 0)
- **SNS Topic**: `serve-analyze-pipeline-failures-{env}`
- **Email Alerts**: Configurable email notifications
- **CloudWatch Alarm**: High failure rate (>3 tasks in 5 minutes)

**Monitoring Features:**
- Real-time failure notifications (<60 seconds)
- Task tagging (campaign, S3 path, trigger source)
- Direct links to CloudWatch Logs in alerts
- Failure rate tracking and aggregation

For detailed monitoring setup, see:
- `infrastructure/modules/serve-analyze-fargate/FAILURE_MONITORING.md`
- `infrastructure/modules/serve-analyze-fargate/MONITORING_SUMMARY.md`
- `infrastructure/modules/swarm-alert-forwarder/README.md`

## Security

### Network Security
- **HTTPS Everywhere**: SSL/TLS via ALB with ACM certificates
- **VPC Isolation**: ECS tasks run in private subnets with NAT gateway
- **Security Groups**: ECS tasks have restricted egress (HTTPS only to APIs, S3 via VPC endpoint)
- **DDoS Protection**: AWS Shield Standard via ALB
- **S3 Bucket**: Private, block public access enabled

### Access Control
- **API Key Authentication**: ALB validates x-api-key header at edge
- **IAM Roles**: Least privilege for Lambda execution and ECS task roles
- **Secrets Management**: AWS Secrets Manager for API keys (GEMINI_API_KEY, SERVE_API_KEY)
- **S3 Access**: ECS tasks only, Lambda trigger only for reads
- **ECR Access**: ECS task execution role pulls images

### Compliance
- **Data Encryption**:
  - At rest: S3 (AES-256), DynamoDB (AWS managed)
  - In transit: HTTPS everywhere, TLS 1.2+
- **Audit Logging**: CloudTrail enabled for all API calls
- **Access Logs**: ALB logs, ECS task logs, Lambda logs
- **Secrets Rotation**: Support for automatic rotation via Secrets Manager

## Troubleshooting

### Common Issues

**ALB returns 403 Forbidden:**
- Verify x-api-key header is correct
- Check ALB listener rule configuration
- Ensure API key matches value in Secrets Manager

**S3 upload doesn't trigger pipeline:**
- Verify file is uploaded to the `input/` or `feedback-input/` prefix with `.csv` suffix
- Check S3 bucket notification configuration
- Verify Lambda has S3 invoke permission

**ECS task fails to start:**
- Check Docker image exists in ECR
- Verify ECS task role has permissions for Secrets Manager
- Check VPC subnets and security groups
- Review Lambda trigger logs

**Pipeline execution fails:**
- Check ECS task logs: `/ecs/serve-analyze-{env}`
- Verify Secrets Manager secrets exist (GEMINI_API_KEY, SERVE_API_KEY)
- Check S3 permissions for input file access
- Verify DynamoDB table exists and is accessible

**No failure notifications:**
- Confirm SNS subscription
- Check EventBridge rule configuration

### Useful Commands

```bash
# Check ALB status
aws elbv2 describe-load-balancers --names ai-dev --profile work

# Test DNS resolution
dig ai-dev.goodparty.org

# View Lambda trigger logs
aws logs tail /aws/lambda/serve-analyze-trigger-dev --follow --profile work

# View ECS task logs
aws logs tail /ecs/serve-analyze-dev --follow --profile work

# List running ECS tasks
aws ecs list-tasks --cluster serve-analyze-dev --profile work

# Describe specific task
aws ecs describe-tasks --cluster serve-analyze-dev --tasks TASK_ARN --profile work

# Check S3 bucket notifications
aws s3api get-bucket-notification-configuration \
  --bucket serve-analyze-data-dev --profile work

# Test HTTP trigger
curl -X POST https://ai-dev.goodparty.org/serve/messages/process \
  -H "Content-Type: application/json" \
  -H "x-api-key: YOUR_KEY" \
  -d '{"csvS3Path":"s3://serve-analyze-data-dev/input/test.csv"}'

# Test S3 trigger
aws s3 cp test.csv s3://serve-analyze-data-dev/input/test-$(date +%s).csv --profile work
```

## Future Enhancements

### Planned Additions
1. **ML Service**: `/ml/*` path for machine learning inference APIs
2. **Analytics Service**: `/analytics/*` path for data insights and reporting
3. **Step Functions**: Orchestrate complex multi-stage pipelines
4. **Multi-Region**: Global deployment for better performance and resilience
5. **WAF Integration**: Web Application Firewall for enhanced security

### Infrastructure Improvements
1. **ECS Auto Scaling**: Scale Fargate tasks based on queue depth
2. **S3 Batch Operations**: Process large batches of files efficiently
3. **Cost Optimization**: Fargate Spot for non-critical workloads
4. **Monitoring Dashboard**: CloudWatch dashboard for operational metrics
5. **CI/CD Pipeline**: Automated Docker builds and deployments via GitHub Actions
6. **Automated Retry**: Lambda-based retry logic for failed tasks
7. **Data Archival**: Lifecycle policies for S3 data retention

### Documentation
- ✅ **FAILURE_MONITORING.md**: Complete failure detection and recovery guide
- ✅ **MONITORING_SUMMARY.md**: Quick reference for monitoring
- ✅ **S3_TRIGGER_DEPLOYMENT.md**: S3 event trigger deployment guide
- ✅ **USAGE.md**: End-to-end usage examples
- ✅ **ENVIRONMENTS.md**: Environment comparison and deployment flow

---

**🚀 Production-Ready Infrastructure!**

This infrastructure implements AWS best practices for serverless AI workloads:
- **Cost Efficient**: Pay only for task execution time (scale to zero)
- **Highly Available**: Multi-AZ deployment with automatic failover
- **Scalable**: Fargate scales horizontally, handles concurrent pipelines
- **Observable**: Complete monitoring with real-time failure alerts
- **Secure**: Network isolation, encryption at rest/transit, IAM least privilege
- **Maintainable**: Infrastructure as code, modular Terraform design