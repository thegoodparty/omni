#!/usr/bin/env bash
set -euo pipefail

cluster="${1:?ECS cluster is required}"
service="${2:?ECS service is required}"
sha="${3:?Serving commit is required}"

service_json=$(aws ecs describe-services --cluster "$cluster" --services "$service" --output json)
task_definition=$(jq -er '
  .services[0] | select(
    .desiredCount > 0 and .runningCount == .desiredCount and
    (.deployments | length) == 1 and
    .deployments[0].rolloutState == "COMPLETED"
  ) | .taskDefinition' <<<"$service_json")
image=$(aws ecs describe-task-definition --task-definition "$task_definition" --output json   | jq -er --arg service "$service" '.taskDefinition.containerDefinitions[] | select(.name == $service).image')
if [[ "$image" != */gp-api:"$sha" ]]; then
  echo "Expected $service to be serving $sha; found $image" >&2
  exit 1
fi

network=$(jq -ec '.services[0].networkConfiguration' <<<"$service_json")
overrides=$(jq -cn --arg name "$service" '{containerOverrides: [{name: $name, command: ["retire-job-queues"]}]}')
task=$(aws ecs run-task --cluster "$cluster" --task-definition "$task_definition"   --launch-type FARGATE --network-configuration "$network" --overrides "$overrides"   --started-by gp-api-retire-job-queues --output json   | jq -er '.tasks[0].taskArn // error(.failures | tostring)')
echo "Retiring removed queues for $service in $task"
aws ecs wait tasks-stopped --cluster "$cluster" --tasks "$task"
aws ecs describe-tasks --cluster "$cluster" --tasks "$task" --output json   | jq -e --arg service "$service" '.tasks[0].containers[] | select(.name == $service) | .exitCode == 0' >/dev/null
