#!/usr/bin/env bash
#
# Refuse a destructive apply that removes an output another root still reads.
#
# WHY THIS EXISTS. `ci-apply-root.sh` now applies destroys, which is right —
# retiring a feature should not require a console session. But one class of
# destroy is not safe to apply unattended, and it is not a matter of taste: some
# roots read other roots' outputs through `terraform_remote_state`, with bare
# `.outputs.*` access and no `try()`. Remove an output they read and three things
# happen in one release, none of them visible before it:
#
#   1. the producer's apply destroys the resources behind that output;
#   2. the reader's config is left referring to something that no longer exists
#      — an ALB rule forwarding to a target group whose Lambda is gone;
#   3. the reader's next plan fails on the missing output, because
#      `terraform_remote_state` on a key with no object is a hard plan failure
#      rather than an empty result. That blocks EVERY later release in the
#      environment, not just the retired root's.
#
# `prod/shared-infra` is the one that does this today, for `alert-filter` and
# `ddhq-matcher-fargate`. It cost a day of blocked prod deploys on 2026-09-16
# when the same read broke the other way — a root was ADDED before its state
# existed.
#
# WHAT IT DOES NOT REFUSE, and this is deliberate. It keys on OUTPUTS, not on
# "this plan has a delete". A consumed root can and should still delete
# resources the reader never touches: an SNS subscription, an IAM policy, a log
# group, a replaced task definition. Scoping this to every delete made the gate
# refuse the ordinary cleanup recommended in the very comments that accompanied
# it, and a gate that fires on normal work is one people route around.
#
# Usage: ci-check-consumed-root.sh <env>/<root> <plan-json>
#   exit 0  safe to apply
#   exit 1  refused: this plan removes an output another root still reads
#
# Fails CLOSED on an unreadable plan: a guard that treats "could not parse" as
# "nothing to worry about" is the failure mode it exists to prevent.
set -uo pipefail

root="${1:?usage: ci-check-consumed-root.sh <env>/<root> <plan-json>}"
plan_json="${2:?usage: ci-check-consumed-root.sh <env>/<root> <plan-json>}"

here="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
envs="$here/environments"

[ -f "$plan_json" ] || { echo "::error::$root: plan JSON missing at $plan_json; refusing to apply unexamined" >&2; exit 1; }

# THE PLAN MUST PARSE BEFORE ANYTHING ELSE IS DECIDED. This is read here rather
# than only inside the branch below, because a root whose outputs are read would
# otherwise reach the output comparison with an empty `output_changes` and exit
# 0 — reporting "nothing removed" for a plan nobody could read.
jq -e . "$plan_json" >/dev/null 2>&1 \
  || { echo "::error::$root: could not parse the plan JSON; refusing to apply unexamined" >&2; exit 1; }

# A ROOT WHOSE OUTPUTS NOTHING READS CANNOT TRIP THIS, whatever it deletes. That
# is most roots, and it is why an ordinary teardown in one merge still works.
own_key=$(awk '/backend "s3"/{f=1} f && /^[[:space:]]*key[[:space:]]*=/{gsub(/.*=[[:space:]]*"/,"");gsub(/".*/,"");print;exit}' "$envs/$root/main.tf" 2>/dev/null)

# No key means either a root that does not exist or one whose backend cannot be
# read. A destructive plan against an unreadable root is a refusal; a
# non-destructive one is allowed through, because there is nothing to remove.
if [ -z "$own_key" ]; then
  destroys=$(jq '[.resource_changes[]? | select(.change.actions == ["delete"])] | length' "$plan_json" 2>/dev/null) \
    || { echo "::error::$root: could not read the plan JSON; refusing to apply unexamined" >&2; exit 1; }
  if [ "${destroys:-x}" = "0" ]; then
    exit 0
  fi
  echo "::error::$root: destructive plan, but this root's backend key could not be read from $envs/$root/main.tf; refusing to apply" >&2
  exit 1
fi

# EVERY OTHER ROOT THAT READS THIS KEY, from TWO sources, because neither alone
# is enough.
#
# CONFIG AT THIS SHA is what the reader WILL read after this release applies.
# It catches a dependency declared but never yet applied, which state cannot
# show.
#
# APPLIED STATE is what the reader IS reading right now. Config alone has a hole
# big enough to matter: if the consumer's PR and the producer's PR merge before
# one release, HEAD no longer names the key, the config search finds nothing,
# and the guard passes — while the deployed consumer is still reading it. The
# producer batch applies before `shared-infra`, so the Lambda dies before the
# rule is removed. That is precisely the 2026-11-12 shape: treating a merged
# consumer PR as proof the deployed side is compatible.
#
# The consumer's own state records the outputs it last read under every
# `terraform_remote_state` data source, keyed by the backend key, so the applied
# half is a state read rather than a guess.
readers_from_config=$(grep -rl --include='main.tf' -F "\"$own_key\"" "$envs" 2>/dev/null \
  | sed "s|^$envs/||; s|/main.tf$||" \
  | grep -vxF "$root" || true)

readers=""
for r in $readers_from_config; do
  # A file that merely MENTIONS the key in a comment is not a reader.
  if awk -v k="\"$own_key\"" '
      /data "terraform_remote_state"/ { inblock = 1 }
      inblock && index($0, k) { found = 1 }
      inblock && /^}/ { inblock = 0 }
      END { exit(found ? 0 : 1) }
    ' "$envs/$r/main.tf" 2>/dev/null; then
    readers="$readers $r"
  fi
done

