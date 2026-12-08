import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import * as aws from '@pulumi/aws'
import * as pulumi from '@pulumi/pulumi'
import * as grafana from '@pulumiverse/grafana'
import { Alert } from './alerting/alerts.types'
import { GLOBAL_ALERTS } from './alerts'
import {
  buildAlertDescription,
  buildAlertSummary,
  buildKnownCausesAnnotation,
  KNOWN_CAUSES_ANNOTATION,
} from './alerting/alert-notification'
import {
  ROUTE_EVALUATION_SECONDS,
  routeErrorAlerts,
  routeShedAlerts,
} from './alerting/route-alerts'
import { FRONTEND_ERROR_ALERTS } from './alerting/frontend-error-alerts'
import {
  EXPECTED_PROD_RECEIVERS,
  misroutedAlerts,
  PolicyTree,
  samePolicyTree,
} from './alerting/alert-routing'
import {
  provisionedAlertSlugs,
  RECORDING_RULES,
  recordingRuleExpression,
} from './alerting/provisioned-alerts'
import { personProfilesDashboardConfigJson } from './personProfilesDashboard'
import { jobsDashboardConfigJson } from './jobsDashboard'
import {
  CLOUDWATCH_DATASOURCE_UID,
  electionDbDashboardConfigJson,
  GRAFANA_CLOUDWATCH_ROLE_ARN,
} from './electionDbDashboard'

export interface GrafanaConfig {
  environment: 'dev' | 'prod'
  domain: string
}

const LOKI_DATASOURCE_UID = 'grafanacloud-logs'
const PROM_DATASOURCE_UID = 'grafanacloud-prom'
const USAGE_DATASOURCE_UID = 'grafanacloud-usage'

const datasourceConfig = {
  log: { uid: LOKI_DATASOURCE_UID, queryType: 'instant' },
  metric: { uid: PROM_DATASOURCE_UID, queryType: 'instant' },
  usage: { uid: USAGE_DATASOURCE_UID, queryType: 'instant' },
  cloudwatch: { uid: CLOUDWATCH_DATASOURCE_UID, queryType: '' },
} as const

/**
 * Where the alert filter answers, per environment.
 *
 * PROD ONLY, and that is not an omission. One Lambda serves both environments'
 * alerts — a notification carries its own `environment` label, which the
 * handler reads — so `environments/dev/alert-filter` does not exist and there
 * is no dev endpoint to point at. A dev deploy therefore skips the contact
 * point, loudly, rather than provisioning one aimed at a host that would 404.
 *
 * The path must equal the ALB listener rule's `path_pattern` in
 * prod/shared-infra (priority 25). Two places, because Pulumi and Terraform
 * own separate state and cannot share a constant; `grafana.test.ts` reads the
 * Terraform and fails if they drift, which is the only thing making the
 * duplication safe rather than merely conventional.
 */
export const ALERT_FILTER_WEBHOOK_URLS: Record<string, string> = {
  prod: 'https://ai.goodparty.org/grafana/alert-webhook',
}

/**
 * The window an alert's query fetches, as Grafana's seconds-before-now pair.
 *
 * Exported so the tests can assert the window Grafana is actually given,
 * rather than the fields it is built from.
 */
export const alertTimeRange = (alert: Alert) => {
  const offset = alert.timeRangeOffsetSeconds ?? 0
  return { from: (alert.timeRangeSeconds ?? 600) + offset, to: offset }
}

/**
 * The model JSON for an alert's query, the A step of every rule.
 *
 * Exported so the tests can assert what Loki is actually asked to run, which
 * is the only place the instant-versus-range decision is visible.
 */
