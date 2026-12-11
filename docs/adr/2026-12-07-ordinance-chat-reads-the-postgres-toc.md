---
title: Ordinance chat reads the verified code record's Postgres TOC
status: superseded
decided_by: [swain]
date: 2026-12-07
code: ['#4330']
scope:
  - packages/gp-api/src/chats/general/ordinance-flow/services/ordinanceFlowTools.service.ts
  - packages/gp-api/src/ordinances/deploy/**
  - .github/workflows/release.yml
superseded_by: 2026-12-08-ordinance-chat-reads-only-the-verified-postgres-toc.md
---

# Ordinance chat reads the verified code record's Postgres TOC

## Decision

Until `municipal-code-toc-v1` exists in the environment's database, keep
reading the legacy S3 or native `AgentRun` artifact. After the marker, use the
ordered TOC children of the verified municipal-code record from the same
snapshot as its source fields. Replace only the dual-store TOC read policy in
[the ordinance sourcing decision](2026-12-02-ordinance-agent-runs-on-gp-api.md).
The sourcing engine, dispatch evidence, provenance, retained buckets and staff
history are unchanged. Only section titles and optional numbers are projected,
not the rest of the artifact or any ordinance draft.

Try to verify the product projection before Pulumi in each serialized dev
and prod release. On the first transition, a completed deployment must be
serving and all tasks still active or able to start must contain
[the additive writer](2026-12-07-municipal-code-toc-belongs-to-the-record.md).
Match each record to its exact source and copy or verify the ordered entries
under the writer's lock, even for stamped rows. A valid artifact without a TOC
resolves to empty; a missing, unreadable, invalid or mismatched legacy artifact
does not. With both run links and both S3 pointers gone, a row with no entries
already matches the fallback's no-TOC result. Preserve native entries if the
exact stamped source was observed before pruning. A nonempty preexisting
projection with no source to prove it stays untouched and blocks the marker:
an older native writer could have advanced the source without updating the
stamp before the current run was pruned.

Write the marker only after verifying coverage. Failure warns and leaves the
reader on artifacts, without blocking deployment. The next train retries;
operators can dispatch the current release workflow with default SHA and
`force` off instead of waiting for another push. Releases probe the marker
before checking ECS drain or reading artifacts. Remove the fallback reader,
probe and reconciler in a separate PR only after real dev and prod both
have the marker and serve the marker-aware reader.

## Context

Old workers could update the record without updating its TOC stamp during the
additive release. Without reconciliation the new reader could silently omit
or cite a prior TOC. The canonical legacy object key identifies the producing
run without querying a run table; an existing link must agree. After successful
cutover the stamp and children survive removal of provenance FKs. Run any
source-column removal only after both environments serve the DB-only reader.
Explicit historical releases must have the writer and the artifact fallback;
pre-writer SHAs could invalidate the marker and remain blocked even on `force`.
Keep reader dependencies intact for every supported rollback target.

## Alternatives rejected

- **Read Postgres with a per-record artifact fallback.** Masks incomplete
  product data; the environment switches only after full parity.
- **Make parity a required deploy step.** A lost historic artifact could stop
  unrelated repairs from reaching dev and prod, even though the current
  reader can still serve.
- **Backfill only null stamps.** A mixed-version deploy can leave a stale stamp
  or stale entries on a record whose source has since changed.
