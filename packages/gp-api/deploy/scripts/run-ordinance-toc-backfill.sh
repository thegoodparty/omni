#!/usr/bin/env bash
set -euo pipefail

WRITER_SHA=b65aa3d97f1175c0e87806cc5f1200b5a0f5968d
BACKFILL=packages/gp-api/src/ordinances/deploy/ordinanceTocBackfill.cli.ts
COMMAND=dist/ordinances/deploy/ordinanceTocBackfill.cli.js
MARKER_MISSING=20

if [ "${1:-}" = check-target ]; then
  if ! git merge-base --is-ancestor "$WRITER_SHA" HEAD; then
    echo "::error::The selected release target predates the municipal-code TOC writer and could invalidate cutover proof" >&2
    exit 1
  fi
  if ! git merge-base --is-ancestor HEAD "$GITHUB_WORKFLOW_SHA" ||
    ! git grep -qF 'await this.ordinanceCode.readArtifactToc(' HEAD -- \
      packages/gp-api/src/chats/general/ordinance-flow/services/ordinanceFlowTools.service.ts; then
    echo "::error::The selected release target is not a release ancestor with the ordinance TOC fallback reader" >&2
    exit 1
  fi
  if [ ! -f "$BACKFILL" ]; then
    echo "::notice::Explicit historical release has the TOC writer and fallback reader; skipping reconciliation"
    echo 'skip=true' >> "$GITHUB_OUTPUT"
  fi
  exit 0
fi

if [ "$#" -ne 3 ]; then
  echo "usage: $0 check-target | <cluster> <service> <image-uri>" >&2
  exit 1
fi

CLUSTER="$1"
SERVICE="$2"
IMAGE_URI="$3"

TEMP_TASK_DEFINITION=""
cleanup() {
  if [ -n "$TEMP_TASK_DEFINITION" ]; then
    aws ecs deregister-task-definition --task-definition "$TEMP_TASK_DEFINITION" >/dev/null 2>&1 || true
  fi
}
trap cleanup EXIT

SERVICE_JSON="$(aws ecs describe-services --cluster "$CLUSTER" --services "$SERVICE" \
  --query 'services[0]' --output json)"
TASK_DEFINITION="$(jq -er '
  ([.deployments[] | select(.rolloutState == "COMPLETED" and .runningCount > 0)][0].taskDefinition
   // .taskDefinition) | strings
' <<<"$SERVICE_JSON")"
NETWORK_CONFIGURATION="$(jq -c '{awsvpcConfiguration: .networkConfiguration.awsvpcConfiguration}' <<<"$SERVICE_JSON")"
TASK_DEF_JSON="$(aws ecs describe-task-definition --task-definition "$TASK_DEFINITION" \
  --query taskDefinition --output json)"
CONTAINER="$(jq -er '.containerDefinitions[0].name | strings' <<<"$TASK_DEF_JSON")"
REGISTRATION="$(jq --arg name "$CONTAINER" --arg image "$IMAGE_URI" '
  del(.taskDefinitionArn, .revision, .status, .requiresAttributes, .compatibilities,
      .registeredAt, .registeredBy, .deregisteredAt, .tags)
  | .containerDefinitions |= map(if .name == $name then .image = $image | .entryPoint = ["node"] else . end)
  | with_entries(select(.value != null))' <<<"$TASK_DEF_JSON")"
TEMP_TASK_DEFINITION="$(aws ecs register-task-definition --cli-input-json "$REGISTRATION" \
  --query 'taskDefinition.taskDefinitionArn' --output text)"
if [ -z "$TEMP_TASK_DEFINITION" ] || [ "$TEMP_TASK_DEFINITION" = None ]; then
  echo "::warning::Could not register ordinance TOC task" >&2
  exit 1
fi

run_task() {
  local mode="$1" overrides result task_arn task_json group prefix
  overrides="$(jq -cn --arg name "$CONTAINER" --arg cmd "$COMMAND" --arg mode "$mode" \
    '{containerOverrides: [{name: $name, command: [$cmd, $mode]}]}')"
  result="$(aws ecs run-task --cluster "$CLUSTER" --task-definition "$TEMP_TASK_DEFINITION" \
    --launch-type FARGATE --network-configuration "$NETWORK_CONFIGURATION" \
    --overrides "$overrides" --output json)"
  task_arn="$(jq -er '.tasks[0].taskArn | strings' <<<"$result")"
  aws ecs wait tasks-stopped --cluster "$CLUSTER" --tasks "$task_arn"
  task_json="$(aws ecs describe-tasks --cluster "$CLUSTER" --tasks "$task_arn" --output json)"
  TASK_EXIT_CODE="$(jq -er --arg name "$CONTAINER" \
    '.tasks[0].containers[] | select(.name == $name) | .exitCode | numbers' <<<"$task_json")"
  echo "Ordinance TOC $mode task stopped (exit $TASK_EXIT_CODE)"
  group="$(jq -r '.containerDefinitions[0].logConfiguration.options."awslogs-group" // empty' <<<"$TASK_DEF_JSON")"
  prefix="$(jq -r '.containerDefinitions[0].logConfiguration.options."awslogs-stream-prefix" // empty' <<<"$TASK_DEF_JSON")"
  if [ -n "$group" ] && [ -n "$prefix" ]; then
    aws logs tail "$group" --since 15m --format short \
      --log-stream-names "$prefix/$CONTAINER/${task_arn##*/}" 2>/dev/null \
      | grep -E '\[ordinance-toc\]|ordinance_toc_(execution_failed|missing_database_config)' || true
  fi
}

run_task status
case "$TASK_EXIT_CODE" in
  0) exit 0 ;;
  "$MARKER_MISSING") ;;
  *) exit 1 ;;
