---
title: An ordinary people read cancels its own statement at the warehouse
status: active
decided_by: [swain]
date: 2026-12-13
code: ['#4521']
scope:
  - packages/gp-api/src/peopleDb/databricks/**
  - packages/gp-api/src/peopleDb/services/**
supersedes: []
superseded_by:
---

# An ordinary people read cancels its own statement at the warehouse

## Decision

Every inline people read submits with `wait_timeout: '10s'` and
`on_wait_timeout: 'CANCEL'`. If the warehouse has not answered inside the wait,
it stops the statement itself and the read fails as a typed timeout, rather
than returning a statement id that keeps running. Agent reads keep their
existing `20s` + `CANCEL` + 30s deadline. `startCsvExport` keeps
`wait_timeout: '0s'` and polling, because an export must outlive its request.

## Context

The inline path used to submit `30s` + `CONTINUE`, which means a wait that
expires hands back a statement id and leaves the statement running. That cost
three things:

1. A caller whose own budget was shorter than the submit wait gave up before it
   had an id, so the statement ran to completion and nobody cancelled it. It
   forced a `submitWaitMs` option to be threaded through four layers purely so
   the resident match (15s budget) could get an id early enough to cancel.
2. An abort could not cancel anything before the id arrived, so `signal` was
   meaningless during the submit.
3. The orphaned statements were unbounded and invisible.

Ten seconds is what the warehouse says a read costs. Over the 14 days to
2026-12-12 the prod warehouse answered 809k gp-api statements at an execution
p99 of 0.7s and a total p99 of 4.3s. Of the 1,651 that took more than 10s, the
median execution was 0.75s: they were waiting on compile and capacity queue,
not doing heavy work. Large list pages and the pack build show no heavier tail
than the small reads (p99 0.83s against 0.67s), so a shorter wait does not
truncate the genuinely big reads — it drops the ones sitting in a queue.

The one arrival where the trade is close is the first read after a long idle,
which pays a serverless resume. 307 reads arrived more than 10 minutes after
the previous one and 7.5% of those crossed 10s, against 0.21% of reads overall.
That is rare and self-clearing — the next read on a resumed warehouse is fast —
so it is accepted as a retryable miss. The tail also clusters in time (one
hour held 144 of the 1,708 over-10s reads), so a queue incident will produce a
burst of these rather than a steady trickle; that is the load the shorter wait
is deliberately shedding, and it is worth watching with a queue-time alarm
rather than pre-emptively lengthening the wait.

Aborts are unaffected. A request that goes away is cancelled at the warehouse,
so its statement also comes back `CANCELED`; the client checks the abort signal
before deciding, and that case stays a `PeopleDbxClientAbortedError` (499) so a
superseded read never enters the >=500 alert filter as a server fault.

## Alternatives rejected

- **Keep `CONTINUE` and shrink the wait.** Still leaks on any abort, and the
  caller that aborts is exactly the caller that would have cancelled.
- **`CANCEL` but keep `30s`.** Halves nothing: the resident match still cannot
  get an id inside its budget, so `submitWaitMs` has to stay.
- **A per-call `wait_timeout` override.** Proposed for the slow reads, but the
  measurement above shows the slow reads are queue-bound, not work-bound, so an
  override would spend longer waiting in the same queue. No call site justified
  one. Revisit if a caller appears whose reads are slow on `execution_duration_ms`
  rather than on queueing.
- **Raise the default to cover the tail.** That is the behaviour being removed:
  holding a request open for a read the product could retry.

## Revisit if

A read's own execution (not its queueing) starts exceeding the wait — the
`execution_duration_ms` column in `system.query.history` is what to check — or a
product surface genuinely cannot retry and needs a longer wait of its own.
