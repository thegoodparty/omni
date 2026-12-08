#!/usr/bin/env bash
set -euo pipefail

cd "$(dirname "$0")/.."
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
export TEST_TMP=$tmp

for stage in dev prod; do
  jq -n --arg stage "$stage" '
    ("urn:pulumi:gp-api-" + $stage + "::gp-api::") as $p |
    ($p + "pulumi:providers:aws::agent-artifacts-provider") as $provider |
    {deployment:{resources:(([
      "bucket:Bucket::agent-artifacts-bucket",
      "bucketLifecycleConfiguration:BucketLifecycleConfiguration::agent-artifacts-lifecycle",
      "bucketOwnershipControls:BucketOwnershipControls::agent-artifacts-ownership",
      "bucketPublicAccessBlock:BucketPublicAccessBlock::agent-artifacts-public-access",
      "bucketServerSideEncryptionConfiguration:BucketServerSideEncryptionConfiguration::agent-artifacts-encryption"
    ] | map({urn:($p + "aws:s3/" + .), id:("gp-agent-artifacts-" + $stage),
      provider:($provider + "::test"), custom:true, protect:true})) +
      [{urn:$provider,id:"test",custom:true,inputs:{version:"7.34.0"}}])}}' > "$tmp/$stage.json"
done
printf '{"deployment":{"resources":[]}}\n' > "$tmp/unmanaged.json"

mkdir "$tmp/bin"
cat > "$tmp/bin/pulumi" <<'SH'
#!/usr/bin/env bash
set -euo pipefail
printf 'pulumi %s\n' "$1" >> "$TEST_TMP/calls"
case "$1" in
  stack)
    case "$4" in
      */gp-api-dev) cp "$TEST_TMP/dev.json" "$6" ;;
      */gp-api-prod) cp "$TEST_TMP/${PROD_STATE:-prod}.json" "$6" ;;
      *) exit 99 ;;
    esac
    ;;
  preview|up) exit 97 ;;
  *) exit 99 ;;
esac
SH
cat > "$tmp/bin/aws" <<'SH'
#!/usr/bin/env bash
set -euo pipefail
printf 'aws %s %s\n' "$2" "$4" >> "$TEST_TMP/calls"
if [[ $2 == get-bucket-encryption && ${DENIED_READ:-} == "$4" ]]; then
  exit 254
fi
case "$2" in
  get-bucket-policy)
    if [[ ${DENIED_POLICY:-} == "$4" ]]; then
      echo '(AccessDenied)' >&2
      exit 254
    fi
    if [[ ${PRESENT_POLICY:-} == "$4" ]]; then
      printf '{}\n'
    else
      echo '(NoSuchBucketPolicy)' >&2
      exit 254
    fi
    ;;
  get-bucket-location) echo us-west-2 ;;
  get-bucket-versioning) [[ ${VERSIONED:-} != "$4" ]] || printf '{"Status":"Enabled"}\n' ;;
  *) jq -n --arg env "${4##*-}" --arg op "$2" --arg drift "${DRIFT:-}" \
       '{env:$env,op:$op} + if $drift == ("gp-agent-artifacts-" + $env) then {drift:true} else {} end' ;;
esac
SH
cat > "$tmp/bin/sha256sum" <<'SH'
#!/usr/bin/env bash
set -euo pipefail
jq -er 'if any(.[]; .drift) then "mismatch"
  elif all(.[]; .env == "dev") then "9b6d38399288fe650205f55096eb6e7dafdc0dd4022934af79f21e137e23a46f"
  elif all(.[]; .env == "prod") then "7d64ce583c9cd74e4e6844d6c76e75414c30c2cc77690059c92680e05e2b8869"
  else error("mixed environments") end'
SH
chmod +x "$tmp/bin/"*
export PATH="$tmp/bin:$PATH"
export GP_API_RELEASE_FORCE=false

assert_stops_before_pulumi_write() {
  : > "$tmp/calls"
  if "$@" > "$tmp/output" 2>&1 || grep -Eq '^pulumi (up|preview)$' "$tmp/calls"; then
    echo "Unsafe adoption was not blocked: $*" >&2
    exit 1
  fi
}

for stage in dev prod; do
  bucket=gp-agent-artifacts-$stage
  assert_stops_before_pulumi_write env DRIFT="$bucket" bash scripts/deploy-with-artifact-adoption.sh "$stage"
  grep -Fq "differ from the reviewed baseline for $bucket" "$tmp/output"
  assert_stops_before_pulumi_write env VERSIONED="$bucket" bash scripts/deploy-with-artifact-adoption.sh "$stage"
  grep -Fq "differ from the reviewed baseline for $bucket" "$tmp/output"
  assert_stops_before_pulumi_write env PRESENT_POLICY="$bucket" bash scripts/deploy-with-artifact-adoption.sh "$stage"
  grep -Fq "Could not verify that $bucket has no bucket policy" "$tmp/output"
  assert_stops_before_pulumi_write env DENIED_POLICY="$bucket" bash scripts/deploy-with-artifact-adoption.sh "$stage"
  grep -Fq "Could not verify that $bucket has no bucket policy" "$tmp/output"
  assert_stops_before_pulumi_write env DENIED_READ="$bucket" bash scripts/deploy-with-artifact-adoption.sh "$stage"
  grep -Fxq "aws get-bucket-encryption $bucket" "$tmp/calls"
  if grep -Fxq "aws get-bucket-location $bucket" "$tmp/calls"; then exit 1; fi
done
assert_stops_before_pulumi_write env PROD_STATE=unmanaged DRIFT=gp-agent-artifacts-dev \
  bash scripts/deploy-with-artifact-adoption.sh prod
grep -Fq 'differ from the reviewed baseline for gp-agent-artifacts-dev' "$tmp/output"
assert_stops_before_pulumi_write env PROD_STATE=unmanaged GP_API_RELEASE_FORCE=true \
  bash scripts/deploy-with-artifact-adoption.sh prod
grep -Fq 'requires the normal release train' "$tmp/output"

for stage in dev prod; do
  : > "$tmp/calls"
  status=0
  bash scripts/deploy-with-artifact-adoption.sh "$stage" > "$tmp/output" 2>&1 || status=$?
  [[ $status == 97 ]]
  grep -Fq "$stage: S3 settings match the reviewed baseline" "$tmp/output"
  grep -Fxq 'pulumi up' "$tmp/calls"
done

: > "$tmp/calls"
status=0
PROD_STATE=unmanaged bash scripts/deploy-with-artifact-adoption.sh prod > "$tmp/output" 2>&1 || status=$?
[[ $status != 0 ]]
grep -Fq 'dev: S3 settings match the reviewed baseline' "$tmp/output"
grep -Fq 'prod: S3 settings match the reviewed baseline' "$tmp/output"
grep -Fxq 'pulumi preview' "$tmp/calls"

echo 'Artifact adoption settings gate passes dev and prod fixtures'
