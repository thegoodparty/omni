#!/usr/bin/env bash
set -euo pipefail

cd "$(dirname "$0")"
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT

for stage in dev prod; do
  prefix=urn:pulumi:gp-api-$stage::gp-api::
  jq -n --arg p "$prefix" --arg bucket "gp-agent-artifacts-$stage" '
    ($p + "pulumi:providers:aws::agent-artifacts-provider") as $provider
    | [$p + "aws:s3/bucket:Bucket::agent-artifacts-bucket",
       $p + "aws:s3/bucketLifecycleConfiguration:BucketLifecycleConfiguration::agent-artifacts-lifecycle",
       $p + "aws:s3/bucketOwnershipControls:BucketOwnershipControls::agent-artifacts-ownership",
       $p + "aws:s3/bucketPublicAccessBlock:BucketPublicAccessBlock::agent-artifacts-public-access",
       $p + "aws:s3/bucketServerSideEncryptionConfiguration:BucketServerSideEncryptionConfiguration::agent-artifacts-encryption"] as $imports
    | {provider: $provider, imported: [$imports[] | {
        urn:., id:$bucket, custom:true, protect:true, provider:($provider + "::test"), inputs:{bucket:$bucket}
      }], localProvider: {urn:$provider, id:"test", custom:true,
        inputs:{version:"7.34.0", region:"us-west-2", allowedAccountIds:(["333022194791"] | tojson)}}}' > "$tmp/fixture"
  jq '{deployment:{resources:(.imported + [.localProvider])}}' "$tmp/fixture" > "$tmp/checkpoint"
  jq '{changeSummary:{create:1,import:5}, steps:([.imported[] | {op:"import", urn, newState:.}] +
        [{op:"create", urn:.provider, newState:.localProvider}])}' "$tmp/fixture" > "$tmp/preview"
  jq '{resourcePlans: ((.imported | map({key:.urn, value:{goal:{id, protect, provider}}})
        | from_entries) + {(.provider):{steps:["create"]}})}' "$tmp/fixture" > "$tmp/plan"

  checkpoint=(jq -er --arg env "$stage" --arg mode checkpoint -f agent-artifacts-adoption.jq)
  guard=(jq -er --arg env "$stage" --slurpfile plan "$tmp/plan" -f agent-artifacts-adoption.jq)
  [[ $("${checkpoint[@]}" "$tmp/checkpoint") == adopted ]] || exit 1
  [[ $(jq '.deployment.resources = []' "$tmp/checkpoint" | "${checkpoint[@]}") == unmanaged ]] || exit 1
  "${guard[@]}" --arg mode review "$tmp/preview" >/dev/null

  jq --arg urn "${prefix}aws:ecs/service:Service::ecsService" \
    '.steps += [{op:"update", $urn, diffReasons:["taskDefinition"]}]' "$tmp/preview" > "$tmp/rollout"
  "${guard[@]}" --arg mode release "$tmp/rollout" >/dev/null
  if "${guard[@]}" --arg mode review "$tmp/rollout" >/dev/null 2>&1; then exit 1; fi

  for mutation in \
    '.steps[0].op = "create"' \
    '.steps[1].newState.protect = false' \
    '.steps += [{op:"update",urn:"aws:s3/inputs-bucket"}]' \
    ".steps += [{op:\"update\",urn:\"${prefix}aws:ecs/service:Service::ecsService\",diffReasons:[\"taskDefinition\",\"networkConfiguration\"]}]" \
    '.diagnostics = [{severity:"warning",message:"inputs to import do not match"}]'; do
    if jq "$mutation" "$tmp/preview" | "${guard[@]}" --arg mode release >/dev/null 2>&1; then
      echo "$stage: accepted unsafe preview mutation: $mutation" >&2
      exit 1
    fi
  done
  jq '.resourcePlans |= with_entries(.value.goal.id = "wrong-bucket")' "$tmp/plan" > "$tmp/wrong-plan"
  if jq -er --arg env "$stage" --arg mode review --slurpfile plan "$tmp/wrong-plan" \
    -f agent-artifacts-adoption.jq "$tmp/preview" >/dev/null 2>&1; then exit 1; fi
  jq --arg urn "${prefix}aws:ecs/service:Service::ecsService" \
    '.deployment.pending_operations = [{type:"updating",resource:{$urn}}]' "$tmp/checkpoint" > "$tmp/pending"
  jq -er --arg env "$stage" --arg mode pr-checkpoint -f agent-artifacts-adoption.jq "$tmp/pending" >/dev/null
  jq '.deployment.pending_operations[0].resource = .deployment.resources[0]' "$tmp/pending" > "$tmp/pending-artifact"
  if jq -er --arg env "$stage" --arg mode pr-checkpoint -f agent-artifacts-adoption.jq \
    "$tmp/pending-artifact" >/dev/null 2>&1; then exit 1; fi
  for mutation in \
    'del(.deployment.resources[0])' \
    '.deployment.resources[0].protect = false' \
    '.deployment.pending_operations = [{type:"creating"}]'; do
    if jq "$mutation" "$tmp/checkpoint" | "${checkpoint[@]}" >/dev/null 2>&1; then
      echo "$stage: accepted unsafe checkpoint mutation: $mutation" >&2
      exit 1
    fi
  done
done

echo 'Artifact adoption guard passes dev and prod fixtures'
