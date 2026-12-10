---
title: A required guard blocks only on WORSE
status: superseded
decided_by: [dealvz]
date: 2026-12-07
code: ['#4309']
scope:
  - .github/workflows/judge-guard.yml
  - .github/workflows/judge.yml
  - .github/scripts/judge-*.sh
  - packages/judge/src/guard/**
  - packages/judge/src/armVersion.ts
  - packages/judge/src/pairwise.ts
  - packages/judge/src/reporter.ts
  - packages/gp-api/src/agents/agents.registry.ts
supersedes:
  - 2026-12-05-the-pr-guard-checks-the-agent-registry.md
superseded_by: 2026-12-09-the-pr-guard-runs-preview-backed-assertions.md
---

# A required guard blocks only on WORSE

## Decision

The guard's check, renamed "Universal judge", fails when any suite's own
verdict is WORSE and on nothing else. CAN'T JUDGE, possible regressions, NO
DIFFERENCE FOUND, BETTER, no suite reached, skipped suites, a preview that was
not ready, VOID and a judge crash all stay green, but none of them hides a
WORSE: the rule reads each suite, not the comment's headline, which still ranks
a crash above WORSE. A stopped run is the exception: it is CAN'T JUDGE and
fails nothing, as before. The job fails in its last step, after the PR comment
and the job summary are written, so the author reads the evidence on the PR the
check blocks. `failsCheck` in `packages/judge/src/guard/resultMapping.ts`,
applied per suite in `guardVerdict.ts`, holds the rule.

A PR that means to change what a case checks updates or retires that case in
the same PR. The guard runs the eval files from the PR's own checkout against
both arms, so the edited case is what both are judged on.

Only "stays green" is replaced. Everything else in the record this supersedes,
and in `2026-11-30-the-pr-guard-picks-inside-a-code-bound-and-skips-what-it-cannot-compare.md`
before it, stands: the agent registry check, the floor and the bounded picker,
the 5-addition cap, the preview and skew skips, the arm commits and VOID rules,
the cancel on close, and the `JUDGE_GUARD_ENABLED` kill switch. This also replaces "the guard stays
advisory" as restated in
`2026-11-30-a-suite-is-worse-only-when-a-case-repeats-a-strong-regression.md`,
whose rule for WORSE is unchanged.

Making the check required is a change to the `main` ruleset by a repo admin,
not to this workflow.

## Context

WORSE already demands that a case repeat a strong regression on a re-check and
clear the noise list, so it is the one outcome that says this PR made an agent
worse. Every other outcome says the run could not compare two builds: an arm
or the grader failed, dev or the preview moved, or nothing was reached. Those
come from dev, the preview or the judge as often as from the PR.

## Alternatives rejected

- **Block on CAN'T JUDGE too.** A dev outage, a grader failure or a slow
  preview would block every agent PR that reached a suite, for a cause the
  author usually does not own. The comment still names the side that failed.
- **Block on VOID.** VOID means an arm changed mid-run, which a push or a dev
  deploy causes, not the PR's code.
- **A label that overrides a WORSE.** Updating the case in the PR is the
  record of the intended change; a label would carry none.

## Revisit if

A real regression ships behind a CAN'T JUDGE or a stopped run, or WORSE
fires on PRs whose diff could not reach the suite often enough that authors
bypass the check.
