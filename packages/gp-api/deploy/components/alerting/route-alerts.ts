import {
  CONTROLLER_NAMES,
  ControllerName,
  ROUTE_MAP,
} from '../../../src/generated/route-types'
import { Alert } from './alerts.types'
import {
  CONTROLLERS_WITHOUT_ROUTE_ALERTS,
  ROUTES_WITHOUT_ROUTE_ALERTS,
  SERVER_ERRORS_ONLY,
  VOTER_QUERY_TIMEOUTS_NOT_PAGED,
} from '../alerts'

// 400 is excluded because a 400 is never evidence of a fault on its own. In
// this codebase it is overwhelmingly designed vocabulary — Zod rejecting a
// payload, an eligibility refusal (VOTER_DATA_UNAVAILABLE), a Serve org asking
// for a Win-only filter, the 100k id-set cap — and nothing in a generated rule
// can tell one of those from an accidental one. Counting it paged on the
// product working: the Pro gate alone did it with a single free-tier user
// before it moved to 403 (#1847), and every route that validates its input can
// be made to fire by anyone typing a bad value. A real fault answers 5xx, or
// answers nothing at all (see noStatusFilter below), and those still page.
//
// The cost is real and accepted: a 400 that IS a bug — a webapp sending a
// payload the API stopped accepting, say — no longer pages, and shows up as a
// support report or in the logs instead.
//
// 402 is a declined card (email confirm answers it): the user's bank saying
// no, shown to them on the spot, never a fault of ours.
// Exported so a handler that must NOT answer one of these can assert against
// the real list rather than a copy of it — see payments.controller.test.ts.
export const EXCLUDED_STATUS_CODES = [400, 401, 402, 403, 404, 409, 498]

// NOT EVERY 5xx IS A FAULT, AND THE READ SHED IS NOT THE ONLY ONE.
//
// The election read cap refuses a machine read with `503` plus a
// `Retry-After` — a decision, answered in about a second, that the caller
// should come back later (ENG-11826, serviceReadConcurrency.interceptor.ts).
// It is not a broken route, but the counted `Request completed` line carries
// only the status, so a rule that judges status codes cannot tell the two
// apart: it counted 594 deliberate refusals on 11 routes in one minute and
// paged once for each route (ENG-11848).
//
// The Stripe webhook's Win SMS hold guard is the second member: an authentic
// event it cannot fulfil yet is rethrown as a 500 so Stripe redelivers, which
// is the correct answer and used to page on every replay of the same stranded
// session (ENG-11887). It carries the same hint, so this filter covers the
// class "a reply that asks the caller to come back", not one endpoint.
//
// A status code is still not on the exclusion list, deliberately. Excluding
// 503 outright would hide every real one, and a volume floor cannot separate
// a refusal from a fault when the refusal is 91% of everything those routes
// logged in a day. What separates them is the answer's own identity: a reply
// that tells the caller when to come back is not a fault, and
// `completionResponse` in observability/logging/logger-module.ts writes that
// `Retry-After` onto the completion line as `response_retryAfter`. One refusal
// still pages nothing; one real error still pages on the first occurrence —
// the guard's sibling 502s from the vendor stay plain 5xx and keep paging.
const RETRY_LATER_LABEL = 'response_retryAfter'
const notARetryLater = `${RETRY_LATER_LABEL} = ""`

// The notification has to state the same vocabulary the filter applies, so it
// reads from the constant instead of restating it. The previous hardcoded
// prose was already one edit away from lying to whoever it paged.
const EXCLUDED_STATUS_PROSE = EXCLUDED_STATUS_CODES.join('/')

