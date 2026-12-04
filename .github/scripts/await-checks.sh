#!/usr/bin/env bash
# The checks gate: did this commit pass every required per-service check?
# Called by the "Wait for dev checks to go green" step of release.yml's
# await-checks job, at the commit being released.
#
# Two answers about a shipped commit are possible: its checks ran and are
# green, or a check ran and is red. "I could not read the checks" is not a
# third answer, and the gate used to treat it as one. The per-SHA run listing
# can answer HTTP 200 with zero runs while the runs exist and are green -
# GitHub's 2026-12-02 Actions incident left the per-commit index incomplete for
# four workflows for over an hour while the commit's check runs listed all six
# as passed (ENG-11831) - and an HTTP error looks the same to a read that
# throws its status away. Counting "invisible" as "not finished yet" burned the
# one-hour deadline and failed the train for a commit whose checks had all been
# green 47 minutes earlier.
#
# So the gate reads two sources and is explicit about which one it trusts:
#   - the workflow's push runs for this SHA are the primary read (with the
#     "every run for this SHA" rule below);
#   - when that read answers zero runs, or does not answer at all, the commit's
#     check runs are the tiebreaker. Only a green verdict there is acted on,
#     after BLIND_PASSES consecutive passes, and the warning names both answers;
#   - a workflow neither source can see stays pending, and at the deadline the
#     gate fails with "could not read checks", which names a platform read fault
#     instead of reporting it as a red commit.
#
# Env: REPO, SHA, EVENT, RUN_ID, GH_TOKEN.
# Self-test (await-checks.self-test.sh) only: AWAIT_FIXTURES replays recorded
# API answers from a directory instead of calling GitHub, and a pass-<n>
# subdirectory answers for poll pass <n> alone; AWAIT_CANCEL_CMD replaces
# `gh run cancel`; AWAIT_DEADLINE_SECONDS, AWAIT_POLL_SECONDS,
# AWAIT_BLIND_PASSES and AWAIT_CANCEL_SETTLE_SECONDS shrink the timers so every
# case finishes in milliseconds.
set -euo pipefail

# Per-service check workflows whose green-ness gates a deploy. None is
# path-filtered, so each has a run for THIS SHA. gp-ai builds its images here;
# gp-api builds inside the train's dev stage. contracts/styleguide are omitted
# deliberately - both are transitively covered (a service build fails if either
# does).
REQUIRED="gp-api.yml gp-webapp.yml gp-admin.yml candidate-sites.yml publish-experiments.yml gp-ai.yml"
DEADLINE_SECONDS="${AWAIT_DEADLINE_SECONDS:-3600}"
POLL_SECONDS="${AWAIT_POLL_SECONDS:-30}"
BLIND_PASSES="${AWAIT_BLIND_PASSES:-3}"
CANCEL_CMD="${AWAIT_CANCEL_CMD:-gh run cancel}"
CANCEL_SETTLE_SECONDS="${AWAIT_CANCEL_SETTLE_SECONDS:-120}"
DEADLINE=$(( $(date +%s) + DEADLINE_SECONDS ))

# Which poll pass this is, and where its fixtures live. The pass number is what
# makes "consecutive" testable: a source that answers differently on a later
# pass is replayed by a pass-<n> directory, and nothing else reads this.
PASS=0
fixture_root() {
  if [ -n "${AWAIT_FIXTURES:-}" ] && [ -d "$AWAIT_FIXTURES/pass-$PASS" ]; then
    printf '%s\n' "$AWAIT_FIXTURES/pass-$PASS"
  else
    printf '%s\n' "${AWAIT_FIXTURES:-}"
  fi
}

# One GET. Prints the HTTP status on the first line and the body after it; the
# body is empty when GitHub did not answer 2xx, which is the whole point of
# keeping the status: a 502 and a valid zero-run answer are different facts.
api_call() { # $1 fixture key, $2 API path
  local raw http dir
  if [ -n "${AWAIT_FIXTURES:-}" ]; then
    dir="$(fixture_root)"
    http="$(cat "$dir/$1.status" 2>/dev/null)" || http=0
    case "${http:-0}" in
      2??)
        printf '%s\n' "$http"
        if [ -f "$dir/$1.body" ]; then cat "$dir/$1.body"; fi
        ;;
      *) printf '%s\n' "${http:-0}" ;;
    esac
    return 0
  fi
  raw="$(gh api --include "$2" 2>/dev/null)" || true
  http="$(printf '%s\n' "$raw" | awk 'NR==1 {print $2+0}')"
  case "${http:-0}" in
    2??)
      printf '%s\n' "$http"
      printf '%s\n' "$raw" | awk 'body {print} /^\r?$/ {body=1}'
      ;;
    *) printf '%s\n' "${http:-0}" ;;
  esac
}

