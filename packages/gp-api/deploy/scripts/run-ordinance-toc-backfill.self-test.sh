#!/usr/bin/env bash
set -euo pipefail

here=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
launcher="$here/run-ordinance-toc-backfill.sh"
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT

mkdir -p "$tmp/bin" "$tmp/repo"
cd "$tmp/repo"
REAL_GIT=$(command -v git)
git init -q --template=
git config user.name 'TOC fixture'
git config user.email 'toc-fixture@example.test'
git commit --allow-empty -qm 'pre-writer'
PRE_WRITER=$(git rev-parse HEAD)
reader=packages/gp-api/src/chats/general/ordinance-flow/services/ordinanceFlowTools.service.ts
backfill=packages/gp-api/src/ordinances/deploy/ordinanceTocBackfill.cli.ts
mkdir -p "$(dirname "$reader")" "$(dirname "$backfill")"
printf '%s\n' 'await this.ordinanceCode.readArtifactToc(' >"$reader"
git add "$reader"
git commit -qm 'writer with fallback'
FIXTURE_WRITER=$(git rev-parse HEAD)
touch "$backfill"
git add "$backfill"
git commit -qm 'writer and backfill with fallback'
current=$(git rev-parse HEAD)
git rm -q "$reader"
git commit -qm 'no fallback'
GITHUB_WORKFLOW_SHA=$(git rev-parse HEAD)
git checkout -q --detach "$FIXTURE_WRITER"
git commit --allow-empty -qm 'different branch with writer and fallback'
divergent=$(git rev-parse HEAD)
export REAL_GIT PRE_WRITER FIXTURE_WRITER GITHUB_WORKFLOW_SHA

# Substitute just the production writer SHA; actual Git decides the ancestry.
cat >"$tmp/bin/git" <<'FAKE'
#!/usr/bin/env bash
if [ "$#" = 4 ] && [ "$1 $2 $3" = 'merge-base --is-ancestor b65aa3d97f1175c0e87806cc5f1200b5a0f5968d' ]; then
  set -- "$1" "$2" "$FIXTURE_WRITER" "$4"
fi
exec "$REAL_GIT" "$@"
FAKE

cat >"$tmp/bin/aws" <<'FAKE'
#!/usr/bin/env bash
set -euo pipefail

arg() {
  local flag="$1"
  shift
  while [ "$#" -gt 1 ]; do
    if [ "$1" = "$flag" ]; then
      printf '%s\n' "$2"
      return
    fi
    shift
  done
  echo "fake aws: missing $flag" >&2
  exit 127
}

trace() { printf '%s ' "$1" >>"$AWS_TRACE"; }

case "$1 $2" in
  'ecs describe-services')
    extra=''
    if [ "${UNSAFE_REVISION:-}" = progress ]; then
      extra=',{"taskDefinition":"old","rolloutState":"IN_PROGRESS","runningCount":0,"pendingCount":0}'
    fi
    printf '{"taskDefinition":"serving","deployments":[{"taskDefinition":"serving","rolloutState":"COMPLETED","runningCount":1,"pendingCount":0}%s],"networkConfiguration":{"awsvpcConfiguration":{"subnets":["fixture-subnet"]}}}\n' "$extra"
    ;;
  'ecs describe-task-definition')
    revision=$(arg --task-definition "$@")
    if [ "$(arg --output "$@")" = json ]; then
      [ "$revision" = serving ]
      echo '{"family":"serving","revision":1,"containerDefinitions":[{"name":"api","image":"serving-image","entryPoint":["original"]}]}'
    else
      case "$revision" in
        serving) echo "repo:$FIXTURE_WRITER" ;;
        old) echo "repo:$PRE_WRITER" ;;
        *) exit 127 ;;
      esac
    fi
    ;;
  'ecs register-task-definition')
    jq -e '.family == "serving" and (has("revision") | not)
      and .containerDefinitions == [{name:"api", image:"fixture-image", entryPoint:["node"]}]' \
      <<<"$(arg --cli-input-json "$@")" >/dev/null
    trace register
    echo 'temporary-definition'
    ;;
  'ecs run-task')
    [ "$(arg --task-definition "$@")" = 'temporary-definition' ]
    jq -e '.awsvpcConfiguration.subnets == ["fixture-subnet"]' \
      <<<"$(arg --network-configuration "$@")" >/dev/null
    mode=$(jq -er '.containerOverrides[] | select(.name == "api" and
      .command[0] == "dist/ordinances/deploy/ordinanceTocBackfill.cli.js") | .command[1]' \
      <<<"$(arg --overrides "$@")")
    case "$mode" in status|reconcile) ;; *) exit 127 ;; esac
    trace "$mode"
    printf '{"tasks":[{"taskArn":"%s-task"}]}\n' "$mode"
    ;;
  'ecs wait')
    [ "$3" = tasks-stopped ]
    trace "wait:$(arg --tasks "$@")"
    ;;
  'ecs list-tasks')
    desired=$(arg --desired-status "$@")
    trace "list:$desired"
    case "$desired:${UNSAFE_REVISION:-}" in
      RUNNING:*) echo '{"taskArns":["serving-task"]}' ;;
      STOPPED:draining) echo '{"taskArns":["old-task"]}' ;;
      STOPPED:*) echo '{"taskArns":[]}' ;;
      *) exit 127 ;;
    esac
    ;;
  'ecs describe-tasks')
    case "$(arg --tasks "$@")" in
      status-task) printf '{"tasks":[{"containers":[{"name":"api","exitCode":%s}]}]}\n' "$STATUS_EXIT" ;;
      reconcile-task) printf '{"tasks":[{"containers":[{"name":"api","exitCode":%s}]}]}\n' "${RECONCILE_EXIT:-0}" ;;
      serving-task) echo '{"tasks":[{"lastStatus":"RUNNING","taskDefinitionArn":"serving"}]}' ;;
      old-task) echo '{"tasks":[{"lastStatus":"DEACTIVATING","taskDefinitionArn":"old"}]}' ;;
      *) exit 127 ;;
    esac
    ;;
  'ecs deregister-task-definition')
    [ "$(arg --task-definition "$@")" = 'temporary-definition' ]
    trace cleanup
    ;;
  *) echo "fake aws: unexpected call: $*" >&2; exit 127 ;;