// A request the gateway kills mid-flight completes with `statusCode: null`,
// which is neither 4xx nor 5xx — so every status-range filter below misses it
// and the worst failure a route has (no answer at all) paged nobody. Two
// door-knocking pack timeouts in the seven days to 2026-08-25 were invisible
// for exactly this reason. Loki's json parser drops a null field, and a label
// filter reads a missing label as empty, so this is the shape that matches it
// whether the field is absent or empty. It admits no status code at all, and
// therefore none of the 4xx noise SERVER_ERRORS_ONLY exists to suppress.
//
// THE DURATION FLOOR IS WHAT MAKES IT USABLE, and it was missing. A null status
// says only "we never answered", which covers two unrelated things: the gateway
// gave up on us, and the caller gave up on us. The second is not a fault and
// there is nothing to do about it — the line is logged at `info`, with
// `bytes: null` and a duration in the low hundreds of milliseconds:
//
//   {"msg":"Request completed","request":{"endpoint":"GET /v1/users/me"},
//    "response":{"statusCode":null,"bytes":null},"responseTimeMs":207}
//
// It is also the overwhelming majority. Over the 30 days to 2026-09-17, null
// statuses split 165 over 30s / 307 under in prod, and 3 over / 2,345 under in
// dev, where the E2E suite aborts requests as it navigates. So four fifths of
// what this clause matched was users closing tabs, and enabling it across every
// controller would have paged on that until someone muted the result.
//
// 30s is well clear of any real handler (the p99 of a normal route is orders
// of magnitude below it) and well under the gateway's ~120s idle timeout, so
// it keeps every genuine "no answer" case — including both door-knocking pack
// timeouts above — and discards the aborts. A route that legitimately streams
// for longer than this needs its own treatment rather than a wider floor here.
//
// The strict `>` drops the 4 logged at exactly 30000ms. Those 4 lines are the
// only no-status completions at that value anywhere in prod over the window, so
// `>=` would cost 4 events in 30 days and buy back 17% of this controller's
// signal — but it also rewrites the expression of every generated rule in the
// estate, which is the kind of retune the field's own docs say to do
// deliberately rather than in passing. Left alone on purpose, and written down
// so the next person does not have to measure it again.
const NO_STATUS_MIN_MS = 30_000
const NO_STATUS_PROSE = '30 seconds'
const noStatusFilter = `response_statusCode = "" and responseTimeMs > ${NO_STATUS_MIN_MS}`

// ENG-11608. A cold Databricks warehouse cuts a voter read at the 10s inline
// wait, and one page load fans out into several reads at once: 9 in the busiest
// measured minute on `POST /v1/door-knocking/turfs`, 4 on
// `POST /v1/contacts/overlap-count`. So a lone error on those two routes is the
// cold warehouse, not a broken route, and they get a threshold of one in their
// own rule. Every other route keeps its single-error page: alerts.ts promises a
// lone Peerly 502, a lone contacts 502/500 and a lone null-status kill still
// page.
export const VOTER_READ_FANOUT_ENDPOINTS: readonly string[] = [
  'POST /v1/door-knocking/turfs',
  'POST /v1/contacts/overlap-count',
]
const VOTER_READ_FANOUT_FLOOR = 1

// Parenthesized rather than left to operator precedence: `A and B or C` is one
// misread away from `A and (B or C)`, which would count every 401.
const orNoStatus = (statusFilter: string) =>
  `( ${statusFilter} ) or ( ${noStatusFilter} )`

const anyErrorFilter = orNoStatus(
  [
    'response_statusCode >= 400',
    ...EXCLUDED_STATUS_CODES.map((code) => `response_statusCode != ${code}`),
    notARetryLater,
  ].join(' and '),
)
const serverErrorFilter = orNoStatus(
  ['response_statusCode >= 500', notARetryLater].join(' and '),
)
// ---------------------------------------------------------------------------
// The six queries that read Loki
// ---------------------------------------------------------------------------

// WHAT REPLACED WHAT, TWICE, because the second attempt is the one that has to
// be understood before anyone moves this again.
//
// Until 2026-09-28 there was one rule per controller: 75 of them, each
// selecting the entire `{service_name="gp-api",
// deployment_environment_name="prod"}` stream and then narrowing to its own
// routes. Loki bills decompressed bytes and only the stream selector and the
// fetch window change that number, so every one of those rules paid for all of
// gp-api's logs in order to look at its slice, once a minute. Measured over the
// 24h to 2026-09-28: 2,690 GB/day from the route rules alone. Grafana Cloud
// started returning 429 and, because `exec_err_state` is `Alerting`
// (deliberately, and it stays), all 154 rules fired at once claiming their own
// route was broken. Production was healthy the whole time.
//
// The fix chosen then was two Grafana-managed recording rules that read Loki
// once a minute and wrote a Prometheus metric every alert could read for free.
// It never wrote a single datapoint. Grafana's recording-rule writer needs a
// wide frame and a Loki instant query returns `timeseries-multi`, which it
// rejects with `unsupported time series type timeseries-multi`. The rules
// reported `health: ok` and `lastError: null` on nearly every poll, because a
// minute after a failed write there is nothing left to write, so nothing looked
// wrong. 168 alert rules across both environments read a metric that did not
// exist, all with `noDataState: OK`, and none of them could fire.
// Cost fell and detection died in the same change.
//
// Now: the alerts read Loki again, but there are two rules rather than 75, and
// each reads exactly the window it judges. The count is what makes it
// affordable — see ROUTE_ALERT_GROUPS.
//
// THE COST RULE, since it is the only thing that decides whether a shape here
// is allowed: a rule's daily read volume, as a multiple of the stream it
// selects, is its range vector divided by its evaluation interval. The rules
// run as instant queries, so the vector is all an evaluation reads. (Until
// 2026-10-09 they ran as range queries, which read the fetch window on top of
// the vector, so each of these read two minutes a minute, not one.) Gapless
// coverage needs window >= interval, so ONE is the floor for any rule that must not miss
// anything, and the only remaining lever is how many rules there are. 75 rules
// at the floor is 75x ingest; two is two. `global-alerts.test.ts` sums this
// across the estate and fails a PR that spends too much of the allowance.