export const alertQueryModel = (alert: Alert, environment: string) =>
  alert.type === 'cloudwatch'
    ? JSON.stringify({
        refId: 'A',
        datasource: { type: 'cloudwatch', uid: CLOUDWATCH_DATASOURCE_UID },
        queryMode: 'Metrics',
        metricQueryType: 0,
        metricEditorMode: 0,
        region: 'us-west-2',
        namespace: alert.cloudwatchNamespace,
        metricName: alert.expr,
        dimensions: alert.cloudwatchDimensions ?? {},
        statistic: alert.cloudwatchStatistic ?? 'Average',
        period: '300',
        matchExact: true,
        id: '',
        expression: '',
        label: '',
      })
    : JSON.stringify({
        expr: alert.expr.replace(/\$ENV/g, environment),
        refId: 'A',
        // INSTANT, AND THE KEY HAS TO BE IN THE MODEL. Loki's backend reads
        // `queryType` from here, not from the rule's DataQuery-level field, and
        // without it every log rule ran as a range query: a point per second
        // across the whole fetch window, each re-reading its own range vector,
        // so a `[10m]` count over a 600s fetch read twenty minutes of logs to
        // produce the one value `reduce: last` kept. Measured on 2026-10-09
        // against prod: a range query read 2.4x what the instant query over the
        // same vector read, and 3x on a one-hour vector. Only the vector is read
        // now, ending `timeRangeOffsetSeconds` before the evaluation.
        //
        // Not on metric or usage rules: Prometheus ignores the key, and those
        // queries are not billed by bytes.
        ...(alert.type === 'log'
          ? { queryType: 'instant', instant: true, range: false }
          : {}),
      })

/**
 * The snapshot, read rather than imported.
 *
 * `import ... from './x.json'` needs `resolveJsonModule`, and the Pulumi
 * program has no tsconfig of its own — it compiles under ts-node's defaults, so
 * turning that on means introducing one and changing how every file in this
 * directory is compiled. Not worth it to load eight lines of JSON.
 */
const COMMITTED_POLICY = JSON.parse(
  readFileSync(join(__dirname, 'alerting/alert-routing.policy.json'), 'utf8'),
  // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion
) as PolicyTree

/**
 * Check the live notification policy tree against what the repo believes.
 *
 * The snapshot in `alerting/alert-routing.policy.json` is what the tests assert
 * against, and a snapshot is only worth having if something notices when
 * reality moves away from it. The tree is hand-editable in Grafana Cloud — it
 * is deliberately not provisioned, because the team needs to be able to change
 * routing during an incident without shipping a deploy — so drift is expected
 * to happen and just needs to be visible when it does.
 *
 * READ, NOT WRITTEN, and this function will never write. Taking ownership of
 * the tree from here would make it read-only in the UI, which trades one
 * failure mode for a worse one.
 *
 * Warns rather than fails. A deploy of unrelated application code should not be
 * blocked because somebody edited routing an hour ago, and erroring here would
 * mean exactly that. The trade-off is real and worth naming: the last warning
 * this file emitted went unnoticed for weeks. This one is backed by the test
 * suite, which fails on a PR if a newly added alert slug would be diverted
 * under the snapshot; the warning covers only the case where the live tree and
 * the snapshot disagree, which no test can see.
 */
