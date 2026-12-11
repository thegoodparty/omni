---
title: The win office sweep reconciles silent Serve research before onboarding
status: active
decided_by: [swain]
date: 2026-12-11
code: ['#4477']
scope:
  - packages/gp-api/src/electedOffice/**
  - packages/gp-api/src/communityIssues/**
  - packages/gp-api/src/jobs/jobs.registry.ts
supersedes: []
superseded_by:
---

# The win office sweep reconciles silent Serve research before onboarding

## Decision

Use the daily `winOfficeSweep` to check prepared offices and unfinished
confirmed ever-Pro wins for 30 days after the election. For older campaigns
up to a year back, staff preview and backfill one election date and cohort
on request: confirmed wins or existing prepared offices with no result.
The campaign job checks what data still needs work, even if there was already
an office.
Meeting schedules and ordinances use their existing dispatch guards. Starter
issues and focus facts use their own org-keyed job, so a model call does not
occupy an office sync slot. The next sweep checks again if data is missing.

The pre-visit job cannot run the full community-issue agents or email the
holder. The welcome still requests research on entry if the sweep missed it.
Both producers check for pending work under the same office row lock so only
one search is queued at a time once the new code is deployed.

## Context

The sweep used to stop at the existence of the office. Work that failed after
creation was not picked up again. The warm welcome could also ask the winner
to pick a priority before its first local issue search had written any cards.
That took about 54 seconds in the measured dev run.

## Alternatives rejected

- **Trigger only on create or outreach.** A failed dispatch then needs a
  separate recovery path, and someone can enter without going through outreach.
- **Run the full community-issue jobs in the sweep.** They can trigger an email
  to a candidate who has not reported a win. The prepared-office rule against
  that still holds.
- **Automatically sweep a full year.** Staff can see the size of an older
  cohort before requesting paid research for it.
- **Run Gemini inside the office sync job.** It would tie up the queue that
  creates offices and syncs them with HubSpot.
