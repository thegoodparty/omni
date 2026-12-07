# Legacy run archive

`experiment_run` holds read-only run history. `AgentRun` is the source of truth
for new runs.

## Key files

| Path                                 | What                                                                                           |
| ------------------------------------ | ---------------------------------------------------------------------------------------------- |
| `agentExperiments.module.ts`         | Provides and exports `ExperimentRunsService`                                                   |
| `services/experimentRuns.service.ts` | `ExperimentRunsService`, a `createPrismaBase(MODELS.ExperimentRun)` with no methods of its own |

## Readers

- `src/admin/agentRuns/` lists and shows staff run history. Its retry wrapper
  can resolve a failed archive ID to queue a new compliance run.
- `src/shared/util/complianceRuns.util.ts` resolves an existing filing's
  `TcrCompliance.agenticRunId` in both run tables for the staff status page and
  nightly 10DLC report.
- Meetings, community issues and ordinance sourcing still read linked failure,
  signup completion and cooldown evidence, respectively. Their module docs
  define what must survive once those reads are removed.

The [backfill code](../deployBackfills/runDeployBackfills.ts) still depends on
the archive; remove that dependency before dropping the table. Staff history
and some product rows still point to artifacts in S3, so dropping the table
does not make those objects disposable. New uploads such as agenda packets
use a separate S3 input store.

## Before dropping the archive

Confirm the staff export and remove archive readers before dropping the table,
its enum and provenance FKs (`meeting_briefing`, `meeting_resource_location`,
`user_agenda_upload`, `ordinance_code_record`). See the
[compatibility guards](../../prisma/AGENTS.md#legacy-run-compatibility) for
triggers that must be removed or narrowed in the schema migration.
