---
title: The general grader eval lives with the grader and reads private cases from a path
status: active
decided_by: [swain]
date: 2026-12-29
code: []
scope:
  - packages/judge/**
supersedes: []
superseded_by:
---

# The general grader eval lives with the grader and reads private cases from a path

## Decision

The general grader's own expected-result suite lives in `packages/judge`
(`src/generalGrader.eval.ts`), beside `general-grader.ts`, not in `gp-api`
with the agent suites. Its cases are real base/candidate pairs with human
labels, and they are never committed to omni: the suite reads them at run time
from the path in `JUDGE_GRADER_CASES`, outside the repo. Unset or missing, the
suite registers with `skip: true` and logs one line, so CI and `npm test` never
need the file. The cases file is built by `packages/judge/scripts/buildGraderCases.ts`
from a corpus JSONL and one or more labeler JSON files; it refuses to write
inside the repo, drops any pair whose labelers disagree with a warning, and
keeps the first labeler's reasoning when they agree. The evaluator's own
trustworthiness is what this measures, not an agent's, so it runs on its own
`vitest.grader.config.ts` (`npm run eval:grader -w packages/judge`) rather than
the gp-api eval config, which is for gp-api agents.

## Context

The grader (`compareOutputs` in `packages/judge/src/general-grader.ts`) had
never itself been graded against known answers; a change to its prompt, model or
tools was judged only by the pairwise suites it grades. The only ground truth
for "did the grader read this pair right" is a person's label on a pair of
real prod artifacts, and those artifacts carry real officer and candidate
names and meeting data. Omni is a public repo, so those pairs cannot live in it.
They come from a corpus built outside the repo and are labeled by hand through
the private labeling page.

## Alternatives rejected

- Suite in `packages/gp-api` beside the agent suites: the grader is judge-package
  code, has no gp-api import, and does not belong to any one agent's directory.
- Committing fixture pairs (even synthetic ones): synthetic pairs do not
  reproduce the grader failures the labels were collected to catch, and a
  synthetic suite would look like coverage while measuring nothing.
- Loading cases from an env-var string or inline JSON: too large for an env
  value and it reaches shell history and logs.
- Keeping the corpus and labels in a pinned S3 location for the suite to
  fetch: a credential and a network dependency for a local eval, and the
  corpus is not deploy infrastructure.

## Revisit if

The grader starts running in required CI on every PR and needs a checked-in
synthetic subset, or the corpus can be deidentified enough to live in the repo.
