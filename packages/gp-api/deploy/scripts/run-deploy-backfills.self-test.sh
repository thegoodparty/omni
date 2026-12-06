#!/usr/bin/env bash
# Fixture self-test for run-deploy-backfills.sh. A fake `aws` on PATH serves a
# canned task definition and records the registration JSON it is handed, so the
# temporary revision's contents are checked without AWS access or network. `jq`
# is real: the script's whole job is the jq transform, so faking it would test
# nothing.
#
# Usage: run-deploy-backfills.self-test.sh
set -uo pipefail

here=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
run_backfills="$here/run-deploy-backfills.sh"
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT

mkdir -p "$tmp/bin"
cat >"$tmp/bin/aws" <<'FAKE'
#!/usr/bin/env bash
set -uo pipefail
args="$*"
case "$args" in
  *"ecs describe-services"*)
    cat "$FAKE_DIR/service.json"
    ;;
  *"ecs describe-task-definition"*)
    # The script asks for --query 'taskDefinition' --output json.
    printf '%s' "$args" >"$FAKE_DIR/describe-definition.args"
    cat "$FAKE_DIR/task-definition.json"
    ;;
  *"ecs register-task-definition"*)
    # Capture the registration document the script built, then answer with a
    # revision ARN the way the real call does.
    prev=""
    for a in "$@"; do
      if [ "$prev" = "--cli-input-json" ]; then printf '%s' "$a" >"$FAKE_DIR/registration.json"; fi
      prev="$a"
    done
    echo "$R_TD_ARN"
    ;;
  *"ecs run-task"*)
    printf '%s' "$args" >"$FAKE_DIR/run-task.args"
    echo '{"tasks":[{"taskArn":"arn:aws:ecs:us-west-2:1:task/svc/abc"}],"failures":[]}'
    ;;
  *"ecs wait"*)
    echo "Waiting for tasks to be stopped..."
    ;;
  *"ecs describe-tasks"*)
    printf '{"tasks":[{"containers":[{"name":"gp-api","exitCode":%s}],"stoppedReason":"Essential container in task exited"}]}\n' "${FAKE_EXIT_CODE:-0}"
    ;;
  *"ecs deregister-task-definition"*)
    printf '%s' "$args" >"$FAKE_DIR/deregister.args"
    echo '{}'
    ;;
  *"logs tail"*)
    echo "backfill log line"
    ;;
  *)
    echo "fake aws: unexpected call: $*" >&2
    exit 127
    ;;
esac
FAKE
chmod +x "$tmp/bin/aws"
export PATH="$tmp/bin:$PATH"

export FAKE_DIR="$tmp"
export R_TD_ARN="arn:aws:ecs:us-west-2:1:task-definition/gp-api:999"
serving_tag=0123456789abcdef0123456789abcdef01234567

cat >"$tmp/service.json" <<'JSON'
{"taskDefinition":"arn:aws:ecs:us-west-2:1:task-definition/gp-api:1258",
 "deployments":[
   {"taskDefinition":"arn:aws:ecs:us-west-2:1:task-definition/gp-api:1257","rolloutState":"COMPLETED","runningCount":4},
   {"taskDefinition":"arn:aws:ecs:us-west-2:1:task-definition/gp-api:1258","rolloutState":"FAILED","runningCount":0}
 ],
 "networkConfiguration":{"awsvpcConfiguration":{"subnets":["subnet-a","subnet-b"],"securityGroups":["sg-1"],"assignPublicIp":"DISABLED"}}}
JSON