# The body of one GET, and an empty line when GitHub did not answer 2xx. For a
# read whose only question is "what does it say", the status is the answer, and
# this keeps the fault handling in api_call rather than in every caller - which
# is also what lets the self-test replay every read the gate makes.
api_body() { # $1 fixture key, $2 API path
  local out
  out="$(api_call "$1" "$2")"
  case "${out%%$'\n'*}" in
    2??) printf '%s\n' "${out#*$'\n'}" ;;
  esac
}

# "<total> <succeeded> <running> <conclusions>" for one workflow at one SHA, or
# "error <http status>" when the listing could not be read.
runs_summary() { # $1 sha, $2 workflow
  local out http body
  out="$(api_call "runs/$1/$2" "repos/$REPO/actions/workflows/$2/runs?head_sha=$1&event=push&per_page=20")"
  http="${out%%$'\n'*}"
  body="${out#*$'\n'}"
  case "$http" in
    2??) ;;
    *)
      printf '%s\n' "error $http"
      return 0
      ;;
  esac
  printf '%s' "$body" | jq -r '"\(.workflow_runs|length) \([.workflow_runs[]|select(.conclusion=="success")]|length) \([.workflow_runs[]|select(.status!="completed")]|length) \([.workflow_runs[]|.conclusion // .status]|join(","))"' 2>/dev/null ||
    printf '%s\n' "error $http"
}

# The job whose check run names this workflow, used to read the second source.
# A workflow is green when its run passed; this name is how the same fact is
# found in the commit's check runs when its runs cannot be listed.
check_name() {
  case "$1" in
    gp-api.yml) echo "Validate (gp-api)" ;;
    gp-webapp.yml) echo "Validate (gp-webapp)" ;;
    gp-admin.yml) echo "Validate (gp-admin)" ;;
    candidate-sites.yml) echo "Validate (candidate-sites)" ;;
    publish-experiments.yml) echo "Publish manifests" ;;
    gp-ai.yml) echo "Validate (gp-ai)" ;;
    *) echo "" ;;
  esac
}

# Every check run on the SHA, as a read status on the first line ("ok", "http
# 403", "read failed") and then "name<TAB>status<TAB>conclusion" lines.
# Paginated: a release commit carries its own train's checks as well as the
# per-service ones. The status is carried in the answer because this runs in a
# command substitution, where a variable set here would not reach the caller -
# and a non-2xx one must, since a permission fault (the job token needs
# checks: read) otherwise looks exactly like "nothing registered yet".
check_runs() { # $1 sha
  local out http body tsv
  # The status comes from api_call in both modes, so a replayed fault reaches
  # the same branch a live one does. The header parse inside api_call itself is
  # exercised by the self-test's live cases, which stub `gh` instead of setting
  # AWAIT_FIXTURES.
  out="$(api_call "check-runs/$1" "repos/$REPO/commits/$1/check-runs?per_page=1&filter=all")"
  http="${out%%$'\n'*}"
  case "$http" in
    2??) ;;
    *)
      printf '%s\n' "http $http"
      return 0
      ;;
  esac
  body="${out#*$'\n'}"
  if [ -n "${AWAIT_FIXTURES:-}" ]; then
    # The recorded answer is the whole list; there is no second page to fetch.
    tsv="$(printf '%s\n' "$body" | jq -r '.check_runs[]? | [.name, .status, (.conclusion // "")] | @tsv' 2>/dev/null || true)"
  elif tsv="$(gh api --paginate "repos/$REPO/commits/$1/check-runs?per_page=100&filter=all" \
    --jq '.check_runs[] | [.name, .status, (.conclusion // "")] | @tsv' 2>/dev/null)"; then
    :
  else
    # A read that broke partway cannot answer for the whole commit.
    printf '%s\n' 'read failed'
    return 0
  fi
  printf 'ok\n%s\n' "$tsv"
}

# What the SHA's check runs say about one workflow: green, pending, red, or
# absent (nothing conclusive yet). Green if any run of it succeeded - that holds
# even beside a red twin, as the listing's "every run for this SHA" rule does
# when a cancelled twin sits next to a green one, and as a re-run that went green
# should - pending while any is still going, red only when nothing succeeded and
# one concluded a real negative. A completed check run that is neither (skipped,
# neutral) is not a verdict about the commit, so it stays pending.
check_run_state() { # $1 check-runs TSV, $2 workflow
  local name
  name="$(check_name "$2")"
  if [ -z "$name" ]; then
    echo absent
    return 0
  fi
  printf '%s\n' "$1" | awk -F'\t' -v n="$name" '
    $1 != n { next }
    {
      if ($2 == "completed" && $3 == "success") ok++
      else if ($2 != "completed") running++
      else if ($3 == "failure" || $3 == "cancelled" || $3 == "timed_out" ||
               $3 == "action_required" || $3 == "startup_failure") bad++
    }
    END {
      if (ok) print "green"
      else if (running) print "pending"
      else if (bad) print "red"
      else print "absent"
    }'
}

