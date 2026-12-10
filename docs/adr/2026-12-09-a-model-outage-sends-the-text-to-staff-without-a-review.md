---
title: A model outage sends the text to staff without a review row
status: active
decided_by: [tomer-tgp]
date: 2026-12-09
code: ['#4418']
scope:
  - packages/gp-api/src/outreach/services/outreachSmsReviewJob.service.ts
  - packages/gp-api/src/outreach/services/outreachSmsReview.service.ts
supersedes:
  - 2026-12-09-automated-review-approves-through-the-staff-approve-action-at-finalize.md
superseded_by:
---

# A model outage sends the text to staff without a review row

## Decision

Everything in the superseded record stands except what a model outage does. In
job mode the review service throws `SmsReviewModelUnavailableError` when the
model call fails. The job rethrows it so pg-boss retries, and on the last
attempt logs a warn and returns: no `OutreachReview` row, no auto-approve, no
candidate email or Slack notice. The text waits for staff exactly like a lost
enqueue, and no `jobs-dead-letter` alert fires. Other failures (database,
approve) still retry and dead-letter. Compose mode is unchanged.

## Context

The first design let an outage dead-letter the job, which paged
`jobs-dead-letter` once per text for a fault that is not the text's. Saving an
`unsure` row instead would email the candidate a fix list for a text that has
nothing wrong with it, and the deadline sweep would later cancel it.

## Alternatives rejected

- Dead-letter on outage: one page per text during every outage.
- Save an `unsure` row: wrongly notifies the candidate and exposes the text to
  the deadline sweep's cancel.
