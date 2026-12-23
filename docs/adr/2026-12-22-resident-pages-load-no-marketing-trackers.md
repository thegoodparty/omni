---
title: Resident pages load no third-party scripts and keep only first-party Segment events
status: active
decided_by: [agent]
date: 2026-12-22
code: ['#4730']
scope:
  - packages/gp-webapp/app/layout.tsx
  - packages/gp-webapp/app/shared/layouts/PageWrapper.tsx
  - packages/gp-webapp/app/shared/utils/isResidentPath.ts
  - packages/gp-webapp/app/join/**
  - packages/gp-webapp/app/resident/**
supersedes: []
superseded_by:
---

# Resident pages load no third-party scripts and keep only first-party Segment events

## Decision

For any path under `/join/` or `/resident/` (`isResidentPath`), the root layout
skips VWO, GTM/GA4, the HubSpot scripts (support chat included) and session replay, and `PageWrapper`
skips Amplitude and Faro session replay, the GTM click tracker, the site nav, footer and
cookie banner. The route tracker, Segment `trackEvent` and the app providers
(Clerk, React Query, user, flags) stay.

The layout decides once per document, so a client navigation across the
boundary (a resident page to the dashboard, or back) reloads the new URL as a
fresh document (`ResidentBoundaryReload`). A script already loaded cannot be
unloaded, and a missing one would leave the rest of the app untracked.

Residents sign up because their elected official asked them to. They are not
GoodParty's marketing audience, and the page should not feed their visit to
ad or CRM tools. Sign-up still needs product events to measure where residents
drop off, which go through first-party Segment.

## Context

The resident sign-up one-pager asks for no trackers or HubSpot on resident
pages, and also for Amplitude step events. The root layout loaded every
tracker on every page. The `/email` exclusion
(`2026-10-29-email-public-pages-render-without-trackers.md`) shows the same
path-based pattern, but drops Segment too.

## Alternatives rejected

- Drop Segment too, as `/email` does: loses the sign-up funnel events.
- A route group with its own root layout: moves every other route for one
  exclusion.
- Keep everything and rely on consent banners: residents would still load
  marketing scripts on an official's page.

## Revisit if

Segment gains a destination that forwards these events to a marketing tool;
then filter resident events at the source or in Segment.