esac
FAKE
chmod +x "$tmp/bin/git" "$tmp/bin/aws"
export PATH="$tmp/bin:$PATH" GITHUB_OUTPUT="$tmp/output" AWS_TRACE="$tmp/aws-trace"

check() {
  local label="$1" expected_exit="$2" expected_output="$3" expected_trace="$4"
  shift 4
  local status=0 out
  : >"$GITHUB_OUTPUT"
  : >"$AWS_TRACE"
  out=$(bash "$launcher" "$@" 2>&1) || status=$?
  if [ "$status" != "$expected_exit" ] || [ "$(<"$GITHUB_OUTPUT")" != "$expected_output" ] ||
    [ "$(<"$AWS_TRACE")" != "$expected_trace" ] || [[ "$out" != *"${EXPECTED_MESSAGE:-}"* ]]; then
    printf 'FAIL %s (exit %s, GitHub output %s, AWS calls %s)\n%s\n' \
      "$label" "$status" "$(<"$GITHUB_OUTPUT")" "$(<"$AWS_TRACE")" "$out" >&2
    exit 1
  fi
  printf 'ok %s\n' "$label"
}

git checkout -q --detach "$PRE_WRITER"
EXPECTED_MESSAGE='predates the municipal-code TOC writer' \
  check 'pre-writer release is rejected' 1 '' '' check-target
git checkout -q --detach "$FIXTURE_WRITER"
check 'historical ancestor with fallback skips reconciliation' 0 'skip=true' '' check-target
git checkout -q --detach "$current"
check 'eligible release with the reconciler does not skip' 0 '' '' check-target
git checkout -q --detach "$GITHUB_WORKFLOW_SHA"
EXPECTED_MESSAGE='not a release ancestor with the ordinance TOC fallback reader' \
  check 'release without fallback is rejected' 1 '' '' check-target
git checkout -q --detach "$divergent"
EXPECTED_MESSAGE='not a release ancestor with the ordinance TOC fallback reader' \
  check 'non-ancestor release with writer and fallback is rejected' 1 '' '' check-target

probe='register status wait:status-task '
proof="${probe}list:RUNNING list:STOPPED "
reconcile="${proof}reconcile wait:reconcile-task cleanup "
args=(fixture-cluster fixture-service fixture-image)
STATUS_EXIT=0 UNSAFE_REVISION=progress \
  check 'existing marker needs no writer drain proof' 0 '' "${probe}cleanup " "${args[@]}"
STATUS_EXIT=1 \
  check 'failed probe must not start reconciliation' 1 '' "${probe}cleanup " "${args[@]}"
STATUS_EXIT=20 \
  check 'missing marker with writer proof starts reconciliation' 0 '' "$reconcile" "${args[@]}"
STATUS_EXIT=20 RECONCILE_EXIT=1 \
  check 'incomplete reconciliation is reported as failure' 1 '' "$reconcile" "${args[@]}"
STATUS_EXIT=20 UNSAFE_REVISION=progress \
  EXPECTED_MESSAGE='all serving or potentially active tasks to have the writer' \
  check 'pre-writer rollout that could start tasks prevents reconciliation' 1 '' "${proof}cleanup " "${args[@]}"
STATUS_EXIT=20 UNSAFE_REVISION=draining \
  EXPECTED_MESSAGE='all serving or potentially active tasks to have the writer' \
  check 'pre-writer task still draining prevents reconciliation' 1 '' "${proof}cleanup " "${args[@]}"
