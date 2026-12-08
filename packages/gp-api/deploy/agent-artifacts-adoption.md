# Adopting the historical agent artifact buckets

The matching gp-api stack owns each existing `gp-agent-artifacts-{dev,prod}`
bucket and its lifecycle, public-access, ownership, and encryption controls.
Preview stacks only refer to dev by name. The inputs buckets and gp-api
reader grants are separate. The dedicated AWS provider pins the account and
region and can represent the existing SSE-C block without upgrading any
other resource or inheriting gp-api's default tags.

## Before merge: read-only previews of both stacks

Confirm the buckets are detached from Terraform and the owning stacks are
stable. Run from the adoption checkout root with the provisioned workspace,
Node 24, the Pulumi CLI and its pinned plugins already available. Use an
approved AWS profile for the named reads. The generic PR diff omits the
initial imports only while a stack doesn't own the resources: its role cannot
read the bucket configuration, and it is not adoption evidence. Do not use
`npm run infra diff` for this check: the wrapper selects
the live backend and can build/push an image if no image was supplied.

Run the following block in Bash (`nice -n 10 flock
/tmp/omni-agent-pr-preflight.lock bash` locally). It uses a disposable local
backend, a protected temporary directory and the image actually serving each
stage. Credential reads stay in the process, not in the checkpoint or logs.
The CLI resolves the SSO profile first so both AWS provider versions use the
same short-lived session. Do not use `--show-secrets`, shell tracing, or
upload raw plans or state. A failure is a stop; do not refresh, edit, retry
an in-flight release, or apply.

