#!/usr/bin/env bash
#
# Destroy ONE retired terraform root, from the release train, fail-closed.
#
# WHY THIS EXISTS AND WHY IT IS NOT ci-apply-root.sh
#
# `ci-apply-root.sh` deliberately refuses any plan containing a delete or a
# replace: an unattended destroy can drop data, and review comments do not read
# plans. That guard is right and it stays. But it also means a genuine teardown
# — "this feature is retired, delete its infrastructure" — can never be done by
# the release train, and the alternative is a human clicking through the AWS
# console, which is how a teardown gets half done and leaves an orphan nobody
# remembers.
#
# So there is exactly one narrow door, and this is it. Everything below is a
# reason it refuses:
#
#   * the root must be in the `case` below, a hardcoded allowlist in this file.
#     There is no argument that names an arbitrary directory and no environment
#     variable that adds to the list.
#   * the state keys it may read are fixed per entry, and passed to terraform
#     with -backend-config, so no config file decides them.
#   * it runs `terraform destroy`, never `terraform apply`, and plans with
#     `-destroy`, so the plan it applies is a delete plan or nothing.
#   * the plan is checked against a per-address allowlist before anything is
#     applied. An address nobody expected blocks the apply.
#   * the plan must contain NO create and NO update, so this cannot be used as
#     "apply, but with deletes allowed" by pointing it at a live root.
#   * the AWS account and region are read back and compared to constants.
#   * the plan is applied from the saved planfile, so what is applied is exactly
#     what was checked.
#
# IT IS IDEMPOTENT. Once a state is empty the plan is empty and the script
# exits 0 saying there is nothing left. That is what lets the release train run
# it on every deploy with no flag, and what makes a half-finished teardown safe
# to retry.
#
# Usage: ci-destroy-root.sh <root>
#   ci-destroy-root.sh prod/alert-filter-teardown
#
# Exit codes: 0 nothing to do OR fully destroyed. Non-zero: refused, or a
# terraform failure. A refusal is a bug in the PR that added the entry, not a
# transient — read the message.
set -uo pipefail

root="${1:?usage: ci-destroy-root.sh <root>}"

log_dir="${APPLY_DIR:-/tmp/tfapply}"
mkdir -p "$log_dir"
log="$log_dir/destroy-${root//\//-}.txt"
: >"$log"

here="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"

fail() {
  echo "::error::$root: $1"
  echo "$1" >>"$log"
  if [ -s "$log" ]; then
    echo "::group::$root: last 60 lines of $log"
    tail -60 "$log"
    echo "::endgroup::"
  fi
  exit 1
}

# ── the allowlist ─────────────────────────────────────────────────────────────
#
# One entry per retired root. Adding one is a reviewed diff, which is the point:
# nothing at runtime can extend this.
#
# Each entry gives: the teardown root directory, the account and region the
# destroy may run in, and the states to empty — each with the exact terraform
# addresses that may be destroyed from it.
# shellcheck disable=SC2034
case "$root" in
  prod/alert-filter-teardown)
    teardown_dir="$here/teardown/alert-filter"
    expected_account="333022194791"
    expected_region="us-west-2"

    # Two states, destroyed in this order.
    #
    # WHY THE FILTER'S OWN STATE IS NOT ENOUGH. The alert filter's Lambda,
    # table, role, log group, alarms and topic live in `alert-filter/prod`.
    # But four load-balancer objects that exist only to carry its webhook live
    # in `shared-infra/prod`, because that root is what builds the ALB. They
    # cannot be deleted by shared-infra's own apply for the same guard reason,
    # so they are destroyed here, from that root's state, by explicit -target.
    #
    # SHARED-INFRA IS EMPTIED FIRST and the order is load-bearing in the release
    # train, not just here: this step runs BEFORE `apply prod/shared-infra`, so
    # the four objects are removed from that root's state by this script rather
    # than by the apply. If the apply went first it would hit its own
    # `removed { destroy = false }` blocks, forget the four, and leave them in
    # AWS as orphans that nothing would ever clean up again.
    #
    # The addresses, and the counts, were read back from both states rather
    # than inferred from module source. `data.` sources are not managed objects
    # and never appear in a destroy plan, so they are not listed.
    #
    # Only ONE entry today, so the shape below is a single case arm rather than
    # a data structure. A second teardown adds an arm and nothing else.
    states="$(
      cat <<'EOF'
shared-infra/prod/terraform.tfstate aws_lb_target_group.alert_filter
shared-infra/prod/terraform.tfstate aws_lb_target_group_attachment.alert_filter
shared-infra/prod/terraform.tfstate aws_lambda_permission.alert_filter_alb_invoke
shared-infra/prod/terraform.tfstate aws_lb_listener_rule.alert_filter
alert-filter/prod/terraform.tfstate module.alert_filter.aws_cloudwatch_log_group.alert_filter
alert-filter/prod/terraform.tfstate module.alert_filter.aws_cloudwatch_log_metric_filter.handler_errors
alert-filter/prod/terraform.tfstate module.alert_filter.aws_cloudwatch_metric_alarm.handler_errors
alert-filter/prod/terraform.tfstate module.alert_filter.aws_cloudwatch_metric_alarm.no_deliveries
alert-filter/prod/terraform.tfstate module.alert_filter.aws_dynamodb_table.dedup
alert-filter/prod/terraform.tfstate module.alert_filter.aws_iam_role.alert_filter
alert-filter/prod/terraform.tfstate module.alert_filter.aws_iam_role_policy.alert_filter_dedup
alert-filter/prod/terraform.tfstate module.alert_filter.aws_iam_role_policy.alert_filter_secrets
alert-filter/prod/terraform.tfstate module.alert_filter.aws_iam_role_policy_attachment.alert_filter_basic
alert-filter/prod/terraform.tfstate module.alert_filter.aws_lambda_function.alert_filter
alert-filter/prod/terraform.tfstate module.alert_filter.aws_sns_topic.failures
alert-filter/prod/terraform.tfstate module.alert_filter.aws_sns_topic_policy.failures
EOF
    )"
    ;;

  *)
    echo "::error::'$root' is not a decommissioned root; ci-destroy-root.sh only destroys roots listed in its own allowlist" >&2
    exit 1
    ;;