# Shaped like describe-task-definition: runtime fields the registration needs,
# plus every describe-only field a re-registration must drop.
cat >"$tmp/task-definition.json" <<JSON
{"taskDefinitionArn":"arn:aws:ecs:us-west-2:1:task-definition/gp-api:1257",
 "revision":1257,"status":"ACTIVE","registeredAt":"2026-12-05T00:00:00Z",
 "registeredBy":"arn:aws:iam::1:user/deploy","deregisteredAt":null,
 "requiresAttributes":[{"name":"ecs.capability.execution-role-ecr-pull"}],
 "compatibilities":["EC2","FARGATE"],
 "family":"gp-api","taskRoleArn":"arn:aws:iam::1:role/task",
 "executionRoleArn":"arn:aws:iam::1:role/execution",
 "networkMode":"awsvpc","requiresCompatibilities":["FARGATE"],
 "cpu":"4096","memory":"8192",
 "runtimePlatform":{"cpuArchitecture":"X86_64","operatingSystemFamily":"LINUX"},
 "ephemeralStorage":{"sizeInGiB":30},
 "volumes":[],
 "placementConstraints":[],
 "containerDefinitions":[
   {"name":"gp-api","image":"1.dkr.ecr.us-west-2.amazonaws.com/gp-api:$serving_tag",
    "essential":true,"cpu":0,"memory":8192,
    "entryPoint":["./docker-entrypoint.sh"],"command":[],
    "environment":[
      {"name":"NODE_ENV","value":"production"},
      {"name":"DEPLOY_BACKFILL_REQUIRE_COMPLETE","value":"false"},
      {"name":"DEPLOY_BACKFILL_PREVIOUS_IMAGE_TAG","value":"stale"},
      {"name":"GIT_SHA","value":"$serving_tag"}
    ],
    "portMappings":[{"containerPort":80,"protocol":"tcp"}],
    "logConfiguration":{"logDriver":"awslogs","options":{"awslogs-group":"/ecs/gp-api-prod","awslogs-region":"us-west-2"}}}
 ]}
JSON

failures=0
fail() {
  echo "FAIL $1"
  failures=$((failures + 1))
}

if ! bash -n "$run_backfills"; then
  fail "run-deploy-backfills.sh does not parse"
fi

image_uri=1.dkr.ecr.us-west-2.amazonaws.com/gp-api:new
out=$(DEPLOY_BACKFILL_REQUIRE_COMPLETE=true bash "$run_backfills" cluster svc "$image_uri" 2>&1)
status=$?
if [ "$status" -ne 0 ]; then
  fail "script exited $status on a successful run"
  sed 's/^/    /' <<<"$out"
fi
printf '%s\n' "$out" | sed 's/^/    /'

reg="$tmp/registration.json"
if [ ! -f "$reg" ]; then
  fail "the script never registered a task definition"
else
  # The new image and the direct-node entrypoint are the point of the fix.
  [ "$(jq -r '.containerDefinitions[0].image' "$reg")" = "$image_uri" ] ||
    fail "registration did not swap in the new image"
  [ "$(jq -c '.containerDefinitions[0].entryPoint' "$reg")" = '["node"]' ] ||
    fail "registration did not set entryPoint to [\"node\"]"
  [ "$(jq -c '.containerDefinitions[0].command' "$reg")" = \
    '["dist/deployBackfills/runDeployBackfills.cli.js"]' ] ||
    fail "registration did not set command to the backfill CLI"
  jq -e --arg tag "$serving_tag" '.containerDefinitions[0].environment == [
    {name: "NODE_ENV", value: "production"},
    {name: "DEPLOY_BACKFILL_REQUIRE_COMPLETE", value: "true"},
    {name: "DEPLOY_BACKFILL_PREVIOUS_IMAGE_TAG", value: $tag},
    {name: "GIT_SHA", value: "new"}
  ]' "$reg" >/dev/null || fail "registration did not inject the strict settings"

  # Everything the runtime needs must survive the copy, or the task cannot start.
  for f in taskRoleArn executionRoleArn networkMode requiresCompatibilities \
    volumes placementConstraints cpu memory ephemeralStorage runtimePlatform; do
    [ "$(jq -c --arg f "$f" '.[$f]' "$reg")" = \
      "$(jq -c --arg f "$f" '.[$f]' "$tmp/task-definition.json")" ] ||
      fail "registration changed or dropped $f"
  done
  [ "$(jq '.containerDefinitions | length' "$reg")" = 1 ] ||
    fail "registration changed the container definitions"

  # A describe-only field left in is a ParamValidation failure, not a warning.
  for f in taskDefinitionArn revision status requiresAttributes compatibilities \
    registeredAt registeredBy deregisteredAt; do
    [ "$(jq --arg f "$f" 'has($f)' "$reg")" = "false" ] ||
      fail "registration kept describe-only field $f"
  done

  # Unknown/null top-level fields make register-task-definition reject the body.
  [ "$(jq '[to_entries[] | select(.value == null)] | length' "$reg")" = 0 ] ||
    fail "registration contains a null-valued top-level field"
