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

# fixture_body <dir> <key> <body> [http status]: any other read the gate makes,
# by fixture key (main, compare/<sha>/<tip>).
fixture_body() {
  mkdir -p "$(dirname "$1/$2.status")"
  printf '%s\n' "${4:-200}" >"$1/$2.status"
  printf '%s\n' "$3" >"$1/$2.body"
}

# fixture_check_runs <dir> <name> <status> <conclusion> ...: the commit's check
# runs, as the same JSON body GitHub answers with. With no triples the list is
# present and empty, which is the "nothing registered yet" answer.
fixture_check_runs() {
  local dir="$1" sep=""
  shift
  mkdir -p "$dir/check-runs"
  printf '200\n' >"$dir/check-runs/$sha.status"
  printf '{"check_runs":[' >"$dir/check-runs/$sha.body"
  while [ "$#" -ge 3 ]; do
    printf '%s{"name":"%s","status":"%s","conclusion":"%s"}' \
      "$sep" "$1" "$2" "$3" >>"$dir/check-runs/$sha.body"
    sep=","
    shift 3
  done
  printf ']}\n' >>"$dir/check-runs/$sha.body"
}

all_green_check_runs() { # <dir>: add the six required checks, all passed
  local name tmp
  for name in "${CHECK_NAMES[@]}"; do
    tmp="$1/check-runs/.$sha.tmp"
    jq --arg n "$name" \
      '.check_runs += [{name: $n, status: "completed", conclusion: "success"}]' \
      "$1/check-runs/$sha.body" >"$tmp"
    mv "$tmp" "$1/check-runs/$sha.body"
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

# A success beside a negative one is green, the same "every run for this SHA"
# rule the listing applies: a re-run that went green decides, and a failure that
# was followed by a pass is not the commit's verdict.
j="$work/j"
fixture_runs_all "$j" '{"workflow_runs":[]}'
fixture_check_runs "$j" "Validate (gp-api)" completed failure \
  "Validate (gp-api)" completed cancelled \
  "Validate (gp-api)" completed success
all_green_check_runs "$j"
run_gate "$j"
check 0 'a success beside a failure in the check runs is green' 'Counting it green' \
  'gp-api.yml(check runs: failure)'

# The blind gate's superseded rule, which cannot be reached without this: the
# listing says nothing about this SHA, main has moved past it, and the newer
# commit passed there, so the train batches instead of waiting out the hour.
# Reading main and the comparison through api_call is what makes this testable.
tip=beef1234beef1234beef1234beef1234beef1234
fixture_tip_green() { # <dir> <conclusion>
  local wf
  for wf in $REQUIRED; do
    mkdir -p "$1/runs/$tip"
    printf '200\n' >"$1/runs/$tip/$wf.status"
    printf '{"workflow_runs":[{"status":"completed","conclusion":"%s"}]}\n' "$2" \
      >"$1/runs/$tip/$wf.body"
  done
}
tip_files() { # <dir> <filename>...: what the newer commit touched
  local sep="" f
  mkdir -p "$1/files"
  printf '200\n' >"$1/files/$tip.status"
  printf '{"files":[' >"$1/files/$tip.body"
  for f in "${@:2}"; do
    printf '%s{"filename":"%s"}' "$sep" "$f" >>"$1/files/$tip.body"
    sep=","
  done
  printf ']}\n' >>"$1/files/$tip.body"
}

cancel_stub() { # <dir>: a `gh run cancel` that records the call and exits 0
  printf '#!/usr/bin/env bash\nprintf "%%s\\n" "$*" >"%s/cancelled"\n' "$1" >"$1/cancel.sh"
  chmod +x "$1/cancel.sh"
}

i="$work/i"
fixture_runs_all "$i" '{"workflow_runs":[]}'
fixture_check_runs "$i"
fixture_body "$i" main "{\"sha\":\"$tip\"}"
fixture_body "$i" "compare/$sha/$tip" '{"status":"ahead"}'
fixture_tip_green "$i" success
tip_files "$i" packages/gp-api/src/routes/x.ts
cancel_stub "$i"
run_gate "$i" EVENT=push AWAIT_CANCEL_CMD="$i/cancel.sh" AWAIT_CANCEL_SETTLE_SECONDS=0
check 1 'a blind gate whose tip passed the checks cancels as superseded' \
  'the checks this run cannot read passed there' 'Could not read checks'
if [ -s "$i/cancelled" ]; then
  echo "ok   cancel invoked: $(cat "$i/cancelled")"
else
  echo "FAIL cancel was never invoked"
  failures=$((failures + 1))
fi

# The other half of that rule: if the newer commit failed the same check, this
# SHA cannot be excused by it, so nothing is cancelled and the read fault stands.
k="$work/k"
fixture_runs_all "$k" '{"workflow_runs":[]}'
fixture_check_runs "$k"
fixture_body "$k" main "{\"sha\":\"$tip\"}"
fixture_body "$k" "compare/$sha/$tip" '{"status":"ahead"}'
fixture_tip_green "$k" failure
tip_files "$k" packages/gp-api/src/routes/x.ts
cancel_stub "$k"
run_gate "$k" EVENT=push AWAIT_CANCEL_CMD="$k/cancel.sh" AWAIT_CANCEL_SETTLE_SECONDS=0
check 1 'a red tip cancels nothing and reports the read fault' \
  'Could not read checks' 'Superseded'

# The red paths of the superseded rule, which only a push can reach. Both send
# display text into the failure message, so they also pin that the names handed
# to superseded_state stay bare: an entry with a space in it splits into words
# that match no workflow, and the rule then answers "wait" for the whole hour.
l="$work/l"
fixture_runs_all "$l" '{"workflow_runs":[]}'
fixture_check_runs "$l"
all_green_check_runs "$l"
for wf in $REQUIRED; do
  [ "$wf" = gp-api.yml ] && continue
  printf '{"workflow_runs":[{"status":"completed","conclusion":"failure"}]}\n' |
    fixture_runs "$l" "$wf"
done
fixture_body "$l" main "{\"sha\":\"$tip\"}"
fixture_body "$l" "compare/$sha/$tip" '{"status":"ahead"}'
fixture_tip_green "$l" success
tip_files "$l" packages/gp-webapp/src/app.tsx
cancel_stub "$l"
run_gate "$l" EVENT=push AWAIT_CANCEL_CMD="$l/cancel.sh" AWAIT_CANCEL_SETTLE_SECONDS=0
check 1 'a red listing whose tip passed cancels as superseded' \
  'the failed checks passed there' 'Dev checks failed'
if [ -s "$l/cancelled" ]; then
  echo "ok   cancel invoked: $(cat "$l/cancelled")"
else
  echo "FAIL cancel was never invoked"
  failures=$((failures + 1))
fi

m="$work/m"
fixture_runs_all "$m" '{"workflow_runs":[]}'
fixture_check_runs "$m" "Validate (gp-api)" completed failure
fixture_body "$m" main "{\"sha\":\"$tip\"}"
fixture_body "$m" "compare/$sha/$tip" '{"status":"ahead"}'
fixture_tip_green "$m" success
tip_files "$m" packages/gp-webapp/src/app.tsx
cancel_stub "$m"
run_gate "$m" EVENT=push AWAIT_CANCEL_CMD="$m/cancel.sh" AWAIT_CANCEL_SETTLE_SECONDS=0
check 1 'a red check run whose tip passed cancels as superseded' \
  'the failed checks passed there' 'Dev checks failed'
if [ -s "$m/cancelled" ]; then
  echo "ok   cancel invoked: $(cat "$m/cancelled")"
else
  echo "FAIL cancel was never invoked"
  failures=$((failures + 1))
fi

# The permission fault: if the job token cannot read check runs, the second
# source answers 403 for every pass, and the gate must say so rather than blame
# the commit's age. The job's permissions block grants checks: read for exactly
# this read (release.yml).
n="$work/n"
fixture_runs_all "$n" '{"workflow_runs":[]}'
mkdir -p "$n/check-runs"
printf '403\n' >"$n/check-runs/$sha.status"
run_gate "$n"
check 1 'an unreadable check-runs read is named, not reported as pending' \
  "check runs answered http 403" 'did not settle them'

# The consecutive-pass rule needs a second poll to exist at all, so this case
# gives the loop a real deadline and counts the waits: two waits then green is
# the third pass, and the production default of 3 is exercised as shipped.
waiting_count() { grep -c '^Waiting:' <<<"$out" || true; }
check_waits() { # <want> <label>
  local got
  got="$(waiting_count)"
  if [ "$got" = "$1" ]; then
    echo "ok   waits=$got  $2"
  else
    echo "FAIL waits=$got (want $1)  $2"
    printf '%s\n' "$out" | sed 's/^/     | /'
    failures=$((failures + 1))
  fi
}

o="$work/o"
fixture_runs_all "$o" '{"workflow_runs":[]}'
fixture_check_runs "$o"
all_green_check_runs "$o"
run_gate "$o" AWAIT_BLIND_PASSES=3 AWAIT_DEADLINE_SECONDS=20
check 0 'three blind passes, then green on the third poll' 'All required dev checks are green'
check_waits 2 'the first two passes waited, the third did not'

# The passes must be consecutive. Poll 2 answers nothing while poll 1 and polls
# 3+ say green, so the count has to restart there: three green passes after the
# gap means green on poll 5. A missing reset would green it on poll 4 instead,
# which is what the wait count distinguishes.
p="$work/p"
fixture_runs_all "$p" '{"workflow_runs":[]}'
fixture_check_runs "$p"
all_green_check_runs "$p"
mkdir -p "$p/pass-2/check-runs"
cp "$p/check-runs/$sha.status" "$p/pass-2/check-runs/$sha.status"
printf '{"check_runs":[]}\n' >"$p/pass-2/check-runs/$sha.body"
run_gate "$p" AWAIT_BLIND_PASSES=3 AWAIT_DEADLINE_SECONDS=20
check 0 'a pass with no answer resets the count, then three passes green it' \
  'All required dev checks are green'
check_waits 4 'the gap pass and the three after it waited'

# A newer commit that starts no train cannot batch this one: release.yml ignores
# docs/** and root *.md, so a docs-only tip deploys nothing and a cancel here
# would leave the commit unreleased with nothing to release it. Falling through
# to the read fault alerts instead. The mixed case shows the guard is about
# whether the tip releases, not about it being documentation.
q="$work/q"
fixture_runs_all "$q" '{"workflow_runs":[]}'
fixture_check_runs "$q"
fixture_body "$q" main "{\"sha\":\"$tip\"}"
fixture_body "$q" "compare/$sha/$tip" '{"status":"ahead"}'
fixture_tip_green "$q" success
tip_files "$q" docs/runbooks/release.md CHANGELOG.md
cancel_stub "$q"
run_gate "$q" EVENT=push AWAIT_CANCEL_CMD="$q/cancel.sh" AWAIT_CANCEL_SETTLE_SECONDS=0
check 1 'a docs-only tip starts no train, so it cancels nothing' \
  'Could not read checks' 'Superseded'

r="$work/r"
fixture_runs_all "$r" '{"workflow_runs":[]}'
fixture_check_runs "$r"
fixture_body "$r" main "{\"sha\":\"$tip\"}"
fixture_body "$r" "compare/$sha/$tip" '{"status":"ahead"}'
fixture_tip_green "$r" success
tip_files "$r" docs/runbooks/release.md packages/gp-api/src/main.ts
cancel_stub "$r"
run_gate "$r" EVENT=push AWAIT_CANCEL_CMD="$r/cancel.sh" AWAIT_CANCEL_SETTLE_SECONDS=0
check 1 'a tip that also touches code starts a train, so it cancels' \
  'the checks this run cannot read passed there' 'Could not read checks'
if [ -s "$r/cancelled" ]; then
  echo "ok   cancel invoked: $(cat "$r/cancelled")"
else
  echo "FAIL cancel was never invoked"
  failures=$((failures + 1))
fi

# The guard's own fallback: if the tip's file list cannot be read, the gate
# cannot know the tip releases anything, so it must not cancel.
s="$work/s"
fixture_runs_all "$s" '{"workflow_runs":[]}'
fixture_check_runs "$s"
fixture_body "$s" main "{\"sha\":\"$tip\"}"
fixture_body "$s" "compare/$sha/$tip" '{"status":"ahead"}'
fixture_tip_green "$s" success
tip_files "$s" packages/gp-api/src/main.ts
printf '500\n' >"$s/files/$tip.status"
cancel_stub "$s"
run_gate "$s" EVENT=push AWAIT_CANCEL_CMD="$s/cancel.sh" AWAIT_CANCEL_SETTLE_SECONDS=0
check 1 'an unreadable file list cancels nothing' 'Could not read checks' 'Superseded'

# The live path. Every case above replays answers through AWAIT_FIXTURES, which
# returns before any of the parsing production depends on, so a broken
# `gh api --include` read would keep this suite green while every release train
# failed. These cases put a stub `gh` on PATH that prints what the real one
# prints - a status line, CRLF headers, a blank line, then the body, and a
# non-zero exit on a non-2xx - and no fixtures at all.
stub_bin="$work/bin"
stub_data="$work/live"
mkdir -p "$stub_bin" "$stub_data"
cat >"$stub_bin/gh" <<'STUB'
#!/usr/bin/env bash
# Fake `gh api`: answers from $GH_STUB_DIR by path, in gh's --include shape.
dir="$GH_STUB_DIR"
include=0 filter="" path=""
while [ "$#" -gt 0 ]; do
  case "$1" in
    api) ;;
    --include) include=1 ;;
    --paginate) ;;
    --jq) shift; filter="$1" ;;
    -*) ;;
    *) path="$1" ;;
  esac
  shift
