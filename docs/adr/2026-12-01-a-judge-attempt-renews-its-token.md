---
title: A judge attempt renews its test user's token rather than reusing one forever
status: active
decided_by: [agent]
date: 2026-12-01
code: ['#4149']
scope:
  - packages/judge/src/arm.ts
  - packages/test-users/src/createTestUser.ts
  - packages/test-users/src/clerk.ts
supersedes: []
superseded_by:
---

# A judge attempt renews its test user's token rather than reusing one forever

## Decision

`createTestUser` mints its API token from a Clerk **backend session** and keeps
the session id on the returned `TestUser`. The judge's arm renews that token from
the same session (`renewTestUserToken`) whenever it has fewer than five minutes
left, from a request interceptor on the client every call already goes through.
An attempt that finishes inside the token's hour spends no Clerk call; one that
outlives it signs the same account in again, in place.

## Context

The token lives one hour, and a judge attempt polls one background agent run for
up to an hour, from a token minted before the run started. On run 46622903639
(Briefing #4143) a 64-minute agent step meant every poll after the hour was
rejected 401 as an unauthorized user, losing 8 of 15 candidate attempts. The
failure looks like an auth bug and is really a clock.

Not a second session, and not a re-POST: a new session is a second identity for
gp-api to JIT-provision (the provisioning race `test-users/AGENTS.md` is built
around), and re-POSTing on a failed poll would start a second paid agent run.
Whole-lifetime renewal in the test user rather than the judge keeps the rule next
to the thing that owns the token.

## Alternatives rejected

- **A longer token at creation.** Buys a bigger constant, not a fix, and a
  background agent's duration is the arm's, not the harness's; Clerk caps the
  lifetime anyway.
- **Renew before every request.** One Clerk call per poll, against an
  instance-wide budget of 100 req/10s shared with every e2e run.
- **Renew inside `runAgentThroughRoutes`.** It has a transport, not a user; the
  arm already owns the identity, the session and the client.

## Revisit if

A run's budget grows past what one renewal covers, or Clerk stops allowing a
token to be minted from an existing backend session.
