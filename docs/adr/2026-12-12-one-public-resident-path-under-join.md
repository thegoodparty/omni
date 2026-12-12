---
title: `/join/<officeSlug>` is the only public resident path; every other resident page lives under `/resident`
status: active
decided_by: [swain]
date: 2026-12-12
code: ['#4502']
scope:
  - packages/gp-webapp/app/join/**
  - packages/gp-webapp/app/resident/**
  - packages/gp-webapp/app/shared/auth/publicPaths.ts
supersedes: []
superseded_by:
---

# `/join/<officeSlug>` is the only public resident path; every other resident page lives under `/resident`

## Decision

`PUBLIC_PATH_PREFIXES` carries `/join` and not `/resident`. A prefix matches
itself and its children, so everything under `/join` is served to a visitor with
no session, while everything under `/resident` is authenticated by default
because it is absent from the list.

So there is exactly one public resident path, the office landing page at
`/join/<officeSlug>`, and it never writes: opening the link joins nobody. The
sign-up form is revealed on that page by pressing Join, and the membership is
written by `POST /v1/resident-join` from that page once Clerk has a session. The
resident's onboarding — address and consent today, the voter-file match next —
is `/resident/setup/<officeSlug>`, and their shell stays `/resident/<officeSlug>`.

## Context

The first version of the resident flow put the sign-up form and the done page
under `/join/<officeSlug>/start` and `/join/<officeSlug>/done`, and the
address-and-consent step under `/join/<officeSlug>/address`. All of them were
public, because they sat under a public prefix — the last one protected only by
the redirect its own page performed after reading the session.

Many more resident pages are coming (a match, questions, a message thread), and
each one would have had to be individually noticed and kept out of a public
prefix. One missing redirect makes a resident's page readable by anyone with the
link. Inverting the default costs one extra directory and closes the whole class:
a page is public only by being explicitly listed.

A step in the URL was also wrong for the address step. The steps are one task
with one answer each, and the next one lands on the same page; a resident who
finished it is forwarded on, which keeps the flow resumable without encoding the
step in the path. The route is one page with a step model behind it, so adding
the match does not add a route.

The join itself was deliberately taken out of the URL entirely. The previous
`/start` and `/done` pages meant a signed-in visitor could be sent to `/done` by
a link and have a membership written on their behalf; a page whose visit is the
write is exactly what makes a link unsafe to forward. The only state that
crosses Clerk's Google redirect is a `sessionStorage` marker the landing page
itself wrote when its own Join button was pressed, so a crafted URL cannot join
anybody.

## Alternatives rejected

- **A `?join=1` query on the landing page.** A crafted link would join a visitor
  who pressed nothing — the same failure in a smaller box.
- **Keep the step pages under `/join` and gate each one.** Every future resident
  page repeats the same audit, and one forgotten redirect is a public page
  holding a resident's address.
- **A step in the `/resident/setup/<officeSlug>` path.** The steps share an
  answer store and a gate; a path per step means the same three checks written
  again per step, and a URL that can be reached out of order.
- **Authenticating `/resident` with an explicit prefix entry.** The list is
  public paths; adding one for a private tree reads as permission and would
  reverse on the next edit.

## Revisit if

A resident surface has to work before the resident has an account (a
one-click unsubscribe from an email, say). That is a public path, and it should
be listed and named as its own exception rather than widening `/resident`.
