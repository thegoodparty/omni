---
title: The general grader eval's cases are de-identified and committed beside the suite
status: active
decided_by: [swain]
date: 2026-12-29
code: ['#4757']
scope:
  - packages/judge/**
supersedes: []
superseded_by:
---

# The general grader eval's cases are de-identified and committed beside the suite

## Decision

The general grader's own expected-result suite lives in `packages/judge`
(`src/generalGrader.eval.ts`), beside `general-grader.ts`, like any other eval
suite. Its cases live in `packages/judge/src/general_grader.cases.json` in the
repo, beside the suite: `{ fixture?, cases: [{ id, agent, task, base,
candidate, expectedVerdict: 'base' | 'candidate' | 'tie', reasoning }] }`,
validated by a Zod schema in the eval file. Each case is a base/candidate pair
with the human label's expected verdict and reasoning. Before a real labeled
pair is committed it is de-identified so no real person, official, place,
district, organization, jurisdiction, URL or other identifier reaches the
public repo: names are replaced with invented names, places with invented
places, identifiers and figures with invented ones, and the artifacts keep
their structure and behavior. The suite runs on its own
`vitest.grader.config.ts` (`npm run eval:grader -w packages/judge`), because
the evaluator's own trustworthiness is what it measures, not a gp-api agent's.

## Context

The grader (`compareOutputs` in `packages/judge/src/general-grader.ts`) had
never itself been graded against known answers; a change to its prompt, model or
tools was judged only by the pairwise suites it grades. The only ground truth
for "did the grader read this pair right" is a person's label on a pair of real
prod artifacts. Omni is a public repo, so a raw prod pair cannot be committed;
but hiding the cases behind an env path makes the suite unrunnable for everyone
but the person who holds the file, and keeps the eval outside the repo's normal
"cases live beside the suite" pattern.

## Alternatives rejected

- Suite in `packages/gp-api` beside the agent suites: the grader is judge-package
  code, has no gp-api import, and does not belong to any one agent's directory.
- Reading cases from an env-var path outside the repo: the suite is then
  skipped everywhere but one person's machine, and a test suite's fixtures
  belong in the repo with the suite.
- Loading cases from an env-var string or a pinned S3 object: too large for an
  env value, and a credential and network dependency for a local eval.
- Synthetic pairs only: they do not reproduce the grader failures the labels
  were collected to catch.

## Revisit if

The de-identification needs a stronger guarantee than a manual pass and a scan
(e.g. a real-world re-identification risk appears), in which case the cases move
back to a private location and the suite needs another way to run.