done
status=200
case "$path" in
  *"/actions/workflows/"*)
    body="$(cat "$dir/runs.json")"
    status="${GH_STUB_RUNS_STATUS:-200}"
    ;;
  *"/check-runs"*)
    body="$(cat "$dir/check-runs.json")"
    status="${GH_STUB_CHECKS_STATUS:-200}"
    ;;
  */commits/main) body='{"sha":"'"$GH_STUB_TIP"'"}' ;;
  */compare/*) body='{"status":"ahead"}' ;;
  */commits/*) body="$(cat "$dir/files.json")" ;;
  *) status=404; body='{"message":"Not Found"}' ;;
esac
if [ "$status" != 200 ]; then
  printf 'HTTP/1.1 %s Error\r\nContent-Type: application/json\r\n\r\n' "$status"
  printf '%s\n' "$body"
  exit 1
fi
if [ -n "$filter" ]; then
  printf '%s' "$body" | jq -r "$filter"
  exit 0
fi
if [ "$include" = 1 ]; then
  printf 'HTTP/2.0 200 OK\r\nContent-Type: application/json; charset=utf-8\r\n\r\n'
  printf '%s\n' "$body"
else
  printf '%s\n' "$body"
fi
STUB
chmod +x "$stub_bin/gh"
printf '{"workflow_runs":[]}\n' >"$stub_data/runs.json"
{
  printf '{"check_runs":['
  sep=""
  for name in "${CHECK_NAMES[@]}"; do
    printf '%s{"name":"%s","status":"completed","conclusion":"success"}' "$sep" "$name"
    sep=","
  done
  printf ']}\n'
} >"$stub_data/check-runs.json"
printf '{"files":[{"filename":"packages/gp-api/src/main.ts"}]}\n' >"$stub_data/files.json"

# run_gate_live <stub data dir> [env assignments...]: the gate with no fixtures.
run_gate_live() {
  local dir="$1"
  shift
  set +e
  out="$(env -u AWAIT_FIXTURES PATH="$stub_bin:$PATH" GH_STUB_DIR="$dir" \
    REPO=thegoodparty/omni SHA="$sha" EVENT=workflow_dispatch RUN_ID=1 \
    AWAIT_DEADLINE_SECONDS=0 AWAIT_POLL_SECONDS=0 AWAIT_BLIND_PASSES=1 "$@" \
    bash "$gate" 2>&1)"
  code=$?
  set -e
}

run_gate_live "$stub_data"
check 0 'the live --include parse, a real status line and a paginated read' \
  'All required dev checks are green'

run_gate_live "$stub_data" GH_STUB_RUNS_STATUS=502
check 0 'a live 502 on the listing is read as its status, then falls back' \
  'listing answered http 502' 'Could not read checks'

# The body split is only observable when the listing answers with runs that
# decide the verdict: here it says every workflow passed while the check runs
# say gp-api failed, so green can only come from reading the listing's body out
# of the header block.
live_runs="$work/live-runs"
mkdir -p "$live_runs"
printf '{"workflow_runs":[{"status":"completed","conclusion":"success"}]}\n' >"$live_runs/runs.json"
printf '{"check_runs":[{"name":"Validate (gp-api)","status":"completed","conclusion":"failure"}]}\n' \
  >"$live_runs/check-runs.json"
printf '{"files":[]}\n' >"$live_runs/files.json"
run_gate_live "$live_runs"
check 0 'the live listing body is read out of the header block' \
  'All required dev checks are green' 'Dev checks failed'

run_gate_live "$stub_data" GH_STUB_CHECKS_STATUS=403
check 1 'a live 403 on the check runs is named' 'check runs answered http 403' \
  'did not settle them'

if [ "$failures" -gt 0 ]; then
  echo "$failures failure(s)"
  exit 1
fi
echo "all ok"