const checkAlertRouting = async ({
  environment,
  slugs,
}: {
  environment: string
  slugs: readonly string[]
}) => {
  const auth = process.env.GRAFANA_AUTH
  const url = new pulumi.Config('grafana').get('url')
  if (!auth || !url) return

  let live: PolicyTree
  try {
    const response = await fetch(`${url}/api/v1/provisioning/policies`, {
      headers: { Authorization: `Bearer ${auth}` },
    })
    if (!response.ok) {
      pulumi.log.warn(
        `Could not read the notification policy tree (${response.status}), so ` +
          `routing was not checked this deploy.`,
      )
      return
    }
    // The provisioning API's documented response shape; `receiverFor` tolerates
    // routes it cannot interpret rather than trusting this blindly.
    // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion
    live = (await response.json()) as PolicyTree
  } catch (error) {
    pulumi.log.warn(
      `Could not read the notification policy tree: ` +
        `${error instanceof Error ? error.message : String(error)}`,
    )
    return
  }

  if (!samePolicyTree(live, COMMITTED_POLICY)) {
    pulumi.log.warn(
      `The live notification policy tree no longer matches ` +
        `deploy/components/alerting/alert-routing.policy.json. Routing is ` +
        `hand-editable by design, so this is not necessarily wrong — but the ` +
        `snapshot is what the routing tests check, and it is now stale. ` +
        `Re-snapshot it from GET /api/v1/provisioning/policies.`,
    )
  }

  // The misrouting check is prod-only, because the tree is prod-centric: the
  // `environment != prod` route sends everything else to 'nowhere', which is
  // correct and is what keeps dev out of Slack. Checking a dev deploy against
  // EXPECTED_PROD_RECEIVERS would therefore report all seventeen slugs as
  // misrouted, and a warning that always fires is one nobody reads — the exact
  // failure this function exists to catch. Only prod deploys call this now,
  // since no other environment provisions alerting; the guard stays so a
  // future caller cannot reintroduce the always-firing warning.
  if (environment !== 'prod') return

  const misrouted = misroutedAlerts({
    tree: live,
    slugs,
    environment,
    expected: EXPECTED_PROD_RECEIVERS,
  })

  for (const { slug, receiver } of misrouted) {
    pulumi.log.warn(
      `Alert '${slug}' is routed to '${receiver}', which is not a destination ` +
        `anyone reads. It will fire and notify nobody — this is what happened ` +
        `to win-peerly-warnings for months via a stale ".*warning.*" route.`,
    )
  }
}

/**
 * The webhook's shared secret, from the bundle the filter Lambda reads.
 *
 * Returns empty rather than throwing when the key is absent, so that a deploy
 * of everything else still succeeds and says what is missing. Throwing would
 * make one unset key fail the whole gp-api deploy, which is a much worse
 * outcome than alerts continuing to route the way they route today.
 */
const alertFilterWebhookSecret = async (
  environment: string,
): Promise<string> => {
  const secretId = `AI_SECRETS_${environment.toUpperCase()}`
  try {
    const version = await aws.secretsmanager.getSecretVersion({ secretId })
    // JSON.parse returns any; this bundle is a flat string map by construction,
    // and the only key read from it here is checked by the caller.
    // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion
    const bundle = JSON.parse(version.secretString || '{}') as Record<
      string,
      string
    >
    return bundle.WEBHOOK_SECRET || ''
  } catch (error) {
    pulumi.log.warn(
      `Could not read ${secretId} for the alert filter webhook secret: ` +
        `${error instanceof Error ? error.message : String(error)}`,
    )
    return ''
  }
}

/**
 * A contact point that posts every notification to the gpbot alert filter
 * instead of straight to Slack.
 *
 * CREATING THIS ROUTES NOTHING. A contact point is a destination; which alerts
 * reach it is decided by the notification policy tree, and that tree is not
 * managed here — it was configured by hand in Grafana Cloud before this repo
 * provisioned any alerting, and taking it over would mean importing routing
 * whose current shape cannot be read from CI. So this resource is deliberately
 * inert until somebody repoints a route at it, which is the one step in the
 * whole feature that is a conscious human decision: it is the moment the
 * channel's contents start depending on a Lambda. See
 * gp-ai/alert_filter/README.md.
 *
 * WHAT THE POLICY TREE MUST STILL DO, and it is not optional: keep a route for
 * this contact point's OWN failures that does not pass through it. The filter
 * is a single point of failure for whatever is routed to it — a Lambda that is
 * down means notifications that go nowhere — so the alert on Grafana's own
 * delivery failures has to reach Slack by a path this function cannot break.
 * `maxAlerts` below is the other half of that: it bounds the blast radius of
 * one enormous grouped delivery rather than letting it time the webhook out.
 */
