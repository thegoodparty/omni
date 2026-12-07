#!/usr/bin/env bash
set -euo pipefail

# Runs the deploy backfills as a one-off ECS task on the service's current task
# definition. The release workflow calls this before the Pulumi rollout, with
# the new image, so the backfill never sits on a container's startup path and
# lands before the new code serves. It is not a manual script: the marker and
# advisory lock in runDeployBackfills make it safe to run on every train.
#
# ECS containerOverrides carry only name/command/environment/cpu/memory — no
# image and no entryPoint — so the new image and a bypass of the entrypoint
# have to come from a task definition. This registers a temporary revision
# that copies the service's current one, swaps in the new image, and runs the
# backfill CLI directly instead of the API.

if [ "$#" -ne 3 ]; then
  echo "usage: $0 <cluster> <service> <image-uri>" >&2
  exit 1
fi

CLUSTER="$1"
SERVICE="$2"
IMAGE_URI="$3"
REQUIRE_COMPLETE="${DEPLOY_BACKFILL_REQUIRE_COMPLETE:-false}"

TEMP_TASK_DEFINITION=""
cleanup() {
  if [ -n "$TEMP_TASK_DEFINITION" ]; then
    aws ecs deregister-task-definition \
      --task-definition "$TEMP_TASK_DEFINITION" >/dev/null 2>&1 || true
  fi
}
trap cleanup EXIT

SERVICE_JSON="$(aws ecs describe-services \
  --cluster "$CLUSTER" \
  --services "$SERVICE" \
  --query 'services[0]' \
  --output json)"
# The configured revision can be ahead of what is serving after a stalled deploy.
# A failed replacement with no running tasks must not block Pulumi from replacing it.
SERVING_TASK_DEFINITION="$(jq -r '
  (.deployments // [])
  | map(select((.runningCount // 0) > 0))
  | select(length == 1 and .[0].rolloutState == "COMPLETED")
  | .[0].taskDefinition // empty
' <<<"$SERVICE_JSON")"
if [ "$REQUIRE_COMPLETE" = "true" ] && [ -z "$SERVING_TASK_DEFINITION" ]; then
  echo "$CLUSTER/$SERVICE needs exactly one deployment with running tasks, and it must be COMPLETED" >&2
  exit 1
fi
TASK_DEFINITION="${SERVING_TASK_DEFINITION:-$(jq -r '.taskDefinition' <<<"$SERVICE_JSON")}"
NETWORK_CONFIGURATION="$(jq -c '{
  awsvpcConfiguration: {
    subnets: .networkConfiguration.awsvpcConfiguration.subnets,
    securityGroups: .networkConfiguration.awsvpcConfiguration.securityGroups,
    assignPublicIp: (.networkConfiguration.awsvpcConfiguration.assignPublicIp // "DISABLED")
  }
}' <<<"$SERVICE_JSON")"
TASK_DEF_JSON="$(aws ecs describe-task-definition \
  --task-definition "$TASK_DEFINITION" \
  --query 'taskDefinition' \
  --output json)"
CONTAINER_NAME="$(jq -r '.containerDefinitions[0].name' <<<"$TASK_DEF_JSON")"
LOG_GROUP="$(jq -r \
  '.containerDefinitions[0].logConfiguration.options."awslogs-group" // empty' \
  <<<"$TASK_DEF_JSON")"

PREVIOUS_IMAGE_TAG=""
if [ -n "$SERVING_TASK_DEFINITION" ]; then
  PREVIOUS_IMAGE_TAG="$(jq -r '
    .containerDefinitions[0].image // empty | capture(":(?<tag>[0-9a-f]{40})$").tag
  ' <<<"$TASK_DEF_JSON")"
fi
if [ "$REQUIRE_COMPLETE" = "true" ] && [ -z "$PREVIOUS_IMAGE_TAG" ]; then
  echo "The serving image for $CLUSTER/$SERVICE is not tagged with a commit SHA" >&2
  exit 1
fi

REGISTRATION="$(jq \
  --arg name "$CONTAINER_NAME" \
  --arg image "$IMAGE_URI" \
  --arg requireComplete "$REQUIRE_COMPLETE" \
  --arg previousImageTag "$PREVIOUS_IMAGE_TAG" \
  --arg gitSha "${IMAGE_URI##*:}" \
  'del(
     .taskDefinitionArn, .revision, .status, .requiresAttributes,
     .compatibilities, .registeredAt, .registeredBy, .deregisteredAt, .tags
   )
   | .containerDefinitions |= map(
       if .name == $name then
         .image = $image
         | .entryPoint = ["node"]
         | .command = ["dist/deployBackfills/runDeployBackfills.cli.js"]
         | .environment = (
             (.environment // [])
             | map(select(.name != "DEPLOY_BACKFILL_REQUIRE_COMPLETE"
                          and .name != "DEPLOY_BACKFILL_PREVIOUS_IMAGE_TAG"
                          and .name != "GIT_SHA"))
             | . + [
                 {name: "DEPLOY_BACKFILL_REQUIRE_COMPLETE", value: $requireComplete},
                 {name: "DEPLOY_BACKFILL_PREVIOUS_IMAGE_TAG", value: $previousImageTag},
                 {name: "GIT_SHA", value: $gitSha}
               ]
           )
       else . end
     )
   | with_entries(select(.value != null))' <<<"$TASK_DEF_JSON")"

TEMP_TASK_DEFINITION="$(aws ecs register-task-definition \
  --cli-input-json "$REGISTRATION" \
  --query 'taskDefinition.taskDefinitionArn' \
  --output text)"
if [ -z "$TEMP_TASK_DEFINITION" ] || [ "$TEMP_TASK_DEFINITION" = "None" ]; then
  echo "Failed to register the deploy-backfill task definition" >&2
  exit 1
fi
echo "Deploy-backfill task definition: $TEMP_TASK_DEFINITION"

RUN_JSON="$(aws ecs run-task \
  --cluster "$CLUSTER" \
  --task-definition "$TEMP_TASK_DEFINITION" \
  --launch-type FARGATE \
  --network-configuration "$NETWORK_CONFIGURATION" \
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

echo "Deploy-backfill task stopped: ${STOPPED_REASON:-no reason} (exit ${EXIT_CODE:-unknown})"
if [ -n "$LOG_GROUP" ]; then
  aws logs tail "$LOG_GROUP" --since 15m --format short 2>/dev/null | tail -80 || true
fi
if [ "$EXIT_CODE" != "0" ]; then
  exit 1
fi
