#!/usr/bin/env bash
# Fixture test for await-checks.sh, run by release-gate.yml on any change to the
# gate or to this file.
#
# Every case replays recorded API answers through AWAIT_FIXTURES instead of
# calling GitHub: the gate's job is to judge from what the API says, so the test
# can pin the judgement without a network and without a release. The shapes come
# from the 2026-12-02 Actions incident (ENG-11831), where four required
# workflows answered "zero runs" for a commit whose check runs showed all six
# green.
set -euo pipefail

here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
gate="$here/await-checks.sh"
failures=0
sha=4261e4bbf55bb304d69642666b95a356a3e2d5f2
work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT

REQUIRED="gp-api.yml gp-webapp.yml gp-admin.yml candidate-sites.yml publish-experiments.yml gp-ai.yml"
CHECK_NAMES=("Validate (gp-api)" "Validate (gp-webapp)" "Validate (gp-admin)"
  "Validate (candidate-sites)" "Publish manifests" "Validate (gp-ai)")

# fixture_runs <dir> <workflow> [http status]; body on stdin.
fixture_runs() {
  mkdir -p "$1/runs/$sha"
  printf '%s\n' "${3:-200}" >"$1/runs/$sha/$2.status"
  cat >"$1/runs/$sha/$2.body"
}

# fixture_runs_all <dir> <body>: the same answer for every required workflow.
fixture_runs_all() {
  local wf
  for wf in $REQUIRED; do printf '%s\n' "$2" | fixture_runs "$1" "$wf"; done
}

# fixture_check_runs <dir> <name> <status> <conclusion> ...: one TSV line per
# triple. With no triples the file is present and empty, which is the
# "nothing registered yet" answer.
fixture_check_runs() {
  local dir="$1"
  shift
  mkdir -p "$dir/check-runs"
  : >"$dir/check-runs/$sha.tsv"
  while [ "$#" -ge 3 ]; do
    printf '%s\t%s\t%s\n' "$1" "$2" "$3" >>"$dir/check-runs/$sha.tsv"
    shift 3
  done
}

all_green_check_runs() { # <dir>
  local name
  for name in "${CHECK_NAMES[@]}"; do
    printf '%s\tcompleted\tsuccess\n' "$name" >>"$1/check-runs/$sha.tsv"
  done
}

# run_gate <dir> [env assignments...]: sets $code and $out.
run_gate() {
  local dir="$1"
  shift
  set +e
  out="$(env AWAIT_FIXTURES="$dir" REPO=thegoodparty/omni SHA="$sha" \
    EVENT=workflow_dispatch RUN_ID=1 AWAIT_DEADLINE_SECONDS=0 AWAIT_POLL_SECONDS=0 \
    AWAIT_BLIND_PASSES=1 "$@" bash "$gate" 2>&1)"
  code=$?
  set -e
}

# check <want exit> <label> <must contain|""> <must not contain|"">
check() {
  local want="$1" label="$2" must="${3:-}" mustnot="${4:-}" bad=0
  [ "$code" = "$want" ] || bad=1
  if [ -n "$must" ] && ! grep -qF -- "$must" <<<"$out"; then bad=1; fi
  if [ -n "$mustnot" ] && grep -qF -- "$mustnot" <<<"$out"; then bad=1; fi
  if [ "$bad" -eq 0 ]; then
    echo "ok   exit=$code  $label"
  else
    echo "FAIL exit=$code (want $want)  $label"
    printf '%s\n' "$out" | sed 's/^/     | /'
    failures=$((failures + 1))
  fi
}

# (a) ENG-11831: the listing answers zero runs for every workflow while the
# commit's check runs show all six passed. Green, from the second source.
a="$work/a"
fixture_runs_all "$a" '{"workflow_runs":[]}'
fixture_check_runs "$a"
all_green_check_runs "$a"
run_gate "$a"
check 0 'zero runs from the listing + green check runs -> green' 'Counting it green'

# (b) Nothing registered yet: zero runs and no check runs at all is still
# pending, and at the deadline it is a read fault, not a red commit.
b="$work/b"
fixture_runs_all "$b" '{"workflow_runs":[]}'
fixture_check_runs "$b"
run_gate "$b"
check 1 'zero runs and no check runs -> still pending, then a read fault' \
  'Could not read checks for' 'Timed out waiting'

# (c) An HTTP error is not a wait either: it must reach the same bounded,
# distinctly-worded failure instead of burning the deadline silently.
c="$work/c"
fixture_runs_all "$c" '{"workflow_runs":[]}'
printf '{"message":"Server Error"}' | fixture_runs "$c" gp-api.yml 502
run_gate "$c"
check 1 'an HTTP 502 is reported as a read fault, naming the status' \
  'listing answered http 502' 'Timed out waiting'

# (d) A real red check still fails the train, unchanged.
d="$work/d"
fixture_runs_all "$d" '{"workflow_runs":[{"status":"completed","conclusion":"success"}]}'
printf '{"workflow_runs":[{"status":"completed","conclusion":"failure"}]}' |
  fixture_runs "$d" gp-webapp.yml
run_gate "$d"
check 1 'a failed run still fails the train' 'gp-webapp.yml(failure)' 'Could not read checks'

# (e) The f7e2abb0 fix is not regressed: one push, two runs of a workflow, one
# cancelled and one green, is green.
e="$work/e"
fixture_runs_all "$e" '{"workflow_runs":[{"status":"completed","conclusion":"success"}]}'
printf '{"workflow_runs":[{"status":"completed","conclusion":"cancelled"},{"status":"completed","conclusion":"success"}]}' |
  fixture_runs "$e" gp-api.yml
run_gate "$e"
check 0 'a cancelled twin next to a green run is green' 'All required dev checks are green'

# The second source is only believed after a few passes, so a transient partial
# read cannot green a commit on one answer.
f="$work/f"
fixture_runs_all "$f" '{"workflow_runs":[]}'
fixture_check_runs "$f"
all_green_check_runs "$f"
run_gate "$f" AWAIT_BLIND_PASSES=2
check 1 'one blind pass is not enough to count it green' 'Could not read checks for' 'Counting it green'

# A red check run is a red check: the second source may confirm green, never
# excuse a failure.
g="$work/g"
fixture_runs_all "$g" '{"workflow_runs":[]}'
fixture_check_runs "$g" "Validate (gp-api)" completed failure
run_gate "$g"
check 1 'a failed check run is not excused by the listing' 'gp-api.yml(check runs: failure)' 'Counting it green'

# A check run that is neither a pass nor a negative (a skipped job) is not a
# verdict about the commit, so a blind listing stays a read fault, never a red
# train.
h="$work/h"
fixture_runs_all "$h" '{"workflow_runs":[]}'
fixture_check_runs "$h" "Validate (gp-api)" completed skipped
run_gate "$h"
check 1 'a skipped check run is not a failed check' 'Could not read checks for' 'Dev checks failed'

if [ "$failures" -gt 0 ]; then
  echo "$failures failure(s)"
  exit 1
fi
echo "all ok"
