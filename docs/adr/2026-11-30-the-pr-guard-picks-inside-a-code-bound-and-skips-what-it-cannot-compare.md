---
title: The PR guard picks inside a code bound and skips what it cannot compare
status: superseded
decided_by: [dealvz]
date: 2026-11-30
code: ['#4141']
scope:
  - .github/workflows/judge-guard.yml
  - .github/workflows/judge.yml
  - .github/scripts/judge-*.sh
  - packages/judge/src/guard/**
  - packages/judge/src/armVersion.ts
  - packages/judge/src/pairwise.ts
  - packages/judge/src/reporter.ts
supersedes: ['2026-11-21-the-pr-guard-runs-the-eval-inline.md']
superseded_by: 2026-12-05-the-pr-guard-checks-the-agent-registry.md
---

# The PR guard picks inside a code bound and skips what it cannot compare

## Decision

What stands from the record this replaces: `judge-guard.yml` runs on
`pull_request`, derives suites from an exact-path floor plus a picker that only
adds, and runs them inline against dev and the PR's preview. Its job,
"Universal judge (shadow)", stays green, reports in the job summary and one
upserted comment, and sits behind `JUDGE_GUARD_ENABLED`.

What changes:

- **The picker is bounded by code.** Each changed file gets a menu of suites
  from the preview's build inputs and `codeMap.ts`. A file outside the build
  (the judge, the webapp, workflows, docs) or a test, doc or eval file adds
  nothing. With no menu the model is not called. An addition must cite a
  shown file and be on its menu, and the model is told to leave a suite out
  when unsure.
- **Additions are capped at 5**, in the model's order, with the rest named.
  This replaces "there is no per-PR spend cap".
- **A suite a preview cannot run is skipped:** its eval file's `runAgent` name
  is missing from `PREVIEW_AGENTS_ON_GP_API`.
- **Each arm's commit is recorded.** A candidate that changes mid-run voids the
  suite. A base change voids a suite only when git shows its diff reaches that
  suite; otherwise the verdict stands with a note. Before the run, a suite whose
  own directory differs between the preview's main and dev's is skipped.
- **A closed or merged PR cancels its run.**

## Context

The guard's false WORSE rate and spend came from three causes: a picker told
"when unsure, add it" bought up to every suite from a diff that could not reach
them; four background suites always failed on a preview, whose agents run only
on the PMF Engine; and dev redeploys about every 40 minutes while a suite runs
25 to 85, so the base moved under most runs.

## Alternatives rejected

- **Void a suite on any base change.** Simpler and stricter, but with dev's
  deploy rate it voids most runs.
- **Pin the base to a build of the PR's merge base now.** It needs its own
  stack, database and lock. The skew skip gives the data to decide later.
- **Ask a running preview which agents it can run.** It needs a signed-in user
  and a real run, or a new gp-api route in this change's diff.

## Revisit if

The check is promoted to required (under-reach then costs real misses), or
"skipped for base skew" turns out common enough to justify pinning the base.
