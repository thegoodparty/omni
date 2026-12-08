#!/usr/bin/env bash
#
# Refuse a destructive apply to a root whose state another root still reads.
#
# WHY THIS EXISTS. `ci-apply-root.sh` now applies destroys, which is right —
# retiring a feature should not require a console session. But one class of
# destroy is not safe to apply unattended, and it is not a matter of taste: some
# roots read other roots' outputs through `terraform_remote_state`, with bare
# `.outputs.*` access and no `try()`. Empty the root they read and three things
# happen in one release, none of them visible before it:
#
#   1. its apply destroys the resources the consumer points at;
#   2. the consumer's config is left referring to something that no longer
#      exists — an ALB rule forwarding to a target group whose Lambda is gone;
#   3. the consumer's next plan fails on the missing output attribute, because
#      `terraform_remote_state` on a key with no object is a hard plan failure
#      rather than an empty result. That blocks EVERY later release in the
#      environment, not just the retired root's.
#
# `prod/shared-infra` is the one that does this today, for `alert-filter` and
# `ddhq-matcher-fargate`. It cost a day of blocked prod deploys on 2026-09-16
# when it was the other way round: a root was ADDED without its state existing.
# The same read is why emptying a producer has to be two releases.
#
# That order used to be enforced by the blanket delete refusal. Removing the
# refusal removed the enforcement, and a documented order is not a mechanism —
# the 2026-11-12 post-mortem is what a prose-only ordering rule looks like after
# it fails. So the order is checked here instead.
#
# WHAT IT IS NOT. It does not block ordinary teardowns: a root nothing reads can
# still be emptied in one merge. And it does not block deprecation for the
# consumer's sake alone — the consumer's own PR must land first, and once it has,
# this check passes because the consumer no longer names the key.
#
# Usage: ci-check-consumed-root.sh <env>/<root> <plan-json>
#   exit 0  safe to apply
#   exit 1  refused: this plan is destructive and another root reads its state
#
# Fails CLOSED on an unreadable plan: a guard that treats "could not parse" as
# "nothing to worry about" is the failure mode it exists to prevent.
set -uo pipefail

root="${1:?usage: ci-check-consumed-root.sh <env>/<root> <plan-json>}"
plan_json="${2:?usage: ci-check-consumed-root.sh <env>/<root> <plan-json>}"

here="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
envs="$here/environments"

[ -f "$plan_json" ] || { echo "::error::$root: plan JSON missing at $plan_json; refusing to apply unexamined" >&2; exit 1; }

destroys=$(jq '[.resource_changes[]? | select(.change.actions == ["delete"])] | length' "$plan_json" 2>/dev/null) \
  || { echo "::error::$root: could not read the plan JSON; refusing to apply unexamined" >&2; exit 1; }
# `aws_ecs_task_definition` IS EXEMPT, for the reason `ci-apply-root.sh` and
# `ci-plan-root.sh` both exempt it: the resource is immutable, so pinning a new
# image tag ALWAYS replaces the revision. That is the ordinary shape of every
# ECS deploy, so counting it would refuse routine releases of any root that
# happens to be a remote-state producer — a gate that fires on normal work is
# one people route around.
replaces=$(jq '[.resource_changes[]?
               | select(.type != "aws_ecs_task_definition")
               | select((.change.actions | index("delete")) and (.change.actions | index("create")))]
              | length' "$plan_json" 2>/dev/null) \
  || { echo "::error::$root: could not read the plan JSON; refusing to apply unexamined" >&2; exit 1; }

if [ "${destroys:-x}" = "0" ] && [ "${replaces:-x}" = "0" ]; then
  exit 0
fi

# THIS ROOT'S OWN STATE KEY, read from its backend block. Without it the root
# cannot be identified as a producer, so an unparseable key on a destructive
# plan is a refusal rather than a pass.
own_key=$(awk '/backend "s3"/{f=1} f && /^[[:space:]]*key[[:space:]]*=/{gsub(/.*=[[:space:]]*"/,"");gsub(/".*/,"");print;exit}' "$envs/$root/main.tf" 2>/dev/null)
if [ -z "$own_key" ]; then
  echo "::error::$root: destructive plan, but this root's backend key could not be read from $envs/$root/main.tf; refusing to apply" >&2
  exit 1
fi

# EVERY ROOT THAT READS A KEY, derived rather than listed. A hardcoded map here
# would be one more thing to forget on the day a new consumer is added, and the
# whole point is that the reader set is discovered from the config that matters.
# `-l` because a path match is not a match; and the search is scoped to the
# environments tree, so nothing else in the repo can widen it.
readers=$(grep -rl --include='main.tf' -F "\"$own_key\"" "$envs" 2>/dev/null \
  | sed "s|^$envs/||; s|/main.tf$||" \
  | grep -vxF "$root" || true)

if [ -z "$readers" ]; then
  exit 0
fi

# A READER THAT MENTIONS THE KEY IN A COMMENT IS NOT A READER. Confirm the file
# actually holds a `terraform_remote_state` block naming it, so a doc line cannot
# block a legitimate teardown forever.
actual=""
for r in $readers; do
  if awk -v k="\"$own_key\"" '
      /data "terraform_remote_state"/ { inblock = 1 }
      inblock && index($0, k) { found = 1 }
      inblock && /^}/ { inblock = 0 }
      END { exit(found ? 0 : 1) }
    ' "$envs/$r/main.tf" 2>/dev/null; then
    actual="$actual $r"
  fi
done

if [ -z "$actual" ]; then
  exit 0
fi

echo "::error::$root: this plan would destroy ${destroys} and replace ${replaces} resource(s), and these roots still read its state:${actual}"
echo "::error::terraform_remote_state on a key with no object is a hard plan failure, so applying this would break their next plan and block every later release in this environment."
echo "::error::Remove the reader's dependency first and merge that, then empty this root in a later release. See docs/adr/2026-12-08-terraform-destroys-apply-from-the-release-train.md"
exit 1
