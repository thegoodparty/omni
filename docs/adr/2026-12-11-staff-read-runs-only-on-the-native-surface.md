---
title: Staff read agent runs on the native surface only
status: active
decided_by: [swain]
date: 2026-12-11
code: ['#4483']
scope:
  - packages/gp-admin/src/app/dashboard/agent-runs/**
  - packages/gp-admin/src/app/dashboard/background-agent-runs/**
  - packages/gp-api/src/admin/agentRuns/**
  - packages/gp-api/src/admin/backgroundAgentRuns/**
  - packages/contracts/src/agentRuns/**
supersedes: []
---

# Staff read agent runs on the native surface only

## Decision

One staff run surface: gp-admin's "Agent Run" page over gp-api's
`admin/background-agent-runs`, which reads `agent_run` and its `AgentMessage`
rows. The legacy `admin/agent-runs` endpoints and the gp-admin page built on
them are gone, along with the contracts in `agentRuns/`.

The one capability that page carried and product work still needs — retrying a
failed `compliance_setup` run — moves to that page's detail view and calls the
campaign-scoped
`POST /v1/campaigns/tcr-compliance/admin/:campaignId/agent-runs/:runId/retry`.
That route already owned the dispatch gate, so staff retry stays a product
decision rather than a second execution path. Nothing else is retried from
staff tooling.

Reading is not the same as keep-or-delete. `experiment_run` stays as the
historical reporting table and `staff_agent_history.archived_run` stays as the
staff snapshot, per
[retain the legacy run table](2026-12-08-retain-the-legacy-run-table-for-reporting.md)
and
[the private archive decision](2026-12-07-historical-agent-runs-live-in-a-private-staff-archive.md).
`complianceRuns.util.ts` keeps resolving a saved filing run ID across both
stores for the 10DLC report and status page, and the product gates keep their
bounded evidence tables.

## Context

The dual-engine cutover left two staff run pages side by side: the native
`AgentRun` surface and the retired engine's `ExperimentRun` surface. The second
existed to read history the migration could not reshape, so it carried the
retired model's vocabulary into the admin app — experiment types, cost,
`AWAITING_RESUME`, S3 artifacts and conversation logs.

Most of that was redundant. What was not, and what this decision costs, is the
archive: a run that exists only in `staff_agent_history.archived_run` can no
longer be opened in gp-admin, so its saved artifact, conversation log, error,
stage and cost are reachable only through an operator with database and S3
access. The 10DLC status page states that on the row instead of linking to a
detail page that would answer not-found. This narrows the staff-access promise
in [the private archive decision](2026-12-07-historical-agent-runs-live-in-a-private-staff-archive.md);
that record's data-retention decisions stand unchanged.

## Alternatives rejected

- **Keep the page read-only over the archive.** It renders a retired engine's
  shape from a table no application code may write, so it can only ever go
  staler, and it doubles the surfaces a future change has to update.
- **Retry from the native admin surface.** `admin/background-agent-runs` is
  read-only on purpose: re-running any agent from staff tooling would bypass the
  dispatcher's per-product gates. Only the compliance route re-checks payment,
  filing state, Peerly claims and the CV hold.

## Revisit if

Staff need to read historical runs that the archive holds and the native table
does not, and no product row carries the evidence they need.
