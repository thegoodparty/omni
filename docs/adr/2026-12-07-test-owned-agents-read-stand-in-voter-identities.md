---
title: Test-owned organizations' agents read stand-in voter identities
status: active
decided_by: [dealvz]
date: 2026-12-07
code: ['#4305']
scope:
  - packages/gp-api/src/peopleDb/query/fakeIdentities.ts
  - packages/gp-api/src/peopleDb/query/peopleDataQuery.ts
  - packages/gp-api/src/peopleDb/services/peopleDataset.service.ts
supersedes: []
superseded_by:
---

# Test-owned organizations' agents read stand-in voter identities

## Decision

This narrows
[the shared people-data read](2026-12-03-agents-share-scoped-people-data-tools.md)
for one case. When an organization's owner is a synthetic test user
(`isTestUser`), `query_people_data` replaces first name, last name, street
line, cell phone and landline with made-up values inside the scoped
projection, before the model's SELECT runs. Every other column stays real.
The stand-in is a hash of the real value into a small built-in list, so the
same value gets the same stand-in on every read, and phones fall in the
fictional 555-0100 to 555-0199 range. Because the swap happens under the
model's statement, its WHERE, GROUP BY and ORDER BY only ever see stand-ins.
The check reads the organization's owner on the server, never anything the
request or the model sends. Staff accounts and every real organization are
unchanged.

## Context

This repo is public. Eval test users are bound to real districts, and gp-api
dev reads the real voter file, so a case that asks about voters can put real
names, home addresses and phone numbers into a reply. The grader quotes
replies as evidence, and that evidence lands in public PR comments, job logs
and CI artifacts.

## Alternatives rejected

- Hide the identifying columns for test users: the assistant would say it
  cannot see names in tests while real users get names, so evals would stop
  covering how it presents individual voters.
- Replace values in the result rows after the read: filters, groups and sort
  order would still run on the real values, so a name the model was shown
  would not find its row again and grouped results would split on collisions.
- Treat test-mode organizations as test-owned: their owners are staff, who
  dogfood real flows and must keep seeing real data.

## Revisit if

Evals move to a district or warehouse with no real voter records, or another
agent tool starts returning individual voter fields.
