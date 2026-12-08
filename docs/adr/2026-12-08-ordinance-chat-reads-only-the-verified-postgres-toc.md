---
title: Ordinance chat reads only the verified Postgres TOC
status: active
decided_by: [swain]
date: 2026-12-08
code: ['#4335']
scope:
  - packages/gp-api/src/chats/general/ordinance-flow/services/ordinanceFlowTools.service.ts
  - .github/workflows/release.yml
supersedes: ['2026-12-07-ordinance-chat-reads-the-postgres-toc.md']
superseded_by:
---

# Ordinance chat reads only the verified Postgres TOC

## Decision

Read the source fields and ordered `OrdinanceCodeTocEntry` rows from the
same snapshot of the verified `OrdinanceCodeRecord`. Omit `toc` when there
are no entries. Remove the marker check, the S3 and `AgentRun` read fallback,
and the pre-deploy reconciler. Verified product data should not depend on
operational artifacts that can be pruned.

An explicitly selected release SHA must still contain
[the atomic TOC writer](2026-12-07-municipal-code-toc-belongs-to-the-record.md)
and be on the workflow commit's ancestry, even with `force`. The writer,
source provenance, artifact retention, and ordinance drafts are unchanged.

## Context

The prior decision used a temporary fallback while the reconciler verified
parity with the legacy artifacts. Before merging the removal, require
separate release evidence from dev and prod that the marker-aware reader
is serving, the cutover verified parity, and `municipal-code-toc-v1` exists.
A green deployment alone does not prove parity.

## Alternatives rejected

- **Keep the fallback and reconciler after parity.** Keeps chat coupled to
  artifacts and release-time repair even though the writer maintains the TOC.
- **Allow a pre-writer rollback.** An old writer could change the verified
  source without replacing its TOC, invalidating the projection.
