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

cat >"$tmp/service.json" <<'JSON'
{"taskDefinition":"arn:aws:ecs:us-west-2:1:task-definition/gp-api:1257",
 "networkConfiguration":{"awsvpcConfiguration":{"subnets":["subnet-a","subnet-b"],"securityGroups":["sg-1"],"assignPublicIp":"DISABLED"}}}
JSON

# Shaped like describe-task-definition: runtime fields the registration needs,
# plus every describe-only field a re-registration must drop.
cat >"$tmp/task-definition.json" <<'JSON'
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
   {"name":"gp-api","image":"1.dkr.ecr.us-west-2.amazonaws.com/gp-api:old",
    "essential":true,"cpu":0,"memory":8192,
    "entryPoint":["./docker-entrypoint.sh"],"command":[],
    "environment":[{"name":"NODE_ENV","value":"production"},
                   {"name":"DEPLOY_BACKFILL_REQUIRE_COMPLETE","value":"stale"}],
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

out=$(DEPLOY_BACKFILL_REQUIRE_COMPLETE=true bash "$run_backfills" cluster svc \
  "1.dkr.ecr.us-west-2.amazonaws.com/gp-api:new" 2>&1)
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
  [ "$(jq -r '.containerDefinitions[0].image' "$reg")" = \
    "1.dkr.ecr.us-west-2.amazonaws.com/gp-api:new" ] ||
    fail "registration did not swap in the new image"
  [ "$(jq -c '.containerDefinitions[0].entryPoint' "$reg")" = '["node"]' ] ||
    fail "registration did not set entryPoint to [\"node\"]"
  [ "$(jq -c '.containerDefinitions[0].command' "$reg")" = \
    '["dist/deployBackfills/runDeployBackfills.cli.js"]' ] ||
    fail "registration did not set command to the backfill CLI"
  [ "$(jq -c '.containerDefinitions[0].environment' "$reg")" = \
    '[{"name":"NODE_ENV","value":"production"},{"name":"DEPLOY_BACKFILL_REQUIRE_COMPLETE","value":"true"},{"name":"GIT_SHA","value":"new"}]' ] ||
    fail "registration did not forward strict mode, the new image SHA, and other environment variables"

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

grep -qF -- "$R_TD_ARN" "$tmp/deregister.args" 2>/dev/null ||
  fail "the temporary task definition was not deregistered"

if DEPLOY_BACKFILL_REQUIRE_COMPLETE='' FAKE_EXIT_CODE=1 \
  bash "$run_backfills" cluster svc \
  "1.dkr.ecr.us-west-2.amazonaws.com/gp-api:new" >/dev/null 2>&1; then
  fail "the script allowed rollout after the backfill task failed"
fi
[ "$(jq -r '.containerDefinitions[0].environment[]
  | select(.name == "DEPLOY_BACKFILL_REQUIRE_COMPLETE") | .value' "$reg")" = false ] ||
  fail "registration did not default to permissive mode"

echo
if [ "$failures" -ne 0 ]; then
  echo "::error::$failures run-deploy-backfills self-test failure(s)"
  exit 1
fi
echo "run-deploy-backfills self-test passed"
