---
title: The PR guard runs preview-backed assertions
status: active
decided_by: [swain]
date: 2026-12-09
code: ['#4417']
scope:
  - .github/workflows/judge-guard.yml
  - .github/workflows/judge-case-stability.yml
  - .github/scripts/judge-path-floor.sh
  - packages/judge/src/guard/**
  - packages/judge/src/expectedResult.ts
  - packages/judge/src/pairwise.ts
supersedes:
  - 2026-12-07-a-required-guard-blocks-only-on-worse.md
  - 2026-11-30-case-scout-prod-prs-merge-automatically.md
superseded_by:
---

# The PR guard runs preview-backed assertions

## Decision

The guard selects eval suites by diff and runs them with Vitest. Selection
uses suite paths and the existing bounded picker, and does not read suite
type or skip status. A selected run waits for the PR preview and exposes its
URL as `JUDGE_CANDIDATE_URL`. A suite can run code in process or exercise the
preview. The guard does not compare against dev. An unsuccessful test run or
unverified preview fails the check, not an intentional skip. The repository
ruleset still decides whether the check is required.

Pairwise suites register as skipped while the team calibrates the grader.
Case Scout's pairwise stability check defaults off, so its PRs do not gain
auto-merge through that gate. Case Scout still drafts and hands off cases.

## Context

Expected-result suites can check concrete requirements now. We do not yet
trust pairwise preferences to block changes. The current assertion suites run
in process, but the check must support future deployed-agent suites.

## Alternatives rejected

- Filter skipped suites in the picker. That makes selection depend on test
  execution policy and hides skips from the test report.
- Skip the preview wait for in-process suites. The workflow would need to
  know which suites use it, and a deployed eval could judge an older build.
