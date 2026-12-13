import { Alert } from './alerts.types'

/**
 * The Databricks Lakeflow Connect CDC path into gp-api's Aurora clusters:
 * the replication slot, the replication NLB and its IP-sync Lambda
 * (components/databricks-replication.ts).
 *
 * Only the prod stack provisions alerting, so the dev rules are pinned to dev's
 * resources by name, as `clerk-dev-user-cap-headroom` is. They carry
 * `environment = prod` and route like every other rule.
 *
 * Every rule reads CloudWatch in 5-minute periods. A missing metric is
 * healthy (`noDataState: OK` in grafana.ts): the slot metrics have no useful
 * value on a cluster with no slot, and the Lambda publishes no `Errors` while
 * it is not invoked. A query that cannot run keeps the last real answer
 * (`execErrState: KeepLast`), because a CloudWatch throttle says nothing about
 * the slot. `alerting-rule-evaluations-failing` reports a broken query path.
 *
 * The Databricks side (pipeline state, the event log) is not here. Grafana
 * reads it through Infinity, and those rules are defined with it.
 */

type ReplicationEnv = 'dev' | 'prod'

/** The Aurora cluster each environment's slot lives on. */
const CLUSTER: Record<ReplicationEnv, string> = {
  dev: 'gp-api-db',
  prod: 'gp-api-db-prod',
}

/**
 * Each cluster's CDC parameter group, as named in `cdcParameterGroupName` and
 * `cdcDevParameterGroup` in deploy/index.ts.
 */
const PARAMETER_GROUP: Record<ReplicationEnv, string> = {
  dev: 'gp-api-db-dev-cdc',
  prod: 'gp-api-db-prod-cdc',
}

/**
 * Half of each cluster's `max_slot_wal_keep_size`, in bytes.
 * `OldestReplicationSlotLag` is in bytes. Dev's cap is 10 GiB. Prod's cap is
 * set to 20 GiB before its slot is created (gp-api-cdc plan, step 6.2); until
 * then prod has no slot and this rule reads no data.
 */
const GIB = 1024 ** 3
const SLOT_LAG_THRESHOLD: Record<ReplicationEnv, number> = {
  dev: 5 * GIB,
  prod: 10 * GIB,
}

/**
 * The replication NLB's CloudWatch dimensions. They carry the AWS-generated
 * suffix of each ARN, so they change if the NLB or target group is replaced.
 */
const NLB: Partial<
  Record<ReplicationEnv, { LoadBalancer: string; TargetGroup: string }>
> = {
  dev: {
    LoadBalancer: 'net/gp-api-db-dev-replication/0b9a927dd8f68691',
    TargetGroup: 'targetgroup/gp-api-db-dev-replication/5953425e2b5842e6',
  },
  prod: {
    LoadBalancer: 'net/gp-api-db-prod-replication/67adec702d0ff070',
    TargetGroup: 'targetgroup/gp-api-db-prod-replication/4de8c5a0ddeefbe9',
  },
}

const RUNBOOK =
  'Runbook: packages/gp-api/deploy/databricks/lakeflow/ and the gp-api CDC section of the gp-terraform-dataplatform README.'

const slotLagAlert = (env: ReplicationEnv): Alert => ({
  slug: `cdc-${env}-replication-slot-lag`,
  name: `[Data] gp-api ${env} CDC replication slot is retaining too much WAL`,
  type: 'cloudwatch',
  cloudwatchNamespace: 'AWS/RDS',
  expr: 'OldestReplicationSlotLag',
  // The cluster's writer, not an instance id, so the rule follows a failover.
  cloudwatchDimensions: {
    DBClusterIdentifier: [CLUSTER[env]],
    Role: ['WRITER'],
  },
  cloudwatchStatistic: 'Maximum',
  threshold: SLOT_LAG_THRESHOLD[env],
  for: '30m',
  execErrState: 'KeepLast',
  timeRangeSeconds: 3600,
  message: [
    `The \`databricks_lakeflow\` slot on \`${CLUSTER[env]}\` retains more than half of \`max_slot_wal_keep_size\`. When it reaches the cap, Aurora invalidates the slot and the Databricks pipeline \`gp-api-${env}-cdc\` needs a full refresh of every table.`,
    `Check the pipeline first: in Databricks, open \`gp-api-${env}-cdc\` and read its state and latest update. A stopped or failing pipeline leaves the slot inactive, and WAL then grows at the cluster's write rate. On the database, \`SELECT slot_name, active, pg_size_pretty(pg_wal_lsn_diff(pg_current_wal_lsn(), restart_lsn)) FROM pg_replication_slots\` shows the slot and what it retains.`,
    `If the pipeline cannot be fixed before the cap, raise \`max_slot_wal_keep_size\` in the \`${PARAMETER_GROUP[env]}\` parameter group (it is dynamic). Do not drop the slot unless the pipeline is being removed.`,
    RUNBOOK,
  ].join('\n\n'),
})