# A red check on a commit that main has already moved past is not worth a red
# train when the newer commit fixed it. Such a run cancels itself, which reads
# as batching rather than a failure. The rule is per workflow: wait until the
# newer commit's run of it finishes, cancel only if every one passed there, and
# fail if any failed there too. Deciding earlier would rely on the newer commit
# getting its own train to report a failure, which a path-filtered or superseded
# push would not. Only push runs qualify: a dispatch names its SHA on purpose.
#
# The same rule is what lets a blind gate finish instead of failing: a workflow
# neither source can see is not a red check, and once main has moved past this
# SHA and passed that workflow there, this run has nothing left to decide.
#
# Cancelling is safe because no deploy has started yet.
#
# Prints "no", "wait", or "yes <tip sha>".
#
# Every argument is a bare workflow name. It is called unquoted, so a caller
# that passed display text here would split it into names that match no
# workflow and always answer "wait" - which is why the loop keeps the names
# apart from the messages it prints.
superseded_state() {
  [ "$EVENT" = "push" ] || { echo no; return; }
  local tip status wf summary
  tip="$(api_body main "repos/$REPO/commits/main" | jq -r '.sha // ""' 2>/dev/null || true)"
  { [ -n "$tip" ] && [ "$tip" != "$SHA" ]; } || { echo no; return; }
  status="$(api_body "compare/$SHA/$tip" "repos/$REPO/compare/$SHA...$tip" | jq -r '.status // ""' 2>/dev/null || true)"
  [ "$status" = "ahead" ] || { echo no; return; }
  # A cancel only batches if the newer commit starts its OWN train. release.yml
  # ignores docs/** and root *.md, so a docs-only tip runs no deploy and leaves
  # the commit this run would have released with nothing to release it. So the
  # tip has to touch something outside that list; if its files cannot be read,
  # do not cancel - a read fault that fails the train is the safer answer.
  local files f train=0
  files="$(api_body "files/$tip" "repos/$REPO/commits/$tip" | jq -r '.files[]?.filename' 2>/dev/null || true)"
  while IFS= read -r f; do
    [ -n "$f" ] || continue
    case "$f" in
      docs/*) continue ;;
    esac
    case "$f" in
      */*) train=1; break ;; # not at the root, so *.md does not ignore it
      *.md) continue ;;      # a root markdown file is ignored too
      *) train=1; break ;;
    esac
  done <<<"$files"
  [ "$train" = 1 ] || { echo no; return; }
  for entry in "$@"; do
    wf="${entry%%(*}"
    summary=$(runs_summary "$tip" "$wf")
    # shellcheck disable=SC2086
    set -- $summary
    [ "$1" != "error" ] || { echo wait; return; }
    if [ "$1" -eq 0 ] || [ "$3" -gt 0 ]; then
      echo wait; return
    fi
    if [ "$2" -eq 0 ]; then
      echo no; return
    fi
  done
  echo "yes $tip"
}

cancel_superseded() { # $1 tip sha, $2 what was wrong here
  echo "::notice::Superseded: main is at ${1:0:10}, past $SHA, and $2 passed there. Cancelling this run instead of failing it."
  # Cancellation lands within seconds. If it never does, fail as before. Both
  # halves are injectable so the self-test can prove this branch without
  # cancelling a real run and without waiting (AWAIT_CANCEL_CMD,
  # AWAIT_CANCEL_SETTLE_SECONDS).
  # shellcheck disable=SC2086
  if $CANCEL_CMD "$RUN_ID" -R "$REPO"; then
    sleep "$CANCEL_SETTLE_SECONDS"
  fi
  echo "::error::Could not cancel superseded run $RUN_ID."
  exit 1
}

