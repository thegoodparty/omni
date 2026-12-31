/**
 * A Loki recording rule: one query that reads a log stream on a schedule and
 * writes the result into Prometheus as a metric.
 *
 * WHY THIS TYPE EXISTS AT ALL. Loki bills the bytes a query decompresses, and
 * only the stream selector and the fetch window decide that number — so N alert
 * rules that each select `{service_name="gp-api"}` and then filter to their own
 * slice each pay for the whole stream. On 2026-09-17 the number of alert-owning
 * controllers went from 6 to 74 in one commit, every one of them re-reading all
 * of gp-api's prod logs once a minute, and eleven days later Grafana Cloud
 * started answering our Loki queries with HTTP 429. Measured at the time: 2,690
 * GB/day from the generated route rules alone, against an allowance of roughly
 * 100x our ~9.5 GB/day ingest.
 *
 * A recording rule inverts that. It reads the stream ONCE per interval, splits
 * the result with `sum by (...)`, and the alert rules then evaluate against the
 * recorded Prometheus metric — which is not metered by bytes. Cost becomes
 * proportional to ingest and INDEPENDENT OF RULE COUNT, which is the property
 * that makes it safe for anyone to keep adding alerts. That is the whole point:
 * the fix is not "fewer alerts", it is "alerts that do not each pay for the
 * stream".
 *
 * These are Grafana-managed recording rules (`grafana.alerting.v0alpha1
 * .RecordingRule`), not Loki-ruler rules. The Loki ruler would need a
 * `remote_write` block in the Loki server config to get its samples into
 * Prometheus, and on Grafana Cloud that config is not ours to set.
 */
export type RecordingRule = {
  /** Unique slug. Used for the Pulumi resource name and the Grafana uid. */
  slug: string
  /** The human-readable title shown in Grafana. */
  name: string
  /**
   * The Prometheus metric the result is written to. Colons are conventional
   * for a recorded series and are what tells a reader this is not something an
   * application emitted.
   */
  metric: string
  /** The LogQL query. Use `$ENV` for the environment name. */
  expr: string
  /**
   * The fetch window, as an offset pair of seconds before now. `to` is
   * deliberately non-zero: log lines reach Loki several seconds after the
   * request they describe, so a window ending at `now` misses the newest ones
   * and never sees them again, because the next window starts where this one
   * ended.
   */
  fromSeconds: number
  toSeconds: number
  /** How often the rule runs. */
  intervalSeconds: number
}

