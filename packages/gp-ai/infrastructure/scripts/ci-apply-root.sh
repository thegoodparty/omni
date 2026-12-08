#!/usr/bin/env bash
# Apply one terraform root for CI.
#
# Deliberately the mirror image of ci-plan-root.sh: that script always exits 0 so
# the assemble step can report on every root, whereas this one exits NON-ZERO on
# failure. That is what makes `wait-all` short-circuit — a failed apply must stop
# the steps after it rather than let a deploy be reported as successful. Note the
# probe finding: sibling background steps already in flight are NOT killed, which
# is what we want here, since aborting a terraform apply mid-write can orphan a
# state lock.
#
# Usage: ci-apply-root.sh <env>/<root> [image-tag] [image-tag-playwright]
#   ci-apply-root.sh dev/serve-analyze-fargate serve-analyze-a1b2c3d
#   ci-apply-root.sh dev/shared-infra
#   ci-apply-root.sh dev/autopilot-agent-fargate autopilot-agent-a1b2c3d autopilot-agent-playwright-a1b2c3d
# The 3rd arg is a second image tag, only meaningful for the one root
# (autopilot-agent-fargate) with a second, Playwright-installed image variant
# — passed as -var docker_image_tag_playwright=<tag>. Every other root ignores it.
set -uo pipefail

root="${1:?usage: ci-apply-root.sh <env>/<root> [image-tag] [image-tag-playwright]}"
image_tag="${2:-}"
image_tag_playwright="${3:-}"
slug="${root//\//-}"
log_dir="${APPLY_DIR:-/tmp/tfapply}"
mkdir -p "$log_dir"
log="$log_dir/$slug.txt"

here="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
dir="$here/environments/$root"

fail() {
  echo "::error::$root: $1"
  echo "$1" >>"$log"
  # THE REASON, NOT JUST THE VERDICT. Every terraform call below writes to $log
  # and, on this path, nothing ever reads it: `wait-all` short-circuits on a
  # failed apply, so the convergence check in release.yml that would have
  # tailed it never runs. That left `prod/shared-infra: plan failed` as the
  # entire public record of a red release train on 2026-09-16 — accurate, and
  # of no use to the human or the bot that has to act on it. Terraform redacts
  # sensitive values itself and the convergence check already tails these same
  # logs into the job output, so there is nothing here that was not already
  # printable.
  if [ -s "$log" ]; then
    echo "::group::$root: last 60 lines of $log"
    tail -60 "$log"
    echo "::endgroup::"
  fi
  exit 1
}

[ -d "$dir" ] || fail "no such root"
cd "$dir" || fail "cannot cd into $dir"

# -lock-timeout: this apply writes state and must hold the exclusive lock, but a
# concurrent PR plan (or another root's operation) can hold it briefly. Wait it
# out instead of failing instantly on "Error acquiring the state lock".
args=(-input=false -no-color -lock-timeout=10m)
[ -n "$image_tag" ] && args+=(-var "docker_image_tag=$image_tag")
[ -n "$image_tag_playwright" ] && args+=(-var "docker_image_tag_playwright=$image_tag_playwright")

terraform init -input=false -no-color >"$log" 2>&1 || fail "init failed"

# shared-infra's ALB rules match x-api-key against SERVE_API_KEY (see that
# root's variables.tf). The apply reads it here, under the deploy role, rather
# than through a data source, which would write the whole AI_SECRETS_<ENV> blob
# to state and make every plan need GetSecretValue on it. jq's stderr is
# discarded because its errors can quote the input.
if [[ "$root" == */shared-infra ]]; then
  secret_id="AI_SECRETS_$(printf %s "${root%%/*}" | tr '[:lower:]' '[:upper:]')"
  TF_VAR_serve_api_key=$(aws secretsmanager get-secret-value --secret-id "$secret_id" \
      --query SecretString --output text 2>>"$log" | jq -er '.SERVE_API_KEY' 2>/dev/null) \
    || fail "could not read SERVE_API_KEY from $secret_id"
  [ -n "${GITHUB_ACTIONS:-}" ] && echo "::add-mask::$TF_VAR_serve_api_key"
  export TF_VAR_serve_api_key
fi

terraform plan "${args[@]}" -detailed-exitcode -out=tfplan >>"$log" 2>&1
code=$?
case "$code" in
  0) echo "$root: no changes"; exit 0 ;;   # nothing to do; not a failure
  2) ;;                                    # changes to apply
  *) fail "plan failed" ;;
esac

# Destroys and replaces are allowed to apply unattended. They used to be
# refused here, on the reasoning that an operator reads the plan and applies by
# hand — but nobody reads a terraform plan inside a CI log, so the guard never
# bought a review. What it did buy was that a teardown could not be done by the
# release train at all: retiring a feature left the resources running until
# somebody deleted them in the console, which is the outcome least likely to be
# reviewed and most likely to be half finished.
#
# The plan is printed instead. It costs a few hundred lines in a log that is
# already open, it is the artifact a reviewer can actually read, and it leaves
# the destructive change visible next to the apply that made it rather than in
# a session nobody recorded. Roughly equivalent to what the PR-time plan comment
# shows, for the environment that is actually being changed.
#
# Still fails CLOSED on a bad read. `terraform show` failing here means the
# planfile cannot be inspected, and an apply of a planfile nobody could render
# is not something to do quietly.
json=$(terraform show -json tfplan 2>&1) || fail "terraform show failed: $json"

# Printed, not asserted on: a non-zero counts read is a logging problem and must
# not block a deploy. The full plan below is the record either way.
destroys=$(jq '[.resource_changes[]? | select(.change.actions == ["delete"])] | length' <<<"$json" 2>/dev/null || echo '?')
replaces=$(jq '[.resource_changes[]?
                | select(.type != "aws_ecs_task_definition")
                | select((.change.actions | index("delete")) and (.change.actions | index("create")))]
               | length' <<<"$json" 2>/dev/null || echo '?')
echo "$root: plan destroys ${destroys} and replaces ${replaces} resource(s)" | tee -a "$log"
if [ "$destroys" != "0" ] || [ "$replaces" != "0" ]; then
  echo "::group::$root: plan with ${destroys} destroy(s) and ${replaces} replace(s)"
  terraform show -no-color tfplan >>"$log" 2>&1
  terraform show -no-color tfplan
  echo "::endgroup::"
fi

# THE ONE DESTRUCTIVE CASE THAT IS NOT SAFE UNATTENDED, checked in code rather
# than left to a documented merge order. A root whose state another root reads
# through `terraform_remote_state` cannot be emptied while that reader still
# names it: the reader's next plan fails on the missing output attribute, which
# is a hard failure and blocks every later release in the environment. See the
# script for the long form.
#
# PASSED THE PLANFILE, NOT $json. The script reads the plan from a path, and
# handing it the JSON text made it fail closed on EVERY apply that had changes
# — including clean deploys — which is worse than the refusal this whole PR
# removes. It writes the plan to its own file here rather than passing tfplan,
# because tfplan is a binary planfile and the check needs JSON.
plan_json="$log_dir/$slug.plan.json"
echo "$json" >"$plan_json"
bash "$here/scripts/ci-check-consumed-root.sh" "$root" "$plan_json" < /dev/null \
  || fail "destructive plan for a root that other roots still read; refusing to apply"

terraform apply -input=false -no-color -lock-timeout=10m tfplan >>"$log" 2>&1 || fail "apply failed"
echo "$root: applied"
