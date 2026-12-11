---
title: Automated review approves through the staff approve action at finalize
status: superseded
decided_by: [agent]
date: 2026-12-09
code: ['#4396']
scope:
  - packages/gp-api/src/outreach/services/outreachSmsReviewJob.service.ts
  - packages/gp-api/src/outreach/services/outreachSmsReview.service.ts
  - packages/gp-api/src/outreach/services/outreachSmsAdmin.service.ts
supersedes: []
superseded_by: 2026-12-09-a-model-outage-sends-the-text-to-staff-without-a-review.md
---

# Automated review approves through the staff approve action at finalize

## Decision

The automated Win text review runs as an `outreachSmsReview` pg-boss job sent
once `finalizeOutreachPurchase` stamps `projectId`, and again after each
candidate or staff edit of an unapproved row. When it is allowed to approve, it
calls the unchanged staff `approve()` with `approvedBy: 'automated-review'`, so
the existing compare-and-set claim makes retries safe. Every run is stored as an
`OutreachReview` row with the hash of the message it reviewed, and a verdict is
used only if the row still hashes the same. The browser-side compose review is
advisory; the model is never in the payment path. Source: the Automated text
review tech design (Server review and auto-approve).

Approval needs a saved `pass` review for the exact current text, so every
failure of the review itself falls back to staff: a model outage dead-letters
the job, and a lost enqueue leaves no review, and in both cases the text waits
for a human exactly as it does today. There is no recovery sweep for that
reason, and a model outage's one `jobs-dead-letter` alert per text is accepted.

## Context

Staff approval is a human step that has to fit inside Peerly's own 24-hour
window, which is why candidates must schedule 48 hours out. The review needs
the paid, submitted row (a `projectId`) and the frequency rule needs the send
history, so it can only run after finalize.

## Alternatives rejected

- Bot pre-screens and staff still approve: lowest risk, but it keeps a human on
  every send and cannot reach a 24-hour lead time.
- A synchronous server verdict at create, before checkout: puts a model call in
  the create request, and the verdict goes stale when finalize is deferred to
  the phone-list build.
- A background agent instead of one structured call: the review needs no tools,
  turns or artifacts, so a single `jsonCompletion` is cheaper and easier to
  evaluate.

## Revisit if

The review needs lookups, such as a jurisdiction disclaimer table, that one
model call cannot do.