// The window each rule judges, and the interval it judges it on. Always equal,
// so every log line is read exactly once — the floor above — which is why a
// window here is one number rather than a pair that could drift apart.
//
// A MINUTE, BECAUSE AT THRESHOLD 0 THE WINDOW DECIDES LATENCY AND NOTHING ELSE.
// Gapless minute windows tile the same timeline ten-minute ones would, so every
// error still falls inside exactly one evaluation. Narrowing cannot miss one;
// it only sees it within a minute instead of within ten. A one-minute count is
// also part of the ten-minute count that contains it, so no quiet window turns
// into a page. And measured bursts all arrive inside a single minute: 5 errors
// inside 14:39 on 2026-09-14 and 47 inside 14:50, 269/449/105 in three
// consecutive minutes on 2026-09-25, 7 inside 8 seconds on 2026-09-29.
//
// THE WINDOW ENDS 30 SECONDS BEFORE THE EVALUATION, and that is what stops it
// losing errors. gp-api's logs reach Loki several seconds behind the request —
// measured at 4.6s on 2026-09-29 against a stream taking ~32 lines a second,
// so that is ingestion lag and not a gap in traffic. A window ending at `now`
// cannot see a line that has not arrived yet, and because consecutive windows
// tile without overlap, the next window starts after that line's timestamp and
// never sees it either: an error in the last few seconds of a window was read
// by no evaluation at all. Shifting the whole window back keeps the tiling —
// each evaluation at t reads [t-90s, t-30s], the next reads [t-30s, t+30s] —
// so nothing is read twice and nothing falls between, and any line that
// lands within 30 seconds of its request is counted. The shift costs nothing
// in Loki reads, because the window is the same width.
//
// THE PRICE is 30 seconds of detection latency on every page: an error is now
// seen between 30 and 90 seconds after it happened, where it was 0 to 60.
type RouteWindow = {
  range: string
  prose: string
  seconds: number
  offsetSeconds: number
  offsetProse: string
}

const MINUTE_WINDOW: RouteWindow = {
  range: '1m',
  // "60 seconds" and not "1 minute": the notification has to state a plural
  // unit, because the test that stops a rule promising a window it did not
  // query parses the number back out of this prose.
  prose: '60 seconds',
  seconds: 60,
  offsetSeconds: 30,
  offsetProse: '30 seconds',
}

/** The interval the route rule group is evaluated on. */
export const ROUTE_EVALUATION_SECONDS = MINUTE_WINDOW.seconds

// The label the rules group by, named once because the `keep` below has to
// agree with it exactly and a mismatch is silent — `sum by` on a label the
// vector no longer carries collapses every route into one unlabelled series,
// and the notification, which reads `$labels.request_endpoint`, would then
// render an empty route name on every page.
const ROUTE_LABEL = 'request_endpoint'

// WHY THERE IS NO `| json`, AND WHY `keep` IS NOT OPTIONAL.
//
// The fields this filter reads are not in the JSON body as far as Loki is
// concerned. Grafana Cloud promotes OTel log-record attributes to structured
// metadata, so `request_endpoint`, `response_statusCode` and `responseTimeMs`
// are already labels on every line before any parser runs. `| json` therefore
// collided with all three and Loki renamed its output to
// `response_statusCode_extracted` and friends — meaning the filter was reading
// the structured metadata all along and the parser contributed nothing to the
// result. Verified against prod: with and without `| json`, the same window
// returns the identical series, null-status clause included.
//
// What it did contribute is label cardinality. Structured metadata already
// carries `requestId`, `trace_id`, `span_id` and `request_url`, all unique per
// request, and every extracted duplicate added another. That label set is the
// identity of the vector `count_over_time` counts, so the inner vector was
// roughly one series per log line.
//
// `| keep` discards every label but this one, after the filter has used the
// others. That puts the inner cardinality at the number of distinct endpoints
// in the window, which is bounded by ROUTE_MAP rather than by traffic — the
// property that matters, since it cannot grow under load.
//
// THE STATUS FILTER RUNS BEFORE THE ENDPOINT REGEX on purpose. Both are label
// filters on structured metadata, so either order returns the same series, but
// the status comparison is a cheap numeric test that discards nearly every
// line, and the endpoint alternation is a regex over a list that can run to a
// hundred entries. Filtering first means the expensive one only ever sees
// errors.
const routeErrorExpr = (
  statusFilter: string,
  endpointPattern: string,
  range: string,
) =>
  [
    `sum by (${ROUTE_LABEL}) (count_over_time(`,
    `{service_name="gp-api", deployment_environment_name="$ENV"}`,
    `|= "Request completed"`,
    `| ${statusFilter}`,
    `| ${ROUTE_LABEL} =~ \`${endpointPattern}\``,
    `| keep ${ROUTE_LABEL}`,
    `[${range}]))`,
  ].join(' ')

