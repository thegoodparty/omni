---
title: The number of `'use client'` files is not a gate
status: active
decided_by: [swain]
date: 2026-12-13
code: ['#4517']
scope:
  - packages/gp-webapp/app/**
  - packages/gp-webapp/scripts/**
  - .github/workflows/gp-webapp.yml
supersedes: []
superseded_by:
---

# The number of `'use client'` files is not a gate

## Decision

Nothing in CI counts `'use client'` files. A client component is an ordinary
choice, made per component on what it needs: state, effects, event handlers,
React Query, the browser. A component that needs none of those stays a server
component because that is the simpler thing to write, not because a counter is
watching.

## Context

`check:use-client` counted the files whose first line is the directive and
failed above a committed baseline, so every new client component either had to
be justified in the baseline's comment log or paid for by deleting one
somewhere else. That log is 537 lines of a 620-line script.

The number it guarded only ever moves up, and most of the log is merge
reconciliation between two branches that raised the ratchet from bases the
other had already left. Nothing in the file records a client component that
was avoided; it records a hunk of prose in every PR that added one.

Client components are the normal shape for an interactive surface in this app.
The failures we have actually had are on the server render side. On 2026-11-04
the priority page waited on its read before it could paint, the reloads piled
up, and it froze every gp-api server (post-mortem "Statewide read freeze"). That
failure keeps its own guard, `check:server-fetch`, which points at a mechanism:
a server render doing work the browser should have done, where one slow call
takes the whole page down.

## Alternatives rejected

- **Keep the ratchet and raise the baseline each time.** That is what it did for
  five months. The behaviour it reliably produced was a diff hunk, and it taught
  agents to hide a directive rather than ask whether the component should be a
  client one.
- **Swap the count for a bundle-size budget.** Closer to the real cost, but a
  budget over a Turbopack build is a slow, noisy signal, and a genuinely
  interactive component fails it for being used rather than for being wrong.
- **Keep it warning-only.** A check that cannot fail is a comment, and the
  guiding rule already has a home in `docs/state-management.md`.

## Revisit if

Client components become a bundle-size problem we can measure, and someone has
a budget that names a number rather than a file count.
