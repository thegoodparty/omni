---
title: A judge run that cannot judge stops the invocation
status: superseded
decided_by: [swain]
date: 2026-12-02
code: ['#4214']
scope:
  - packages/judge/src/stop.ts
  - packages/judge/src/pairwise.ts
  - packages/judge/src/stats.ts
  - packages/judge/src/reporter.ts
  - packages/judge/src/guard/**
supersedes: []
superseded_by: '2026-12-04-every-pairwise-attempt-must-be-judged.md'
---

# A judge run that cannot judge stops the invocation

## Decision

A judge invocation stops at its first positively identified configuration
failure instead of grading the rest of the sweep:

1. The grader's provider refuses its credentials (a missing provider key, or a
   401/403 from the grader's provider).
2. A case produced no pair at all: three attempts ran and none reached the
   grader.

The whole invocation is then **CAN'T JUDGE/invalid**, whatever it had already
graded. The verdict reader takes the stop before it reads any case, so a WORSE or
BETTER reading from an incomplete invocation is never reported as a comparison of
two builds. The report keeps what it graded as evidence, adds a **Stopped early**
table naming the side (arm or grader) and the case, and the check exits non-zero.
Each cause is a fixed phrase: no case input, no full artifact, no provider message
and no credential.

Only new work is prevented. Attempts already dispatched finish, and a background
run already started is not cancelled — the run routes have no cancel. Vitest
concurrency is per case and per file, so `JUDGE_STOP_FILE` carries the reason to
any suite file that registers after the stop.

**WORSE never stops a run.** A confirmed regression is a real quality finding:
the remaining cases and suites keep running and the ordinary WORSE gate applies.
A **CAN'T SAY** (thin but non-zero coverage) does not stop it either, and neither
does a single intermittent failure — a timeout, a 5xx or an unparseable model
answer — while the case still judged a pair.

**The stop outranks a WORSE the run already confirmed.** That is the point of the
decision, and it is deliberate: a run that could not judge has not compared the
two builds in the region it never reached, and a WORSE confined to the cases it
did reach says nothing about that region. Presenting it would invite a rollout on
a partial comparison, which is the failure this rule exists to prevent. The
evidence of what it did confirm stays in the report and the artifact, so nothing
is lost: a reader fixes the configuration failure, reruns, and gets a full
reading.

## Context

A pairwise sweep runs every suite and case before it reads a verdict, and a run
whose credentials or routes are broken fails the same way at every attempt. The
sweep therefore spends its whole budget to reproduce one diagnosis, and the
verdict it prints is an average of what happened to be left: a partial CAN'T
JUDGE that a reader has to notice, against cases that graded successfully and may
look BETTER or WORSE on their own. The first failure is the only one a reader can
act on, and it is available immediately.

This is the same shape as the existing VOID rule: a run whose arms were not held
still compares more than one build, so no label read from its pairs stands.
A CAN'T JUDGE for a harness failure is the same statement about the run rather
than about the candidate.

## Alternatives rejected

- **Vitest `--bail`.** It ends the file at the first failing test, and a WORSE
  case fails its test too, so it would turn a quality finding into a stop. It also
  cannot tell a broken grader from a flaky attempt.
- **Report the partial results and let an operator decide.** That is what the run
  did before: it reads as a verdict, and the one reading a reader needs is buried
  in the not-judged table.
- **Stop on any failed attempt.** One timeout or one unparseable answer is not
  grounds to abandon a run that can still judge, and would make the harness
  fragile.
- **Treat CAN'T JUDGE as CAN'T SAY.** They stay different: a case with thin
  coverage measures less, and a case with none measured nothing.

## Revisit if

A stop fires on a run whose grader or arms were healthy, or a real regression is
missed because the run stopped before reaching its case.