/**
 * One group's routes as a LogQL label-matcher pattern.
 *
 * Anchored because an unanchored `GET /v1/contacts` would also swallow
 * `GET /v1/contacts/:id`. A raw string carries the pattern into the expression
 * so the escapes here reach Loki's regex engine rather than being eaten as
 * LogQL string escapes; no endpoint contains a backtick to break out of it.
 */
export const routeEndpointPattern = (endpoints: readonly string[]): string =>
  `^(?:${endpoints
    .map((endpoint) => endpoint.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
    .join('|')})$`

export type RouteAlertGroup = {
  slug: string
  serverErrorsOnly: boolean
  controllers: ControllerName[]
  endpoints: string[]
}

/**
 * Every controller that gets a route alert, bucketed into the smallest number
 * of Loki rules that can still say the right thing.
 *
 * WHY GROUPING IS SAFE, which is the question to ask first. The only thing
 * that varies between the 75 per-controller rules this replaced is which
 * status filter applies (`SERVER_ERRORS_ONLY`). That is a property of the
 * rule, not of the series it returns, so controllers that agree on it can
 * share a rule without any of them changing meaning. The endpoint alternation
 * is what keeps them apart.
 *
 * PAGING STAYS PER-ROUTE. `sum by (request_endpoint)` returns one series per
 * route, Grafana turns each returned series into its own alert instance, and
 * `summaryDetail` puts the endpoint in the title. A grouped rule pages exactly
 * as a per-controller rule did; what it no longer does is name the controller,
 * which the endpoint already implies.
 *
 * DELIVERY IS PER-ROUTE TOO, and that is the notification policy's job, not
 * this file's. The policy groups by `request_endpoint` as well as
 * `alert_slug` (see alert-routing.policy.json), so a second route failing on
 * the same rule gets its own group and its own `group_wait` delivery. Grouped
 * by slug alone, it joined the group the first route had already notified and
 * waited out the 5-minute `group_interval` — by which time a one-minute window
 * had resolved it, and it went out as resolved, which pages nobody. That
 * is how `POST /v1/domains/purchase` was lost on 2026-09-30.
 *
 * Every controller is in here unless `CONTROLLERS_WITHOUT_ROUTE_ALERTS` opts it
 * out, so a new controller is watched by default.
 */
export const routeAlertGroups = (): RouteAlertGroup[] => {
  const groups = new Map<string, RouteAlertGroup>()

  for (const controller of CONTROLLER_NAMES) {
    if (CONTROLLERS_WITHOUT_ROUTE_ALERTS.includes(controller)) continue

    const routes = ROUTE_MAP[controller].filter(
      ({ endpoint }) =>
        !ROUTES_WITHOUT_ROUTE_ALERTS.includes(endpoint) &&
        !VOTER_READ_FANOUT_ENDPOINTS.includes(endpoint),
    )
    if (routes.length === 0) continue

    const serverErrorsOnly = SERVER_ERRORS_ONLY.includes(controller)
    const slug = serverErrorsOnly
      ? 'route-errors-server-errors'
      : 'route-errors'

    const existing = groups.get(slug)
    if (existing) {
      existing.controllers.push(controller)
      existing.endpoints.push(...routes.map(({ endpoint }) => endpoint))
      continue
    }

    groups.set(slug, {
      slug,
      serverErrorsOnly,
      controllers: [controller],
      endpoints: routes.map(({ endpoint }) => endpoint),
    })
  }

  // Sorted so the provisioned order is a property of the definitions rather
  // than of CONTROLLER_NAMES, which is generated from the src tree and reorders
  // whenever a controller is added.
  //
  // Endpoints deduplicated because ROUTE_MAP can carry one twice: `contacts`
  // declares `GET /v1/contacts/:id` on two handlers today. A repeat in the
  // alternation matches identically, so this is legibility rather than
  // correctness — but a reader who finds the same route listed twice in a rule
  // will go looking for the reason, and there isn't one.
  return [...groups.values()]
    .map((group) => ({ ...group, endpoints: [...new Set(group.endpoints)] }))
    .sort((a, b) => a.slug.localeCompare(b.slug))
}

