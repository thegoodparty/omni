# Agent Experiments

`experiment_run` is the retired engine's run table. Nothing here dispatches,
resumes or writes: the table is read-only history.

## What is left

| Path                                 | What                                                                                           |
| ------------------------------------ | ---------------------------------------------------------------------------------------------- |
| `agentExperiments.module.ts`         | Provides and exports `ExperimentRunsService`                                                   |
| `services/experimentRuns.service.ts` | `ExperimentRunsService`, a `createPrismaBase(MODELS.ExperimentRun)` with no methods of its own |

## Who reads it

Only staff history and the product rows that still name a run of it:

- `src/admin/agentRuns/` — the staff run console (`GET /v1/admin/agent-runs`,
  `GET /v1/admin/agent-runs/:runId`). Its M2M retry wrapper can read a failed
  historical compliance run to start native resubmission, never PMF work.
- `src/shared/util/complianceRuns.util.ts` — the nightly 10DLC report and the
  staff status surface resolve `TcrCompliance.agenticRunId` in both tables,
  because a pointer set before the migration names the old one.
- `src/meetings/services/userAgendaUpload.service.ts` — an upload row that names
  an `experiment_run` settles from its own refusal reason and the briefing row
  for that office and date, not from the run.

Every write path is gone. `deploy/index.ts` no longer configures a dispatch
queue, and the SQS consumer has no result inbox for this table.

## Dropping it

The table, its enum and the four nullable provenance columns that reference it
(`meeting_briefing.experiment_run_id`, `meeting_resource_location`,
`user_agenda_upload`, `ordinance_code_record`) drop in their own PR, once the
staff export of the history is done. First drop
`ordinance_code_record_source_run_created_at` on `ordinance_code_record` and
its function `set_ordinance_source_run_created_at()`: it looks up PMF provenance
for mixed-version writers. The native writer sets the timestamp itself.