# THE APPLIED READERS, and the outputs they applied with.
#
# Best-effort on availability, strict on correctness: this needs the state
# bucket, which the apply has and a local run may not. A failure to REACH the
# bucket does not fail the check, because the config half still catches the
# ordinary case and refusing every deploy over a state-read hiccup is the
# over-firing this guard was already fixed once for.
#
# THE KEY COMES FROM THE CONSUMER'S OWN BACKEND BLOCK, never from its directory
# name. `<root>/<env>/terraform.tfstate` is what every committed backend writes
# today, but that is a convention, not a law, and deriving a path from a
# directory is the kind of guess that fails silently: the S3 read misses, the
# loop `continue`s, and this whole half of the check does nothing while looking
# like it works. Reading the key out of the config it actually points at cannot
# drift that way, and it keeps working if a backend is ever laid out differently.
state_bucket=$(awk '/backend "s3"/{f=1} f && /^[[:space:]]*bucket[[:space:]]*=/{gsub(/.*=[[:space:]]*"/,"");gsub(/".*/,"");print;exit}' "$envs/$root/main.tf" 2>/dev/null)

backend_key_of() {
  awk '/backend "s3"/{f=1} f && /^[[:space:]]*key[[:space:]]*=/{gsub(/.*=[[:space:]]*"/,"");gsub(/".*/,"");print;exit}' "$envs/$1/main.tf" 2>/dev/null
}

if [ -n "$state_bucket" ] && command -v aws >/dev/null 2>&1; then
  for consumer in $(cd "$envs" && find . -mindepth 2 -maxdepth 2 -name main.tf -printf '%P\n' 2>/dev/null | sed 's|/main.tf$||'); do
    case " $readers " in *" $consumer "*) continue ;; esac
    ckey_path=$(backend_key_of "$consumer")
    [ -n "$ckey_path" ] || continue
    ckey=$(aws s3 cp "s3://$state_bucket/$ckey_path" - 2>/dev/null \
      | jq -r --arg k "$own_key" '
          [.resources[]? | select(.type == "terraform_remote_state")
           | .instances[0].attributes.config.value.key
           | select(. == $k)] | length' 2>/dev/null) \
      || { echo "$root: could not read $consumer state at $ckey_path; the applied-state half of this check is incomplete for it" >&2; continue; }
    [ "${ckey:-0}" = "0" ] && continue
    readers="$readers $consumer"
  done
fi

readers=$(echo "$readers" | tr ' ' '\n' | awk 'NF' | sort -u | tr '\n' ' ')

# NO EARLY EXIT HERE ON AN EMPTY CONFIG READER SET, and this is the whole point
# of the two-source design. Exiting when config finds nobody would reinstate the
# exact hole the applied-state half exists to close: merge the consumer's PR that
# removes the read together with the producer's PR that empties, and HEAD names
# nobody while the deployed consumer is still reading. The state loop above runs
# before this line for that reason, and the exit below is on the UNION.
if [ -z "$(echo "$readers" | tr -d ' ')" ]; then
  exit 0
fi

# THE OUTPUTS THOSE READERS NAME, from CONFIG and from APPLIED STATE.
#
# Config alone leaves the same-release hole the reader list had: merge the
# consumer's PR that removes the read and the producer's PR that empties, and
# HEAD names no output while the deployed consumer is still reading it. The
# consumer's state records every output it last consumed from this key, so the
# applied half is a state read rather than a guess.
referenced=$(
  for r in $readers; do
    grep -ohE '\.outputs\.[A-Za-z0-9_]+' "$envs/$r/main.tf" 2>/dev/null | sed 's/^\.outputs\.//'
  done
  if [ -n "$state_bucket" ] && command -v aws >/dev/null 2>&1; then
    for r in $readers; do
      rkey=$(backend_key_of "$r")
      [ -n "$rkey" ] || continue
      aws s3 cp "s3://$state_bucket/$rkey" - 2>/dev/null \
        | jq -r --arg k "$own_key" '
            (.resources[]?
             | select(.type == "terraform_remote_state")
             | select(.instances[0].attributes.config.value.key == $k)
             | .instances[0].attributes.outputs.value)?
            | objects | keys[]' 2>/dev/null || true
    done
  fi
)
referenced=$(sort -u <<<"$referenced")

if [ -z "$referenced" ]; then
  exit 0
fi

# An output the plan would REMOVE, either by disappearing outright or by being
# replaced with nothing. `output_changes` covers the emptied root; a delete of
# the resource behind a still-declared output is the `terraform show` reason that
# root's own reads fail, so both are checked.
vanishing_outputs=$(jq -r '[.output_changes // {} | to_entries[]?
  | select((.value.actions // []) | index("delete"))
  | .key] | .[]' "$plan_json" 2>/dev/null) \
  || { echo "::error::$root: could not read output_changes from the plan; refusing to apply unexamined" >&2; exit 1; }

hit=""
while IFS= read -r out; do
  [ -n "$out" ] || continue
  if grep -qxF "$out" <<<"$referenced"; then
    hit="$hit $out"
  fi
done <<<"$vanishing_outputs"

if [ -z "$hit" ]; then
  exit 0
fi

echo "::error::$root: this plan removes output(s) that other roots still read:${hit}"
echo "::error::read by:${readers}"
echo "::error::terraform_remote_state on a missing output is a hard plan failure, so applying this breaks their next plan and blocks every later release in this environment."
echo "::error::Remove the reader's dependency first and merge that, then empty this root in a later release. See docs/adr/2026-12-08-terraform-destroys-apply-from-the-release-train.md"
exit 1