const alertFilterContactPoint = async ({
  environment,
}: {
  environment: string
}) => {
  // DERIVED, not configured. This used to read ALERT_FILTER_WEBHOOK_URL from
  // the deploy environment, which meant the resource could not be created by CI
  // at all: nothing sets that variable, so every prod deploy logged the warning
  // below and skipped, and the feature sat dark waiting on a human to export
  // something. The address is not a deployment choice — it is the ALB listener
  // rule in prod/shared-infra, at priority 25, whose path is fixed in the
  // Terraform beside it. A constant here and a path there can disagree, so the
  // path is stated once in each and the pairing is what the rollout check
  // verifies; there is no third place it can drift to.
  const url = ALERT_FILTER_WEBHOOK_URLS[environment]

  // FROM THE SAME BUNDLE THE LAMBDA READS, rather than a second copy in a
  // second place that has to be kept equal to the first. The handler compares
  // the basic-auth password against AI_SECRETS_<ENV>.WEBHOOK_SECRET, so that is
  // the value, and two bundles holding it would mean a silent auth failure the
  // day one is rotated and the other is not.
  //
  // Not generated in Terraform either, though that would need no human at all,
  // because the handler's `secret()` documents the invariant it is protecting:
  // these credentials never appear in Lambda environment variables, where
  // `get-function-configuration` shows them to anyone with Lambda read access,
  // nor in Terraform state, where they sit in plaintext in S3. A
  // `random_password` resource is exactly Terraform state.
  const secret = await alertFilterWebhookSecret(environment)
  // Skipped rather than defaulted when unconfigured. A contact point pointing
  // at the wrong URL is worse than an absent one: absent fails at provision
  // time, where somebody is watching, while wrong fails silently the first time
  // an alert has to be delivered.
  //
  // ANNOUNCED, though, because the first version of this skipped in silence and
  // the infra diff came back clean — two rule groups updated, no contact point,
  // nothing to suggest one had been expected. A deploy that quietly omits the
  // resource the rest of this feature routes through is the same shape of
  // failure the feature exists to catch, so it says so.
  if (!url || !secret) {
    pulumi.log.warn(
      `gpbot-alert-filter contact point NOT created for ${environment}: ` +
        (!url
          ? `no webhook URL is known for this environment. The filter is a ` +
            `single prod stack serving both environments' alerts, so only the ` +
            `environments in ALERT_FILTER_WEBHOOK_URLS have one.`
          : `WEBHOOK_SECRET is not set in AI_SECRETS_${environment.toUpperCase()}. ` +
            `Add it there — the same bundle and key the filter Lambda reads — ` +
            `and redeploy. See gp-ai/alert_filter/README.md.`) +
        ` Alerts keep routing wherever they route today, which is safe.`,
    )
    return undefined
  }

  return new grafana.alerting.ContactPoint('gpbot-alert-filter', {
    name: `gpbot-alert-filter-${environment}`,
    webhooks: [
      {
        url,
        httpMethod: 'POST',
        // Basic auth because it is what this integration can send without a
        // custom notifier, and the handler compares it with
        // `hmac.compare_digest`. The user is ignored; only the password is
        // checked.
        basicAuthUser: 'grafana',
        // WRAPPED, because `alerting.ContactPoint` does not declare
        // `basicAuthPassword` in its `additionalSecretOutputs` the way
        // `oncall.OutgoingWebhook` declares its `password`. Without this the
        // shared secret that guards a public endpoint sits in plaintext in
        // Pulumi state and prints unmasked in a preview. Same pattern as the
        // RDS master password in this deploy.
        basicAuthPassword: pulumi.secret(secret),
        // The filter runs a Loki query and a model call per alert, so a
        // delivery carrying hundreds would exceed the webhook's patience and
        // get retried — which is the one way a grouped delivery could turn
        // into duplicate posts. Grafana truncates past this and says so in the
        // payload, which the handler treats as an ordinary delivery.
        maxAlerts: 20,
        // Resolved notifications are suppressed here rather than filtered in
        // the handler. `payload.firings` drops them anyway, so forwarding them
        // would only spend an invocation to decide to do nothing.
        disableResolveMessage: true,
      },
    ],
  })
}