const nlbHealthAlert = (
  env: ReplicationEnv,
  dims: { LoadBalancer: string; TargetGroup: string },
): Alert => ({
  slug: `cdc-${env}-replication-nlb-no-healthy-target`,
  name: `[Data] gp-api ${env} CDC replication NLB has no healthy target`,
  type: 'cloudwatch',
  cloudwatchNamespace: 'AWS/NetworkELB',
  expr: 'HealthyHostCount',
  cloudwatchDimensions: {
    LoadBalancer: [dims.LoadBalancer],
    TargetGroup: [dims.TargetGroup],
  },
  cloudwatchStatistic: 'Minimum',
  threshold: 1,
  thresholdType: 'lt',
  for: '10m',
  execErrState: 'KeepLast',
  timeRangeSeconds: 1800,
  message: [
    `The replication NLB \`gp-api-db-${env}-replication\` has had no healthy target for 10 minutes, so the Databricks pipeline \`gp-api-${env}-cdc\` cannot reach Postgres. The slot retains WAL until it reconnects.`,
    `The target should be the private IP of \`${CLUSTER[env]}\`'s writer. The Lambda \`gp-api-db-${env}-replication-ip-sync\` sets it every 5 minutes. Compare \`aws elbv2 describe-target-health\` on the target group with the writer's IP, then read the Lambda's logs. After a writer replacement the target catches up within 5 minutes; longer means the Lambda is failing. Invoking the Lambda by hand re-registers the target.`,
    RUNBOOK,
  ].join('\n\n'),
})

const ipSyncErrorsAlert = (env: ReplicationEnv): Alert => ({
  slug: `cdc-${env}-replication-ip-sync-errors`,
  name: `[Data] gp-api ${env} CDC replication IP-sync Lambda is failing`,
  type: 'cloudwatch',
  cloudwatchNamespace: 'AWS/Lambda',
  expr: 'Errors',
  cloudwatchDimensions: {
    FunctionName: [`gp-api-db-${env}-replication-ip-sync`],
  },
  cloudwatchStatistic: 'Sum',
  threshold: 0,
  // CloudWatch sums errors in 5-minute buckets, and the Lambda runs about
  // once per bucket. `for: 10m` needs errors in the buckets of three
  // evaluations in a row, so one failed run does not page. A run that fails
  // only now and then may not page either; that is acceptable while the
  // writer IP is stable.
  for: '10m',
  execErrState: 'KeepLast',
  timeRangeSeconds: 900,
  message: [
    `The Lambda \`gp-api-db-${env}-replication-ip-sync\` has kept failing for about 15 minutes. While the writer's IP is stable, nothing breaks yet. After the next writer replacement, the replication NLB will point at the wrong IP and the Databricks pipeline \`gp-api-${env}-cdc\` will stop.`,
    "Read the Lambda's CloudWatch log group for the error. A DNS failure or an `elasticloadbalancing` access error is the usual cause.",
    RUNBOOK,
  ].join('\n\n'),
})

const ENVS: ReplicationEnv[] = ['dev', 'prod']

export const replicationAlerts: Alert[] = ENVS.flatMap((env) => {
  const nlb = NLB[env]
  return [
    slotLagAlert(env),
    ...(nlb ? [nlbHealthAlert(env, nlb)] : []),
    ipSyncErrorsAlert(env),
  ]
})
