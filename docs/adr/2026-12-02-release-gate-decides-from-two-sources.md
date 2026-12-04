---
title: The checks gate reads two sources, so a read fault is not a verdict about the commit
status: active
decided_by: [agent]
date: 2026-12-02
code: ['#4208']
scope:
  - .github/scripts/await-checks.sh
  - .github/scripts/await-checks.self-test.sh
  - .github/workflows/release.yml
  - .github/workflows/release-gate.yml
supersedes: []
superseded_by:
---

# The checks gate reads two sources, so a read fault is not a verdict about the commit

## Decision

The release train's `await-checks` gate decides green or red only from a fact
about the checks. Each required workflow's push runs for the SHA are the primary
read; when that listing answers zero runs or does not answer at all, the
commit's check runs are the tiebreaker, matched on the job each workflow
produces. A workflow neither source can see stays pending, and then fails with
"could not read checks" rather than "still pending". An empty listing, an HTTP
error and a genuine "not registered yet" are three states, not one, and only the
third one means the commit is unfinished.

## Context

On 2026-12-02 GitHub's Actions incident left the per-commit index for runs
created during it incomplete. For `4261e4bb` the listing answered HTTP 200 with
`{"total_count":0,"workflow_runs":[]}` for four of the six required workflows for
over an hour, while all six had passed and the commit's check runs said so. The
gate had one hour to find out and one way to ask, so it reported a failed release
for a commit that was green, and prod was not promoted (ENG-11831).

The shape predates the incident: the read was written with `2>/dev/null` and a
`|| echo ""`, so an HTTP error and a valid zero-run answer were indistinguishable
by construction, and the loop counted both as pending with the deadline as its
only exit. `release-retry.sh` reached the same conclusion from the other end
(ENG-11624): judge an object by its own state, never by GitHub's silence. This
record is the gate's half of that rule; that one is the retry's.

## Alternatives rejected

- **Widen the deadline or retry the gate.** The commit was green 47 minutes
  before the timeout; more waiting cannot fix a source that is answering wrongly,
  and it still ends in a false failure, later.
- **Poll the check-runs endpoint only.** It carries no workflow identity, so
  "every run for this SHA" (a workflow is green if any of its runs succeeded,
  which the twin-run incident `f7e2abb0` required) has no equivalent without
  guessing a name mapping, and the gate would lose the run-level facts that make
  its red path trustworthy.
- **Read the repo-level `GET /actions/runs?head_sha=` instead.** It shares the
  broken index: in the incident it returned 5 of the 8 push runs for the SHA.
- **Treat an unreadable workflow as green.** Fail-open promotes a commit whose
  checks were never read, which is worse than the bug.
- **Leave the pending count alone and only log a warning.** The deadline would
  still fail the train; the ticket's harm is the false verdict, not the silence.

## Revisit if

GitHub exposes workflow identity on check runs, or the check-runs endpoint stops
being a reliable second source, which would make one read enough again.
