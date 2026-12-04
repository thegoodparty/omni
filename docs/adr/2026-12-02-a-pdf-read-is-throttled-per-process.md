---
title: A PDF read is throttled per process, and that bound is not the agent cap
status: active
decided_by: [swain]
date: 2026-12-02
code: ['#4179']
scope:
  - packages/gp-api/src/ordinances/findExistingOrdinancesAgent/**
---

# A PDF read is throttled per process, and that bound is not the agent cap

## Decision

`readCodePdf` runs at most three fetch-and-parse operations at once in a
process, through one `p-limit(3)` the whole module shares. The fetch is inside
that slot, not just the parse, because the body is most of the memory a read
holds. The buffer is transferred to the worker rather than copied, and the
worker gets a 512 MB heap ceiling so a pathological file fails its own read
instead of the task.

This is a **memory bound per read**, not an agent concurrency limit, and it does
not revisit
[`2026-11-19-the-agent-run-cap-is-the-cap-per-task.md`](2026-11-19-the-agent-run-cap-is-the-cap-per-task.md).
`agentRun`'s fleet-wide 100 stays the only limit on how many runs go at once,
because that number counts token flow against provider rate limits.

Three tests hold this rather than a comment: `pdfDocument.concurrency.test.ts`
counts live workers and fails if more than three run at once,
`readCodePdf.tool.test.ts` fails if a fetch happens outside a slot, and
`pdfText.util.test.ts` fails if the limit times the measured worst read stops
fitting the task's PDF budget, so raising one number without the other fails a
test instead of a task.

## Context

That ADR sized 100 slots per task on an explicit assumption: "A run is 20 to 50
minutes of waiting on a model provider, so nobody in the middle of the path is
scarce ... A loop holds its conversation in memory." The 4096 MB task was chosen
for conversation memory, and its own "Revisit if" names the failure this
decision answers: *a task OOMs under agent load*.

A PDF read is a different kind of tenant. Across the 1002 code PDFs the PMF
Engine captured for this agent: median 0.7 MB, p99 16.7 MB, largest 38 MB. One
read of the largest (816 pages) yielded only 764k characters of text but peaked
near 281 MB of RSS, because the cost is the buffer and pdfjs's page tree, not
the text. Three at once is about 850 MB on a task that also serves live traffic
and up to 100 conversations.

An OOM here is expensive in a way the cap does not price: it kills the task's
live traffic and every job the task holds, not one run.

## Alternatives rejected

- **Revisit the one-queue design and give each agent its own queue.** The real
  control the current design cannot express, and the reason this is worth
  recording: the fleet-wide cap is the wrong instrument for a per-run memory
  problem, so the fix belongs where the memory is spent. Re-opening the queue
  decision to bound one tool would trade a local, measured bound for a new set
  of per-agent numbers. `2026-11-19` still stands on its own reasoning.
- **Lower the byte cap to what a task can hold cheaply.** The size data rules
  it out: 2% of real code PDFs exceed 15 MB, so a cap that low refuses real
  municipal codes. The quality loss is permanent; the peak is transient.
- **Parse off the API process** (a low-concurrency job plus S3, using the
  existing `OcrModule`). The right shape for heavy documents, but no agent tool
  can wait on a job's result today. That is a new broker, outside this change.
  Revisit if code PDFs start arriving far larger.
- **Cap the tool at one read at a time.** Slower for no safety gain: three fits
  the budget with room. Its real cost is the wait a fourth read inherits, which
  is minutes rather than seconds because a slot holds the fetch too (see
  "Revisit if").

## Revisit if

A task OOMs anyway, code PDFs start arriving routinely past 38 MB, or a second
agent needs to read documents, at which point the parse belongs with both of
them, and possibly off-process.

Also if a run stalls here in practice. The slot has no overall deadline: the 60
second parse deadline starts only after the fetch returns, and the fetch allows
up to six 30 second hops, so one slot can be held for minutes and a queued read
inherits that. Bounded, but worth a covering deadline if it is ever observed.