// The rule counts "Request completed" lines, which carry the status but not
// the cause. The cause is on the exception lines logged for the same request,
// and Loki cannot join the two — so the 2026-09-22 sms/draft page needed a
// Loki session to learn it was a schema reject, not the gateway timeout the
// message warns about. The notification now links straight to those lines
// for the route that fired. Built around a sentinel because the endpoint is a
// Grafana template expanded at fire time (`urlquery` is a Go text/template
// builtin) and must not be URL-encoded with the rest, and `$ENV` is restored
// after encoding so buildAlertDescription still substitutes it. An hour rather
// than the rule's own window, and the gap is wider now that every rule
// judges a single minute: one error keeps a page open ~20 minutes and it is read
// later still, so a link scoped to the window would open on nothing.
const GRAFANA_URL = 'https://goodparty.grafana.net'
const LOKI_DATASOURCE_UID = 'grafanacloud-logs'
// Named here as well as in grafana.ts, which is where a rule's own datasource
// is chosen. These two uids only appear in Explore links the notification
// carries, and importing them from grafana.ts would be a cycle: grafana.ts
// imports this module to provision the rules.
const USAGE_DATASOURCE_UID = 'grafanacloud-usage'
const ENDPOINT_SENTINEL = '__ENDPOINT__'
const ENDPOINT_TEMPLATE = '{{ $labels.request_endpoint | urlquery }}'

const errorLinesQuery = [
  `{service_name="gp-api", deployment_environment_name="$ENV"}`,
  `|= "${ENDPOINT_SENTINEL}"`,
  '| json',
  `| request_endpoint = "${ENDPOINT_SENTINEL}"`,
  '| exception_type != ""',
].join(' ')

const errorLinesPane = encodeURIComponent(
  JSON.stringify({
    a: {
      datasource: LOKI_DATASOURCE_UID,
      queries: [
        {
          refId: 'A',
          datasource: { uid: LOKI_DATASOURCE_UID },
          expr: errorLinesQuery,
        },
      ],
      range: { from: 'now-1h', to: 'now' },
    },
  }),
)
  .replace(/%24ENV/g, () => '$ENV')
  .split(ENDPOINT_SENTINEL)
  .join(ENDPOINT_TEMPLATE)

const errorLinesLink = `${GRAFANA_URL}/explore?schemaVersion=1&panes=${errorLinesPane}`

// WHAT THE READER GETS WHEN THERE IS NO ROUTE. Everything above is written for
// an alert instance that carries a `request_endpoint` label, because that is
// what `sum by (request_endpoint)` returns and what the page exists to name.
// An instance that failed to EVALUATE carries no series and therefore no such
// label, and Go's text/template renders a missing key as the literal
// `[no value]` — so on 2026-09-29 at 17:37Z a five-minute network timeout
// between Grafana's alerting engine and its own Prometheus
// (`dial tcp 98.85.154.20:443: i/o timeout`) produced the page
// "[PROD] [priorities] Route errors detected `[no value]`", whose body told its
// reader that `[no value]` had returned error responses and offered a link
// whose Loki query was filtered to `request_endpoint = "<no value>"`. The one
// action the page recommended could only ever open on an empty screen. The
// priorities routes served no requests at all in that hour.
//
// `execErrState: 'Alerting'` is deliberate and stays (see grafana.ts and
// docs/observability.md): a rule that goes quiet when its datasource is
// unreachable reports all-clear precisely when it has stopped looking. What
// does not follow from that is the page having to LIE about what it measured.
//
// The `{{ if }}` is honest rather than a guess at the state, which is the
// objection that kept this out of buildAlertDescription: annotation templating
// cannot see `grafana_state_reason`, but a route rule either has a route label
// or it does not, and on these rules it does not exactly when it did not run.
// No-data cannot be confused with it — `noDataState` is `OK` and never
// notifies.
const NO_ROUTE_SUMMARY = '(this rule could not be evaluated)'

const evaluationFailuresQuery = [
  '(sum(grafanacloud_grafana_instance_alerting_rule_evaluation_failures_total:rate5m)',
  'or on() vector(0))',
  '/',
  'sum(grafanacloud_grafana_instance_alerting_rule_evaluations_total:rate5m)',
].join(' ')

// On `grafanacloud-usage`, which is Prometheus and is not metered against the
// Loki query allowance — so this link keeps working in the case it is for,
// where the reason the page arrived may be that Loki is refusing queries.
const evaluationFailuresLink = `${GRAFANA_URL}/explore?schemaVersion=1&panes=${encodeURIComponent(
  JSON.stringify({
    a: {
      datasource: USAGE_DATASOURCE_UID,
      queries: [
        {
          refId: 'A',
          datasource: { uid: USAGE_DATASOURCE_UID },
          expr: evaluationFailuresQuery,
        },
      ],
      range: { from: 'now-3h', to: 'now' },
    },
  }),
)}`

