---
title: One shared PDF read module, sized before it takes a slot
status: active
decided_by: [agent]
date: 2026-12-02
code: ['#4283']
scope:
  - packages/gp-api/src/agents/tools/pdfDocument.util.ts
  - packages/gp-api/src/agents/tools/pdfText.util.ts
  - packages/gp-api/src/ordinances/findExistingOrdinancesAgent/readCodePdf.tool.ts
  - packages/gp-api/src/meetings/meetingBriefingAgent/readAgenda.tool.ts
---

# One shared PDF read module, sized before it takes a slot

## Decision

The PDF parser (`pdfText.util.ts`) and the fetch-parse-page machinery around it
(`pdfDocument.util.ts`) move out of `ordinances/findExistingOrdinancesAgent/`
into `agents/tools/`, and every agent that reads a document goes through them.
A read is **sized before it takes its slot**: at or under
`LARGE_DOCUMENT_BYTES` (the 50 MB public code cap) it takes one of the three
slots `2026-12-02-a-pdf-read-is-throttled-per-process.md` set, and above it —
an official may upload a 75 MB agenda packet — it takes all three and holds a
one-at-a-time lane, so a large read runs alone instead of waiting on a slot
another large read holds. Both tools share the limiter, worker, and cache.
The cache retains up to 150 MB of parsed text and entry overhead per process,
not the downloaded bytes or the worker's parse memory. It evicts the least
recently used document when it needs room. Entries are still scoped to a run,
so one run cannot read another's cached text.

The second reader is `meeting_briefing`'s `readAgenda`. It takes no URL, bucket,
or key. It resolves the upload from the run's stored submission id (or the
linked run id for older rows) and checks the office and meeting date on every
call before it reads a cached document.

## Context

The throttle record's own "Revisit if" was "a second agent needs to read
documents, at which point the parse belongs with both of them". This is that
second agent. The two documents differ only in size, and the sizes are known:
code PDFs measured median 0.7 MB, p99 16.7 MB, largest 38 MB with one read
peaking near 281 MB of RSS; a packet is capped at `USER_AGENDA_MAX_BYTES`
(75 MB) by the presign schema and again by the finalize HEAD. The same ~7.4x
bytes-to-RSS factor puts the largest allowed packet near 560 MB — too much
beside two code PDFs, fine alone, and still inside the task's 1 GB PDF budget.

## Alternatives rejected

- **Leave the module in the ordinances agent and import it from meetings.** The
  same code with a worse home: `ordinances/` would own the API's only PDF
  reader, and the limits would be declared nowhere a second reader can see.
- **A second limiter for agenda reads.** Two `p-limit(3)`s is six concurrent
  parses, which is the memory the throttle record measured and refused.
- **Raise `MAX_CONCURRENT_PARSES` so a 75 MB read fits.** Three of them is
  ~1.7 GB on a 4 GB task, spent to serve one document size.
- **A URL (or bucket/key) input on `readAgenda`.** Either lets the model name a
  document the run was not dispatched for; the upload row is the only thing
  that knows what a run may read.
- **Reading the packet from the PMF Engine's pre-fetched workspace file.** That
  is the other engine's shape. This one has no workspace, and an object read
  behind a tool is the one path both products can share.

## Revisit if

A 75 MB packet is observed and its peak differs from the extrapolation, or a
third document reader wants a size above the packet cap.
