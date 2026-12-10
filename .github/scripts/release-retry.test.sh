#!/usr/bin/env bash
# Fixture test for release-retry.sh. A stubbed `gh` replays canned replies, so
# the ENG-11879 decision is asserted without touching GitHub: a red run whose
# job list lags before showing the failed job is retried, and a red run whose
# job list never shows one fails instead of finishing green.
set -euo pipefail

here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
script="$here/release-retry.sh"
failures=0

root=$(mktemp -d)
trap 'rm -rf "$root"' EXIT

mkdir -p "$root/bin"
cat >"$root/bin/gh" <<'STUB'
#!/usr/bin/env bash
# Stub gh: replay reply.<n>.out and reply.<n>.exit in call order, and log each
# call. $STUB_DIR holds the queue and the log.
set -uo pipefail
dir=${STUB_DIR:?}
n=$(( $(cat "$dir/count" 2>/dev/null || echo 0) + 1 ))
echo "$n" >"$dir/count"
printf '%s\n' "$*" >>"$dir/calls.log"
if [ -f "$dir/reply.$n.out" ]; then cat "$dir/reply.$n.out"; fi
exit "$(cat "$dir/reply.$n.exit" 2>/dev/null || echo 0)"
STUB
chmod +x "$root/bin/gh"

new_case() {
  dir="$root/$1"
  mkdir -p "$dir"
  : >"$dir/count"
  : >"$dir/calls.log"
  : >"$dir/summary.md"
  rm -f "$dir"/reply.*
}

reply() { # reply <n> <exit-code> <body>
  printf '%s' "$3" >"$dir/reply.$1.out"
  echo "$2" >"$dir/reply.$1.exit"
}

run() {
  set +e
  out=$(STUB_DIR="$dir" GH="$root/bin/gh" REPO=goodparty/omni RUN_ID=48593744015 \
    ATTEMPT=1 READ_BACKOFF_SECONDS=0 GITHUB_STEP_SUMMARY="$dir/summary.md" \
    PATH="$root/bin:$PATH" bash "$script" 2>&1)
  code=$?
  set -e
  calls=$(grep -c '^api ' "$dir/calls.log" || true)
}

check() { # check <label> <actual> <want>
  if [ "$2" = "$3" ]; then
    echo "ok   $1"
  else
    echo "FAIL $1: got '$2', want '$3'"
    failures=$((failures + 1))
  fi
}

check_out() { # check_out <text> <label> <expected count> <pattern>
  local got
  got=$(printf '%s\n' "$1" | grep -c -- "$4" || true)
  check "$2" "$got" "$3"
}

# 1. The list lags one read behind, as it did at 17:11:32Z on ENG-11879: the
#    second read shows the failed job, so the retry goes ahead.
new_case lagging-list
reply 1 0 ''
reply 2 0 "$(printf '149346869247\tfailure\t2\t2026-12-10T17:07:25Z\t2026-12-10T17:07:32Z\t7\tRecord prod deployment')"
reply 3 0 'The hosted runner lost communication with the server'
reply 4 0 ''
reply 5 0 '1234'
reply 6 0 ''
reply 7 0 '{}'
run
check 'a lagging job list is read again and retried' "$code" 0
check "the lagging list costs one extra read" "$calls" 7
check_out "$out" 'the retry is reported' 1 'Re-ran failed jobs'
check_out "$(cat "$dir/summary.md")" 'the summary records the retry' 1 're-ran the failed jobs'

# 2. The list never shows a failed job although the run concluded failure: a
#    state disagreement, so the safety net must not finish green.
new_case never-lists-failure
reply 1 0 ''
reply 2 0 ''
reply 3 0 ''
reply 4 0 'failure'
run
check 'a red run with no red job is never green' "$code" 1
check 'the list is read three times before deciding' "$calls" 4
check_out "$out" 'the disagreement is an error' 1 '::error::Run 48593744015 attempt 1 concluded .failure. but lists no failed or cancelled job'
check_out "$(cat "$dir/summary.md")" 'the summary names the disagreement' 1 "GitHub's state disagrees with itself"
check_out "$(cat "$dir/summary.md")" 'the summary is not left as an error before deciding' 0 'errored before deciding'

# 3. GitHub superseded the run while it waited in the release-train concurrency
#    group: it concluded cancelled without starting a job, so the empty list is
#    the whole truth. That is a no-retry, not a disagreement.
new_case superseded-while-queued
reply 1 0 ''
reply 2 0 ''
reply 3 0 ''
reply 4 0 'cancelled'
reply 5 0 '0'
run
check 'a run superseded before any job started is a no-retry' "$code" 0
check 'it reads the run and the jobs once more, then stops' "$calls" 5
check_out "$out" 'the decision says nothing ran' 1 'no job left unfinished'
check_out "$(cat "$dir/summary.md")" 'the summary is not left as an error before deciding' 0 'errored before deciding'

# 4. A cancelled run whose list still shows a job running is a lagging list, so
#    the disagreement still fails.
new_case cancelled-list-not-settled
reply 1 0 ''
reply 2 0 ''
reply 3 0 ''
reply 4 0 'cancelled'
reply 5 0 '1'
run
check 'a cancelled run whose job list is still unsettled is never green' "$code" 1
check_out "$out" 'the disagreement is an error' 1 "::error::Run 48593744015 attempt 1 concluded 'cancelled'"

if [ "$failures" -gt 0 ]; then
  echo "$failures failure(s)"
  exit 1
fi
echo "all ok"
