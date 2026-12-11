#!/usr/bin/env bash
# Record the production Deployment for the SHA a release run promoted (ENG-11879).
#
# The verdict comes from the state this step is supposed to write, never from a
# single API reply. The step used to create the deployment and mark it successful
# in two calls with no retry and no read-back, so a reply whose body gh could not
# parse aborted the step under bash -e and left a status-less deployment: a prod
# release that shipped fine but recorded nothing.
#
# The rules, in order:
#   1. Look the record up by the promoted SHA *and* this run id before writing
#      one, so a re-run of this job adds a missing status to its own record
#      instead of creating a second deployment, while a later promotion of the
#      same commit (a rollback) still gets a fresh record. Keying on the SHA
#      alone would reuse the rollback's old record, leave no newer record for the
#      commit that was rolled back from, and make post_release_summary.py report
#      that commit as live.
#   2. Create the record only when the lookup says there is none, retrying with
#      backoff. A reply that cannot be read means "unknown, look again", never a
#      fatal error: after the retries the record is looked up once more before
#      the step judges it, so an unreadable create reply whose deployment does
#      exist is found rather than reported missing.
#   3. Send the success status only when the record carries none, retrying the
#      same way. An existing success status means done.
#   4. Verify by reading the statuses back, and fail only on a positive finding:
#      the read worked and the record is still missing or unmarked after the
#      retries. Warn and pass when the API cannot be read at all, which is the
#      rule docs/deployment.md already sets for deploy diagnostics: a lost
#      diagnostic is not evidence about the commit.
#
# Env: REPO, SHA, GH_TOKEN, GITHUB_RUN_ID; optional GH (default `gh`),
# BACKOFF_SECONDS (2).
# Tests: .github/scripts/record-prod-deployment.test.sh, run by
# .github/workflows/release-scripts.yml.
set -euo pipefail

: "${REPO:?REPO is required}"
: "${SHA:?SHA is required}"
: "${GITHUB_RUN_ID:?GITHUB_RUN_ID is required}"
GH=${GH:-gh}
BACKOFF_SECONDS=${BACKOFF_SECONDS:-2}
MAX_ATTEMPTS=3

workdir=$(mktemp -d)
trap 'rm -rf "$workdir"' EXIT

# api <name> [gh api args...]: run the call, keep the body in $workdir/<name>.json
# and the error in <name>.err, and succeed only when the call succeeded AND the
# body parses as JSON. A truncated, empty or error body is the "unknown" case the
# caller handles; it is never fatal here.
api() {
  local name=$1
  shift
  if "$GH" api "$@" >"$workdir/$name.json" 2>"$workdir/$name.err" &&
    jq -e . "$workdir/$name.json" >/dev/null 2>&1; then
    return 0
  fi
  return 1
}

# The description stamps the run into every record, which is what scopes the
# lookup to this run.
description="Automated promotion (run $GITHUB_RUN_ID)"

