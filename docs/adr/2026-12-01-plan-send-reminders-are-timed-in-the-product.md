---
title: Plan send reminders are timed in the product, HubSpot only sends them
status: active
decided_by: [bryclevgp]
date: 2026-12-01
code: ['claude/epic-einstein-yeo3wk']
scope:
  - packages/gp-api/src/campaigns/campaignTracker/**
supersedes: []
superseded_by:
---

# Plan send reminders are timed in the product, HubSpot only sends them

## Decision

gp-api decides when a candidate is due a reminder about a campaign plan text
or robocall send. A daily pg-boss schedule fires
`Campaign Plan - Send Reminder Triggered` with a `stage` (`threeDaysBefore`,
`dayOf`, `dayAfter`) only for sends still open, not set aside and not
scheduled, at most one per campaign a day. HubSpot sends an email per stage
and holds no dates, delays or exit logic.

## Context

The nudges ran through a Slack post that Zapier parsed into ClickUp tasks,
which fed HubSpot emails. They were static, kept firing after a candidate had
scheduled the send, and stacked up when sends were dated close together.
HubSpot could not tell which plan date a scheduled send fulfilled, so it
guessed (any send within 8 days). Candidates can now reschedule plan dates,
so the dates move after the plan is made.

## Alternatives rejected

- **HubSpot drip with exit criteria.** Tag each scheduled send with the plan
  task id and let HubSpot exit a per-send drip. Seven overlapping enrollments
  per candidate, each re-enrolled when a date moves, with the open/closed state
  copied into HubSpot. The product already knows that state.
- **Keep ClickUp.** The chain it replaces.

## Revisit if

Candidates get nudges on another channel (in-app, SMS) that needs the same
timing; then the schedule should emit to that channel too, not move to it.