const NO_ROUTE_MESSAGE = [
  '**No route is named above because this rule did not run.** Alerting could not read its datasource for this evaluation, so no route was checked, and no count in this page measured anything. Nothing here says a request failed.',
  `<${evaluationFailuresLink}|Open the share of rule evaluations that are failing>. Back at zero means one transient evaluation and there is nothing to do here. Still above zero means alerting is blind: every alert now firing is unverified and every silent one unchecked, and \`alerting-rule-evaluations-failing\` is the page that says so.`,
  'The reason this evaluation failed is in the `Error` annotation on the alert instance in Grafana; *View in Grafana* opens the rule.',
].join('\n\n')

/**
 * Route-scoped notification text, guarded on a route actually being named.
 *
 * Wrapping rather than appending: the whole of the route prose is untrue of an
 * instance with no route, so none of it should reach the page, and a reader
 * should not have to work out which half applies to them.
 */
const whenRouteIsNamed = (text: string) =>
  `{{ if $labels.request_endpoint }}${text}{{ else }}${NO_ROUTE_MESSAGE}{{ end }}`

// A 504 from gp-api is a voter query that outran its ceiling, answered with
// "narrow the audience" (see VOTER_QUERY_TIMEOUTS_NOT_PAGED). It is dropped for
// those routes inside the existing server-errors rule rather than by a rule of
// its own, because a third rule is a third Loki read.
const serverErrorFilterFor = (group: RouteAlertGroup) => {
  const silenced = group.endpoints.filter((endpoint) =>
    VOTER_QUERY_TIMEOUTS_NOT_PAGED.some((controller) =>
      ROUTE_MAP[controller].some((route) => route.endpoint === endpoint),
    ),
  )
  if (silenced.length === 0) return serverErrorFilter
  return orNoStatus(
    [
      `( response_statusCode >= 500 and response_statusCode != 504 and ${notARetryLater} )`,
      `( response_statusCode = 504 and ${ROUTE_LABEL} !~ \`${routeEndpointPattern(silenced)}\` and ${notARetryLater} )`,
    ].join(' or '),
  )
}

/**
 * The two rules that watch every route for errors.
 *
 * `noDataState` stays `OK` on these and that is now the correct answer rather
 * than a compromise. A Loki rule that finds no error lines genuinely returns no
 * data, on nearly every route on nearly every evaluation; a Loki rule whose
 * query is broken raises an execution error, which `execErrState: 'Alerting'`
 * pages on. The two are distinguishable again. They were not while these
 * alerts read a Prometheus metric, because PromQL answers a missing metric and
 * a healthy route with the same empty result — which is exactly how a total
 * alerting outage looked exactly like silence.
 */
export const routeErrorAlerts = (): Alert[] =>
  routeAlertGroups().map((group) => {
    const statusFilter = group.serverErrorsOnly
      ? serverErrorFilterFor(group)
      : anyErrorFilter

    const window = MINUTE_WINDOW
    const windowProse = `in the ${window.prose} ending ${window.offsetProse} before this check`

    return {
      slug: group.slug,
      name: `Route errors detected${
        group.serverErrorsOnly ? ' (server errors only)' : ''
      }`,
      type: 'log' as const,
      expr: routeErrorExpr(
        statusFilter,
        routeEndpointPattern(group.endpoints),
        window.range,
      ),
      // Every route rule pages on one error. The voter-read fan-out rule below
      // is the one exception.
      threshold: 0,
      // Zero, and MORE load-bearing on the minute window than it was on the
      // ten. `for` is counted in whole evaluations, so a `for` of '1m' means
      // "breach on two consecutive evaluations" — which on the minute rules is
      // two minutes rather than the twenty it used to mean, but now costs
      // something it did not before. Every error event measured on these routes
      // arrived inside a single minute (see MINUTE_WINDOW above): 5 in one
      // minute, 47 in one minute, 7 in eight seconds. A second consecutive
      // breaching evaluation looks at the NEXT minute, which in every one of
      // those cases was clean — so a `for` above zero would have silenced the
      // exact bursts these rules exist to catch. One error is meant to page.
      for: '0m',
      // Grafana renders annotations per alert instance, so this is what turns
      // one rule back into a page that names the route that actually broke —
      // and, when the rule could not evaluate and there is no route to name,
      // says that instead of rendering `[no value]` as a route.
      summaryDetail: `{{ if $labels.request_endpoint }}\`{{ $labels.request_endpoint }}\`{{ else }}${NO_ROUTE_SUMMARY}{{ end }}`,
      timeRangeSeconds: window.seconds,
      timeRangeOffsetSeconds: window.offsetSeconds,
      evaluationIntervalSeconds: window.seconds,
      message: whenRouteIsNamed(
        [
          group.serverErrorsOnly
            ? `\`{{ $labels.request_endpoint }}\` returned server errors, or no status at all, ${windowProse} (status ≥ 500 or null). 4xx responses are deliberately excluded on this route's controller — see SERVER_ERRORS_ONLY in alerts.ts.${group.serverErrorsOnly && VOTER_QUERY_TIMEOUTS_NOT_PAGED.length > 0 ? ' A 504 on the contacts routes is also excluded: it is a voter query that outran its ceiling and told the user to narrow the audience (VOTER_QUERY_TIMEOUTS_NOT_PAGED in alerts.ts).' : ''}`
            : `\`{{ $labels.request_endpoint }}\` returned unexpected error responses, or no status at all, ${windowProse} (status ≥ 400 excluding ${EXCLUDED_STATUS_PROSE}, or null).`,
          `The rule reads ${window.offsetProse} behind real time so that log lines reaching Loki a few seconds late are still counted, which means this page arrives up to ${window.offsetProse} later than the error would otherwise allow.`,
          `<${errorLinesLink}|Open this route's error lines> to read the exception each failing request logged (type, message, stack trace) before deciding what to fix. *View in Grafana* shows only the count that fired.`,
          `A **null** status means gp-api never wrote one: the request was killed in flight, usually by the gateway’s ~120s idle timeout. Only those running longer than ${NO_STATUS_PROSE} are counted — a shorter one is the caller hanging up, which is not a fault and is far more common. Check \`responseTimeMs\` on those lines; a cluster at ~120,000ms is the timeout, not the handler.`,
        ].join('\n\n'),
      ),
    } satisfies Alert
  })