# This run's production deployment for $SHA, printed as an id; prints nothing
# when there is none. Returns non-zero when the lookup itself could not be read,
# which is not the same as "no record".
find_deployment() {
  api lookup "repos/$REPO/deployments?sha=$SHA&environment=production&per_page=100" || return 1
  jq -r --arg run "$GITHUB_RUN_ID" '
      if type == "array" then
        ([.[] | select((.description // "") | endswith("(run " + $run + ")"))]
          | if length > 0 then (.[0].id | tostring) else "" end)
      else "" end' \
    "$workdir/lookup.json"
}

# Create the record and print its id. The caller looks the record up again
# instead of trusting this reply, so a failure here is not fatal.
create_deployment() {
  jq -n --arg ref "$SHA" --arg description "$description" '{
      ref: $ref,
      environment: "production",
      production_environment: true,
      auto_merge: false,
      required_contexts: [],
      description: $description
    }' >"$workdir/create-request.json"
  if ! api create -X POST "repos/$REPO/deployments" --input "$workdir/create-request.json"; then
    return 0
  fi
  jq -r '.id // empty | tostring' "$workdir/create.json" 2>/dev/null || true
}

# Print the record's status states, comma separated. Returns non-zero when the
# statuses could not be read, so "no success yet" and "cannot tell" stay apart.
read_states() {
  api statuses "repos/$REPO/deployments/$1/statuses" || return 1
  jq -r '[.[] | .state] | join(",")' "$workdir/statuses.json" 2>/dev/null
}

has_success() {
  case ",$1," in *,success,*) return 0 ;; esac
  return 1
}

pause() {
  [ "$1" -lt "$MAX_ATTEMPTS" ] || return 0
  sleep $((BACKOFF_SECONDS * $1))
}

echo "Recording the production deployment for $SHA in $REPO"

# --- 1. Find or create exactly one record for this commit. ------------------
dep_id=""
missing=0      # the lookup worked and said there is no record
unreadable=0   # some lookup could not be read, so absence is unproven
for attempt in $(seq 1 "$MAX_ATTEMPTS"); do
  if id=$(find_deployment); then
    # This read is the latest evidence, so it decides whether absence is proven.
    # An earlier unreadable attempt must not outvote it.
    unreadable=0
    if [ -n "$id" ]; then
      dep_id=$id
      echo "Found this run's production deployment $dep_id for $SHA"
      break
    fi
    missing=1
    echo "No production deployment for $SHA from run $GITHUB_RUN_ID yet (attempt $attempt/$MAX_ATTEMPTS); creating one"
    if id=$(create_deployment) && [ -n "$id" ]; then
      dep_id=$id
      missing=0
      echo "Created the production deployment $dep_id for $SHA"
      break
    fi
    # The create reply may have created a record we could not read, so the next
    # attempt looks it up again rather than creating a second one.
    echo "The create reply for $SHA was not usable; looking the record up again"
  else
    unreadable=1
    echo "Could not read the deployment list for $SHA (attempt $attempt/$MAX_ATTEMPTS)"
  fi
  pause "$attempt"
done

if [ -z "$dep_id" ]; then
  # The loop can end on a create whose reply was unreadable, so look once more
  # before judging: a record the read-back finds proves the create worked, and
  # only a readable list with no record is a positive finding.
  if id=$(find_deployment); then
    unreadable=0
    if [ -n "$id" ]; then
      dep_id=$id
      echo "Read back the production deployment $dep_id for $SHA created by the last attempt"
    fi
  else
    unreadable=1
  fi
fi

if [ -z "$dep_id" ]; then
  if [ "$missing" -eq 1 ] && [ "$unreadable" -eq 0 ]; then
    echo "::error::No production deployment exists for $SHA after $MAX_ATTEMPTS attempts and the deployment list was readable: the release is not recorded."
    exit 1
  fi
  echo "::warning::Could not confirm a production deployment record for $SHA: the deployments API did not answer usably in $MAX_ATTEMPTS attempts. A lost record is not evidence about the promotion; not failing the run."
  exit 0
fi

# --- 2. Ensure one success status on that record, reading it back. ----------
verified=0
readable=0
for attempt in $(seq 1 "$MAX_ATTEMPTS"); do
  if states=$(read_states "$dep_id"); then
    readable=1
    if has_success "$states"; then
      echo "Production deployment $dep_id carries success status ([$states])"
      verified=1
      break
    fi
    echo "Production deployment $dep_id has no success status yet ([${states:-none}]); marking it successful (attempt $attempt/$MAX_ATTEMPTS)"
    api status -X POST "repos/$REPO/deployments/$dep_id/statuses" \
      -f state=success -f environment=production \
      -f description="Promoted to prod" ||
      echo "The success status post did not return a usable reply; reading the statuses back"
  else
    readable=0
    echo "Could not read the statuses of production deployment $dep_id (attempt $attempt/$MAX_ATTEMPTS)"
  fi
  pause "$attempt"
done
if [ "$verified" -eq 1 ]; then
  echo "Verified: production deployment $dep_id for $SHA is marked successful"
  exit 0
fi

# The loop can end on a write, so read once more before judging it. This is the
# only check that decides the step: a readable record with no success status is
# a positive finding (fail); an unreadable API is a lost diagnostic (warn).
if states=$(read_states "$dep_id"); then
  readable=1
  if has_success "$states"; then
    echo "Verified: production deployment $dep_id for $SHA is marked successful"
    exit 0
  fi
else
  readable=0
fi
if [ "$readable" -eq 1 ]; then
  echo "::error::Production deployment $dep_id for $SHA has no success status after $MAX_ATTEMPTS attempts and its statuses were readable: the release is recorded as unfinished."
  exit 1
fi
echo "::warning::Could not verify the success status of production deployment $dep_id for $SHA: the deployments API did not answer usably in $MAX_ATTEMPTS attempts. Not failing the run."
exit 0
