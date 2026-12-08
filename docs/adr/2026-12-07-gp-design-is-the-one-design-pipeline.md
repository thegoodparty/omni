---
title: gp-design is the one design pipeline and draws only with the real styleguide components
status: active
decided_by: [bryclevgp]
date: 2026-12-07
code: ['#4314']
scope:
  - .claude/skills/gp-design/**
  - .claude/skills/build-shape/**
supersedes: [2026-11-17-gp-design-draws-with-real-styleguide-components.md]
superseded_by:
---

# gp-design is the one design pipeline and draws only with the real styleguide components

## Decision

gp-design is the only skill that draws UX options or a design. Its
prototypes are TSX flow files that import the components from
`packages/styleguide`, bundled with esbuild and styled by gp-webapp's
`app/globals.css`. The phone is a 375 x 812 element on the page, not an
iframe; desktop is the same flow at full width. No CSS copy of a component is
used to draw a design page. build-shape's UX mode uses gp-design's
`option_section.py`.

## Context

The 2026-11-17 record made gp-design draw with the real components but kept
`ux-review-options` alive with its hand-copied `gp-ui.css`, because that skill
had its own owner. Two pipelines meant two ways to drift. With the team's
approval, `ux-review-options` is folded into gp-design and deleted, which is
the merge that record named in "Revisit if".

## Alternatives rejected

- Keep both pipelines: `gp-ui.css` keeps drifting from the styleguide, and
  reviewers see two kinds of design page.
- Fix `gp-ui.css`: fixes one block and leaves the rest free to drift.
- Real components in an iframe: Vercel comments can't reach inside it.
- Build the prototype in gp-webapp: a branch and preview deploy per run.

## Revisit if

A one-design mode that builds in gp-webapp as a PR lands.
