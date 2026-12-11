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
. "$here/scripts/ci-tf-init.sh"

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

# Cold every run: nothing commits a `.terraform` directory and there is no
# provider cache, so this downloads each root's providers from scratch. The CDN
# download gets one attempt from terraform, hence the bounded retry.
tf_init_with_retry "$log" || fail "init failed"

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

# Refuse a plan that deletes or replaces a NON-EMPTY versioned S3 bucket whose
# stored `force_destroy` is false.
#
# Terraform reads that flag from STATE at destroy time, not from the config in
# the destroying apply, so a PR that adds `force_destroy = true` and empties the
# root that would apply it destroys the bucket with the old value and halts on
# BucketNotEmpty — after every other resource in the root is already gone. That
# is a half-destroyed root someone finishes by hand.
#
# THE EMPTINESS CHECK IS THE RECOVERY PATH, not decoration. An earlier version
# refused on `force_destroy` alone, and its advice — "apply the release that sets
# the flag first" — stops being possible the moment the config that instantiates
# the module is deleted, which is exactly the PR that needs it. That left a
# train-wide stall whose only exit was editing state by hand. Checking emptiness
# makes the documented manual step real: empty the bucket and the same plan
# applies.
#
# ListObjectVersions, not ListObjects: on a versioned bucket the objects are
# versions and delete markers, and ListObjects reports an empty result for a
# bucket that still holds either. Either one makes S3 reject the delete, so both
# are counted.
#
# FAIL CLOSED on an unreadable plan or an unreadable bucket. A guard that passes
# when it cannot see its inputs is the guard this failure mode walks through.
if ! plan_json=$(terraform show -json tfplan 2>>"$log"); then
  fail "could not read the saved plan as JSON, so the force_destroy guard cannot check it"
fi
guarded=$(jq -r '
  [ .resource_changes[]?
    | select(.type == "aws_s3_bucket")
    | select(.change.actions | index("delete"))
    | select(.change.before.force_destroy != true)
    | .address ] | .[]?' <<<"$plan_json" 2>/dev/null) \
  || fail "could not evaluate the force_destroy guard against the plan JSON"

if [ -n "$guarded" ]; then
  still_full=""
  while read -r address; do
    [ -n "$address" ] || continue
    bucket=$(jq -r --arg a "$address" '
      .resource_changes[]? | select(.address == $a)
      | .change.before.bucket // empty' <<<"$plan_json" 2>/dev/null)
    if [ -z "$bucket" ]; then
      still_full="$still_full $address(unknown-bucket)"
      continue
    fi
    # TWO WAYS THIS QUERY HAS BEEN WRONG, both caught in review rather than by me.
    #
    # A bare `|length` is a field lookup named "length", not the length function:
    # on an array it yields null, and `(.v // 0)` then turned a bucket with
    # 3,000 objects into "0 objects", so the guard admitted every delete.
    #
    # Then length(Versions) alone ERRORS when the listing has no Versions key.
    # S3 omits those keys entirely when the bucket is empty, so the one case the
    # guard must allow — a truly empty bucket — failed instead. That inverted the
    # guard into refusing only the safe case. The JMESPath fallback below
    # supplies an empty array for a missing key, so absent and empty both count
    # as zero and neither is an error.
    if ! listing=$(aws s3api list-object-versions --bucket "$bucket" --max-items 1 \
        --query '{v:length(Versions || `[]`),d:length(DeleteMarkers || `[]`)}' --output json 2>>"$log"); then
      fail "could not count objects in s3://$bucket, so the force_destroy guard cannot tell whether deleting it is safe"
    fi
    # `// 0` is gone on purpose: a null here means the count could not be read,
    # and reading that as "empty" is the same silent pass. jq -e exits non-zero
    # when the result is null or false, which is what the || fail catches.
    n=$(jq -er '(.v + .d)' <<<"$listing" 2>/dev/null) \
      || fail "could not read a version/delete-marker count for s3://$bucket from: $listing"
    [ "$n" -gt 0 ] && still_full="$still_full s3://$bucket"
  done <<<"$guarded"

  if [ -n "$still_full" ]; then
    fail "plan deletes bucket(s) with force_destroy false in state and objects still in them:$still_full. Empty the bucket (all versions AND delete markers) and re-run, or apply a release that sets force_destroy while the module is still instantiated. Applying this plan as-is halts on BucketNotEmpty with the rest of the root already destroyed."
  fi
  echo "$root: deleting bucket(s) with force_destroy false, but they are empty, so the delete can proceed:$(printf ' %s' $guarded)"
fi

terraform apply -input=false -no-color -lock-timeout=10m tfplan >>"$log" 2>&1 || fail "apply failed"
echo "$root: applied"