// ENG-11608. These endpoints need their own rule because Grafana applies a
// threshold to a whole rule, and this one must reach these two routes only.
// The window and status filter match the route rules, so the series is the same.
export const voterReadFanoutAlert = (): Alert => {
  const window = MINUTE_WINDOW
  const windowProse = `in the ${window.prose} ending ${window.offsetProse} before this check`

  return {
    slug: 'voter-read-fanout',
    name: 'Route errors detected (voter read fan-out)',
    type: 'log' as const,
    expr: routeErrorExpr(
      serverErrorFilter,
      routeEndpointPattern(VOTER_READ_FANOUT_ENDPOINTS),
      window.range,
    ),
    // Two in the same minute page; one does not, because one page load fans out
    // into several reads and a lone one is the cold warehouse.
    threshold: VOTER_READ_FANOUT_FLOOR,
    for: '0m',
    summaryDetail: `{{ if $labels.request_endpoint }}\`{{ $labels.request_endpoint }}\`{{ else }}${NO_ROUTE_SUMMARY}{{ end }}`,
    timeRangeSeconds: window.seconds,
    timeRangeOffsetSeconds: window.offsetSeconds,
    evaluationIntervalSeconds: window.seconds,
    message: whenRouteIsNamed(
      [
        `\`{{ $labels.request_endpoint }}\` returned server errors, or no status at all, ${windowProse} (status ≥ 500 or null). This route is here rather than in the main route rule because one page load fans out into several voter reads at once: a single error is treated as a cold-start timeout and does not page, two or more do.`,
        `The rule reads ${window.offsetProse} behind real time so that log lines reaching Loki a few seconds late are still counted, which means this page arrives up to ${window.offsetProse} later than the error would otherwise allow.`,
        `<${errorLinesLink}|Open this route's error lines> to read the exception each failing request logged (type, message, stack trace) before deciding what to fix. *View in Grafana* shows only the count that fired.`,
      ].join('\n\n'),
    ),
  } satisfies Alert
}