esac

# A failed, empty rollout cannot start more tasks. An IN_PROGRESS rollout can,
# even with zero tasks, so check its image alongside the currently serving one.
SERVICE_JSON="$(aws ecs describe-services --cluster "$CLUSTER" --services "$SERVICE" \
  --query 'services[0]' --output json)"
if ! jq -e '
  .taskDefinition as $configured
  | any(.deployments[]; .taskDefinition == $configured)
    and any(.deployments[]; .rolloutState == "COMPLETED" and .runningCount > 0)
' <<<"$SERVICE_JSON" >/dev/null; then
  echo "::warning::Initial ordinance TOC reconcile needs a known configured revision and a completed serving deployment" >&2
  exit 1
fi
REVISIONS="$(jq -r '
  .taskDefinition,
  (.deployments[] | select(.rolloutState != "FAILED" or .runningCount != 0 or .pendingCount != 0)
   | .taskDefinition)' <<<"$SERVICE_JSON")"

# ECS desired STOPPED may still contain a task executing during shutdown.
for desired in RUNNING STOPPED; do
  listed="$(aws ecs list-tasks --cluster "$CLUSTER" --service-name "$SERVICE" \
    --desired-status "$desired" --output json)"
  listed_arns="$(jq -r '.taskArns[]' <<<"$listed")"
  arns=()
  while IFS= read -r arn; do
    if [ -n "$arn" ]; then arns+=("$arn"); fi
  done <<<"$listed_arns"
  for ((i = 0; i < ${#arns[@]}; i += 100)); do
    batch=("${arns[@]:i:100}")
    tasks="$(aws ecs describe-tasks --cluster "$CLUSTER" --tasks "${batch[@]}" --output json)"
    if ! jq -e --argjson count "${#batch[@]}" \
      '(.tasks | length) == $count and ((.failures // []) | length) == 0' <<<"$tasks" >/dev/null; then
      echo "::warning::Initial ordinance TOC reconcile cannot account for service tasks" >&2
      exit 1
    fi
    REVISIONS+=$'\n'"$(jq -r '.tasks[] | select(.lastStatus != "STOPPED") | .taskDefinitionArn' <<<"$tasks")"
  done
done

while IFS= read -r revision; do
  [ -n "$revision" ] || continue
  image="$(aws ecs describe-task-definition --task-definition "$revision" \
    --query 'taskDefinition.containerDefinitions[0].image' --output text)"
  tag="${image##*:}"
  if [[ ! "$tag" =~ ^[0-9a-f]{40}$ ]] || ! git merge-base --is-ancestor "$WRITER_SHA" "$tag"; then
    echo "::warning::Initial ordinance TOC reconcile requires all serving or potentially active tasks to have the writer" >&2
    exit 1
  fi
done <<<"$(sort -u <<<"$REVISIONS")"

run_task reconcile
[ "$TASK_EXIT_CODE" = 0 ]
