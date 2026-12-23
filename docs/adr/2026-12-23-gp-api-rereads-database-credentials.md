---
title: gp-api tasks re-read their database credentials from the secret
status: active
decided_by: [agent]
date: 2026-12-23
code: ['#4742']
scope:
  - packages/gp-api/src/prisma/**
  - packages/gp-api/src/electionDb/**
  - packages/gp-api/src/jobs/**
  - packages/gp-api/src/polls/**
  - packages/gp-api/src/admin/jobDeadLetters/**
  - packages/gp-api/deploy/**
supersedes: []
superseded_by:
---

# gp-api tasks re-read their database credentials from the secret

## Decision

Dev and prod gp-api tasks hold `DATABASE_SECRET_ARN`, their `GP_API_<ENV>`
secret's ARN, and the task role may `GetSecretValue` on it. Running tasks
re-read `DB_PASSWORD` and `ELECTION_DATABASE_URL` on a 30-second timer and
immediately on a Prisma P1000 authentication failure. The Prisma clients
rebuild their pools and retry reads with the refreshed credential; pg-boss,
the queue reporter and the poll export pool take the password per new
connection. Previews get neither the ARN nor the grant and keep the
credentials injected at task start.

## Context

On 2026-12-23 rotating the `gpuser` password at 21:57:33Z made every new
database connection from the four running tasks fail until ECS replaced them
(108 race 500s and 202 500s across 11 endpoints). Tasks resolved the secret
only at task start and their role could not re-read it. The earlier ADR
`2026-11-02-gp-api-pulumi-reads-no-gp-api-secret.md` still holds: Pulumi reads
no secret value and manages no cluster password.

## Alternatives rejected

- **RDS-managed master password without client refresh.** The 2026-11-02 ADR
  rejected this because running tasks would fail new connections after each
  rotation. With tasks now re-reading the secret, that objection is gone, but
  switching the existing cluster to managed rotation is a separate cutover.
- **Roll only on the rotation runbook.** A rolling restart still leaves old
  tasks serving with the old password until they drain, which is the outage
  window this fixes.
- **Read the secret value in Pulumi.** It puts the password in state and makes
  PR previews need `GetSecretValue`, reversing the 2026-11-02 ADR.

## Revisit if

RDS-managed rotation is enabled: tasks already re-read the secret, so the
client side needs no further change.
