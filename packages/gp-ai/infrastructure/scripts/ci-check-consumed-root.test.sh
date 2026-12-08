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

# --- the autopilot pair, which applies in the same batch ----------------
# autopilot-bot reads autopilot-agent-fargate's outputs and the two apply
# concurrently. The gate still refuses emptying the producer because the
# consumer's config names the outputs; the case the gate cannot see is the
# same-release one, and the ADR says so. Assert the covered half here, using the
# output names THIS root actually declares and autopilot-bot actually reads —
# cluster_arn, task_role_arn, security_group_id, task_definition_family. A
# fixture reusing the lambda outputs would pass for the wrong reason.
drops_agent_outputs='{"resource_changes":[{"address":"x","change":{"actions":["delete"]}}],"output_changes":{"cluster_arn":{"actions":["delete"]},"task_role_arn":{"actions":["delete"]},"security_group_id":{"actions":["delete"]},"task_definition_family":{"actions":["delete"]}}}'
run_case "prod/autopilot-agent-fargate drops outputs autopilot-bot reads" prod/autopilot-agent-fargate "$drops_agent_outputs" 1
run_case "dev/autopilot-agent-fargate drops outputs autopilot-bot reads"  dev/autopilot-agent-fargate  "$drops_agent_outputs" 1

# The negative that proves the check keys on names rather than on "some output
# moved": autopilot-agent-fargate declares ecr_repository_url, which no consumer
# reads. Losing it must be allowed.
drops_unread_agent_output='{"resource_changes":[{"address":"x","change":{"actions":["delete"]}}],"output_changes":{"ecr_repository_url":{"actions":["delete"]}}}'
run_case "prod/autopilot-agent-fargate drops an output nobody reads"     prod/autopilot-agent-fargate "$drops_unread_agent_output" 0

# --- dev/serve-analyze-fargate, read by dev/shared-infra ---------------
# It declares lambda_function_arn and lambda_function_name, which is what
# dev/shared-infra names, so this is the same shape as the alert-filter case.
run_case "dev/serve-analyze-fargate drops lambda outputs"                dev/serve-analyze-fargate  "$drops_lambda_arn" 1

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

# --- the scope this gate does NOT cover, asserted so it stays stated ---------
# An earlier version also consulted applied state and was cut: a consumer's
# remote-state records the producer's ENTIRE output map, so it refused removals
# of outputs nobody reads, and once it fired it wedged prod — shared-infra
# applies after the producer batch, so the consumer never applied, its state
# never dropped the read, and every later release was refused the same way.
#
# Assert the state half is gone, so nobody reintroduces it without reading why.
if grep -qE 'aws s3 cp|state_bucket' "$here/scripts/ci-check-consumed-root.sh"; then
  echo "FAIL the gate reads applied state again; see its header for why that was cut"; fail=$((fail + 1))
else
  echo "ok   the gate reads config only, as documented"; pass=$((pass + 1))
fi

# And that the ADR states the same-release case as a documented rule rather than
# claiming it is enforced, which is what it says today.
adr="$here/../../../docs/adr/2026-12-08-terraform-destroys-apply-from-the-release-train.md"
if [ -f "$adr" ] && grep -qi 'same-release\|config only\|documented ordering rule' "$adr"; then
  echo "ok   the ADR states the same-release case honestly"; pass=$((pass + 1))
else
  echo "FAIL the ADR does not state the same-release limitation"; fail=$((fail + 1))
fi

echo
if [ "$fail" -ne 0 ]; then
  echo "$fail failed, $pass passed"
  exit 1
fi
echo "all $pass passed"
