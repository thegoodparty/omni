#!/usr/bin/env bash
#
# Checks that every service gp-ai.yml builds images for has a retention rule
# covering its tag prefix.
#
# The gap this closes is the one that produced the policy it now guards. The
# hand-written ECR lifecycle policy named five services by tag prefix; by the
# time this check existed, three of those services had been torn down and two of
# the four services still building images on every main push had no rule at all.
# The repository reached 5,304 images and 11.5 TiB, growing about 20 GiB a day.
#
# Nothing connected the workflow that pushes an image to the policy that expires
# it. Adding a service to `all=` in gp-ai.yml was a one-line change that silently
# added an unbounded tag prefix, and no test, plan or check could fail on it,
# because a missing lifecycle rule is the absence of a resource, not a broken one.
#
# This reads both files. No AWS, no terraform, no network, about a second.
#
# A service is covered when some rule's prefix is a prefix of `<service>-`.
# That is what makes the two autopilot variants work with one rule:
# `autopilot-agent-` covers both `autopilot-agent` and
# `autopilot-agent-playwright`, and ECR would reject a second rule with the
# overlapping prefix anyway.
#
# THE OTHER DIRECTION IS DELIBERATELY NOT CHECKED. A rule for a prefix nothing
# builds is not an error: pmf-engine, broker and engineer-agent keep five images
# each on purpose, so a torn-down service can still be rolled back. What matters
# is that nothing still building is unbounded.
#
set -euo pipefail

cd "$(dirname "$0")/../../../.."

WORKFLOW=.github/workflows/gp-ai.yml
POLICY=packages/gp-ai/infrastructure/modules/ecr-lifecycle/lifecycle-policy.json

[ -f "$WORKFLOW" ] || { echo "::error::$WORKFLOW not found" >&2; exit 1; }
[ -f "$POLICY" ] || { echo "::error::$POLICY not found" >&2; exit 1; }

# The services built on every main push. This is the one place the list exists;
# the build matrix above it expands into the same names through a `for` loop, so
# the literal is the source of truth and the loop is not.
services=$(grep -oE "^ *all='\[[^]]*\]'" "$WORKFLOW" \
  | sed -E "s/^ *all='\[//; s/\]'$//" \
  | tr ',' '\n' \
  | tr -d "\"' " \
  | sed '/^$/d')

if [ -z "$services" ]; then
  echo "::error::could not read the service list from $WORKFLOW (looked for all='[...]')" >&2
  exit 1
fi

prefixes=$(python3 -c "
import json, sys
rules = json.load(open('$POLICY'))['rules']
for rule in rules:
    for prefix in rule['selection'].get('tagPrefixList') or []:
        print(prefix)
")

if [ -z "$prefixes" ]; then
  echo "::error::$POLICY has no tagPrefixList rules; every built image would be unbounded" >&2
  exit 1
fi

fail=0
for service in $services; do
  covered=0
  for prefix in $prefixes; do
    case "$service-" in
      "$prefix"*) covered=1 ;;
    esac
  done
  if [ "$covered" -eq 0 ]; then
    echo "::error::gp-ai.yml builds '$service' images on every main push, but no rule in $POLICY has a tag prefix covering '$service-'. Add one, or its images are kept forever." >&2
    fail=1
  fi
done

if [ "$fail" -ne 0 ]; then
  echo "ecr retention coverage check failed" >&2
  exit 1
fi

echo "every service gp-ai.yml builds ($(echo $services | tr '\n' ' '))has a retention rule covering its tag prefix"
