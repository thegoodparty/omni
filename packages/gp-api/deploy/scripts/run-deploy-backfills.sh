#!/usr/bin/env bash
set -euo pipefail

# Runs the deploy backfills as a one-off ECS task on the service's current task
# definition. The release workflow calls this before the Pulumi rollout, with
# the new image, so the backfill never sits on a container's startup path and
# lands before the new code serves. It is not a manual script: the marker and
# advisory lock in runDeployBackfills make it safe to run on every train.

if [ "$#" -ne 3 ]; then
  echo "usage: $0 <cluster> <service> <image-uri>" >&2
  exit 1
fi

CLUSTER="$1"
SERVICE="$2"
IMAGE_URI="$3"

SERVICE_JSON="$(aws ecs describe-services \
  --cluster "$CLUSTER" \
  --services "$SERVICE" \
  --query 'services[0]' \
  --output json)"
TASK_DEFINITION="$(jq -r '.taskDefinition' <<<"$SERVICE_JSON")"
NETWORK_CONFIGURATION="$(jq -c '{
  awsvpcConfiguration: {
    subnets: .networkConfiguration.awsvpcConfiguration.subnets,
    securityGroups: .networkConfiguration.awsvpcConfiguration.securityGroups,
    assignPublicIp: (.networkConfiguration.awsvpcConfiguration.assignPublicIp // "DISABLED")
  }
}' <<<"$SERVICE_JSON")"
CONTAINER_NAME="$(aws ecs describe-task-definition \
  --task-definition "$TASK_DEFINITION" \
  --query 'taskDefinition.containerDefinitions[0].name' \
  --output text)"
OVERRIDES="$(jq -nc \
  --arg name "$CONTAINER_NAME" \
  --arg image "$IMAGE_URI" \
  '{containerOverrides: [{name: $name, image: $image, command: ["node", "dist/deployBackfills/runDeployBackfills.cli.js"]}]}')"

RUN_JSON="$(aws ecs run-task \
  --cluster "$CLUSTER" \
  --task-definition "$TASK_DEFINITION" \
  --launch-type FARGATE \
  --network-configuration "$NETWORK_CONFIGURATION" \
  --overrides "$OVERRIDES" \
  --output json)"
TASK_ARN="$(jq -r '.tasks[0].taskArn // empty' <<<"$RUN_JSON")"
if [ -z "$TASK_ARN" ]; then
  echo "Failed to start the deploy-backfill task:"
  jq '.failures' <<<"$RUN_JSON"
  exit 1
fi
echo "Deploy-backfill task: $TASK_ARN"

aws ecs wait tasks-stopped --cluster "$CLUSTER" --tasks "$TASK_ARN"
TASK_JSON="$(aws ecs describe-tasks \
  --cluster "$CLUSTER" \
  --tasks "$TASK_ARN" \
  --output json)"
EXIT_CODE="$(jq -r \
  --arg name "$CONTAINER_NAME" \
  '.tasks[0].containers[] | select(.name == $name) | .exitCode // empty' \
  <<<"$TASK_JSON")"
STOPPED_REASON="$(jq -r '.tasks[0].stoppedReason // empty' <<<"$TASK_JSON")"
LOG_GROUP="$(aws ecs describe-task-definition \
  --task-definition "$TASK_DEFINITION" \
  --query 'taskDefinition.containerDefinitions[0].logConfiguration.options."awslogs-group"' \
  --output text)"

echo "Deploy-backfill task stopped: ${STOPPED_REASON:-no reason} (exit ${EXIT_CODE:-unknown})"
if [ -n "$LOG_GROUP" ] && [ "$LOG_GROUP" != "None" ]; then
  aws logs tail "$LOG_GROUP" --since 15m --format short 2>/dev/null | tail -80 || true
fi
if [ "$EXIT_CODE" != "0" ]; then
  exit 1
fi