fi

# The one-off task runs the temporary revision, with no overrides at all.
if [ ! -f "$tmp/run-task.args" ]; then
  fail "the script never ran the task"
else
  grep -qF -- "$R_TD_ARN" "$tmp/run-task.args" ||
    fail "run-task did not use the registered revision"
  grep -qF -- "ecs run-task" "$tmp/run-task.args" ||
    fail "run-task not invoked"
  if grep -qF -- "--overrides" "$tmp/run-task.args"; then
    fail "run-task still passes --overrides"
  fi
fi

grep -qF -- "--task-definition arn:aws:ecs:us-west-2:1:task-definition/gp-api:1257" \
  "$tmp/describe-definition.args" 2>/dev/null ||
  fail "the previous image was not read from the serving deployment"

grep -qF -- "$R_TD_ARN" "$tmp/deregister.args" 2>/dev/null ||
  fail "the temporary task definition was not deregistered"

rm -f "$tmp/deregister.args"
if FAKE_EXIT_CODE=1 DEPLOY_BACKFILL_REQUIRE_COMPLETE=true \
  bash "$run_backfills" cluster svc "$image_uri" >/dev/null 2>&1; then
  fail "an unsuccessful backfill task did not fail the runner"
fi
grep -qF -- "$R_TD_ARN" "$tmp/deregister.args" 2>/dev/null ||
  fail "the temporary task definition was not deregistered after failure"

cp "$tmp/service.json" "$tmp/failed-replacement.json"
jq '.deployments[1].rolloutState = "IN_PROGRESS"' \
  "$tmp/failed-replacement.json" >"$tmp/service.json"
if ! DEPLOY_BACKFILL_REQUIRE_COMPLETE=true \
  bash "$run_backfills" cluster svc "$image_uri" >/dev/null 2>&1; then
  fail "the strict runner rejected an in-progress replacement with no running tasks"
fi

for deployments in \
  '.deployments[0].rolloutState = "IN_PROGRESS"' \
  '.deployments[0].runningCount = 0' \
  '.deployments[1] += {rolloutState: "IN_PROGRESS", runningCount: 1}' \
  '.deployments[1] += {rolloutState: "COMPLETED", runningCount: 1}' \
  '.deployments[1].runningCount = 1'; do
  jq "$deployments" "$tmp/failed-replacement.json" >"$tmp/service.json"
  rm -f "$reg" "$tmp/run-task.args"
  if DEPLOY_BACKFILL_REQUIRE_COMPLETE=true \
    bash "$run_backfills" cluster svc "$image_uri" >/dev/null 2>&1; then
    fail "the strict runner accepted $deployments"
  fi
  if [ -f "$reg" ] || [ -f "$tmp/run-task.args" ]; then
    fail "the strict runner launched a task without a single completed, serving deployment"
  fi
done

if ! DEPLOY_BACKFILL_REQUIRE_COMPLETE='' \
  bash "$run_backfills" cluster svc "$image_uri" >/dev/null 2>&1; then
  fail "the permissive runner did not fall back to the configured task definition"
fi
grep -qF -- "--task-definition arn:aws:ecs:us-west-2:1:task-definition/gp-api:1258" \
  "$tmp/describe-definition.args" 2>/dev/null ||
  fail "the permissive runner did not copy the configured revision"
jq -e '.containerDefinitions[0].environment == [
  {name: "NODE_ENV", value: "production"},
  {name: "DEPLOY_BACKFILL_REQUIRE_COMPLETE", value: "false"},
  {name: "DEPLOY_BACKFILL_PREVIOUS_IMAGE_TAG", value: ""},
  {name: "GIT_SHA", value: "new"}
]' "$reg" >/dev/null || fail "registration did not inject the permissive settings"

echo
if [ "$failures" -ne 0 ]; then
  echo "::error::$failures run-deploy-backfills self-test failure(s)"
  exit 1
fi
echo "run-deploy-backfills self-test passed"
