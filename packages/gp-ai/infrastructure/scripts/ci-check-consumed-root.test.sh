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

# --- the applied-state half, actually executed -----------------------------
# Everything above runs with no AWS, so the state loop is skipped and only the
# config path is exercised. That is how a wrong S3 key survived a review round:
# the half of the gate the ADR relies on for the same-release case never ran. So
# this case puts a stub `aws` on PATH that serves one consumer's tfstate and
# records what it was asked for.
T="$tmp/applied"
mkdir -p "$T/infrastructure" "$T/bin" "$T/data"
cp -R "$here/environments" "$T/infrastructure/environments"
cp -R "$here/scripts" "$T/infrastructure/scripts"

producer_key=$(awk '/backend "s3"/{f=1} f && /^[[:space:]]*key[[:space:]]*=/{gsub(/.*=[[:space:]]*"/,"");gsub(/".*/,"");print;exit}' "$here/environments/prod/alert-filter/main.tf")

cat >"$T/bin/aws" <<'STUB'
#!/usr/bin/env bash
printf '%s\n' "$3" >>"$AWS_STUB_LOG"
case "$3" in
  *"$AWS_STUB_KEY"*) cat "$AWS_STUB_STATE"; exit 0 ;;
  *) echo "NoSuchKey" >&2; exit 1 ;;
esac
STUB
chmod +x "$T/bin/aws"

cat >"$T/data/consumer.tfstate" <<JSON
{"version":4,"resources":[{"mode":"data","type":"terraform_remote_state","name":"producer",
 "instances":[{"attributes":{"config":{"value":{"key":"$producer_key"}},
 "outputs":{"value":{"lambda_function_arn":"arn","lambda_function_name":"name"}}}}]}]}
JSON

printf '%s' '{"resource_changes":[{"address":"x","change":{"actions":["delete"]}}],"output_changes":{"lambda_function_arn":{"actions":["delete"]}}}' >"$T/plan.json"

log="$T/requested.log"
: >"$log"
out=$(
  PATH="$T/bin:$PATH" \
  AWS_STUB_LOG="$log" \
  AWS_STUB_KEY="$producer_key" \
  AWS_STUB_STATE="$T/data/consumer.tfstate" \
  AWS_REGION=us-west-2 \
  bash "$T/infrastructure/scripts/ci-check-consumed-root.sh" prod/alert-filter "$T/plan.json" 2>&1
)
rc=$?
if [ "$rc" -eq 1 ]; then
  echo "ok   applied state contributes a reader when config already has one"; pass=$((pass + 1))
else
  printf 'FAIL applied state was not consulted (rc=%s)\n  %s\n' "$rc" "$out"; fail=$((fail + 1))
fi

consumer_key=$(awk '/backend "s3"/{f=1} f && /^[[:space:]]*key[[:space:]]*=/{gsub(/.*=[[:space:]]*"/,"");gsub(/".*/,"");print;exit}' "$here/environments/prod/shared-infra/main.tf")
if grep -qF "$consumer_key" "$log" 2>/dev/null; then
  echo "ok   the check requested the consumer's real backend key"; pass=$((pass + 1))
else
  printf 'FAIL never requested %s; asked: %s\n' "$consumer_key" "$(tr '\n' ' ' <"$log" 2>/dev/null)"; fail=$((fail + 1))
fi

if grep -qE 's3://\$state_bucket/\$consumer/terraform' "$here/scripts/ci-check-consumed-root.sh"; then
  echo "FAIL state keys are still built from the directory name"; fail=$((fail + 1))
else
  echo "ok   state keys come from the consumer's backend block, not its directory"; pass=$((pass + 1))
fi

echo
if [ "$fail" -ne 0 ]; then
  echo "$fail failed, $pass passed"
  exit 1
fi
echo "all $pass passed"