```bash
set +x
set -euo pipefail
umask 077
export AWS_PROFILE=${ARTIFACT_REVIEW_PROFILE:-gp-engineer}
export AWS_REGION=us-west-2 AWS_PAGER=
export PULUMI_SKIP_UPDATE_CHECK=true PULUMI_DISABLE_AUTOMATIC_PLUGIN_ACQUISITION=true
unset PULUMI_ENABLE_STREAMING_JSON_PREVIEW GP_API_SKIP_UNMANAGED_AGENT_ARTIFACTS
credentials=$(aws configure export-credentials --profile "$AWS_PROFILE" --format process)
AWS_ACCESS_KEY_ID=$(jq -er .AccessKeyId <<<"$credentials")
AWS_SECRET_ACCESS_KEY=$(jq -er .SecretAccessKey <<<"$credentials")
AWS_SESSION_TOKEN=$(jq -er .SessionToken <<<"$credentials")
export AWS_ACCESS_KEY_ID AWS_SECRET_ACCESS_KEY AWS_SESSION_TOKEN
unset credentials AWS_PROFILE AWS_DEFAULT_PROFILE
account=$(aws sts get-caller-identity --query Account --output text)
[[ $account == 333022194791 ]] || exit 1
plugins=${PULUMI_HOME:-$HOME/.pulumi}/plugins
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
export PULUMI_HOME="$tmp/home" PULUMI_BACKEND_URL="file://$tmp/backend"
mkdir -p "$PULUMI_HOME" "$tmp/backend/.pulumi/stacks/gp-api"
ln -s "$plugins" "$PULUMI_HOME/plugins"
aws s3api get-object --bucket goodparty-iac-state --key .pulumi/meta.yaml \
  "$tmp/backend/.pulumi/meta.yaml" >/dev/null
PULUMI_CONFIG_PASSPHRASE=$(aws ssm get-parameter --with-decryption \
  --name pulumi-state-config-passphrase --query Parameter.Value --output text)
GRAFANA_AUTH=$(aws ssm get-parameter --with-decryption \
  --name grafana-shared-service-account-token --query Parameter.Value --output text)
GRAFANA_SM_ACCESS_TOKEN=$(aws ssm get-parameter --with-decryption \
  --name grafana-sm-access-token --query Parameter.Value --output text)
export PULUMI_CONFIG_PASSPHRASE GRAFANA_AUTH GRAFANA_SM_ACCESS_TOKEN
cd packages/gp-api/deploy
pulumi login "$PULUMI_BACKEND_URL" >/dev/null
for env in dev prod; do
  [[ $env == dev ]] && stage=develop || stage=master
  stack=organization/gp-api/gp-api-$env
  key=.pulumi/stacks/gp-api/gp-api-$env.json
  version=$(aws s3api get-object --bucket goodparty-iac-state --key "$key" \
    --query VersionId --output text "$tmp/backend/$key")
  state=$(jq '{deployment:.checkpoint.latest}' "$tmp/backend/$key" | \
    jq -er --arg env "$env" --arg mode checkpoint -f scripts/agent-artifacts-adoption.jq)
  [[ $state == unmanaged ]] || exit 1
  task=$(aws ecs describe-services --cluster "gp-$stage-fargateCluster" \
    --services "gp-api-$stage" --output json | jq -er '
      .services[0].deployments | select(length == 1 and .[0].rolloutState == "COMPLETED")
      | .[0].taskDefinition')
  image=$(aws ecs describe-task-definition --task-definition "$task" \
    --query 'taskDefinition.containerDefinitions[0].image' --output text)
  [[ $image =~ ^333022194791\.dkr\.ecr\.us-west-2\.amazonaws\.com/gp-api:[0-9a-f]{40}$ ]]
  jq -n --arg env "$env" --arg image "$image" '{config:{
    "gp-api:environment":$env, "gp-api:imageUri":$image,
    "aws:region":"us-west-2", "aws:defaultTags":{"tags":{"Environment":$env,"Project":"gp-api"}},
    "grafana:url":"https://goodparty.grafana.net", "grafana:stackId":"1532096",
    "grafana:smUrl":"https://synthetic-monitoring-api-us-east-3.grafana.net"
  }}' > "$tmp/Pulumi.$env.yaml"
  if ! pulumi preview --stack "$stack" --config-file "$tmp/Pulumi.$env.yaml" \
    --non-interactive --refresh=false --parallel 4 --json --suppress-outputs \
    --save-plan "$tmp/plan" > "$tmp/preview" 2> "$tmp/stderr"; then
    echo "$env: preview failed; investigate privately, without sharing raw output" >&2
    exit 1
  fi
  jq -er --arg env "$env" --arg mode review --slurpfile plan "$tmp/plan" \
    -f scripts/agent-artifacts-adoption.jq "$tmp/preview"
  GP_API_SKIP_UNMANAGED_AGENT_ARTIFACTS=1 pulumi preview \
    --stack "$stack" --config-file "$tmp/Pulumi.$env.yaml" \
    --non-interactive --refresh=false --parallel 4 --json --suppress-outputs \
    > "$tmp/pr-preview" 2> "$tmp/stderr"
  jq -e '(.steps | type) == "array" and
    (.changeSummary.import // 0) == 0 and
    all(.diagnostics[]?; .severity != "error") and
    all(.steps[]; .op == "same" and (.urn | contains("::agent-artifacts-") | not))' \
    "$tmp/pr-preview" >/dev/null
  after=$(aws s3api head-object --bucket goodparty-iac-state --key "$key" \
    --query VersionId --output text)
  [[ $after == "$version" ]] || exit 1
  printf '%s: restricted diff omits adoption; checkpoint %s and image %s verified\n' \
    "$env" "$version" "${image##*:}"
done
```

## Adopt only through the normal release train

- Before merge, attach the two sanitized verdicts to the PR, for its reviewed
  SHA. Do not coalesce the adoption with unrelated infrastructure changes or
  use force/production-only promotion.
- The `infra deploy` CLI accepts dev and prod only from their release jobs
  on `main`, before any setup. Their existing deploy role's **session**
  denies non-Get/List access to the two bucket and object ARNs. It does not
  change the shared role, bucket policies, other jobs, or ECS task roles.
  An import preview by itself is not a write boundary.
- The release guard requires five protected imports by the right physical ID,
  one scoped provider registration, and at most the normal ECS rollout. It
  applies the same private saved plan and compares the S3 settings against the
  reviewed baselines before and after adoption. The digests cover encryption,
  lifecycle, ownership, public access, tags, and ACL; region, absence of bucket
  policy, and unconfigured versioning are checked separately. A later release
  with already-adopted IDs must still pass the comparison before rolling out.
  First prod adoption rejects force and checks both dev's protected IDs and
  dev's live baseline. Partial state, a failed read, or any mismatch is a
  stop, not an instruction to retry. Any later intentional bucket change must
  also update the reviewed baseline. Record the release run and both verdicts.
- After each environment, verify the serving SHA and the new checkpoint
  version. `HeadObject` representative retained archive pointers with
  `--expected-bucket-owner 333022194791`; compare the ETag and length to the
  before-adoption reads without posting the keys, customer data or raw state.
  The archive, inputs and their readers are unaffected by this transfer.