export const createGrafanaResources = async ({
  environment,
  domain,
}: GrafanaConfig) => {
  const folder = new grafana.oss.Folder('gp-api-folder', {
    title: `gp-api-${environment}`,
  })

  const labels = `service_name="gp-api", deployment_environment_name="${environment}"`

  new grafana.oss.Dashboard('service-dashboard', {
    folder: folder.uid,
    overwrite: true,
    configJson: JSON.stringify({
      title: `gp-api ${environment} - CPU & Memory`,
      uid: `gp-api-${environment}-resources`,
      editable: true,
      timezone: 'browser',
      time: { from: 'now-6h', to: 'now' },
      refresh: '1m',
      panels: [
        {
          id: 1,
          title: 'Process CPU Utilization',
          type: 'timeseries',
          gridPos: { h: 10, w: 12, x: 0, y: 0 },
          datasource: { type: 'prometheus', uid: PROM_DATASOURCE_UID },
          targets: [
            {
              expr: `avg(process_cpu_utilization{${labels}}) * 100`,
              legendFormat: 'Process CPU %',
              refId: 'A',
            },
            {
              expr: `avg(system_cpu_utilization{${labels}}) * 100`,
              legendFormat: 'System CPU %',
              refId: 'B',
            },
          ],
          fieldConfig: {
            defaults: {
              unit: 'percent',
              min: 0,
              custom: { fillOpacity: 10, lineWidth: 2 },
            },
            overrides: [],
          },
        },
        {
          id: 2,
          title: 'Process Memory Usage',
          type: 'timeseries',
          gridPos: { h: 10, w: 12, x: 12, y: 0 },
          datasource: { type: 'prometheus', uid: PROM_DATASOURCE_UID },
          targets: [
            {
              expr: `process_memory_usage{${labels}}`,
              legendFormat: 'Process Memory',
              refId: 'A',
            },
          ],
          fieldConfig: {
            defaults: {
              unit: 'bytes',
              min: 0,
              custom: { fillOpacity: 10, lineWidth: 2 },
            },
            overrides: [],
          },
        },
        {
          id: 3,
          title: 'System Memory Utilization',
          type: 'gauge',
          gridPos: { h: 8, w: 6, x: 0, y: 10 },
          datasource: { type: 'prometheus', uid: PROM_DATASOURCE_UID },
          targets: [
            {
              expr: `avg(system_memory_utilization{${labels}, system_memory_state="used"}) * 100`,
              legendFormat: 'Memory %',
              refId: 'A',
            },
          ],
          fieldConfig: {
            defaults: {
              unit: 'percent',
              min: 0,
              max: 100,
              thresholds: {
                steps: [
                  { color: 'green', value: null },
                  { color: 'yellow', value: 70 },
                  { color: 'red', value: 90 },
                ],
              },
            },
            overrides: [],
          },
        },
        {
          id: 4,
          title: 'System CPU Utilization',
          type: 'gauge',
          gridPos: { h: 8, w: 6, x: 6, y: 10 },
          datasource: { type: 'prometheus', uid: PROM_DATASOURCE_UID },
          targets: [
            {
              expr: `avg(system_cpu_utilization{${labels}}) * 100`,
              legendFormat: 'CPU %',
              refId: 'A',
            },
          ],
          fieldConfig: {
            defaults: {
              unit: 'percent',
              min: 0,
              max: 100,
              thresholds: {
                steps: [
                  { color: 'green', value: null },
                  { color: 'yellow', value: 70 },
                  { color: 'red', value: 90 },
                ],
              },
            },
            overrides: [],
          },
        },
      ],
    }),
  })

  // Public /people profiles feature dashboard (custom OTel metrics).
  new grafana.oss.Dashboard('people-profiles-dashboard', {
    folder: folder.uid,
    overwrite: true,
    configJson: personProfilesDashboardConfigJson({
      environment,
      promDatasourceUid: PROM_DATASOURCE_UID,
    }),
  })

  new grafana.oss.Dashboard('background-jobs-dashboard', {
    folder: folder.uid,
    overwrite: true,
    configJson: jobsDashboardConfigJson({
      environment,
      promDatasourceUid: PROM_DATASOURCE_UID,
    }),
  })

  const { probes } = await grafana.syntheticmonitoring.getProbes()

  new grafana.syntheticmonitoring.Check('health-check', {
    job: `gp-api-${environment}-health`,
    target: `https://${domain}/v1/health`,
    // Prod only. Check executions bill against one account-wide allowance
    // (100k/month) that all environments share, and three probes a minute is
    // 129,600 a month per environment — so dev alone was ~43% of our synthetic
    // monitoring volume. What it bought was nothing: probe failures raise the
    // `health-check-probe-failure` rule, and no environment but prod
    // provisions alert rules at all (see PROD ONLY below).
    //
    // Disabled rather than removed so the check, its history, and its Pulumi
    // state survive. Re-enabling it in dev is this line plus provisioning
    // alerting there, which is deliberately not done.
    enabled: environment === 'prod',
    frequency: 60000,
    timeout: 10000,
    probes: [
      probes['NorthCalifornia'],
      probes['NorthVirginia'],
      probes['Ohio'],
    ],
    labels: {
      environment,
      alert_slug: 'health-check',
    },
    settings: {
      http: {
        method: 'GET',
        ipVersion: 'V4',
        validStatusCodes: [200],
        failIfNotSsl: true,
      },
    },
  })

  // PROD ONLY: no alert rule, recording rule or alert folder exists in any
  // other environment. Dev's copies notified nobody, because every non-prod
  // alert routes to the `nowhere` contact point, and they still read their
  // own stream on every evaluation: 211 GB/day of Loki queries on 2026-10-09,
  // a fifth of everything the account read, for pages no one could receive.
  // Removing them from a dev deploy deletes the DEV folder's rules, their
  // history and any silence on them; prod is untouched.
  if (environment !== 'prod') return

  // The Delegate agent swarm (ops repo, agent-swarm/README.md) is not part of
  // gp-api. It is probed from here because this deploy already owns the
  // Grafana provider, the probe list and the alert routing; ops has none.
  // Two probes every two minutes is 43,200 executions a month against the
  // shared 100k allowance, a third of what gp-api's own check costs.
  new grafana.syntheticmonitoring.Check('delegate-swarm-health-check', {
    job: 'delegate-swarm-health',
    target: 'https://delegate-swarm.infra.goodparty.org/health',
    enabled: true,
    frequency: 120000,
    timeout: 10000,
    probes: [probes['NorthCalifornia'], probes['NorthVirginia']],
    labels: {
      environment,
      alert_slug: 'delegate-swarm-health',
    },
    settings: {
      http: {
        method: 'GET',
        ipVersion: 'V4',
        validStatusCodes: [200],
        failIfNotSsl: true,
      },
    },
  })

  // One data source for the stack, so only the prod deploy owns it. It reads
  // the production AWS account through a role Grafana Cloud assumes; no AWS
  // keys are stored in Grafana.
  const cloudwatch = new grafana.oss.DataSource('cloudwatch', {
    type: 'cloudwatch',
    name: 'CloudWatch (production account)',
    uid: CLOUDWATCH_DATASOURCE_UID,
    jsonDataEncoded: JSON.stringify({
      authType: 'grafana_assume_role',
      assumeRoleArn: GRAFANA_CLOUDWATCH_ROLE_ARN,
      defaultRegion: 'us-west-2',
    }),
  })

  new grafana.oss.Dashboard(
    'election-api-db-dashboard',
    {
      folder: folder.uid,
      overwrite: true,
      configJson: electionDbDashboardConfigJson({
        lokiDatasourceUid: LOKI_DATASOURCE_UID,
      }),
    },
    { dependsOn: [cloudwatch] },
  )

  const alertFolder = new grafana.oss.Folder('alerts-folder', {
    title: `${environment.toUpperCase()} Alerts (provisioned via gp-api)`,
  })

  await alertFilterContactPoint({ environment })

  await checkAlertRouting({
    environment,
    slugs: provisionedAlertSlugs(),
  })

  const alertToRule = (
    alert: Alert,
  ): grafana.types.input.alerting.RuleGroupRule => {
    const knownCauses = buildKnownCausesAnnotation(alert, environment)

    return {
      name: alert.name,
      condition: 'C',
      for: alert.for,
      keepFiringFor: alert.keepFiringFor,
      isPaused: alert.disabled ?? false,
      // NoData IS the healthy steady state here, which is why this is not the
      // trade-off it looks like. The route alerts `sum by` over an error
      // filter, so a route with no errors produces no series at all and its
      // alert reads no data — nearly always, for nearly every route.
      // `NoData -> Alerting` would page on every healthy route continuously.
      //
      // WHAT MAKES `OK` SAFE IS THAT THE QUERY READS LOKI. A Loki rule that
      // cannot evaluate raises an execution error, and `execErrState` pages on
      // it; only a rule that evaluated fine and matched nothing reports NoData.
      // So "no errors" and "alerting is broken" are different states again.
      // They were not between 2026-09-28 and 2026-09-29, when these alerts read
      // a Prometheus metric instead: PromQL answers a missing metric and a
      // healthy route with the same empty result, so a recording rule that
      // never wrote a datapoint took 168 rules blind and looked exactly like
      // quiet. Moving the queries back onto Loki is what closed that, not this
      // field — see the estate note in alerting/route-alerts.ts.
      //
      // The one family still reading a recorded metric is door knocking's
      // credit spend, and `recorded-metric-not-writing` in alerts.ts watches
      // that metric's existence directly. That is deliberately one page rather
      // than `NoData -> Alerting` on five rules, which would reproduce the
      // 2026-09-28 flood in miniature.
      noDataState: 'OK',
      execErrState: alert.execErrState ?? 'Alerting',
      annotations: {
        summary: buildAlertSummary(alert, environment),
        description: buildAlertDescription(alert, environment),
        ...(knownCauses ? { [KNOWN_CAUSES_ANNOTATION]: knownCauses } : {}),
      },
      labels: {
        environment,
        alert_slug: alert.slug,
      },
      datas: [
        {
          refId: 'A',
          queryType: datasourceConfig[alert.type].queryType,
          relativeTimeRange: alertTimeRange(alert),
          datasourceUid: datasourceConfig[alert.type].uid,
          model: alertQueryModel(alert, environment),
        },
        {
          refId: 'B',
          queryType: '',
          relativeTimeRange: { from: 0, to: 0 },
          datasourceUid: '-100',
          model: JSON.stringify({
            type: 'reduce',
            refId: 'B',
            expression: 'A',
            reducer: 'last',
            settings: { mode: '' },
            datasource: { type: '__expr__', uid: '-100' },
          }),
        },
        {
          refId: 'C',
          queryType: '',
          relativeTimeRange: { from: 0, to: 0 },
          datasourceUid: '-100',
          model: JSON.stringify({
            type: 'threshold',
            refId: 'C',
            expression: 'B',
            conditions: [
              {
                evaluator: { type: 'gt', params: [alert.threshold] },
                operator: { type: 'and' },
                query: { params: ['B'] },
                reducer: { type: 'last', params: [] },
                type: 'query',
              },
            ],
            datasource: { type: '__expr__', uid: '-100' },
          }),
        },
      ],
    }
  }

  // Grafana evaluates a rule group as a unit, so the interval is a property of
  // the group and a rule that wants a slower cadence needs its own. Bucketing
  // by `evaluationIntervalSeconds` is what lets the two 6h-window rules opt out
  // of minute-resolution evaluation without slowing anything else down; the
  // default bucket keeps the original resource and group names so Pulumi
  // updates it in place rather than replacing every global rule.
  const globalAlertsByInterval = new Map<number, Alert[]>()
  for (const alert of GLOBAL_ALERTS) {
    const interval = alert.evaluationIntervalSeconds ?? 60
    globalAlertsByInterval.set(interval, [
      ...(globalAlertsByInterval.get(interval) ?? []),
      alert,
    ])
  }

  for (const [intervalSeconds, alerts] of globalAlertsByInterval) {
    const isDefault = intervalSeconds === 60
    new grafana.alerting.RuleGroup(
      isDefault ? 'global-rules' : `global-rules-${intervalSeconds}s`,
      {
        name: isDefault ? 'Global Rules' : `Global Rules (${intervalSeconds}s)`,
        folderUid: alertFolder.uid,
        intervalSeconds,
        rules: alerts.map(alertToRule),
      },
    )
  }

  // The one scheduled Loki read that is not an alert rule: door knocking's
  // credit spend. Provisioned before the alerts that consume it so the ordering
  // in this file reads the way the data flows; Pulumi does not order them and
  // does not need to, since a Grafana alert rule referencing a metric that does
  // not exist yet simply reports no data (which `noDataState: 'OK'` treats as
  // healthy) until the first recording interval has run.
  //
  // WHY THESE ARE NOT IN A RuleGroup: recording rules are their own resource
  // kind in Grafana, evaluated on their own trigger interval rather than a
  // group's. See RECORDING_RULES in alerting/provisioned-alerts.ts for what
  // they cost and what they replaced.
  for (const rule of RECORDING_RULES) {
    new grafana.alerting.v0alpha1.RecordingRule(`${rule.slug}-recording`, {
      metadata: {
        // Environment-scoped, because both stacks provision into the same
        // Grafana org and a shared uid would make dev and prod fight over one
        // resource — each deploy silently repointing the other's rule at its
        // own environment's logs.
        uid: `gp-api-${environment}-${rule.slug}`,
        folderUid: alertFolder.uid,
      },
      spec: {
        title: `[${environment.toUpperCase()}] ${rule.name}`,
        metric: rule.metric,
        targetDatasourceUid: PROM_DATASOURCE_UID,
        trigger: { interval: `${rule.intervalSeconds}s` },
        // What `sum by (...)` keeps is all that survives the aggregation, and
        // that deliberately does not include the environment — the stream
        // selector pins it, so it is a constant rather than a dimension. It
        // has to come back as a label here or dev and prod would write to the
        // same series.
        labels: { environment },
        expressions: {
          A: recordingRuleExpression(rule, environment),
        },
      },
    })
  }

  // ONE GROUP, where there used to be one per controller. Grafana evaluates a
  // rule group as a unit, so the group IS the cadence, and every route rule
  // judges the same minute window on the same minute — see MINUTE_WINDOW in
  // alerting/route-alerts.ts.
  //
  // This replaces 75 `<controller>-rules` groups. Pulumi will delete those on
  // the next deploy, which also deletes their alert history and any silence
  // keyed to an old `<controller>-route-errors` slug. Routing is unaffected:
  // the notification policy matches on `environment`, not on slug.
  new grafana.alerting.RuleGroup('route-error-rules', {
    name: 'Route errors',
    folderUid: alertFolder.uid,
    intervalSeconds: ROUTE_EVALUATION_SECONDS,
    rules: routeErrorAlerts().map(alertToRule),
  })

  // The shed rule judges a ten-minute wave, so it shares nothing with the
  // route group's minute cadence: Grafana evaluates a group as a unit, and a
  // rule at 1/10 the interval needs a group of its own. See routeShedAlerts in
  // alerting/route-alerts.ts for why it costs one read a day.
  for (const alert of routeShedAlerts()) {
    new grafana.alerting.RuleGroup(`${alert.slug}-rules`, {
      name: alert.name,
      folderUid: alertFolder.uid,
      intervalSeconds: alert.evaluationIntervalSeconds ?? 60,
      rules: [alertToRule(alert)],
    })
  }

  // gp-webapp's browser errors, from Grafana Frontend Observability. One group
  // per rule, because each reads a different window at its own cadence; see
  // alerting/frontend-error-alerts.ts.
  for (const alert of FRONTEND_ERROR_ALERTS) {
    new grafana.alerting.RuleGroup(`${alert.slug}-rules`, {
      name: alert.name,
      folderUid: alertFolder.uid,
      intervalSeconds: alert.evaluationIntervalSeconds ?? 60,
      rules: [alertToRule(alert)],
    })
  }
}
