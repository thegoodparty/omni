#!/usr/bin/env bash
# Fixture test for record-prod-deployment.sh. A stubbed `gh` replays canned
# replies, so the cases the ENG-11879 analysis requires are asserted without
# touching GitHub: an empty create reply followed by a readable read passes by
# read-back, a persistent empty reply warns and passes, and a record confirmed
# missing after the retries fails. Also covers the re-run and unreadable-status
# paths, because those are what keep a re-run from creating a second record, and
# the rollback path, where a record for the same SHA from an earlier run must not
# be reused.
set -euo pipefail

here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
script="$here/record-prod-deployment.sh"
failures=0

# The run the script is told it belongs to. Fixtures stamp it into the records
# that belong to this run and omit it from the ones that do not.
run_id=987654321
sha=03f28b105f759335fe6c96777b41b8d7d555820a
description="Automated promotion (run $run_id)"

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
# Keep the body gh would have sent, so a case can assert what was created.
prev=""
for arg in "$@"; do
  if [ "$prev" = "--input" ] && [ -f "$arg" ]; then cp "$arg" "$dir/create-input.json"; fi
  prev=$arg
done
if [ -f "$dir/reply.$n.out" ]; then cat "$dir/reply.$n.out"; fi
exit "$(cat "$dir/reply.$n.exit" 2>/dev/null || echo 0)"
STUB
chmod +x "$root/bin/gh"

new_case() {
  dir="$root/$1"
  mkdir -p "$dir"
  : >"$dir/count"
  : >"$dir/calls.log"
  rm -f "$dir"/reply.* "$dir/create-input.json"
}

# reply <n> <exit-code> <body>: the reply the nth gh call returns.
reply() {
  printf '%s' "$3" >"$dir/reply.$1.out"
  echo "$2" >"$dir/reply.$1.exit"
}

run() {
  set +e
  out=$(STUB_DIR="$dir" GH="$root/bin/gh" REPO=goodparty/omni \
    SHA="$sha" GITHUB_RUN_ID="$run_id" BACKOFF_SECONDS=0 \
    bash "$script" 2>&1)
  code=$?
  set -e
  calls=$(grep -c '^api ' "$dir/calls.log" || true)
  creates=$(grep -c -- 'deployments --input' "$dir/calls.log" || true)
}

check() { # check <label> <actual> <want>
  if [ "$2" = "$3" ]; then
    echo "ok   $1"
  else
    echo "FAIL $1: got '$2', want '$3'"
    failures=$((failures + 1))
  fi
}

check_out() { # check_out <label> <expected count> <pattern>
  local got
  got=$(printf '%s\n' "$out" | grep -c -- "$3" || true)
  check "$1" "$got" "$2"
}

# 1. An empty create reply is "unknown, look again": the read-back finds the
#    record the reply really created, so the step passes without a second one.
new_case create-reply-empty
reply 1 0 '[]'
reply 2 0 ''
reply 3 0 '[{"id":8448105276,"description":"Automated promotion (run 987654321)"}]'
reply 4 0 '[]'
reply 5 0 '{"id":1,"state":"success"}'
reply 6 0 '[{"state":"success"}]'
run
check 'an empty create reply passes when the read-back finds the record' "$code" 0
check 'an empty create reply is retried by looking again' "$calls" 6
check 'the record is created once' "$creates" 1
check_out 'the success status is verified' 1 'Verified: production deployment'

# 2. The API never answers usably: warn and pass. A lost record is not evidence
#    about the promotion, the rule docs/deployment.md sets for diagnostics.
new_case persistent-empty
reply 1 0 ''
reply 2 0 ''
reply 3 0 ''
run
check 'a persistent empty reply passes' "$code" 0
check 'a persistent empty reply is retried, then read once more to judge' "$calls" 4
check_out 'a persistent empty reply warns' 1 '::warning::Could not confirm'

# 3. The list reads and still has no record after the retries: a positive
#    finding, so the run fails.
new_case record-missing
reply 1 0 '[]'
reply 2 1 '{"message":"Server Error"}'
reply 3 0 '[]'
reply 4 1 '{"message":"Server Error"}'
reply 5 0 '[]'
reply 6 1 '{"message":"Server Error"}'
reply 7 0 '[]'
run
check 'a record confirmed missing after the retries fails' "$code" 1
check 'the missing record is judged on a readable final read' "$calls" 7
check_out 'the failure names the missing record' 1 '::error::No production deployment exists'

