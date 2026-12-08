#!/usr/bin/env bash
#
# Refuse a plan that removes an output another root still reads in its config.
#
# WHY THIS EXISTS. `ci-apply-root.sh` now applies destroys, which is right —
# retiring a feature should not require a console session. But one class of
# destroy is not safe to apply unattended: some roots read other roots' outputs
# through `terraform_remote_state`, with bare `.outputs.*` and no `try()`. Remove
# an output they read and three things happen in one release, none visible
# before it:
#
#   1. the producer's apply destroys the resources behind that output;
#   2. the reader's config is left referring to something that no longer exists;
#   3. the reader's next plan fails on the missing output, because
#      `terraform_remote_state` on a key with no object is a hard plan failure
#      rather than an empty result — which blocks every later release in that
#      environment, not just the retired root's.
#
# `prod/shared-infra` is the one that does this today, for `alert-filter` and
# `ddhq-matcher-fargate`.
#
# WHAT IT DOES NOT REFUSE, deliberately:
#
#   * A delete that removes no output a reader names. A consumed root can and
#     should still delete an SNS subscription, an IAM policy, a log group, or
#     replace a task definition. Refusing those would block the ordinary cleanup
#     this repo's own comments recommend, and a gate that fires on normal work
#     is one people route around.
#   * Anything about DEPLOYED state. See the note below.
#
# WHY IT READS CONFIG AND NOT STATE, having tried the other way.
#
# An earlier version also consulted each consumer's applied state, to catch the
# case where the consumer's read was removed in one merge and the producer
# emptied in the same release. It could not be made safe:
#
#   * a consumer's `terraform_remote_state` state records the producer's ENTIRE
#     output map, not the outputs it uses, so the gate refused removals of
#     outputs nobody reads — over-firing, and unclearable, because the reader's
#     next refresh re-records the same map;
#   * once it fired, it WEDGED prod. `shared-infra` applies after `wait-all` on
#     the producer batch, and `wait-all` stops on a failed apply, so the consumer
#     never applied, its state never dropped the read, and every later release
#     and re-run was refused the same way. The only way out was a manual apply or
#     reverting the producer.
#
# A gate whose failure mode is "prod deploys stop until a human intervenes" is
# worse than the ordering rule it enforces. So this reads config only, which
# catches the ordinary case — a producer retired while its reader still declares
# the read — and the same-release case stays a documented ordering rule, stated
# plainly in the ADR and `docs/deployment.md` rather than claimed as enforced.
#
# Usage: ci-check-consumed-root.sh <env>/<root> <plan-json>
#   exit 0  safe to apply
#   exit 1  refused: this plan removes an output another root still reads
#
# Fails CLOSED on an unreadable or unparseable plan: a guard that treats "could
# not parse" as "nothing to worry about" is the failure it exists to prevent.
set -uo pipefail

root="${1:?usage: ci-check-consumed-root.sh <env>/<root> <plan-json>}"
plan_json="${2:?usage: ci-check-consumed-root.sh <env>/<root> <plan-json>}"

here="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
envs="$here/environments"

[ -f "$plan_json" ] || { echo "::error::$root: plan JSON missing at $plan_json; refusing to apply unexamined" >&2; exit 1; }

# THE PLAN MUST PARSE BEFORE ANYTHING ELSE IS DECIDED, or a root whose outputs
# are read would reach the comparison with an empty `output_changes` and exit 0 —
# reporting "nothing removed" for a plan nobody could read.
jq -e . "$plan_json" >/dev/null 2>&1 \
  || { echo "::error::$root: could not parse the plan JSON; refusing to apply unexamined" >&2; exit 1; }

own_key=$(awk '/backend "s3"/{f=1} f && /^[[:space:]]*key[[:space:]]*=/{gsub(/.*=[[:space:]]*"/,"");gsub(/".*/,"");print;exit}' "$envs/$root/main.tf" 2>/dev/null)

# No key means a root that does not exist or one whose backend cannot be read.
# A destructive plan against an unreadable root is a refusal; a non-destructive
# one is allowed, because there is nothing to remove.
if [ -z "$own_key" ]; then
  destroys=$(jq '[.resource_changes[]? | select(.change.actions == ["delete"])] | length' "$plan_json" 2>/dev/null) \
    || { echo "::error::$root: could not read the plan JSON; refusing to apply unexamined" >&2; exit 1; }
  if [ "${destroys:-x}" = "0" ]; then
    exit 0
  fi
  echo "::error::$root: destructive plan, but this root's backend key could not be read from $envs/$root/main.tf; refusing to apply" >&2
  exit 1
fi

# EVERY OTHER ROOT WHOSE CONFIG READS THIS KEY, derived rather than listed so a
# new consumer cannot be forgotten. A file that merely mentions the key in a
# comment is not a reader, hence the block check.
readers=""
for r in $(grep -rl --include='main.tf' -F "\"$own_key\"" "$envs" 2>/dev/null \
  | sed "s|^$envs/||; s|/main.tf$||" | grep -vxF "$root" || true); do
  if awk -v k="\"$own_key\"" '
      /data "terraform_remote_state"/ { inblock = 1 }
      inblock && index($0, k) { found = 1 }
      inblock && /^}/ { inblock = 0 }
      END { exit(found ? 0 : 1) }
    ' "$envs/$r/main.tf" 2>/dev/null; then
    readers="$readers $r"
  fi
done

readers=$(echo "$readers" | tr ' ' '\n' | awk 'NF' | sort -u | tr '\n' ' ')

if [ -z "$(echo "$readers" | tr -d ' ')" ]; then
  exit 0
fi

# THE OUTPUTS THOSE READERS NAME IN THEIR CONFIG. This is the whole filter: a
# delete that removes no referenced output is none of this guard's business.
referenced=$(
  for r in $readers; do
    grep -ohE '\.outputs\.[A-Za-z0-9_]+' "$envs/$r/main.tf" 2>/dev/null | sed 's/^\.outputs\.//'
  done | sort -u
)

if [ -z "$referenced" ]; then
  exit 0
fi

# An output the plan would REMOVE. `output_changes` with a delete is what an
# emptied root produces for every output it used to declare.
vanishing=$(jq -r '[.output_changes // {} | to_entries[]?
  | select((.value.actions // []) | index("delete"))
  | .key] | .[]' "$plan_json" 2>/dev/null) \
  || { echo "::error::$root: could not read output_changes from the plan; refusing to apply unexamined" >&2; exit 1; }

hit=""
while IFS= read -r out; do
  [ -n "$out" ] || continue
  if grep -qxF "$out" <<<"$referenced"; then
    hit="$hit $out"
  fi
done <<<"$vanishing"

if [ -z "$hit" ]; then
  exit 0
fi

echo "::error::$root: this plan removes output(s) that other roots read in their config:${hit}"
echo "::error::read by:${readers}"
echo "::error::terraform_remote_state on a missing output is a hard plan failure, so applying this breaks their next plan and blocks every later release in this environment."
echo "::error::Remove the reader's dependency first and merge that, then empty this root in a later release. See docs/adr/2026-12-08-terraform-destroys-apply-from-the-release-train.md"
exit 1
