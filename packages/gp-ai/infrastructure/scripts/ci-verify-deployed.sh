#!/usr/bin/env bash
# Assert the RUNNING gp-ai configuration references the expected commit.
#
# "terraform apply succeeded" does not mean the new code is running. All of
# these families are RunTask-driven (there is no long-running ECS service left
# to inspect, now that broker is gone), so the newest ACTIVE revision of a
# family is what the next run will use — and an apply that registered a revision
# for an image that cannot boot would still report success.
#
# Reads only AWS APIs, so it needs no reachability into the VPC.
#
# Usage: ci-verify-deployed.sh <env> <sha>
set -uo pipefail

env="${1:?usage: ci-verify-deployed.sh <env> <sha>}"
sha="${2:?usage: ci-verify-deployed.sh <env> <sha>}"
region="${AWS_REGION:-us-west-2}"
fails=0

ok()   { printf '  ok    %-34s %s\n' "$1" "$2"; }
bad()  { printf '  FAIL  %-34s %s\n' "$1" "$2"; echo "::error::$1: $2"; fails=$((fails+1)); }

# --- Task definitions with no long-running service ---------------------------
# RunTask-driven or invoked per-request. There is no service to inspect, so the
# newest ACTIVE revision of the family is what the next run will use.
check_taskdef() {
  local family="$1" expect="$2"
  local arn img
  # No --max-items: it makes the CLI append a pagination token as a SECOND line
  # of --output text, so $arn becomes "<arn>\nNone" and describe-task-definition
  # fails with "Invalid revision number". Take [0] of the DESC-sorted list instead.
  arn=$(aws ecs list-task-definitions --family-prefix "$family" --status ACTIVE --sort DESC \
    --region "$region" --query 'taskDefinitionArns[0]' --output text 2>/dev/null)
  if [ -z "$arn" ] || [ "$arn" = "None" ]; then
    bad "$family" "no ACTIVE task definition"
    return
  fi
  img=$(aws ecs describe-task-definition --task-definition "$arn" --region "$region" \
    --query 'taskDefinition.containerDefinitions[0].image' --output text 2>/dev/null)
  if [[ "$img" != *":$expect" ]]; then
    bad "$family" "latest revision is $img, expected tag $expect"
  else
    ok "$family" "$expect"
  fi
}

check_taskdef "serve-analyze-$env"       "serve-analyze-$sha"
check_taskdef "ddhq-matcher-$env"        "ddhq-matcher-$sha"
check_taskdef "autopilot-agent-$env"            "autopilot-agent-$sha"
check_taskdef "autopilot-agent-playwright-$env" "autopilot-agent-playwright-$sha"

echo
if [ "$fails" -ne 0 ]; then
  echo "::error::$fails gp-ai component(s) are not running $sha"
  exit 1
fi
echo "all gp-ai components in $env are running $sha"