# 4. Re-run with the record already successful: no second deployment and no
#    second status, just a read.
new_case rerun-successful
reply 1 0 '[{"id":8448105276,"description":"Automated promotion (run 987654321)"}]'
reply 2 0 '[{"id":24463720745,"state":"success"}]'
run
check 'a re-run with a successful record passes' "$code" 0
check 'a re-run reads instead of writing' "$calls" 2
check 'a re-run creates no deployment' "$creates" 0
check_out 'a re-run posts no status' 0 'marking it successful'

# 5. The record exists but its statuses cannot be read: warn and pass, because
#    "cannot tell" is not the positive finding that fails the run.
new_case statuses-unreadable
reply 1 0 '[{"id":8448105276,"description":"Automated promotion (run 987654321)"}]'
reply 2 0 ''
reply 3 0 ''
reply 4 0 ''
run
check 'unreadable statuses pass' "$code" 0
check 'unreadable statuses are retried, then read once more to judge' "$calls" 5
check_out 'unreadable statuses warn' 1 '::warning::Could not verify the success status'

# 6. The record is readable and stays unmarked although every post was sent:
#    the positive finding the analysis names, so the run fails.
new_case record-unmarked
reply 1 0 '[{"id":8448105276,"description":"Automated promotion (run 987654321)"}]'
reply 2 0 '[]'
reply 3 0 '{"state":"success"}'
reply 4 0 '[]'
reply 5 0 '{"state":"success"}'
reply 6 0 '[]'
reply 7 0 '{"state":"success"}'
reply 8 0 '[]'
run
check 'a readable record that stays unmarked fails' "$code" 1
check 'every attempt reads, posts and reads back' "$calls" 8
check_out 'the failure names the unmarked record' 1 '::error::Production deployment 8448105276 for'

# 7. Rollback: prod moved off this SHA, so the only record for it belongs to an
#    earlier run. Reusing that record would leave the commit prod rolled back
#    from as the newest production deployment, and the daily summary would
#    report it as live. This run must write its own record instead.
new_case rollback-to-earlier-commit
reply 1 0 '[{"id":8448105276,"description":"Automated promotion (run 111111111)"}]'
reply 2 0 '{"id":8448105999}'
reply 3 0 '[]'
reply 4 0 '{"state":"success"}'
reply 5 0 '[{"state":"success"}]'
run
check 'a rollback to an earlier-promoted commit passes' "$code" 0
check 'a rollback creates a fresh deployment instead of reusing the old one' "$creates" 1
check 'a rollback marks the new deployment successful' "$code:$creates" '0:1'
check_out 'the new deployment is the one verified' 1 'Verified: production deployment 8448105999'
check 'the created record carries this run id' \
  "$(jq -r '.description' "$dir/create-input.json" 2>/dev/null)" "$description"

# 8. A create whose reply cannot be read but which really created the record:
#    the final read-back finds it, so the step passes instead of reporting a
#    release that shipped as unrecorded. The record is marked successful.
new_case create-reply-unreadable
reply 1 0 '[]'
reply 2 1 '{"message":"Server Error"}'
reply 3 0 '[]'
reply 4 0 'not json'
reply 5 0 '[]'
reply 6 1 ''
reply 7 0 '[{"id":8448107000,"description":"Automated promotion (run 987654321)"}]'
reply 8 0 '[{"state":"success"}]'
run
check 'an unreadable create reply is read back before judging' "$code" 0
check 'the read-back happens after the retries' "$calls" 8
check 'the read-back finds the record the failed reply created' "$code:$creates" '0:3'
check_out 'the read-back names the record it found' 1 'Read back the production deployment 8448107000'
check_out 'the found record is verified successful' 1 'Verified: production deployment 8448107000'

# 9. One unreadable lookup must not outvote the readable ones after it: attempts
#    2 and 3 and the read-back all read fine and find nothing, so the absence is
#    proven and the run fails. While `unreadable` only ever rose, a single bad
#    first read downgraded a proven absence to a warning.
new_case unreadable-then-proven-missing
reply 1 1 '{"message":"Server Error"}'
reply 2 0 '[]'
reply 3 0 ''
reply 4 0 '[]'
reply 5 0 ''
reply 6 0 '[]'
run
check 'a proven absence after one unreadable attempt fails' "$code" 1
check 'a proven absence after one unreadable attempt looks up 6 times' "$calls" 6
check_out 'a proven absence is not downgraded to a warning' 0 '::warning::Could not confirm'
check_out 'a proven absence names the missing record' 1 '::error::No production deployment exists'

if [ "$failures" -gt 0 ]; then
  echo "$failures failure(s)"
  exit 1
fi
echo "all ok"