esac

# ── preflight ────────────────────────────────────────────────────────────────

[ -d "$teardown_dir" ] || fail "no such teardown root: $teardown_dir"
cd "$teardown_dir" || fail "cannot cd into $teardown_dir"

# The account and region the destroy will run in, read back rather than assumed.
# A destroy is not something to run in whatever account the runner points at.
account=$(aws sts get-caller-identity --query Account --output text 2>>"$log") \
  || fail "could not read the caller identity"
[ "$account" = "$expected_account" ] \
  || fail "running in account $account, but this root may only be destroyed in $expected_account"
region="${AWS_REGION:-us-west-2}"
[ "$region" = "$expected_region" ] \
  || fail "running in region $region, but this root may only be destroyed in $expected_region"
echo "$root: account $account, region $region"

# Distinct state keys, in file order so shared-infra goes first.
keys=$(awk '{ print $1 }' <<<"$states" | awk '!seen[$0]++')

tf_args=(-input=false -no-color -lock-timeout=10m)

# Check one planfile against the addresses allowlisted for one state key.
#
# jq is not optional: without it every read below would come back empty and a
# plan could be waved through, which is the exact failure this file prevents, so
# its absence is a refusal rather than a fallback.
check_plan() {
  local plan="$1" key="$2"
  local json="$log_dir/destroy-${key//\//-}.json"
  local allowed="$log_dir/destroy-${key//\//-}.allowed"

  awk -v k="$key" '$1 == k { print $2 }' <<<"$states" | sort -u >"$allowed"

  terraform show -json "$plan" >"$json" 2>>"$log" || fail "terraform show -json failed for $key"

  local creates updates
  creates=$(jq '[.resource_changes[]? | select(.change.actions | index("create"))] | length' "$json") \
    || fail "could not evaluate the create guard for $key"
  updates=$(jq '[.resource_changes[]? | select(.change.actions | index("update"))] | length' "$json") \
    || fail "could not evaluate the update guard for $key"
  if [ "${creates:-x}" != "0" ] || [ "${updates:-x}" != "0" ]; then
    terraform show -no-color "$plan" >>"$log" 2>&1
    fail "$key would create ${creates} and update ${updates} object(s); this script only destroys"
  fi

  jq -r '[.resource_changes[]? | select(.change.actions == ["delete"]) | .address] | sort | .[]' \
    "$json" >"$log_dir/destroy-${key//\//-}.deleting" || fail "could not read destroying addresses for $key"

  local unexpected
  unexpected=$(comm -23 "$log_dir/destroy-${key//\//-}.deleting" "$allowed")
  if [ -n "$unexpected" ]; then
    terraform show -no-color "$plan" >>"$log" 2>&1
    fail "$key would destroy addresses not on this root's allowlist:%0A$unexpected"
  fi

  local destroying
  destroying=$(wc -l <"$log_dir/destroy-${key//\//-}.deleting" | tr -d ' ')
  echo "$root: $key plan is clean — $destroying object(s) to destroy, all on the allowlist"
}

# Plan -destroy against one state, check it, apply it. Returns 0 when the state
# is already empty, which is what makes a re-run a no-op.
destroy_state() {
  local key="$1"
  local targets=()
  local addr
  while read -r addr; do
    [ -n "${addr:-}" ] || continue
    targets+=("-target=$addr")
  done < <(awk -v k="$key" '$1 == k { print $2 }' <<<"$states")

  # A clean working directory each time: the two states share one config
  # directory, and a stale .terraform would keep the previous key's backend.
  # The lockfile is NOT removed with it — it pins provider versions only, holds
  # no backend information, and staying put is what keeps the two inits in one
  # run resolving identical providers.
  rm -rf .terraform

  terraform init -input=false -no-color -backend-config="key=$key" >>"$log" 2>&1 \
    || fail "init failed for $key"

  # -refresh=true (the default), so a resource deleted outside terraform is
  # observed and dropped from the plan instead of being attempted and failed.
  #
  # -target for every allowlisted address. Plan and destroy are therefore
  # bounded to those addresses by terraform itself, not only by the check
  # below — which matters for shared-infra, where nineteen other resources live
  # and none of them may be touched.
  terraform plan -destroy "${tf_args[@]}" -detailed-exitcode -out=tfplan.destroy \
    ${targets[@]+"${targets[@]}"} >>"$log" 2>&1
  local code=$?
  case "$code" in
    0)
      echo "$root: $key has nothing left to destroy"
      rm -f tfplan.destroy
      return 0
      ;;
    2) ;;
    *) fail "plan -destroy failed for $key" ;;
  esac

  check_plan tfplan.destroy "$key"

  terraform apply "${tf_args[@]}" tfplan.destroy >>"$log" 2>&1 \
    || fail "destroy failed for $key"
  rm -f tfplan.destroy
  echo "$root: $key destroyed"
}

# ── destroy ──────────────────────────────────────────────────────────────────

while IFS= read -r key; do
  [ -n "$key" ] || continue
  destroy_state "$key"
done <<<"$keys"

echo "$root: teardown complete"