declare -A blind_passes=()
while :; do
  PASS=$((PASS+1))
  pending=0
  failed=""      # "<wf>(<why>)", for the failure text
  failed_wfs=""  # the same workflows, bare, for the superseded check
  blind=""       # "<wf> (<why the listing said nothing>)", for the failure text
  blind_wfs=""   # the same workflows, bare, for the superseded check
  blind_count=0
  check_tsv=""
  check_read=0
  check_fault="" # how the check-runs read failed, when it did
  for wf in $REQUIRED; do
    summary="$(runs_summary "$SHA" "$wf")"
    # Unquoted on purpose - the four space-separated fields are the point. None
    # can itself contain a space: three are counts and the fourth is a
    # comma-joined list of run conclusions.
    # shellcheck disable=SC2086
    set -- $summary
    total="$1"; succeeded="${2:-0}"; running="${3:-0}"; seen="${4:-none}"
    if [ "$total" = "error" ]; then
      reason="listing answered http $succeeded"
    elif [ "$total" -eq 0 ]; then
      reason="listing answered 0 runs"
    else
      # The primary read answered with runs, so it decides: green if ANY of
      # them succeeded, pending while any is still going, and a real failure
      # only when every run concluded and none succeeded. Every run for this
      # SHA, not just the newest one: a single push can register more than one
      # run of the same workflow - on f7e2abb0 each required workflow got two,
      # created in the same second, one cancelled and one green - and reading
      # only workflow_runs[0] made that a coin flip that hard-failed commits
      # whose checks had in fact passed.
      blind_passes[$wf]=0
      if [ "$running" -gt 0 ]; then
        pending=$((pending+1))
      elif [ "$succeeded" -eq 0 ]; then
        failed="$failed $wf($seen)"
        failed_wfs="$failed_wfs $wf"
      fi
      continue
    fi

    # Neither an error nor a zero-run answer is a statement about the commit,
    # so ask the second source before counting this workflow as unfinished.
    if [ "$check_read" -eq 0 ]; then
      check_out="$(check_runs "$SHA")"
      check_read=1
      case "${check_out%%$'\n'*}" in
        ok) check_tsv="${check_out#*$'\n'}" ;;
        *) check_fault="check runs answered ${check_out%%$'\n'*}" ;;
      esac
    fi
    case "$(check_run_state "$check_tsv" "$wf")" in
      green)
        blind_passes[$wf]=$(( ${blind_passes[$wf]:-0} + 1 ))
        if [ "${blind_passes[$wf]}" -ge "$BLIND_PASSES" ]; then
          echo "::warning::$wf: the $reason for $SHA, but the commit's check runs report $(check_name "$wf") concluded success. Counting it green from the check runs."
        else
          # Green there, but not yet for long enough to act on: still pending,
          # and still a workflow the listing cannot see.
          pending=$((pending+1))
          blind="$blind $wf ($reason, its check runs say success)"
          blind_wfs="$blind_wfs $wf"
          blind_count=$((blind_count+1))
        fi
        ;;
      red)
        # A concluded failure in the check runs is a real red check, and it
        # does not become less real because the listing cannot see it.
        blind_passes[$wf]=0
        failed="$failed $wf(check runs: failure)"
        failed_wfs="$failed_wfs $wf"
        ;;
      *)
        # absent (nothing registered yet) or the second source is unreadable
        # too: keep waiting, and let the deadline say which it was.
        blind_passes[$wf]=0
        pending=$((pending+1))
        blind="$blind $wf ($reason)"
        blind_wfs="$blind_wfs $wf"
        blind_count=$((blind_count+1))
        ;;
    esac
  done

  if [ -n "$failed" ]; then
    # shellcheck disable=SC2086
    state=$(superseded_state $failed_wfs)
    case "$state" in
      yes\ *)
        cancel_superseded "${state#yes }" "the failed checks"
        ;;
      wait)
        if [ "$(date +%s)" -lt "$DEADLINE" ]; then
          echo "Checks failed for $SHA:$failed. main has moved past it, so waiting for the newer commit's checks before deciding..."
          sleep "$POLL_SECONDS"
          continue
        fi
        ;;
    esac
    echo "::error::Dev checks failed for $SHA:$failed. Not deploying."
    exit 1
  fi
  if [ "$pending" -eq 0 ]; then
    echo "All required dev checks are green for $SHA."
    exit 0
  fi
  if [ "$blind_count" -gt 0 ] && [ "$pending" -eq "$blind_count" ]; then
    # Nothing here is genuinely running: every pending workflow is one neither
    # source can see, which no amount of waiting will change. If main has moved
    # past this SHA and passed them there, cancelling is how the train batches.
    # shellcheck disable=SC2086
    state=$(superseded_state $blind_wfs)
    case "$state" in
      yes\ *) cancel_superseded "${state#yes }" "the checks this run cannot read" ;;
    esac
  fi
  if [ "$(date +%s)" -ge "$DEADLINE" ]; then
    if [ -n "$blind" ]; then
      if [ -n "$check_fault" ]; then
        echo "::error::Could not read checks for$blind on $SHA: the per-SHA run listing could not confirm them, and the $check_fault. This is a GitHub read fault, not a red check - read the checks by hand before failing the commit."
      else
        echo "::error::Could not read checks for$blind on $SHA: the per-SHA run listing could not confirm them and the commit's check runs did not settle them within ${DEADLINE_SECONDS}s. This is a GitHub read fault, not a red check - read the checks by hand before failing the commit."
      fi
    else
      echo "::error::Timed out waiting for dev checks on $SHA ($pending still pending)."
    fi
    exit 1
  fi
  echo "Waiting: $pending required workflow(s) not yet complete for $SHA..."
  sleep "$POLL_SECONDS"
done
