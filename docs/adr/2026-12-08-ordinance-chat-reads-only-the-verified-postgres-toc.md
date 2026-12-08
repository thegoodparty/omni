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
parity with the legacy artifacts. On December 8, release `41941b54da` served
the marker-aware reader in both environments. The reconciler verified 1,048
records in [dev](https://github.com/thegoodparty/omni/actions/runs/47965084465/job/147150528594)
and 2,599 in [prod](https://github.com/thegoodparty/omni/actions/runs/47965084465/job/147158751248).
Both reported zero incomplete records and exited successfully after writing
`municipal-code-toc-v1`.

## Alternatives rejected

- **Keep the fallback and reconciler after parity.** Keeps chat coupled to
  artifacts and release-time repair even though the writer maintains the TOC.
- **Allow a pre-writer rollback.** An old writer could change the verified
  source without replacing its TOC, invalidating the projection.
