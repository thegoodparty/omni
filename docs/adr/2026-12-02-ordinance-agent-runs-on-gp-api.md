---
title: Ordinance sourcing runs on gp-api's agent engine, and its record reads either engine
status: active
decided_by: [swain]
date: 2026-12-02
code: ['#4179']
scope:
  - packages/gp-api/src/ordinances/**
  - packages/gp-api/deploy/agentsOnGpApi.ts
---

# Ordinance sourcing runs on gp-api's agent engine, and its record reads either engine

## Decision

`find_existing_ordinances` moves onto gp-api's own agent. The agent is the PMF
experiment's `instruction.md` with this engine's runtime: the input as the first
message, the shared `webSearch`, `fetchPage`, `checkLink` and `renderPage`,
`submitOutput` in place of the output file and validator, and no workspace. The
two-search budget stays a prompt rule, because the shared search tool is the
tool every other agent gets; a capped one would be a second search verb with a
per-run accounting table behind it, which is a broker's job and not this
engine's.

The one capability this engine needed and did not have is reading a code
published as a PDF. `readCodePdf` fetches through the existing `AgentWebService`
so the private-address guard and redirect checks are the same ones every page
read gets, raises that read's byte cap to the 50 MB a city code reaches, and
parses the text layer on a `worker_threads` thread. The thread is not
architecture: pdfjs disables its own worker on Node, so a main-thread parse of a
thousand-page code holds the event loop for seconds while the load balancer's
health probe waits. A scan with no text layer is a failure value, never OCR.
How many of those reads a process may run at once, and why that is a memory
bound rather than an agent cap, is
[`2026-12-02-a-pdf-read-is-throttled-per-process.md`](2026-12-02-a-pdf-read-is-throttled-per-process.md).

`OrdinanceCodeRecord` keeps holding either engine's provenance — the nullable
`agentRunId` beside the nullable `experimentRunId` and the nullable S3 pointer
pair that landed in the compatibility release one deploy ahead
(2026-12-01-agent-migration-schema-lands-a-deploy-ahead.md). This PR carries no
schema. The dispatch gates and the refresh selection read **both** run tables by
org and agent name, which is what makes the rollback in
`2026-11-25-an-agent-migration-is-one-pr-judged-on-the-pr.md` safe: a one-table
gate would find nothing after a revert and dispatch a duplicate paid run.

## Context

The experiment is the one product feature whose answer is a citation: an
elected official's draft is checked against the code the run verified, so a
wrong jurisdiction or an unread body is worse than a thin answer. Its
instruction therefore carries the accuracy rules — the same-name trap, the
walled-host carve-out, the PDF content test before `uncodified`, current beats
ranked — and this PR keeps them as prose rather than growing a classifier, a
ranking layer or an evidence framework to enforce them. Enforcement that is
cheap and input-bound stays in the output schema: `not_found` cannot be high
confidence, `ok` cannot be snippet-only, and a claimed access kit is refused
because this engine cannot write one.

## Alternatives rejected

- **A capped search tool.** The cap is two calls in a run; a tool that counts
  them per run needs process state, a release path and a reconciliation with the
  step budget, all to enforce something the instruction already states and the
  step budget already bounds.
- **A document-reading tool framework.** One tool, one caller, one format. The
  shared HTTP client, the shared failure vocabulary and the shared paging
  behaviour are what it reuses; a second abstraction over them would be
  invented for a single consumer.
- **Publishing the gp-api artifact to S3.** A bucket write on a path only the
  TOC read wanted, when the read can take the `AgentRun` row.
- **Readers that switch tables on `runsOnGpApi`.** Atomic flip, unsafe revert —
  the failure the 2026-11-25 record exists to prevent.

## Revisit if

A second agent needs to read documents, at which point the parse belongs with
them rather than here; or the search cap has to be enforced rather than
instructed.
