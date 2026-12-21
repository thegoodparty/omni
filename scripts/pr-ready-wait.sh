#!/usr/bin/env bash
set -euo pipefail
trap 'echo "PR watcher could not read GitHub state; see the error above." >&2; exit 8' ERR

usage='usage: scripts/pr-ready-wait.sh <pr> [--sha <full-sha>] [--trigger] [--timeout <minutes>]

Watches CI, Delegate, and merge conflicts together for one Omni PR commit.
Reports the gp-api event-loop advisory without changing the readiness result.

  --sha       require this HEAD instead of pinning the first HEAD seen
  --trigger   request Delegate on a new HEAD after a fix; omit on first push
              or when resuming a wait for a review already requested
  --timeout   overall wait in minutes (default 45; Delegate gets at most 20)

exit codes:
  0  Delegate approved, checks green, and no merge conflict
  1  Delegate findings
  2  Delegate review failed
  3  timed out
  4  HEAD changed or review superseded
  5  Delegate refused a duplicate request
  6  CI failure
  7  merge conflict
  8  unable to verify PR state'

REPO=thegoodparty/omni
BOT='delegate-reviewer[bot]'
PR=''
SHA=''
TRIGGER=0
TIMEOUT_MIN=45

while [ $# -gt 0 ]; do
  case "$1" in
    --sha) SHA="${2:-}"; [ "$#" -ge 2 ] || { echo "$usage" >&2; exit 64; }; shift 2 ;;
    --trigger) TRIGGER=1; shift ;;
    --timeout) TIMEOUT_MIN="${2:-}"; [ "$#" -ge 2 ] || { echo "$usage" >&2; exit 64; }; shift 2 ;;
    -h|--help) echo "$usage"; exit 0 ;;
    *) [ -z "$PR" ] || { echo "$usage" >&2; exit 64; }; PR="$1"; shift ;;
  esac
done
[[ "$PR" =~ ^[1-9][0-9]*$ && "$TIMEOUT_MIN" =~ ^[1-9][0-9]*$ && ( -z "$SHA" || "$SHA" =~ ^[0-9a-f]{40}$ ) ]] \
  || { echo "$usage" >&2; exit 64; }

SINCE=''
START=$(date +%s)
DEADLINE=$(( START + TIMEOUT_MIN * 60 ))
REVIEW_DEADLINE=$(( START + 20 * 60 ))
URL="https://github.com/$REPO/pull/$PR"
ACTIONS="https://github.com/$REPO/actions/runs/"
FIRST=1
PREVIOUS_CANCELS='[]'

