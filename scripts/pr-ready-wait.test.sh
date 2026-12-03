#!/usr/bin/env bash
set -euo pipefail

WATCHER="$(cd "$(dirname "$0")" && pwd)/pr-ready-wait.sh"
FIXTURE=$(mktemp -d)
trap 'rm -rf "$FIXTURE"' EXIT
export PATH="$FIXTURE:$PATH"
export POLLS="$FIXTURE/polls"
export FIXTURE_SHA=aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa

cat > "$FIXTURE/gh" <<'GH'
#!/usr/bin/env bash
set -euo pipefail

case "$1 $2" in
  'pr view')
    poll=$(( $(<"$POLLS") + 1 ))
    echo "$poll" > "$POLLS"
    if [ "$poll" -gt 3 ]; then
      echo 'Exceeded fixture poll limit' >&2
      exit 99
    fi
    head=$FIXTURE_SHA mergeable=MERGEABLE merge_state=CLEAN checks=SUCCESS url=https://example.test/validate
    case "$SCENARIO" in
      cancelled|replaced|replacement-failed) checks=CANCELLED; url=https://github.com/thegoodparty/omni/actions/runs/11/job/1 ;;
      missing-url) checks=CANCELLED; url='' ;;
      external-url) checks=CANCELLED; url=https://example.test/actions/runs/11/job/1 ;;
    esac
    case "$SCENARIO:$poll" in
      conflict:1|fail-fast:1|findings:1|superseded:1) checks=PENDING ;;
      conflict:2) mergeable=CONFLICTING; merge_state=DIRTY ;;
      fail-fast:2) checks=FAILURE ;;
      superseded:2) head=bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb ;;
      unknown:1) mergeable=UNKNOWN ;;
      no-checks:1) checks=ABSENT ;;
      blocked:*) merge_state=BLOCKED ;;
    esac
    jq -nc --arg head "$head" --arg mergeable "$mergeable" --arg state "$merge_state" --arg checks "$checks" --arg url "$url" '
      {headRefOid: $head, state: "OPEN", baseRefName: "main", mergeable: $mergeable, mergeStateStatus: $state,
        statusCheckRollup: ([{__typename: "StatusContext", context: "pr-reviewer", state: "SUCCESS"}]
          + (if $checks == "ABSENT" then [] else [
            {__typename: "CheckRun", name: "Validate", detailsUrl: (if $url == "" then null else $url end),
              status: (if $checks == "PENDING" then "QUEUED" else "COMPLETED" end), conclusion: $checks},
            {__typename: "CheckRun", name: "Optional", status: "COMPLETED", conclusion: "SKIPPED"}
          ] end))}'
    ;;
  'api repos/thegoodparty/omni/issues/42/comments')
    echo '2026-01-01T00:00:01Z'
    ;;
  'api repos/thegoodparty/omni/commits/'*'/statuses?per_page=100')
    poll=$(<"$POLLS")
    state=success desc=Approved created=2026-01-01T00:00:02Z
    case "$SCENARIO:$poll" in
      conflict:1|fail-fast:1|superseded:1) state=pending; desc='Review in progress' ;;
      findings:1) desc='Commented: 1 finding(s)' ;;
      review-failed:1) state=error; desc='Review failed' ;;
      trigger:1|duplicate:1) created=2026-01-01T00:00:00Z ;;
    esac
    jq -nc --arg state "$state" --arg desc "$desc" --arg created "$created" \
      '[{context: "pr-reviewer", state: $state, description: $desc, created_at: $created}]'
    ;;
  'api repos/thegoodparty/omni/issues/42/comments?since='*)
    if [ "$SCENARIO" = duplicate ]; then
      echo '[{"user":{"login":"delegate-reviewer[bot]"},"created_at":"2026-01-01T00:00:01Z","body":"`aaaaaaa` already has a review run"}]'
    else
      echo '[]'
    fi
    ;;
  'api --paginate')
    case "$3" in
      */actions/runs\?head_sha="$FIXTURE_SHA"\&per_page=100)
        workflow=22 status=completed conclusion=success
        case "$SCENARIO:$(<"$POLLS")" in
          cancelled:*) ;;
          replaced:1) workflow=21 status=in_progress conclusion='' ;;
          replaced:*) workflow=21 ;;
          replacement-failed:*) workflow=21 conclusion=failure ;;
          *) exit 99 ;;
        esac
        jq -nc --argjson workflow "$workflow" --arg status "$status" --arg conclusion "$conclusion" '{workflow_runs: [
          {id: 12, workflow_id: $workflow, status: $status, conclusion: $conclusion,
            name: "Validation workflow", html_url: "https://github.com/thegoodparty/omni/actions/runs/12"},
          {id: 11, workflow_id: 21, status: "completed", conclusion: "cancelled"}]}'
        ;;
      */reviews\?*)
        jq -nc --arg sha "$FIXTURE_SHA" '[{id: 7, user: {login: "delegate-reviewer[bot]"}, commit_id: $sha,
          submitted_at: "2026-01-01T00:00:02Z", html_url: "https://example.test/review", body: "Review body"}]'
        ;;
      */reviews/7/comments\?*)
        echo '[{"path":"src/file.ts","line":21,"html_url":"https://example.test/finding","body":"Inline finding"}]'
        ;;
      *) exit 99 ;;
    esac
    ;;
  *) echo "Unexpected gh call: $*" >&2; exit 99 ;;
esac
GH

printf '#!/usr/bin/env bash\nexit 0\n' > "$FIXTURE/sleep"
cat > "$FIXTURE/date" <<'DATE'
#!/usr/bin/env bash
if [ "$SCENARIO" = blocked ] && [ "$(<"$POLLS")" -gt 0 ]; then
  echo 61
else
  echo 0
fi
DATE
chmod +x "$FIXTURE/gh" "$FIXTURE/sleep" "$FIXTURE/date"

run_case() {
  local scenario=$1 expected_exit=$2 expected_polls=$3 expected_text=$4 result=0 output
  shift 4
  echo 0 > "$POLLS"
  output=$(SCENARIO="$scenario" "$WATCHER" 42 "$@" 2>&1) || result=$?
  if [[ "$result" != "$expected_exit" || "$(<"$POLLS")" != "$expected_polls" || "$output" != *"$expected_text"* ]]; then
    printf '%s failed (exit %s, polls %s):\n%s\n' "$scenario" "$result" "$(<"$POLLS")" "$output" >&2
    exit 1
  fi
  printf 'PASS %s\n' "$scenario"
}

run_case green 0 1 'all checks green'
run_case conflict 7 2 'conflicts with main'
run_case fail-fast 6 2 'Validate: FAILURE https://example.test/validate'
run_case cancelled 6 2 'Validate: CANCELLED'
run_case missing-url 6 2 'Validate: CANCELLED'
run_case external-url 6 2 'Validate: CANCELLED https://example.test/actions/runs/11/job/1'
run_case replaced 0 2 'all checks green'
run_case replacement-failed 6 1 'Validation workflow: FAILURE https://github.com/thegoodparty/omni/actions/runs/12'
run_case findings 1 1 'Inline finding'
run_case review-failed 2 1 'Review failed'
run_case unknown 0 2 'no merge conflicts'
run_case no-checks 0 2 'all checks green'
run_case superseded 4 2 'HEAD moved'
run_case blocked 3 1 'Mergeability: MERGEABLE (BLOCKED)' --timeout 1
run_case trigger 0 2 'Delegate approved' --trigger
run_case duplicate 5 1 'already has a review run' --trigger