export type Alert = {
  /** A unique slug for the alert. Used internally for resource naming. */
  slug: string
  /** The human-readable name shown in Grafana and Slack notifications. */
  name: string
  /**
   * The type of datasource the query targets.
   *
   * - `log`: A LogQL metric query against Loki. **Metered by bytes scanned** —
   *   read `docs/observability.md` before adding one, and check whether a
   *   recording rule should read the stream instead.
   * - `metric`: A PromQL query against Prometheus, including the metrics our
   *   own recording rules write.
   * - `usage`: A PromQL query against `grafanacloud-usage`, which carries
   *   Grafana Cloud's own billing and alerting-health metrics rather than
   *   anything gp-api emits. Deliberately a separate datasource from `metric`
   *   so that a rule watching our Loki spend, or watching whether alerting
   *   works at all, does not depend on the thing it is watching.
   *
   * - `cloudwatch`: One metric read through the production CloudWatch data
   *   source. `expr` is the metric name and `cloudwatchNamespace` its
   *   namespace, read in five-minute periods. The statistic is Average and
   *   the metric carries no dimensions unless `cloudwatchStatistic` and
   *   `cloudwatchDimensions` say otherwise. Prod only, like every rule here.
   *
   * - `infinity`: One HTTP call to the Databricks workspace through the
   *   Infinity data source in alerting/pipeline-alerts.ts. `infinity` says
   *   what to call and how to reduce the response to one number, and `expr`
   *   names that number's column. The window does not apply.
   *
   * All use `$ENV` as a placeholder for the environment name (e.g. "prod").
   */
  type: 'log' | 'metric' | 'usage' | 'cloudwatch' | 'infinity'
  /**
   * The request, for an `infinity` rule. `url` is relative to the data
   * source's base URL. `jsonata` turns the JSON response into an object with
   * one numeric field, named by `expr`.
   */
  infinity?: {
    method: 'GET' | 'POST'
    url: string
    body?: Record<string, unknown>
    jsonata: string
  }
  /** The CloudWatch namespace, for a `cloudwatch` rule. */
  cloudwatchNamespace?: string
  /**
   * The CloudWatch dimensions, for a `cloudwatch` rule, in the shape Grafana's
   * CloudWatch query takes. Without them a per-resource namespace such as
   * `AWS/Lambda` reads the account-wide aggregate.
   */
  cloudwatchDimensions?: Record<string, string[]>
  /** The CloudWatch statistic, for a `cloudwatch` rule. Defaults to Average. */
  cloudwatchStatistic?: 'Average' | 'Sum' | 'Maximum' | 'Minimum'
  /**
   * The query expression. Use `$ENV` for the environment name.
   *
   * Log (LogQL) examples:
   *   'count_over_time({service_name="gp-api", deployment_environment_name="$ENV"} |= "Request completed" | response_statusCode >= 500 [5m])'
   *   'absent_over_time({service_name="gp-api", deployment_environment_name="$ENV"} [5m])'
   *
   * No `| json` in that first example, deliberately. Grafana Cloud promotes
   * OTel log-record attributes to structured metadata, so `request_endpoint`,
   * `response_statusCode` and `responseTimeMs` are already labels: a parser
   * naming them collides and Loki renames its output to `*_extracted`, so the
   * filter reads the structured metadata either way and the parser only
   * widens each line's label set. If a query groups the result, add
   * `| keep <the labels you group by>` before the range — structured metadata
   * carries `requestId` and `trace_id`, so without it the counted vector is
   * one series per log line. See `routeErrorExpr` in route-alerts.ts.
   *
   * Metric (PromQL) examples:
   *   'avg(process_cpu_utilization{service_name="gp-api", deployment_environment_name="$ENV"}) * 100'
   *
   * See: https://grafana.com/docs/loki/latest/query/metric_queries/
   * See: https://prometheus.io/docs/prometheus/latest/querying/basics/
   */
  expr: string
  /**
   * How LONG the query results must continuously exceed the threshold before the alert
   * fires. This acts as a grace period to avoid alerting on brief spikes.
   * Format: "<number>m" (e.g. "5m" = 5 minutes).
   */
  for: `${number}m`
  /**
   * The value that `expr` must exceed before the alert starts pending.
   * The unit depends on what your expr returns (e.g. percentage, milliseconds, count).
   */
  threshold: number
  /**
   * Which side of `threshold` fires. Defaults to `gt`, above the threshold.
   * `lt` is for a rule that fires when a value falls below it, such as a
   * load balancer's count of healthy targets.
   */
  thresholdType?: 'gt' | 'lt'
  /** A message to include in the Slack notification. */
  message: string

  /**
   * A Grafana annotation template appended to the notification summary, for a
   * rule whose query returns one series per dimension rather than a single
   * value. Grafana renders annotations once per alert instance, so this is
   * what puts the dimension that fired into the title — e.g.
   * '`{{ $labels.request_endpoint }}`' on the generated controller alerts,
   * which return one series per route.
   *
   * Leave unset on a rule that returns one series. `$labels` on such a rule
   * carries only the static labels grafana.ts attaches, so a template here
   * would render either an empty string or something the reader already knows
   * from the rule name.
   */
  summaryDetail?: string

  /**
   * The rule's window in Grafana, in seconds. Defaults to 600 (10 minutes).
   *
   * ON A LOG RULE THIS DOES NOT DECIDE WHAT IS READ. Log rules run as instant
   * queries, which Loki evaluates at the window's end and which read exactly
   * the range vector in `expr`: a `[1h]` vector reads an hour whatever this
   * says. Set it equal to the widest vector anyway: it is what Grafana shows
   * as the rule's window, and the tests hold the two together so a message
   * quoting one cannot disagree with the other.
   *
   * It used to be described as a cap on the vector, and that was never true.
   * The rules ran as range queries then, which read the fetch window PLUS the
   * vector, and `reduce: last` kept the newest non-empty point, so a
   * `[15m]` rule on a 600s fetch read 25 minutes every minute and stayed
   * firing for 25 minutes after one event, while its message said ten.
   */
  timeRangeSeconds?: number

  /**
   * How long the alert keeps firing after its condition stops holding, as
   * Grafana's `keep_firing_for`. Unset means it resolves on the first clean
   * evaluation.
   *
   * This is what lets a rare-event rule read one minute instead of an hour.
   * A `threshold: 0` rule only needs its window to cover the gap between
   * evaluations to see every line; the long windows those rules used to carry
   * were holding the alert open after the event, so that a burst spread over
   * a few minutes stayed one page rather than firing, resolving and firing
   * again. Holding it open here costs no reads at all.
   */
  keepFiringFor?: `${number}m` | `${number}h`

  /**
   * How far behind the evaluation the fetch window ends, in seconds. Defaults
   * to 0. The window keeps its `timeRangeSeconds` width and is shifted back as
   * a whole, so a rule whose window equals its interval still reads every log
   * line exactly once.
   *
   * Set it on a rule that must count every line. Logs reach Loki a few seconds
   * after the request, so a window ending at `now` misses the newest lines,
   * and the next window starts after them. The cost is the same number of
   * seconds of detection latency.
   */
  timeRangeOffsetSeconds?: number

  /**
   * How often the alerting engine evaluates this rule, in seconds. Defaults to
   * 60.
   *
   * This is a cost lever as much as a latency one. Loki bills the bytes each
   * evaluation decompresses, and the range vectors in `expr` decide that, so
   * a rule's daily read volume is the sum of its vectors divided by its
   * interval: a 6h window on the 60s default re-reads the same six hours
   * 1,440 times a day, and a ratio with a `[10m]` vector on each side of the
   * division reads twenty minutes per evaluation, not ten. A rule whose
   * window is measured in hours does not need minute-resolution evaluation,
   * and paying for it is how a handful of rules can dominate the Loki bill —
   * see docs/observability.md § Query cost.
   *
   * Grafana evaluates a rule group as a unit, so grafana.ts buckets the global
   * alerts into one group per distinct interval. Raising this also raises the
   * worst-case firing latency: `for` is measured in whole evaluations, so a
   * `for` of one interval can take up to two to fire.
   */
  evaluationIntervalSeconds?: number

  /**
   * What the rule does when it cannot evaluate. Defaults to `Alerting`, the
   * estate-wide choice in grafana.ts: a rule that goes quiet when its query
   * path is down reports all-clear when it has stopped looking.
   *
   * `KeepLast` is for a rule whose page asserts a fact about something external
   * (is the service reachable) that a failed query says nothing about. The rule
   * holds its last real answer, and a broken query path stays visible through
   * `alerting-rule-evaluations-failing` and the rule's own health in Grafana.
   */
  execErrState?: 'Alerting' | 'KeepLast'

  /** Whether the alert is disabled. */
  disabled?: boolean
}
