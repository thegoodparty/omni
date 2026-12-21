import { Alert } from './alerts.types'

/**
 * The Databricks side of the gp-api CDC path: the Lakeflow Connect pipelines
 * `gp-api-<env>-cdc` and their event logs. replication-alerts.ts covers the
 * AWS side (slot, NLB, IP-sync Lambda) through CloudWatch.
 *
 * Grafana reads Databricks through the Infinity data source
 * `DATABRICKS_DATASOURCE_UID`. It signs in as the service principal
 * `sp_grafana` with OAuth client credentials and assumes the
 * `ingest_observer` role (gp-terraform-dataplatform, `roles.tf`). That role can
 * view the CDC pipelines and read the two event log tables, and nothing else.
 * The data source is created by hand, so its client secret is stored only in
 * Grafana.
 *
 * A query that cannot run pages (`execErrState: Alerting`). The usual cause is
 * an expired `sp_grafana` secret, and without the page these rules would stop
 * watching without anyone knowing.
 *
 * Only the prod stack provisions alerting. The dev rules are pinned to dev's
 * pipeline by id and carry `environment = prod`, as the replication rules do.
 */

type PipelineEnv = 'dev' | 'prod'

/** Created by hand in Grafana with this uid. See the note above. */
export const DATABRICKS_DATASOURCE_UID = 'databricks-infinity'

export const PIPELINE_ID: Record<PipelineEnv, string> = {
  dev: '58579d36-5374-4f7b-a21b-5b0fa0e260ad',
  prod: 'd375acfa-0151-4ab9-8274-a7aa5daab1e6',
}

/** The Unity Catalog schema each pipeline writes to, in the `raw` catalog. */
const SCHEMA: Record<PipelineEnv, string> = {
  dev: 'gp_api_dev',
  prod: 'gp_api',
}

/**
 * The SQL warehouse the event-log query runs on. `ingest_observer` has
 * `CAN_USE` on it. A serverless warehouse starts for each evaluation and stops
 * after its auto-stop delay, so the evaluation interval of the event-log rule
 * sets its cost.
 */
export const EVENT_LOG_WAREHOUSE_ID = '18583d8b081c6486'

/**
 * A flow that fails this many times in `FAILED_FLOW_WINDOW_HOURS` is stuck.
 * Every gp-api migration that touches a replicated table fails the table's
 * flows once, and the pipeline restarts itself and recovers, so one or two
 * failures are normal. Replayed against prod's event log for 2026-12-11 to
 * 2026-12-21, this fires only while a table was not loading.
 */
export const FAILED_FLOW_THRESHOLD = 3
export const FAILED_FLOW_WINDOW_HOURS = 6

const RUNBOOK =
  'Runbook: packages/gp-api/deploy/databricks/lakeflow/ and the gp-api CDC section of the gp-terraform-dataplatform README.'

const pipelineStateAlert = (env: PipelineEnv): Alert => ({
  slug: `cdc-${env}-pipeline-not-running`,
  name: `[Data] gp-api ${env} CDC pipeline is not running`,
  type: 'infinity',
  infinity: {
    method: 'GET',
    url: `/api/2.0/pipelines/${PIPELINE_ID[env]}`,
    // 1 when the pipeline is not RUNNING or its newest update failed.
    jsonata:
      '{"not_running": (state != "RUNNING" or latest_updates[0].state = "FAILED") ? 1 : 0}',
  },
  expr: 'not_running',
  threshold: 0,
  for: '10m',
  message: [
    `The Databricks pipeline \`gp-api-${env}-cdc\` (\`${PIPELINE_ID[env]}\`) has not been running for 10 minutes, or its latest update failed. No gp-api table in \`raw.${SCHEMA[env]}\` is loading, and the replication slot retains WAL until the pipeline reconnects.`,
    `Open the pipeline in Databricks and read the error on the latest update. A \`CANNOT_CHANGE_COLUMN_SELECTION_WITHOUT_FULL_REFRESH\` or \`UNSUPPORTED_DDL\` error needs the triggered-mode refresh procedure in the runbook. If you stopped the pipeline on purpose, silence this rule until you start it again.`,
    RUNBOOK,
  ].join('\n\n'),
})

/** The event-log query. It returns one row with one number. */
export const failedFlowsStatement = (env: PipelineEnv) =>
  [
    'select count(*) as failing_flows from (',
    '  select origin.flow_name',
    `  from raw.${SCHEMA[env]}.gp_api_cdc_event_log`,
    "  where event_type = 'flow_progress'",
    "    and details:flow_progress.status::string = 'FAILED'",
    `    and timestamp > current_timestamp() - interval ${FAILED_FLOW_WINDOW_HOURS} hours`,
    '  group by origin.flow_name',
    `  having count(*) >= ${FAILED_FLOW_THRESHOLD}`,
    ')',
  ].join('\n')

const failedFlowsAlert = (env: PipelineEnv): Alert => ({
  slug: `cdc-${env}-pipeline-flow-failing`,
  name: `[Data] gp-api ${env} CDC table keeps failing to load`,
  type: 'infinity',
  infinity: {
    method: 'POST',
    url: '/api/2.0/sql/statements',
    body: {
      warehouse_id: EVENT_LOG_WAREHOUSE_ID,
      statement: failedFlowsStatement(env),
      // Long enough for a stopped serverless warehouse to start.
      wait_timeout: '50s',
      on_wait_timeout: 'CANCEL',
    },
    jsonata: '{"failing_flows": $number(result.data_array[0][0])}',
  },
  expr: 'failing_flows',
  threshold: 0,
  for: '0m',
  // A flow stays in the count for the whole window, so the rule stays firing
  // for up to six hours after the last failure. Hourly evaluation is enough
  // to catch that, and it keeps the warehouse stopped most of the time.
  evaluationIntervalSeconds: 3600,
  message: [
    `At least one flow of the Databricks pipeline \`gp-api-${env}-cdc\` has failed ${FAILED_FLOW_THRESHOLD} or more times in ${FAILED_FLOW_WINDOW_HOURS} hours. The pipeline can show \`RUNNING\` while a table stopped loading, so the pipeline-state rule does not catch this.`,
    `Find the table and its error: \`select origin.flow_name, timestamp, error.exceptions[0].message from raw.${SCHEMA[env]}.gp_api_cdc_event_log where event_type = 'flow_progress' and details:flow_progress.status::string = 'FAILED' order by timestamp desc limit 20\`. An \`UNSUPPORTED_DDL\` error after a gp-api migration needs a full refresh of that table, with the triggered-mode refresh procedure in the runbook.`,
    RUNBOOK,
  ].join('\n\n'),
})

const ENVS: PipelineEnv[] = ['dev', 'prod']

export const pipelineAlerts: Alert[] = ENVS.flatMap((env) => [
  pipelineStateAlert(env),
  failedFlowsAlert(env),
])
