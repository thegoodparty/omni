#!/usr/bin/env bash
set -euo pipefail
umask 077

stage=${1:?expected dev or prod}
case "$stage" in dev|prod) ;; *) exit 1 ;; esac
stack=organization/gp-api/gp-api-$stage
guard=scripts/agent-artifacts-adoption.jq
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT

verify_settings() {
  local bucket=gp-agent-artifacts-${1:?expected bucket environment}
  local operation expected observed versioning location
  case "$1" in
    dev) expected=9b6d38399288fe650205f55096eb6e7dafdc0dd4022934af79f21e137e23a46f ;;
    prod) expected=7d64ce583c9cd74e4e6844d6c76e75414c30c2cc77690059c92680e05e2b8869 ;;
    *) return 1 ;;
  esac

  # Check absent controls and region separately from the reviewed digest.
  for operation in get-bucket-encryption get-bucket-lifecycle-configuration \
    get-bucket-ownership-controls get-public-access-block get-bucket-tagging get-bucket-acl; do
    aws s3api "$operation" --bucket "$bucket" --expected-bucket-owner 333022194791 \
      --output json || exit 1
  done > "$tmp/settings.json"
  observed=$(jq -cSs 'map(if .TagSet then .TagSet |= sort_by(.Key)
    elif .Rules then .Rules |= sort_by(.ID) else . end)' "$tmp/settings.json" | sha256sum)
  location=$(aws s3api get-bucket-location --bucket "$bucket" \
    --expected-bucket-owner 333022194791 --query LocationConstraint --output text)
  versioning=$(aws s3api get-bucket-versioning --bucket "$bucket" \
    --expected-bucket-owner 333022194791 --output json)
  if [[ ${observed%% *} != "$expected" || $location != us-west-2 ]] ||
    ! jq -es '. == [] or . == [{}]' <<< "$versioning" >/dev/null; then
    echo "S3 settings differ from the reviewed baseline for $bucket; stop" >&2
    exit 1
  fi
  if aws s3api get-bucket-policy --bucket "$bucket" --expected-bucket-owner 333022194791 \
    --output json > /dev/null 2> "$tmp/policy.err" ||
    ! grep -q '(NoSuchBucketPolicy)' "$tmp/policy.err"; then
    echo "Could not verify that $bucket has no bucket policy; stop" >&2
    exit 1
  fi
  printf '%s: S3 settings match the reviewed baseline\n' "$1"
}

pulumi stack export --stack "$stack" --file "$tmp/checkpoint.json"
state=$(jq -er --arg env "$stage" --arg mode checkpoint -f "$guard" "$tmp/checkpoint.json")
verify_settings "$stage"
if [[ $state == adopted ]]; then
  pulumi up --diff --yes --stack "$stack"
  exit
fi
if [[ $stage == prod ]]; then
  [[ ${GP_API_RELEASE_FORCE:-} == false ]] || {
    echo 'First prod adoption requires the normal release train, not force' >&2
    exit 1
  }
  pulumi stack export --stack organization/gp-api/gp-api-dev --file "$tmp/dev.json"
  dev_state=$(jq -er --arg env dev --arg mode checkpoint -f "$guard" "$tmp/dev.json")
  [[ $dev_state == adopted ]] || { echo 'Adopt dev before prod' >&2; exit 1; }
  verify_settings dev
fi

if ! PULUMI_ENABLE_STREAMING_JSON_PREVIEW=false GP_API_SKIP_UNMANAGED_AGENT_ARTIFACTS=0 \
  pulumi preview --stack "$stack" \
  --refresh=false --json --suppress-outputs --save-plan "$tmp/plan.json" \
  > "$tmp/preview.json" 2> "$tmp/preview.err"; then
  echo "Artifact adoption preview failed in $stage; use the private preview recipe" >&2
  exit 1
fi
jq -er --arg env "$stage" --arg mode release --slurpfile plan "$tmp/plan.json" \
  -f "$guard" "$tmp/preview.json"

pulumi up --diff --yes --skip-preview --refresh=false --stack "$stack" --plan "$tmp/plan.json"
pulumi stack export --stack "$stack" --file "$tmp/checkpoint.json"
state=$(jq -er --arg env "$stage" --arg mode checkpoint -f "$guard" "$tmp/checkpoint.json")
[[ $state == adopted ]] || { echo "Adoption missing from $stage checkpoint" >&2; exit 1; }
verify_settings "$stage"
printf '%s: protected checkpoint IDs verified and S3 settings unchanged\n' "$stage"