while :; do
  SNAPSHOT=$(gh pr view "$PR" -R "$REPO" --json headRefOid,baseRefName,state,mergeable,mergeStateStatus,statusCheckRollup)
  HEAD=$(jq -er '.headRefOid | select(length > 0)' <<<"$SNAPSHOT")
  SHA=${SHA:-$HEAD}
  SHORT=${SHA:0:7}
  if [ "$HEAD" != "$SHA" ]; then
    echo "#$PR HEAD moved from $SHORT to ${HEAD:0:7}; watch the new HEAD. $URL"
    exit 4
  fi
  if [ "$(jq -r '.state' <<<"$SNAPSHOT")" != OPEN ]; then
    echo "#$PR is no longer open. $URL"
    exit 8
  fi
  MERGEABLE=$(jq -r '.mergeable' <<<"$SNAPSHOT")
  if [ "$MERGEABLE" = CONFLICTING ]; then
    echo "#$PR at $SHORT conflicts with $(jq -r '.baseRefName' <<<"$SNAPSHOT"). $URL"
    exit 7
  fi

  CHECKS=$(jq -c '
    (.statusCheckRollup // [])
    | map(select(.context != "pr-reviewer")
      | if .__typename == "StatusContext" then
          {name: .context, url: .targetUrl, result: .state}
        else
          {name, url: .detailsUrl, result: (if .status == "COMPLETED" then .conclusion else "PENDING" end)}
        end)
    | map(.bucket = (if .result == "SUCCESS" then "pass"
      elif .result == "SKIPPED" or .result == "NEUTRAL" then "skip"
      elif .result == "CANCELLED" then "cancel"
      elif .result == "PENDING" or .result == "EXPECTED" or (.result // "") == "" then "pending"
      else "fail" end))' <<<"$SNAPSHOT")
  if jq -e --arg actions "$ACTIONS" 'all(.[]; .bucket != "fail") and
    any(.[]; .bucket == "cancel" and ((.url // "") | startswith($actions)))' <<<"$CHECKS" >/dev/null; then
    RUNS=$(gh api --paginate "repos/$REPO/actions/runs?head_sha=$SHA&per_page=100" \
      | jq -sc '[.[].workflow_runs[] | {id, workflow_id, status, conclusion, name, url: .html_url}]')
    CHECKS=$(jq -c --argjson runs "$RUNS" --arg actions "$ACTIONS" '
      ($runs | INDEX(.id | tostring)) as $by_id
      | map(if .bucket == "cancel" and ((.url // "") | startswith($actions)) then
          ($by_id[.url | ltrimstr($actions) | split("/")[0]]) as $run
          | ($runs | map(select($run != null and .workflow_id == $run.workflow_id and .id > $run.id))
              | max_by(.id)) as $replacement
          | if $replacement == null then .
            else
              .name = $replacement.name | .url = $replacement.url
              | .result = (if $replacement.status == "completed" then ($replacement.conclusion // "" | ascii_upcase) else "PENDING" end)
              | .bucket = (if .result == "SUCCESS" then "pass"
                elif .result == "SKIPPED" or .result == "NEUTRAL" then "skip"
                elif .result == "CANCELLED" then "cancel"
                elif .result == "PENDING" or .result == "" then "pending"
                else "fail" end)
            end
        else . end)' <<<"$CHECKS")
  fi
  FAILURES=$(jq -r --argjson previous "$PREVIOUS_CANCELS" '
    [.[] | select(.bucket == "fail" or
      (.bucket == "cancel" and ((.url // .name) as $key | $previous | index($key) != null)))
      | "- \(.name): \(.result) \(.url // "")"] | unique[]' <<<"$CHECKS")
  if [ -n "$FAILURES" ]; then
    printf 'CI failed on #%s at %s:\n%s\n' "$PR" "$SHORT" "$FAILURES"
    exit 6
  fi
  PREVIOUS_CANCELS=$(jq -c '[.[] | select(.bucket == "cancel") | .url // .name]' <<<"$CHECKS")

  if [ "$FIRST" = 1 ]; then
    FIRST=0
    echo "Watching CI, Delegate, and merge conflicts on #$PR at $SHORT (timeout ${TIMEOUT_MIN}m)" >&2
    if [ "$TRIGGER" = 1 ]; then
      SINCE=$(gh api "repos/$REPO/issues/$PR/comments" -f body='delegate review' --jq .created_at)
      echo "Requested Delegate review on #$PR at $SINCE" >&2
    fi
  fi

  STATUS=$(gh api "repos/$REPO/commits/$SHA/statuses?per_page=100" \
    | jq -c --arg since "$SINCE" \
      '[.[] | select(.context == "pr-reviewer" and .created_at > $since)] | first // {}')
  STATE=$(jq -r '.state // ""' <<<"$STATUS")
  DESC=$(jq -r '.description // ""' <<<"$STATUS")
  APPROVED=0
  REVIEW_EXIT=0
  case "$STATE:$DESC" in
    success:Superseded*|success:Approved,\ then\ dismissed*)
      echo "Delegate on #$PR at $SHORT: $DESC. $URL"
      exit 4 ;;
    success:Approved*) APPROVED=1 ;;
    success:*) REVIEW_EXIT=1 ;;
    failure:*|error:*) REVIEW_EXIT=2 ;;
  esac
  if [ "$REVIEW_EXIT" != 0 ]; then
    echo "Delegate on #$PR at $SHORT: $DESC"
    REVIEW=$(gh api --paginate "repos/$REPO/pulls/$PR/reviews?per_page=100" \
      | jq -s -c --arg sha "$SHA" --arg since "$SINCE" --arg bot "$BOT" \
        '[.[][] | select(.user.login == $bot and .commit_id == $sha and .submitted_at > $since)]
         | sort_by(.submitted_at) | last // {}')
    REVIEW_ID=$(jq -r '.id // ""' <<<"$REVIEW")
    if [ -n "$REVIEW_ID" ]; then
      jq -r '.html_url, "", .body' <<<"$REVIEW"
      gh api --paginate "repos/$REPO/pulls/$PR/reviews/$REVIEW_ID/comments?per_page=100" \
        | jq -s -r '.[][] | "\n### \(.path):\(.line // .original_line // "file")\n\(.html_url)\n\n\(.body)"'
    else
      jq -r --arg url "$URL" '.target_url // $url' <<<"$STATUS"
    fi
    exit "$REVIEW_EXIT"
  fi

  if [ -n "$SINCE" ] && [ -z "$STATE" ]; then
    COMMENTS=$(gh api "repos/$REPO/issues/$PR/comments?since=$SINCE&per_page=100")
    if jq -e --arg bot "$BOT" --arg short "$SHORT" --arg since "$SINCE" \
      'any(.[]; .user.login == $bot and .created_at >= $since and (.body | startswith("`" + $short + "` already has a review run")))' \
      <<<"$COMMENTS" >/dev/null; then
      echo "Delegate already has a review run for #$PR at $SHORT. Resume without --trigger to see its verdict. $URL"
      exit 5
    fi
  fi

  MERGE_STATE=$(jq -r '.mergeStateStatus' <<<"$SNAPSHOT")
  CHECK_COUNT=$(jq '(.statusCheckRollup // []) | length' <<<"$SNAPSHOT")
  if [ "$CHECK_COUNT" -ge 100 ]; then
    echo "Cannot verify every check on #$PR: gh pr view only returns the first 100. $URL" >&2
    exit 8
  fi
  if [ "$APPROVED" = 1 ] && [ "$MERGEABLE" = MERGEABLE ] && [ "$MERGE_STATE" = CLEAN ] \
    && jq -e 'any(.[]; .bucket == "pass") and all(.[]; .bucket == "pass" or .bucket == "skip")' <<<"$CHECKS" >/dev/null; then
    echo "#$PR is ready at $SHORT: Delegate approved, all checks green, and no merge conflicts. $URL"
    if ! python3 "$(dirname "$0")/pr-gp-api-advisory.py" watch "$REPO" --head "$SHA" <<<"$SNAPSHOT"; then
      echo 'gp-api event-loop advisory: unavailable; inspect CI artifacts.'
    fi
    exit 0
  fi

  NOW=$(date +%s)
  if [ "$APPROVED" = 0 ] && [ "$NOW" -ge "$REVIEW_DEADLINE" ]; then
    echo "No Delegate verdict on #$PR at $SHORT after 20m. Latest status: ${STATE:-none} $DESC. $URL"
    exit 3
  fi
  if [ "$NOW" -ge "$DEADLINE" ]; then
    echo "#$PR at $SHORT is not ready after ${TIMEOUT_MIN}m. Mergeability: $MERGEABLE ($MERGE_STATE). Delegate: ${DESC:-no verdict}. $URL"
    jq -r '.[] | select(.bucket == "pending" or .bucket == "cancel") | "- \(.result): \(.name) \(.url // "")"' <<<"$CHECKS"
    exit 3
  fi
  sleep 20
done
