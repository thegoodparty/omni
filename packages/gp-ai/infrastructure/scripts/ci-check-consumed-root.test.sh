#!/usr/bin/env bash
#
# Fixture test for ci-check-consumed-root.sh.
#
# WHY A TEST EXISTS HERE AND NOTHING ELSE LIKE IT DOES. This script is the only
# thing standing between the release train and a producer root whose removal
# breaks its reader's next plan, and CI exercises it exactly once per release, in
# the apply itself. A bug is invisible until a real deploy fails or — worse — does
# not. It has already shipped two: the caller passed plan JSON text where the
# script expects a path (so every apply with changes was refused), and the gate
# refused every delete in a consumed root rather than only the ones that remove a
# read output (so the ordinary cleanup its own comments recommended was blocked).
#
# Fixtures only: no AWS, no terraform, no network. `bash ci-check-consumed-root.test.sh`.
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

noop='{"resource_changes":[{"address":"x","change":{"actions":["no-op"]}}]}'

# Removing a read output: the case this guard exists for.
drops_lambda_arn='{"resource_changes":[{"address":"aws_lambda_function.alert_filter","change":{"actions":["delete"]}}],"output_changes":{"lambda_function_arn":{"actions":["delete"]},"lambda_function_name":{"actions":["delete"]}}}'

# A delete that removes NO output a reader names. This is the ordinary cleanup
# the module comments recommend, and it must pass.
drops_unread_sns='{"resource_changes":[{"address":"aws_sns_topic_subscription.shared_slack_notifier","type":"aws_sns_topic_subscription","change":{"actions":["delete"]}}],"output_changes":{"failure_sns_topic_arn":{"actions":["no-op"]}}}'

# An output that merely changes value is not a removal.
updates_output='{"resource_changes":[{"address":"x","change":{"actions":["update"]}}],"output_changes":{"lambda_function_arn":{"actions":["update"]}}}'

# ECS task-definition replace: every image-tag deploy. Must never trip.
ecs_replace='{"resource_changes":[{"address":"y","type":"aws_ecs_task_definition","change":{"actions":["delete","create"]}}],"output_changes":{"task_definition_family":{"actions":["update"]}}}'

# --- refuses removing a read output ------------------------------------
# prod/shared-infra reads the two lambda outputs; dev/shared-infra reads the two
# dev equivalents; autopilot-bot reads the agent-fargate key.
run_case "prod/alert-filter drops lambda outputs read by shared-infra"  prod/alert-filter         "$drops_lambda_arn" 1
run_case "prod/ddhq-matcher-fargate drops lambda outputs"               prod/ddhq-matcher-fargate "$drops_lambda_arn" 1
run_case "dev/ddhq-matcher-fargate drops lambda outputs"                dev/ddhq-matcher-fargate  "$drops_lambda_arn" 1

# --- allows deletes that remove no read output -------------------------
# This is the regression the gate shipped once: the SNS subscription cleanup in a
# consumed root was refused even though no reader names that output.
run_case "prod/alert-filter deletes unread SNS subscription"            prod/alert-filter         "$drops_unread_sns" 0
run_case "prod/ddhq-matcher-fargate deletes unread resource"            prod/ddhq-matcher-fargate "$drops_unread_sns" 0

# --- untouched by an ordinary deploy ----------------------------------
run_case "ECS task-definition replace only"                             prod/alert-filter         "$ecs_replace" 0
run_case "clean plan"                                                   prod/alert-filter         "$noop" 0
run_case "output updated, not removed"                                  prod/alert-filter         "$updates_output" 0

# --- roots nothing reads ----------------------------------------------
run_case "prod/case-scout, nothing reads it"                            prod/case-scout           "$drops_lambda_arn" 0
run_case "prod/autopilot-bot, nothing reads it"                         prod/autopilot-bot        "$drops_lambda_arn" 0

# --- fails closed ------------------------------------------------------
run_case "unparseable plan JSON"                                        dev/shared-infra          'not json' 1
run_case "unknown root, destructive"                                    prod/does-not-exist       "$drops_lambda_arn" 1
run_case "unknown root, clean plan"                                     prod/does-not-exist       "$noop" 0

# --- missing planfile --------------------------------------------------
if bash "$script" prod/case-scout "$tmp/absent.json" >/dev/null 2>&1; then
  echo "FAIL missing planfile should fail closed"; fail=$((fail + 1))
else
  echo "ok   missing planfile fails closed"; pass=$((pass + 1))
fi

# --- the caller passes a path, not JSON text ---------------------------
# The first bug this gate shipped. Assert the property directly.
if bash "$script" prod/case-scout "$drops_lambda_arn" >/dev/null 2>&1; then
  echo "FAIL JSON text as an argument must not be treated as a readable plan"; fail=$((fail + 1))
else
  echo "ok   JSON text as an argument is refused"; pass=$((pass + 1))
fi

if grep -q 'echo "$json" >"$plan_json"' "$here/scripts/ci-apply-root.sh"; then
  echo "ok   ci-apply-root.sh writes the planfile the check reads"; pass=$((pass + 1))
else
  echo "FAIL ci-apply-root.sh does not write the planfile the check reads"; fail=$((fail + 1))
fi

# --- state key layout ------------------------------------------------------
# The applied-state half reads `<root>/<env>/terraform.tfstate`. Building
# `<env>/<root>` instead is silent: the S3 read misses, the loop `continue`s, and
# the check looks like it works while doing nothing. Assert the shape directly by
# sourcing nothing and grepping the helper the script uses.
if grep -q 'printf .%s/%s/terraform.tfstate. "\$2" "\$1"' "$here/scripts/ci-check-consumed-root.sh"; then
  echo "ok   state keys are built as <root>/<env>, matching the committed backends"; pass=$((pass + 1))
else
  echo "FAIL state keys are not built as <root>/<env>"; fail=$((fail + 1))
fi

# And that the committed backend keys really are <root>/<env>, so the assertion
# above tracks the repository rather than a string in a script.
mismatch=""
for f in "$here"/environments/*/*/main.tf; do
  root=$(echo "$f" | sed "s|$here/environments/||; s|/main.tf$||")
  env=${root%%/*}; name=${root#*/}
  k=$(awk '/backend "s3"/{f=1} f && /^[[:space:]]*key[[:space:]]*=/{gsub(/.*=[[:space:]]*"/,"");gsub(/".*/,"");print;exit}' "$f" 2>/dev/null)
  [ -n "$k" ] || continue
  [ "$k" = "$name/$env/terraform.tfstate" ] || mismatch="$mismatch $root($k)"
done
if [ -z "$mismatch" ]; then
  echo "ok   every committed backend key is <root>/<env>/terraform.tfstate"; pass=$((pass + 1))
else
  echo "FAIL backend key layout differs from <root>/<env>:$mismatch"; fail=$((fail + 1))
fi

echo
if [ "$fail" -ne 0 ]; then
  echo "$fail failed, $pass passed"
  exit 1
fi
echo "all $pass passed"
