---
title: Municipal code TOC entries belong to the verified code record
status: active
decided_by: [swain]
date: 2026-12-07
code: ['#4324']
scope:
  - packages/gp-api/prisma/schema/ordinanceCode*.prisma
  - packages/gp-api/src/ordinances/services/ordinanceCodePersist.service.ts
---

# Municipal code TOC entries belong to the verified code record

## Decision

Store municipal code TOC entries under `OrdinanceCodeRecord`. Use the record
ID and zero-based ordinal as the primary key: section numbers can be absent
or repeated and do not determine the artifact's order. Deleting the record
deletes its entries. This is the sourced code, not an ordinance draft.

The native writer replaces the entries and stamps `tocSourceRunId` in the
same locked transaction that accepts a new code record result. Even an
accepted result without a TOC has a stamp. Replays and rejected results do
not change the projection. The stamp is evidence of the source that was
projected, not a foreign key to run history.

## Context

Drafting chat reads the TOC of the municipality's verified code. That TOC
needs a product home separate from either engine's operational artifacts.
The additive release keeps the dual reader and existing provenance links
from [the sourcing ADR](2026-12-02-ordinance-agent-runs-on-gp-api.md).
During a rolling deploy or rollback, a previous writer can replace the
record's source without replacing its entries. Neither a non-null stamp nor
a matching dispatch timestamp proves the entries are current. A later
release must reconcile against the artifact source the record actually
names, after previous writers drain and before switching the reader.
Missing or ambiguous source provenance is not a match.

## Alternatives rejected

- **Keep the TOC only in run artifacts.** Drafting would keep depending on
  operational run history and S3 access for already verified product data.
- **Use a JSON column or key by section number.** The shape is known, and a
  section number is neither a unique key nor a reliable ordering key.