// THE OTHER HALF OF ENG-11848: THE CAP IS WATCHED FOR A REFUSAL THAT NEVER
// STOPS, NOT FOR A BIG WAVE.
//
// The route rules ignore a refusal (`notARetryLater` above), which is right for
// a crawl wave and leaves one failure nothing else can see: a wedged cap, for
// example read slots that are taken and never released, refusing every machine read for as
// long as the process lives. Humans are not gated, so the health probe, the
// fleet rule and every route rule stay green while gp-marketing's pages stop
// re-rendering. This rule exists for that case and only that case.
//
// SO IT PAGES ON PERSISTENCE, NOT VOLUME (ENG-11943). It used to page above a
// floor of refusals in ten minutes (1,500, then a proposed 3,000), calibrated
// between a benign wave and the harmful one. No floor can do that job:
//   - The harmful figure is stale. 5,072 refusals in about two minutes on
//     2026-12-01 was the UNBOUNDED waiting room starving the event loop until
//     ECS replaced 21 tasks. The interceptor now refuses immediately once its
//     bounded waiting room is full, so a refusal is cheap and the count no
//     longer tracks harm. The waves since prove it: 594 in ten minutes on
//     2026-12-08 and 1,761 in 30.6 seconds on 2026-12-17 (about 58 a second,
//     FASTER than 2026-12-01's ~42), both harmless.
//   - A count in fixed ten-minute windows splits a short wave across two
//     evaluations, so any floor above half the harmful wave (~2,536) could
//     miss it, and anything below that sits within 1.5x of a benign wave.
// What the 2026-12-01 incident actually looked like, tasks failing their
// health check and being replaced, pages already: `gp-api-fleet-down` and the
// synthetic probe rule (alerts.ts) on the health endpoint, and the route rules
// on any 5xx that is not a refusal.
//
// Every measured wave was over within one or two windows. A cap that has been
// refusing in four consecutive ten-minute windows (about 40 minutes: one
// breaching evaluation plus `for: 30m`) is not a crawl wave; it is wedged, or
// the crawl has outgrown the cap for good, and either is worth a look. The
// assumption is that machine traffic is continuous enough for a wedged cap to
// refuse in every window; a quiet window resets the clock.
//
// IT COSTS ONE READ, HOURS APART: a ten-minute window evaluated every ten
// minutes reads the stream once a day, 1x ingest, where a minute window on a
// minute interval would spend six. Nothing about a wedged cap is measured in
// minutes.
//
// `keepFiringFor` is two evaluation intervals, so one quiet window inside a
// wedge does not resolve and re-page. `or vector(0)` is what makes the hold
// work at all (an idle `sum(count_over_time(...))` returns no series, and
// `noDataState: OK` resolves on no data rather than holding).
//
// `| keep service_name` for the reason the route rules carry theirs: without
// it the counted vector is one series per refusal line, and a wave is measured
// in hundreds of them. Summed either way the value is the same; the label set
// is what can hit Loki's per-query series cap on the day the wave is largest.
const SHED_REFUSAL_LINE = 'Machine read refused'
const SHED_WINDOW: RouteWindow = {
  range: '10m',
  prose: '10 minutes',
  seconds: 600,
  offsetSeconds: 30,
  offsetProse: '30 seconds',
}
// Any refusal counts; persistence is the signal, not volume. See above.
export const SHED_REFUSAL_FLOOR = 0
export const SHED_PERSISTS_FOR = '30m'
export const SHED_KEEP_FIRING_FOR = '20m'

export const routeShedAlerts = (): Alert[] => [
  {
    slug: 'machine-read-shed',
    name: 'Election read cap refusing machine reads for 40 minutes',
    type: 'log' as const,
    expr: [
      `sum(count_over_time(`,
      `{service_name="gp-api", deployment_environment_name="$ENV"}`,
      `|= "${SHED_REFUSAL_LINE}"`,
      `| keep service_name`,
      `[${SHED_WINDOW.range}])) or vector(0)`,
    ].join(' '),
    threshold: SHED_REFUSAL_FLOOR,
    for: SHED_PERSISTS_FOR,
    keepFiringFor: SHED_KEEP_FIRING_FOR,
    timeRangeSeconds: SHED_WINDOW.seconds,
    timeRangeOffsetSeconds: SHED_WINDOW.offsetSeconds,
    evaluationIntervalSeconds: SHED_WINDOW.seconds,
    message: [
      `gp-api refused machine election reads in the last ${SHED_WINDOW.prose}, and in every ten-minute window for about half an hour before that, across every route at once. Each window ends ${SHED_WINDOW.offsetProse} before its check, so the newest refusals are not counted yet.`,
      'A single refusal is the read cap working: a machine caller — in practice gp-marketing’s crawl — asked for more election-db reads at once than `SERVICE_READ_MAX_IN_FLIGHT` allows and was told to come back in 10 (see the class comment in `serviceReadConcurrency.interceptor.ts`). Crawl waves are over within minutes, so they do not page. Refusals that never stop are different: either the cap is wedged (read slots that are taken and never released, so that task refuses every machine read) or the crawl has outgrown the cap for good. Either way gp-marketing’s election pages stop re-rendering while every human-facing signal stays green, because humans are not gated and the route rules ignore a response that carries `Retry-After` (`notARetryLater` in `route-alerts.ts`).',
      'Search Loki for `{service_name="gp-api", deployment_environment_name="prod"} |= "Machine read refused"` and group by instance. Refusals from one or two tasks while the rest are quiet point at a wedged cap: replace those tasks. Refusals spread across every task point at sustained load: look at gp-marketing’s crawl rate, and only then at `SERVICE_READ_MAX_IN_FLIGHT`.',
    ].join('\n\n'),
  },
]
