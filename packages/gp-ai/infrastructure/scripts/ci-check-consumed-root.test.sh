#!/usr/bin/env bash
#
# Fixture test for ci-check-consumed-root.sh.
#
# WHY A TEST EXISTS HERE AND NOTHING ELSE LIKE IT DOES. This script is the only
# thing standing between the release train and a destroyed producer root, and it
# is called from a shell script that CI exercises exactly once per release. A bug
# in it is invisible until a real deploy fails or, worse, does not. It already
# shipped one: `ci-apply-root.sh` passed the plan JSON text where this script
# expects a path, so every apply that had changes was refused — a gate that
# blocks ordinary work rather than the thing it was written for.
#
# Runs with no AWS, no terraform and no network: every case is a fixture plan
# JSON plus the committed environment config. `bash scripts/ci-check-consumed-root.test.sh`.
set -uo pipefail

here="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
script="$here/scripts/ci-check-consumed-root.sh"
tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT

pass=0
fail=0

# run_case <name> <root> <json-body> <expected-exit>
run_case() {
  local name="$1" root="$2" body="$3" expected="$4"
  local file="$tmp/plan.json"
  printf '%s' "$body" >"$file"
  local out rc
  out=$(bash "$script" "$root" "$file" 2>&1)
  rc=$?
  if [ "$rc" -eq "$expected" ]; then
    printf 'ok   %s\n' "$name"
    pass=$((pass + 1))
  else
    printf 'FAIL %s\n  root=%s expected=%s got=%s\n  %s\n' \
      "$name" "$root" "$expected" "$rc" "$out"
    fail=$((fail + 1))
  fi
}

destroy_one='{"resource_changes":[{"address":"x","change":{"actions":["delete"]}}]}'
noop='{"resource_changes":[{"address":"x","change":{"actions":["no-op"]}}]}'
ecs_replace='{"resource_changes":[{"address":"y","type":"aws_ecs_task_definition","change":{"actions":["delete","create"]}}]}'
ecs_and_real_destroy='{"resource_changes":[{"address":"y","type":"aws_ecs_task_definition","change":{"actions":["delete","create"]}},{"address":"z","change":{"actions":["delete"]}}]}'

# --- refuses a consumed producer -------------------------------------------
# prod/shared-infra reads both of these; emptying either destroys a live Lambda
# and then blocks every later prod release on the missing output attribute.
run_case "prod/alert-filter, read by prod/shared-infra"         prod/alert-filter          "$destroy_one" 1
run_case "prod/ddhq-matcher-fargate, read by prod/shared-infra" prod/ddhq-matcher-fargate  "$destroy_one" 1
run_case "dev/serve-analyze-fargate, read by dev/shared-infra"  dev/serve-analyze-fargate  "$destroy_one" 1
run_case "dev/ddhq-matcher-fargate, read by dev/shared-infra"   dev/ddhq-matcher-fargate   "$destroy_one" 1

# --- allows an ordinary teardown -------------------------------------------
# Nothing reads these, so emptying one in a single merge is the normal case the
# whole PR exists to unblock.
run_case "prod/case-scout, nothing reads it"        prod/case-scout             "$destroy_one" 0
run_case "prod/autopilot-bot, nothing reads it"     prod/autopilot-bot          "$destroy_one" 0
run_case "prod/agent-run-inputs, nothing reads it"  prod/agent-run-inputs       "$destroy_one" 0
run_case "dev/case-scout, nothing reads it"         dev/case-scout              "$destroy_one" 0

# --- non-destructive plans are never refused --------------------------------
run_case "clean plan on a consumed producer"        prod/alert-filter           "$noop" 0

# --- the ECS task-definition exemption --------------------------------------
# Every ECS deploy replaces its task definition. Counting that would refuse
# routine releases of any root that happens to be a producer.
run_case "ECS task-definition replace only"         prod/alert-filter           "$ecs_replace" 0
run_case "ECS replace alongside a real destroy"     prod/alert-filter           "$ecs_and_real_destroy" 1

# --- fails closed ------------------------------------------------------------
run_case "unparseable plan JSON"                    dev/shared-infra            'not json' 1

# A root that does not exist has no readable backend key, so a destructive plan
# against it must refuse rather than pass.
run_case "unknown root, destructive"                prod/does-not-exist         "$destroy_one" 1

# --- missing planfile --------------------------------------------------------
if bash "$script" prod/case-scout "$tmp/absent.json" >/dev/null 2>&1; then
  echo "FAIL missing planfile should fail closed"
  fail=$((fail + 1))
else
  echo "ok   missing planfile fails closed"
  pass=$((pass + 1))
fi

# --- the caller passes a path, not JSON text --------------------------------
# This is the bug that shipped in the first version. `ci-apply-root.sh` handed
# the script the JSON string, so an unreadable path refused every apply. Assert
# the property directly: real JSON text as the second argument is not a file.
if bash "$script" prod/case-scout "$destroy_one" >/dev/null 2>&1; then
  echo "FAIL JSON text as an argument must not be treated as a readable plan"
  fail=$((fail + 1))
else
  echo "ok   JSON text as an argument is refused, as it should be"
  pass=$((pass + 1))
fi

# And that the apply script writes the plan to a real file before calling it, so
# the two never disagree about which form is expected.
if grep -q 'echo "$json" >"$plan_json"' "$here/scripts/ci-apply-root.sh"; then
  echo "ok   ci-apply-root.sh writes the planfile the check reads"
  pass=$((pass + 1))
else
  echo "FAIL ci-apply-root.sh does not write the planfile the check reads"
  fail=$((fail + 1))
fi

echo
if [ "$fail" -ne 0 ]; then
  echo "$fail failed, $pass passed"
  exit 1
fi
echo "all $pass passed"
