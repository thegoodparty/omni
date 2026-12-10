#!/usr/bin/env bash
# Fixture test for record-prod-deployment.sh. A stubbed `gh` replays canned
# replies, so the cases the ENG-11879 analysis requires are asserted without
# touching GitHub: an empty create reply followed by a readable read passes by
# read-back, a persistent empty reply warns and passes, and a record confirmed
# missing after the retries fails. Also covers the re-run and unreadable-status
# paths, because those are what keep a re-run from creating a second record.
set -euo pipefail

here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
script="$here/record-prod-deployment.sh"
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
  rm -f "$dir"/reply.*
}

# reply <n> <exit-code> <body>: the reply the nth gh call returns.
reply() {
  printf '%s' "$3" >"$dir/reply.$1.out"
  echo "$2" >"$dir/reply.$1.exit"
}

run() {
  set +e
  out=$(STUB_DIR="$dir" GH="$root/bin/gh" REPO=goodparty/omni \
    SHA=03f28b105f759335fe6c96777b41b8d7d555820a BACKOFF_SECONDS=0 \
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
reply 3 0 '[{"id":8448105276}]'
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
check 'a persistent empty reply is retried three times' "$calls" 3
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
run
check 'a record confirmed missing after the retries fails' "$code" 1
check_out 'the failure names the missing record' 1 '::error::No production deployment exists'

# 4. Re-run with the record already successful: no second deployment and no
#    second status, just a read.
new_case rerun-successful
reply 1 0 '[{"id":8448105276}]'
reply 2 0 '[{"id":24463720745,"state":"success"}]'
run
check 'a re-run with a successful record passes' "$code" 0
check 'a re-run reads instead of writing' "$calls" 2
check 'a re-run creates no deployment' "$creates" 0
check_out 'a re-run posts no status' 0 'marking it successful'

# 5. The record exists but its statuses cannot be read: warn and pass, because
#    "cannot tell" is not the positive finding that fails the run.
new_case statuses-unreadable
reply 1 0 '[{"id":8448105276}]'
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
reply 1 0 '[{"id":8448105276}]'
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

if [ "$failures" -gt 0 ]; then
  echo "$failures failure(s)"
  exit 1
fi
echo "all ok"
