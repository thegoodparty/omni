---
title: Analytics governance publishes to its own pages, not a Google Sheet, and takes no question intake
status: active
decided_by: [datawithtristan]
date: 2026-11-30
code: ['#4131']
scope:
  - .github/workflows/analytics-governance.yml
  - packages/runbooks/scripts/python/event_state_*.py
  - packages/runbooks/scripts/python/monitored_events.yaml
  - packages/runbooks/surfaces/**
---

# Analytics governance publishes to its own pages, not a Google Sheet, and takes no question intake

## Decision

The governance run writes its state to committed files that the published pages
render: the events explorer, the event health console and the product map. It
writes to no Google Sheet, so it holds no Google credential. Slack posts link to
the explorer and the console.

Business questions are not taken in through a form. The `behaviors:` block in
`monitored_events.yaml` is edited by hand, and the explorer shows it as its
questions layer. Nothing writes answer state back to ClickUp.

## Context

The event state sheet was written every run and read by nothing in the system;
people had moved to the explorer. Its CI refresh ran on one person's Google
OAuth token, a standing failure point on the known-failures page. The question
intake form had two submissions from outside product analytics, both in the
week of 24 Sep, and none in the nine weeks since.

## Alternatives rejected

- **A Google service account for the sheet.** It removes the personal token but
  keeps a second surface over the same data that nobody reads.
- **Park intake behind a repo variable.** Ruled on 2026-10-27 and reversed: a
  parked step still carries its code, tests and docs for a form nobody uses.

## Revisit if

People outside product analytics start filing measurement questions, or a
consumer needs the data in a spreadsheet; export from the explorer's committed
JSON rather than restoring a CI write.
