---
title: The ordinance sourcing agent runs on gp-api and its record reads either engine's run
status: active
decided_by: [swain]
date: 2026-12-01
code: ['#4142']
scope:
  - packages/gp-api/prisma/schema/ordinanceCodeRecord.prisma
  - packages/gp-api/src/ordinances/**
  - packages/gp-api/src/chats/general/ordinance-flow/services/ordinanceFlowTools.service.ts
---

# The ordinance sourcing agent runs on gp-api, and its record reads either engine's run

## Decision

`find_existing_ordinances` moves onto gp-api's own agent, and the product keeps
reading one table. `OrdinanceCodeRecord` stays the product's own record; its
provenance becomes either engine's: a new nullable `agentRunId` sits beside the
existing nullable `experimentRunId`, and `artifactBucket`/`artifactKey` become
nullable so a gp-api run — whose artifact is the `AgentRun` row's own JSON —
writes no S3 pointer and no `ExperimentRun` shim. Every reader asks the record
which engine wrote it, so the chat tool's table-of-contents read and the REST
endpoint work across a flip and a rollback alike. The additive half of this
schema — the nullable `agentRunId`, the nullable pointer pairs and the readers
that cope with either shape — landed a deploy ahead in
[#4145](https://github.com/thegoodparty/omni/pull/4145)
(`2026-12-01-agent-migration-schema-lands-a-deploy-ahead.md`); this PR is the
code half and carries no migration.

The dispatch gates and the refresh selection read **both** tables by org and
agent name. That is the ADR-2026-11-25 requirement, and here it is what makes a
revert safe: the signup hook and the 60-day cron ask "does this org already
have a run", and a one-table reader would find nothing after a revert and
dispatch a duplicate paid run.

The guard set is unchanged and engine-agnostic, because a flip must change
nothing about what lands in the table: the per-org advisory transaction lock,
the same-run replay no-op, the older-run-wins guard (now comparing dispatch
times across both engines' links), never-regress on `found: false`, and the
`verifiedAt` clamp to now.

A record can carry **both** links at once. A revert deploys the previous build,
which writes `experimentRunId` and knows nothing of `agentRunId`, so the old
agent link stays set. Every read therefore treats the pair as two candidate
provenances and takes the later dispatch, and every write clears the other
engine's link so the record points at exactly one run. Without that, a
roll-forward would let the older-run guard compare against a stale agent run
while the TOC read served the newer S3 artifact, and a late replay of the stale
run would satisfy the replay guard as though it were the record's own.

This engine has no workspace and no upload channel, so the artifact's
`code_capture` kit is retired for new runs, honestly: the field stays in the
contract at `{saved: false, files: []}` with a note, and the output schema
refuses a claimed capture. The `code_source` pointer, the optional `toc` and
`verified_evidence` are the retrieval path. The PMF manifest and instruction
stay in `packages/runbooks/experiments/` until teardown, because the judge's
base arm reads them while this PR is open.

## Context

The PMF Engine published the artifact to S3 and the record kept the
coordinates; the chat tool re-read S3 for the TOC. A gp-api run has no S3
object, and the FK shape (`experimentRunId` `SetNull`) was the only provenance
column, so an artifact-shape decision was unavoidable. Two candidate designs
lost: a synthetic `ExperimentRun` per gp-api run (a shim whose only purpose was
to satisfy a FK), and publishing to S3 from `onArtifact` (a write grant this
engine does not need, for a field only the TOC read used).

The access kit was the other casualty. It existed to hand a future agent
already-fetched files, page snapshots and Municode TOC JSON, all uploaded from
a workspace. Nothing consumes it — no gp-api or gp-webapp code reads
`code_capture` — and this engine cannot produce it.

## Alternatives rejected

- **Keep `experimentRunId` NOT NULL and write an `ExperimentRun` shim.** A row
  that exists only to satisfy a foreign key, on a table the PMF Engine's sweep
  and admin surface also read.
- **Clear the other link with a one-off backfill instead of in the write.** It
  fixes rows at one moment and leaves the next revert-era write to recreate the
  two-link state.
- **Publish the gp-api artifact to S3 in `onArtifact`.** A bucket write on a
  path that only served the TOC read, which now reads the run row instead.
- **A separate gp-api record model.** Two tables for one product concept, and
  the endpoint and chat tool would each need to pick one.
- **Readers that switch tables on `runsOnGpApi`.** Atomic flip, unsafe revert —
  the failure ADR-2026-11-25 exists to prevent.

## Revisit if

`code_capture` gains a consumer that needs files, or a second engine needs to
read the artifact the first one stored.
