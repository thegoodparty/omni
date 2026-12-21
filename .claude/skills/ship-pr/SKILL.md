---
name: ship-pr
description: Open a PR following GoodParty conventions and drive it to Delegate approval, green CI, and no merge conflicts. Use when the user says "open a PR", "ship this", "create a PR and address delegate", or otherwise wants changes turned into an approved PR in omni.
---

# Ship a PR

Open the PR, then run one watcher per push. A PR is ready only when Delegate
approves, all non-skipped checks are green (including `E2E`), and GitHub confirms
there are no merge conflicts with `main`, all at the same HEAD. Do not merge
unless the user explicitly names this PR and asks you to merge it.

## Open or attach

1. Work on a feature branch in a worktree, never directly on `main`.
2. Find the packages touched with `git diff --name-only origin/main...HEAD`. Run
   the verification steps in each touched package's `AGENTS.md`, addressing
   npm workspaces by path (`npm run <script> -w packages/<dir>`). Run this
   pre-flight before opening, resuming, or pushing fixes. For changes to the
   watcher or its advisory, run `bash scripts/pr-ready-wait.test.sh` and
   `python3 scripts/pr-gp-api-advisory.test.py`. If pre-flight
   fails, show what failed and ask whether to fix it or proceed if unrelated.
3. If `gh pr view --json number,url` shows an open PR, attach to it. Otherwise
   push and `gh pr create --base main`. Explain **why**, not what, in the body.
   No test plan, AI authorship footer, or `Co-Authored-By: Claude`.
4. If the change qualifies as an architecture decision, follow `docs/adr/AGENTS.md`
   before opening. Name any superseded decision and its decider in the PR body.
   Get confirmation before reversing a human decision.

## Watch after each push

GitHub starts CI automatically. `delegate-reviewer[bot]` reviews the first HEAD
on open or when a draft is marked ready. Later HEADs need a `delegate review`
comment. Delegate reviews each commit only once, even if its review fails.

Use `scripts/pr-ready-wait.sh` in the background (`bash_background` in pi,
`run_in_background` in Claude Code). Do not run separate Delegate or CI polls.

- **First HEAD:** `scripts/pr-ready-wait.sh <n>`.
- **New HEAD after fixes:** `scripts/pr-ready-wait.sh <n> --trigger`. The watcher
  requests review and only accepts a Delegate verdict posted after its request.
- **Resume a wait on the same HEAD:** omit `--trigger` if a review was already
  requested. Use `--sha <full-sha>` to require the commit you intend to watch.

The watcher checks all three gates on each poll and exits as soon as it sees a
blocker. When GitHub cancels an older Actions run for the same commit, the watcher
follows the replacement and reports its result. If it cannot find a replacement,
it reports a cancellation that persists to the next poll. An unregistered check
set or unknown mergeability is not success. The watch gives Delegate up to 20 minutes and the full check set up to
45 minutes from the start, since `E2E` can wait for the API preview deploy.

| Exit | What to do |
| --- | --- |
| `0` | Report the PR ready and link it. |
| `1` | Triage Delegate findings using the printed review body and inline comments. |
| `2` | Stop and report the failed Delegate review with its link. Do not re-request on this commit. |
| `3` | Stop and report which gates did not resolve within the deadline. |
| `4` | Check the new HEAD. Resume for that commit, using `--trigger` only if it needs a first request. |
| `5` | Resume without `--trigger` if you need the existing verdict. A new review requires a new commit. |
| `6` | Triage the failing CI jobs using the printed links. |
| `7` | Fetch `main` and resolve conflicts on the PR branch. Escalate if resolution requires choosing between competing behavior changes. Never push to `main`. |
| `8` | Read the error. If a GitHub read failed transiently, resume on the same HEAD without re-requesting review. Otherwise report what the watcher could not verify. |

## Handle the gp-api advisory

The watcher reports the same-HEAD gp-api event-loop advisory directly from CI
artifacts. Use this result even if the PR comment is absent or still shows an
older HEAD. For a flag or unavailable report, read the linked run and make one
targeted test or replay comparison against its tested base when feasible. See
[Triage a gp-api advisory](../../../docs/testing.md#triage-a-gp-api-advisory).
Report **Found**, **Checked**, and **Unresolved** in the PR handoff, with the run
link. An overlap or clean rerun alone is inconclusive. Fix a demonstrated PR
regression through normal review; advisory outcomes and unfinished
investigations do not change readiness.

## Fix and repeat

- **Delegate findings:** Read the cited code. Fix real findings. Escalate findings
  that are verifiably wrong, outside the diff's scope, or require a risky change
  to Prisma schema or migrations, auth, permissions, security, cross-service
  contracts, or existing behavior. Give the file and line, Delegate's claim,
  your conclusion, and the evidence. Stop after **3 Delegate rounds**.
- **CI failures:** Read the actual failure (`gh run view --job <job-id> --log`
  or `gh run view <run-id> --log-failed`). For `E2E`, the PR comment with marker
  `<!-- gp-webapp-e2e-results -->` links the HTML report when available. Fix
  regressions caused by your diff. If possible, reproduce `E2E` locally with
  `npm run test:e2e -w packages/gp-webapp` against a configured API and Clerk test
  stack (see `packages/gp-webapp/e2e-tests/AGENTS.md`). Escalate flaky,
  pre-existing, or infrastructure failures with the failing check and job or
  test names, the logs or report link, and evidence from `main`. Do not re-run
  a red check to clear it. Stop after **2 CI fix rounds** across all checks.
- **Push verified fixes:** Re-run pre-flight for the affected packages. Commit
  and push the verified fixes, even if other findings must be escalated. Update
  the nearest `AGENTS.md` or docs when a fix changes behavior, architecture, or
  a convention. If anything needs escalation or a round limit is reached,
  report resolved and remaining blockers instead of looping. Otherwise start
  the same watcher for the new HEAD with `--trigger`.
