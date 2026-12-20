import { describe, expect, it } from 'vitest'
import {
  CONTROLLER_NAMES,
  ControllerName,
  ROUTE_MAP,
} from '../../../src/generated/route-types'
import { completionResponse } from '../../../src/observability/logging/logger-module'
import {
  CONTROLLERS_WITHOUT_ROUTE_ALERTS,
  GLOBAL_ALERTS,
  ROUTES_WITHOUT_ROUTE_ALERTS,
  SERVER_ERRORS_ONLY,
  VOTER_QUERY_TIMEOUTS_NOT_PAGED,
} from '../alerts'
import { alertTimeRange } from '../grafana'
import { buildAlertDescription } from './alert-notification'
import {
  ROUTE_EVALUATION_SECONDS,
  routeAlertGroups,
  routeEndpointPattern,
  routeErrorAlerts,
} from './route-alerts'

const GROUPS = routeAlertGroups()
const ALERTS = routeErrorAlerts()

const WATCHED = new Set(
  CONTROLLER_NAMES.filter(
    (controller) => !CONTROLLERS_WITHOUT_ROUTE_ALERTS.includes(controller),
  ),
)

/**
 * The one group a controller belongs to.
 *
 * Asserting there is exactly one here rather than indexing keeps
 * `noUncheckedIndexedAccess` satisfied and re-checks the
 * one-group-per-controller invariant at every call site.
 */
const groupFor = (controller: ControllerName) => {
  const [group, ...rest] = GROUPS.filter((one) =>
    one.controllers.includes(controller),
  )
  if (!group || rest.length > 0) {
    throw new Error(`expected exactly one group for ${controller}`)
  }
  return group
}

/** The alert generated from one group, found by the slug they share. */
const alertFor = (slug: string) => {
  const alert = ALERTS.find((one) => one.slug === slug)
  if (!alert) {
    throw new Error(`no alert is generated for group ${slug}`)
  }
  return alert
}

/**
 * A controller that still gets the wide 4xx filter, derived rather than named.
 *
 * Every test about the 4xx vocabulary needs one, and naming a favourite is how
 * these tests rot: they all said `contacts` until `contacts` joined
 * SERVER_ERRORS_ONLY, at which point the assertions inverted and read as a bug
 * in the filter rather than a stale fixture. Deriving it means adding the next
 * controller to the list moves these tests to another subject instead of
 * breaking them.
 */
const outsideServerErrorsOnly = (): ControllerName => {
  const name = CONTROLLER_NAMES.find(
    (candidate) =>
      !SERVER_ERRORS_ONLY.includes(candidate) &&
      WATCHED.has(candidate) &&
      ROUTE_MAP[candidate].length > 0,
  )
  if (!name) {
    // Not a skip: with every controller on the list there is no 4xx path left
    // to assert, and these tests would pass by vacuously checking nothing.
    throw new Error(
      'every routed controller is in SERVER_ERRORS_ONLY, so nothing pages on 4xx',
    )
  }
  return name
}

/** The alert covering a controller that is outside SERVER_ERRORS_ONLY. */
const anyErrorAlert = () => alertFor(groupFor(outsideServerErrorsOnly()).slug)

/** The alert covering a controller that is inside SERVER_ERRORS_ONLY. */
const serverErrorAlert = () => {
  const name = SERVER_ERRORS_ONLY.find(
    (candidate) => WATCHED.has(candidate) && ROUTE_MAP[candidate].length > 0,
  )
  if (!name) {
    throw new Error('no watched, routed controller is in SERVER_ERRORS_ONLY')
  }
  return alertFor(groupFor(name).slug)
}

// Mirrors grafana.ts's `alert.timeRangeSeconds ?? 600` — the window the
// alerting engine actually fetches when an alert does not pin its own.
const DEFAULT_FETCH_SECONDS = 600

// `max_query_series` on the Loki tenant. A rule returns one series per route
// that errored in its window, so only a rule whose own route list reaches the
// cap could ever exceed it on a single evaluation.
const MAX_QUERY_SERIES = 500

const UNIT_SECONDS: Record<string, number> = { s: 1, m: 60, h: 3600, d: 86400 }

const toSeconds = (amount: string, unit: string) =>
  Number(amount) * (UNIT_SECONDS[unit.charAt(0)] ?? 0)

/** Seconds covered by the range vector in a LogQL expression. */
const rangeSeconds = (expr: string) => {
  const match = /\[(\d+)([smhd])\]/.exec(expr)
  const [, amount, unit] = match ?? []
  if (!amount || !unit) {
    throw new Error(`no range vector in expr: ${expr}`)
  }
  return toSeconds(amount, unit)
}

/** The window the notification tells the reader it looked at, in seconds. */
const promisedWindow = (message: string) => {
  const match =
    /in the (\d+) (seconds|minutes|hours) ending (\d+) (seconds|minutes|hours) before/.exec(
      message,
    )
  const [, amount, unit, offset, offsetUnit] = match ?? []
  if (!amount || !unit || !offset || !offsetUnit) {
    throw new Error(`message does not state a numeric window: ${message}`)
  }
  return {
    width: toSeconds(amount, unit),
    offset: toSeconds(offset, offsetUnit),
  }
}

/**
 * The endpoint alternation out of a LogQL label matcher.
 *
 * Read out of a backtick raw string, which is what carries the pattern into
 * the expression. Unlike the PromQL double-quoted string this replaced, LogQL
 * does not unescape it, so what is read here is exactly what Loki's regex
 * engine compiles, and `new RegExp` on it tests the real thing.
 */
const endpointPattern = (expr: string) => {
  const [, pattern] = /request_endpoint =~ `([^`]*)`/.exec(expr) ?? []
  if (pattern === undefined) {
    throw new Error(`no endpoint matcher in expr: ${expr}`)
  }
  return pattern
}

// The rules that replaced 75 per-controller ones. The only thing that varies
// between those is which status filter applies. That is a property of the
// rule rather than of the series it returns, which is why controllers that
// agree on it can share a rule without any of them changing meaning.
describe('route alert groups', () => {
  // THE COUNT IS THE COST, which is the only reason it is pinned rather than
  // derived. A Loki rule's daily read volume is its fetch window divided by
  // its evaluation interval, and every one of these selects the whole gp-api
  // stream, so once the window is at the gapless floor the only lever left is
  // how many rules there are. 75 of them at that floor was 75x ingest: 2,690
  // GB/day measured on 2026-09-28, then Grafana Cloud 429s, and then, because
  // `exec_err_state` is `Alerting`, all 154 rules firing at once while
  // production was healthy. Two is two. A change that adds a third is a
  // change to the bill, and should have to say so here.
  it('collapses every watched controller into two rules', () => {
    expect(GROUPS).toHaveLength(2)
    expect(ALERTS).toHaveLength(GROUPS.length)
  })

  // The slug is the alert's identity in Grafana and in the routing snapshot.
  // Two groups sharing one would provision a single rule under whichever
  // definition Pulumi applied last, and the other group's controllers would go
  // silent with nothing anywhere saying so.
  it('gives every group a slug of its own', () => {
    const slugs = GROUPS.map((group) => group.slug)
    expect(new Set(slugs).size).toBe(slugs.length)
  })

  // The invariant the whole collapse rests on: bucketing is only safe if it
  // partitions. A controller in two groups pages twice for one error; a
  // controller in none is silent, which is the failure mode no alert reports.
  it('covers every watched, routed controller exactly once', () => {
    for (const controller of CONTROLLER_NAMES) {
      if (!WATCHED.has(controller)) continue
      if (ROUTE_MAP[controller].length === 0) continue

      const covering = GROUPS.filter((group) =>
        group.controllers.includes(controller),
      )
      expect(covering.length, controller).toBe(1)
    }
  })

  // The SNS webhook answers 503 by design when inbound mail is not wired, so
  // its route is out of every alternation while its controller's other routes
  // stay watched.
  it('keeps opted-out routes out of every alternation', () => {
    for (const endpoint of ROUTES_WITHOUT_ROUTE_ALERTS) {
      for (const group of GROUPS) {
        expect(group.endpoints, group.slug).not.toContain(endpoint)
      }
    }
    expect(GROUPS.flatMap((group) => group.endpoints)).toContain(
      'GET /v1/email/unsubscribe',
    )
  })

  // An opted-out controller is not in a group at all, rather than
  // provisioned paused. That makes the opt-out list the only way a routed
  // controller can be unwatched, and this is what keeps the list honest: an
  // opted-out route appearing in an endpoint alternation would page for a
  // route nobody meant to watch.
  it('never covers a controller that opted out', () => {
    const optedOut = new Set(CONTROLLERS_WITHOUT_ROUTE_ALERTS)

    for (const group of GROUPS) {
      for (const controller of group.controllers) {
        expect(optedOut.has(controller), `${controller} in ${group.slug}`).toBe(
          false,
        )
      }
    }
  })
})

describe('the grouped route alerts', () => {
  // The whole point of the 2026-09-28 rollback. The two recording rules that
  // sat between these alerts and Loki never wrote a datapoint, because
  // Grafana's writer rejects the `timeseries-multi` a Loki instant query
  // returns, and they reported `health: ok` throughout. So 168 alert rules
  // read a metric nobody wrote and, with `noDataState: OK`, none of them could
  // fire at all. A PromQL metric selector here is that outage; a stream
  // selector is what makes a broken query raise an execution error instead of
  // looking like silence.
  it('reads the Loki stream rather than a recorded metric', () => {
    for (const alert of ALERTS) {
      expect(alert.type, alert.slug).toBe('log')
      expect(alert.expr, alert.slug).toContain('service_name="gp-api"')
      expect(alert.expr, alert.slug).not.toContain('gp_api:')
      expect(alert.expr, alert.slug).not.toMatch(/sum_over_time\(/)
    }
  })

  // THE COST PROPERTY, AS A TEST. A rule's Loki bill is its fetch window
  // divided by its evaluation interval — the number of times a day it re-reads
  // the same bytes. At 1:1 each log line is read exactly once, which is the
  // floor for a rule that cannot afford to miss an error and is the entire
  // point of this collapse. A window wider than the interval silently
  // re-reads, which is the defect that produced 2,690 GB/day and the
  // 2026-09-28 429s, so it fails the suite rather than living in a comment.
  it('reads each log line exactly once', () => {
    for (const alert of ALERTS) {
      const window = alert.timeRangeSeconds
      const interval = alert.evaluationIntervalSeconds

      expect(window, alert.slug).toBeGreaterThan(0)
      expect(interval, alert.slug).toBe(window)
    }
  })

  // Grafana evaluates a rule group as a unit, so the group's interval is the
  // one that actually runs, and grafana.ts provisions every route rule into
  // one group on ROUTE_EVALUATION_SECONDS. An alert claiming another interval
  // would make the ratio asserted above fiction.
  it('evaluates on the interval its rule group is provisioned for', () => {
    for (const alert of ALERTS) {
      expect(alert.evaluationIntervalSeconds, alert.slug).toBe(
        ROUTE_EVALUATION_SECONDS,
      )
    }
  })

  // THE LATENCY PROPERTY, AS A TEST, because it is the one a cost change would
  // quietly take back. Every rule judges one minute, so every rule reaches a
  // page within 90 seconds of the error: the 60-second window plus the 30
  // seconds it trails real time by.
  it('judges a 60-second window that ends 30 seconds before evaluation', () => {
    for (const alert of ALERTS) {
      const { from, to } = alertTimeRange(alert)

      expect(from - to, alert.slug).toBe(60)
      expect(to, alert.slug).toBe(30)
      expect(rangeSeconds(alert.expr), alert.slug).toBe(from - to)
    }
  })

  // Back to back is what makes the shift free: each evaluation's window starts
  // exactly where the previous one ended, so no line is read by two
  // evaluations and none falls between two.
  it('tiles consecutive evaluations with no gap and no overlap', () => {
    for (const alert of ALERTS) {
      const { from, to } = alertTimeRange(alert)
      const interval = alert.evaluationIntervalSeconds ?? 60
      const window = (evaluatedAt: number) => ({
        start: evaluatedAt - from,
        end: evaluatedAt - to,
      })

      for (const t of [0, 60, 600, 86_340]) {
        expect(window(t + interval).start, alert.slug).toBe(window(t).end)
      }
    }
  })

  // THE REASON FOR THE SHIFT, AS A TEST. A line stamped `ts` reaches Loki
  // `lag` seconds later. An evaluation at `t` counts it only if `ts` is inside
  // its window AND the line has arrived by `t`. Sweeping every second of an
  // hour at a 5-second lag (4.6s was measured on 2026-09-29), the shifted
  // window counts every line exactly once, while the same rule ending at `now`
  // loses every line stamped in the last 5 seconds of a window — the premise,
  // proved rather than asserted.
  it('counts every line that reaches Loki within 30 seconds, and the old window did not', () => {
    const LAG = 5
    const timesCounted = (
      range: { from: number; to: number },
      interval: number,
      ts: number,
      lag: number,
    ) => {
      let count = 0
      for (let t = 0; t <= 3_600 + range.from + interval; t += interval) {
        const inWindow = ts >= t - range.from && ts < t - range.to
        if (inWindow && ts + lag <= t) count += 1
      }
      return count
    }

    for (const alert of ALERTS) {
      const range = alertTimeRange(alert)
      const interval = alert.evaluationIntervalSeconds ?? 60
      const unshifted = { from: range.from - range.to, to: 0 }

      for (let ts = 60; ts < 3_600; ts += 1) {
        expect(
          timesCounted(range, interval, ts, LAG),
          `${alert.slug} @${ts}`,
        ).toBe(1)
        expect(
          timesCounted(range, interval, ts, range.to),
          `${alert.slug} @${ts}`,
        ).toBe(1)
      }

      const lostBefore = []
      for (let ts = 60; ts < 3_600; ts += 1) {
        if (timesCounted(unshifted, interval, ts, LAG) === 0)
          lostBefore.push(ts)
      }
      expect(lostBefore.length, alert.slug).toBeGreaterThan(0)
      expect(lostBefore.every((ts) => ts % interval >= interval - LAG)).toBe(
        true,
      )
    }
  })

  // The message has to warn the reader that the page trails the error, or a
  // responder comparing the page time against the logs will distrust both.
  it('says the window trails real time and what that costs', () => {
    for (const alert of ALERTS) {
      expect(alert.message, alert.slug).toContain(
        'later than the error would otherwise allow',
      )
    }
  })

  // Zero, and the reason is stronger on a minute window than it was on ten.
  // `for` counts whole evaluations, so '1m' means "breach twice in a row" —
  // and the second evaluation reads the NEXT minute. Every error event measured
  // on these routes arrived inside a single minute (5 in one, 47 in one, 7 in
  // eight seconds), with the following minute clean, so any `for` above zero
  // would silence the exact bursts these rules exist to catch.
  it('waits no extra evaluation before firing', () => {
    for (const alert of ALERTS) {
      expect(alert.for, alert.slug).toBe('0m')
    }
  })

  it('splits the single read into one series per route', () => {
    for (const alert of ALERTS) {
      expect(alert.expr, alert.slug).toContain('sum by (request_endpoint)')
    }
  })

  // The rule reads the whole gp-api stream, so the endpoint pattern is the
  // only thing keeping a group to its own controllers. Without it a `contacts`
  // page would fire for a `polls` route, and every opted-out controller's
  // routes would page through whichever group happened to read them first.
  it('matches every route in its own group', () => {
    for (const group of GROUPS) {
      const pattern = new RegExp(endpointPattern(alertFor(group.slug).expr))
      for (const endpoint of group.endpoints) {
        expect(pattern.test(endpoint), `${group.slug}: ${endpoint}`).toBe(true)
      }
    }
  })

  it('matches no route from outside its own group', () => {
    const everyEndpoint = Object.values(ROUTE_MAP)
      .flat()
      .map(({ endpoint }) => endpoint)

    for (const group of GROUPS) {
      const pattern = new RegExp(endpointPattern(alertFor(group.slug).expr))
      const own = new Set(group.endpoints)

      for (const endpoint of everyEndpoint) {
        if (own.has(endpoint)) continue
        expect(pattern.test(endpoint), `${group.slug}: ${endpoint}`).toBe(false)
      }
    }
  })

  // Loki anchors a label-matcher regex on its own, but the alternation is
  // written anchored anyway: unanchored, `GET /v1/contacts` would also swallow
  // `GET /v1/contacts/:id`, silently merging two routes into one alert
  // instance and losing the one that fired second.
  it('anchors the endpoint alternation', () => {
    for (const group of GROUPS) {
      const pattern = endpointPattern(alertFor(group.slug).expr)
      expect(pattern.startsWith('^(?:'), group.slug).toBe(true)
      expect(pattern.endsWith(')$'), group.slug).toBe(true)

      const compiled = new RegExp(pattern)
      for (const endpoint of group.endpoints) {
        expect(compiled.test(`${endpoint}/zzz`), endpoint).toBe(false)
      }
    }
  })

  // The pattern goes into a LogQL backtick raw string, so a backtick reaching
  // it would terminate that string early and produce a rule that either fails
  // to parse at provision time or matches the wrong thing.
  it('builds a pattern no endpoint can break out of', () => {
    for (const { endpoint } of Object.values(ROUTE_MAP).flat()) {
      expect(endpoint).not.toContain('`')
    }

    for (const group of GROUPS) {
      expect(routeEndpointPattern(group.endpoints), group.slug).not.toContain(
        '`',
      )
    }
  })

  // THE SUBTLEST THING IN THIS FILE, and the only regression here that fails
  // nowhere else: the escaping has to reach Loki's regex engine as written.
  // The backtick raw string carries it verbatim, since LogQL does not unescape
  // one, so exactly one backslash is correct here. The PromQL double-quoted
  // spelling this replaced needed two, because Go unescaping ate one before
  // the matcher compiled. Doubling it now would match a literal backslash
  // instead of the dot and the rule would silently watch nothing. No real
  // endpoint carries a metacharacter today, so this is pinned against a
  // synthetic one.
  it('escapes a regex metacharacter exactly once', () => {
    const pattern = routeEndpointPattern(['GET /v1/a.b'])

    expect(pattern).toBe('^(?:GET /v1/a\\.b)$')

    const compiled = new RegExp(pattern)
    expect(compiled.test('GET /v1/a.b')).toBe(true)
    expect(compiled.test('GET /v1/aXb')).toBe(false)
  })

  // Grafana renders annotations per alert instance, so this is what turns one
  // rule back into a page that names the route that broke. Without it the
  // notification says only which team is unhappy, which is a strictly worse
  // page than the per-controller rules it replaces.
  it('names the offending route in the notification', () => {
    for (const alert of ALERTS) {
      expect(alert.summaryDetail, alert.slug).toContain(
        '$labels.request_endpoint',
      )
      expect(alert.message, alert.slug).toContain('$labels.request_endpoint')
    }
  })

  // The rule counts "Request completed" lines, which carry the status but
  // not the cause. The cause is on the exception lines for the same request,
  // one query away — and on 2026-09-22 a POST /v1/outreach/sms/draft page
  // took a Loki session to learn it was a schema-length reject, not the
  // gateway timeout the message warns about. The link lands the reader on
  // those lines for the route that actually fired.
  it('links the reader to the error lines for the route that fired', () => {
    for (const alert of ALERTS) {
      expect(alert.message, alert.slug).toContain(
        'https://goodparty.grafana.net/explore',
      )
      expect(alert.message, alert.slug).toContain(
        '{{ $labels.request_endpoint | urlquery }}',
      )
      expect(alert.message, alert.slug).toContain('exception_type')

      const description = buildAlertDescription(alert, 'prod')
      expect(description, alert.slug).toContain('deployment_environment_name')
      expect(description, alert.slug).toContain('prod')
      expect(description, alert.slug).not.toContain('$ENV')
    }
  })

  // A rule that could not evaluate returns no series, so its alert instance
  // carries no `request_endpoint` — and Go's text/template renders a missing key
  // as the literal `[no value]`. On 2026-09-29 at 17:37Z a five-minute network
  // timeout to Grafana's own Prometheus therefore paged as "[priorities] Route
  // errors detected `[no value]`", with a body asserting that `[no value]` had
  // returned errors and a link filtered to `request_endpoint = "<no value>"`,
  // which can only ever open on an empty screen. The routes named had served no
  // requests at all that hour.
  describe('when the rule could not evaluate and no route is named', () => {
    // The whole of the route prose is untrue of such an instance, so the guard
    // has to wrap it rather than append to it. Parsed rather than pattern-
    // matched so the assertions below read the branch a responder would see.
    const branches = (text: string) => {
      const match =
        /^\{\{ if \$labels\.request_endpoint \}\}([\s\S]*)\{\{ else \}\}([\s\S]*)\{\{ end \}\}$/.exec(
          text,
        )
      const [, named, unnamed] = match ?? []
      if (named === undefined || unnamed === undefined) {
        throw new Error(`text is not guarded on a route being named: ${text}`)
      }
      return { named, unnamed }
    }

    it('says so in the title instead of naming a route', () => {
      for (const alert of ALERTS) {
        const { named, unnamed } = branches(alert.summaryDetail ?? '')

        expect(named, alert.slug).toContain('{{ $labels.request_endpoint }}')
        expect(unnamed, alert.slug).toBe('(this rule could not be evaluated)')
      }
    })

    // The failure mode this exists to stop is a page that reads as a route
    // outage. Nothing in the branch may claim a request failed, and nothing in
    // it may interpolate the label that is not there.
    it('drops every claim about a route, and every link that filters on one', () => {
      for (const alert of ALERTS) {
        const { unnamed } = branches(alert.message)

        expect(unnamed, alert.slug).not.toContain('$labels.request_endpoint')
        expect(unnamed, alert.slug).not.toContain('returned')
        expect(unnamed, alert.slug).toContain('did not run')
      }
    })

    // The one thing a responder can act on is whether alerting is still blind,
    // and the datasource that answers it has to be one the failure does not
    // take with it: `grafanacloud-usage` is Prometheus and is not metered
    // against the Loki query allowance, so it still answers when Loki is
    // refusing queries with 429.
    it('links the evaluation-failure share on a datasource that survives the failure', () => {
      for (const alert of ALERTS) {
        const { unnamed } = branches(alert.message)

        expect(unnamed, alert.slug).toContain(
          'https://goodparty.grafana.net/explore',
        )
        expect(unnamed, alert.slug).toContain('grafanacloud-usage')
        expect(unnamed, alert.slug).toContain(
          encodeURIComponent('alerting_rule_evaluation_failures_total:rate5m'),
        )
        expect(unnamed, alert.slug).not.toContain('grafanacloud-logs')
      }
    })

    // Both halves survive the description builder, which is what Grafana is
    // actually given. An `$ENV` left in the guarded branch would reach Slack
    // verbatim.
    it('substitutes the environment in both branches', () => {
      for (const alert of ALERTS) {
        const description = buildAlertDescription(alert, 'prod')

        expect(description, alert.slug).toContain(
          '{{ if $labels.request_endpoint }}',
        )
        expect(description, alert.slug).toContain('{{ end }}')
        expect(description, alert.slug).not.toContain('$ENV')
      }
    })
  })

  // Per rule, not across the route map. A query only returns the routes that
  // errored in the window, so the whole map reaching the cap means more than
  // 500 distinct routes failing in one minute: a total outage, which the CPU,
  // memory and probe rules page on. Even then the rule fails to evaluate and
  // pages through execErrState, without naming routes. Bounding the whole map
  // instead made every new controller choose between its alerts and the cap.
  it('keeps every group under the tenant series cap', () => {
    for (const group of GROUPS) {
      expect(group.endpoints.length, group.slug).toBeLessThan(MAX_QUERY_SERIES)
    }
  })

  // The regression: the vector was written `[1h]` while these alerts take the
  // default 600s fetch, which silently caps it. The rule only ever saw ten
  // minutes of logs, so the extra fifty minutes of vector bought nothing.
  it('keeps the range vector inside the window the engine fetches', () => {
    for (const alert of ALERTS) {
      const fetched = alert.timeRangeSeconds ?? DEFAULT_FETCH_SECONDS
      expect(rangeSeconds(alert.expr), alert.slug).toBeLessThanOrEqual(fetched)
    }
  })

  // The other half of that regression, and the one a responder pays for: the
  // message said "in the last hour", so triage swept an hour of logs for
  // errors that could only have come from the last ten minutes.
  it('promises the reader the window it actually queried', () => {
    for (const alert of ALERTS) {
      const { from, to } = alertTimeRange(alert)
      expect(promisedWindow(alert.message), alert.slug).toEqual({
        width: rangeSeconds(alert.expr),
        offset: to,
      })
      expect(from - to, alert.slug).toBe(rangeSeconds(alert.expr))
    }
  })

  // THE INNER VECTOR'S WIDTH, AS A TEST. `count_over_time` counts one series
  // per distinct label set, and on these lines the label set is structured
  // metadata — which carries `requestId`, `trace_id`, `span_id` and
  // `request_url`, all unique per request. Left alone, the vector being
  // counted is about one series per log line, sized by traffic rather than by
  // anything we control, and a `| json` on top of that doubles it (Grafana
  // Cloud already promoted those fields, so the parser only adds
  // `*_extracted` copies of labels the filter was reading anyway).
  //
  // `| keep` after the filter is what bounds it: the counted vector then
  // carries exactly the label the rule groups by, so its width is the number
  // of distinct endpoints — bounded by ROUTE_MAP rather than by traffic.
  // Asserted as an equality with the `sum by` grouping rather than as
  // "contains keep", because the two have to agree: a `keep` that dropped the
  // grouping label would collapse every route into one unlabelled series and
  // the notification, which reads `$labels.request_endpoint`, would render an
  // empty route name on every page.
  it('counts a vector carrying only the label it groups by', () => {
    for (const alert of ALERTS) {
      const [, grouped] = /^sum by \(([^)]*)\)/.exec(alert.expr) ?? []
      const [, kept] = /\|\s*keep\s+([^[|]+)/.exec(alert.expr) ?? []

      const labels = (list: string | undefined) =>
        (list ?? '')
          .split(',')
          .map((label) => label.trim())
          .filter(Boolean)
          .sort()

      expect(labels(kept), alert.slug).toEqual(labels(grouped))
      expect(labels(grouped).length, alert.slug).toBeGreaterThan(0)
    }
  })

  // The specific edit that reintroduces the above. A parser with no field list
  // extracts every key in the line into the vector's identity, so it is never
  // what these rules want — and here it would not even be doing the extraction
  // it looks like it is doing, since the fields it names arrive as structured
  // metadata and Loki renames the parser's output to `*_extracted`. A field
  // list is fine; a bare parser is the regression.
  it('extracts no per-request field into the counted vector', () => {
    for (const alert of ALERTS) {
      expect(alert.expr, alert.slug).not.toMatch(
        /\|\s*(json|logfmt|pattern|regexp)\s*(\||\[)/,
      )
    }
  })

  // Every rule reads the one stream, and every one carries `$ENV` — grafana.ts
  // substitutes the environment into `expr` on provision, and a rule that
  // hardcoded one would have dev and prod judging the same logs.
  it('reads one stream, in the environment grafana.ts substitutes', () => {
    for (const alert of ALERTS) {
      expect(alert.expr, alert.slug).toContain(
        '{service_name="gp-api", deployment_environment_name="$ENV"}',
      )
      expect(alert.expr, alert.slug).toContain('|= "Request completed"')
    }
  })
})

// The status vocabulary. It lives on the two expressions now rather than on
// two recording rules, so every assertion about WHICH statuses count reads the
// filter and the prose that describes it off the same object again.
describe('which statuses count as an error', () => {
  // SERVER_ERRORS_ONLY: door knocking answers an over-budget knock with 429
  // and an ineligible district with 400, so paging on 4xx would page on the
  // feature working. Now that 400 is excluded everywhere, 429 is the part
  // still doing the work here — the 400s would be dropped by the default
  // filter too.
  //
  // Derived over the whole list rather than asserted on door-knocking, so the
  // list is what decides for any membership rather than one controller being
  // special-cased somewhere.
  it('pages on 5xx only for every controller in SERVER_ERRORS_ONLY', () => {
    for (const name of SERVER_ERRORS_ONLY) {
      if (!WATCHED.has(name) || ROUTE_MAP[name].length === 0) continue

      const group = groupFor(name)
      expect(group.serverErrorsOnly, name).toBe(true)

      const { expr } = alertFor(group.slug)
      expect(expr, name).toContain('response_statusCode >= 500')
      expect(expr, name).not.toContain('response_statusCode >= 400')
    }
  })

  // A 504 is a voter query that outran its ceiling (the 10-second inline wait
  // since 13 December 2026, or a broad audience) and told the user to narrow
  // the audience. It must stop paging only on the routes in
  // VOTER_QUERY_TIMEOUTS_NOT_PAGED: any other route still pages, and 500, 502
  // and a null status still page everywhere. Both rule groups carry the
  // exclusion because the constant is not limited to SERVER_ERRORS_ONLY.
  it('drops 504 only on the routes in VOTER_QUERY_TIMEOUTS_NOT_PAGED', () => {
    const excluded = VOTER_QUERY_TIMEOUTS_NOT_PAGED.flatMap((controller) =>
      ROUTE_MAP[controller].map(({ endpoint }) => endpoint),
    )
    expect(excluded.length).toBeGreaterThan(0)
    expect(excluded).toContain('GET /v1/phone-banking/lists/:id')

    for (const group of GROUPS) {
      const { expr, message } = alertFor(group.slug)
      const silenced = group.endpoints.filter((endpoint) =>
        excluded.includes(endpoint),
      )
      if (silenced.length === 0) continue

      const pattern = new RegExp(routeEndpointPattern([...new Set(silenced)]))
      const unlisted = group.endpoints.find(
        (endpoint) => !excluded.includes(endpoint),
      )
      expect(unlisted, group.slug).toBeDefined()
      expect(pattern.test(unlisted as string), group.slug).toBe(false)

      expect(expr, group.slug).toContain(
        `( response_statusCode = 504 and request_endpoint !~ \`${routeEndpointPattern([...new Set(silenced)])}\` and response_retryAfter = "" )`,
      )
      expect(expr, group.slug).toContain('response_statusCode = ""')
      if (group.serverErrorsOnly) {
        expect(expr, group.slug).toContain(
          '( response_statusCode >= 500 and response_statusCode != 504 and response_retryAfter = "" )',
        )
      } else {
        expect(expr, group.slug).toMatch(
          /response_statusCode >= 400 and response_statusCode != 504/,
        )
      }
      for (const controller of VOTER_QUERY_TIMEOUTS_NOT_PAGED) {
        if (
          ROUTE_MAP[controller].some((route) =>
            silenced.includes(route.endpoint),
          )
        ) {
          expect(message, group.slug).toContain(controller)
        }
      }
    }
  })

  it('drops the 504 on the phone-banking list route and keeps it elsewhere', () => {
    const group = groupFor('phone-banking')
    const { expr } = alertFor(group.slug)
    const excluded = VOTER_QUERY_TIMEOUTS_NOT_PAGED.flatMap((controller) =>
      ROUTE_MAP[controller].map(({ endpoint }) => endpoint),
    )
    const pattern = new RegExp(routeEndpointPattern([...new Set(excluded)]))

    expect(pattern.test('GET /v1/phone-banking/lists/:id')).toBe(true)
    expect(pattern.test('GET /v1/campaigns/tcr-compliance/mine')).toBe(false)
    expect(expr).toContain('response_statusCode = 504')
    expect(expr).toContain('response_statusCode = ""')
  })

  // The per-controller filter has to survive the collapse: a controller outside
  // SERVER_ERRORS_ONLY must still get the wider filter rather than inherit its
  // neighbour's. The subject is DERIVED rather than named, because naming one
  // is how this test rots — it said `contacts` until `contacts` was added to
  // the list, at which point the assertion inverted and the failure read as a
  // bug in the filter rather than a stale fixture.
  it('pages on 4xx too for a controller outside SERVER_ERRORS_ONLY', () => {
    const controller = outsideServerErrorsOnly()
    expect(groupFor(controller).serverErrorsOnly, controller).toBe(false)

    const { expr } = anyErrorAlert()
    expect(expr).toContain('response_statusCode >= 400')
    expect(expr).not.toContain('response_statusCode >= 500')
  })

  // The codes are written out rather than imported from the source list on
  // purpose: importing would assert the constant equals itself, and this test
  // exists to fail loudly when someone edits that list. 400 is the one worth
  // naming — it was counted until this list gained it, and a single validation
  // refusal or Pro gate hit was enough to page, which is what taught us a 400
  // is never evidence of a fault on its own.
  it('excludes the designed client-error vocabulary, 400 included', () => {
    const { expr } = anyErrorAlert()

    for (const code of [400, 401, 402, 403, 404, 409, 498]) {
      expect(expr).toContain(`response_statusCode != ${code}`)
    }
  })

  // The prose used to restate the exclusions as a hardcoded string, so it was
  // one edit away from telling whoever it paged that a status it had just
  // stopped counting was still in scope. Both sides now read one constant;
  // this pins them together without naming the codes a third time.
  it('tells the reader the same exclusions the filter applies', () => {
    const alert = anyErrorAlert()
    const filtered = [...alert.expr.matchAll(/response_statusCode != (\d+)/g)]
      .map(([, code]) => code)
      // 504 is excluded only on the designed voter-query timeout routes, so
      // its prose is separate from the unconditional status vocabulary.
      .filter((code) => code !== '504')
    const [, prose] =
      /status ≥ 400 excluding ([\d/]+)/.exec(alert.message) ?? []

    expect(filtered.length).toBeGreaterThan(0)
    expect(prose?.split('/')).toEqual(filtered)
    expect(alert.message).toContain('504')
  })

  // The blind spot this closes: a request the gateway kills mid-flight logs
  // `statusCode: null`, which is neither 4xx nor 5xx, so no status-range
  // filter matched it. Two door-knocking pack timeouts in seven days paged
  // nobody. Loki drops a null field and reads a missing label as empty, so
  // the empty-string comparison is what catches it either way.
  it('pages when a request completes with no status at all', () => {
    for (const alert of ALERTS) {
      expect(alert.expr, alert.slug).toContain('response_statusCode = ""')
      expect(alert.message, alert.slug).toContain('null')
    }
  })

  // "We never answered" covers two things, and only one is a fault: the gateway
  // gave up on us, or the caller did. The second is not actionable and is four
  // fifths of the volume — 2,345 of 2,348 null statuses in dev over the 30 days
  // to 2026-09-17 ran under 30s, which is the E2E suite aborting requests as it
  // navigates, logged at `info` with `bytes: null`. Without a floor this clause
  // pages on users closing tabs, and across every controller that is the kind
  // of alert someone mutes.
  it('ignores a null status the caller caused by hanging up', () => {
    for (const alert of ALERTS) {
      expect(alert.expr, alert.slug).toMatch(/responseTimeMs > \d+/)
    }
  })

  // The floor has to sit between the two populations it separates: above any
  // real handler, and below the gateway's ~120s idle timeout, or it discards
  // the timeouts the clause exists to catch along with the aborts.
  it('puts the floor under the gateway timeout it has to catch', () => {
    for (const alert of ALERTS) {
      const floor = Number(/responseTimeMs > (\d+)/.exec(alert.expr)?.[1])

      expect(floor, alert.slug).toBeGreaterThan(5_000)
      expect(floor, alert.slug).toBeLessThan(120_000)
    }
  })

  // The message tells whoever is paged what to look for, so it has to state
  // the floor and name the field they will read it off. Reading "the request
  // was killed in flight" and then finding nothing under 30s in the logs is
  // how someone concludes the alert is broken.
  it('says that short no-status requests are excluded', () => {
    for (const alert of ALERTS) {
      expect(alert.message, alert.slug).toMatch(/30 seconds/)
      expect(alert.message, alert.slug).toContain('responseTimeMs')
    }
  })

  // It has to catch the timeout without dragging the 4xx vocabulary back in —
  // a null status is the absence of one, so it can't overlap with 429 or 400.
  // Asserted on a server-error rule only, which is the same scope it always
  // had: the wide rule names 4xx codes deliberately, to exclude them.
  it('admits no 4xx alongside the null-status clause', () => {
    expect(serverErrorAlert().expr).not.toMatch(
      /response_statusCode\s*[<>=!]+\s*4\d\d/,
    )
  })

  // `A and B or C` is one precedence misread away from paging on every 401.
  it('parenthesizes the status clauses', () => {
    for (const group of GROUPS) {
      const { expr } = alertFor(group.slug)

      if (group.serverErrorsOnly) {
        expect(expr, group.slug).toMatch(/\( response_statusCode >= 500[ )]/)
      } else {
        expect(expr, group.slug).toContain('( response_statusCode >= 400')
      }
      expect(expr, group.slug).toContain(') or (')
    }
  })
})

// The gap these guard is not a wrong alert but an absent one, which is the
// failure mode no alert can report. CONTROLLERS_WITHOUT_ROUTE_ALERTS is the
// only way a controller goes unwatched, so it has to stay honest.
describe('every controller is accounted for', () => {
  // Keeps the list honest: an entry that no longer names
  // a real controller is a claim about nothing, and would quietly absorb a
  // future controller that reused the name. `ControllerName` catches a typo at
  // compile time, but not an entry left behind when a controller is deleted.
  it('names only controllers that exist', () => {
    const stale = CONTROLLERS_WITHOUT_ROUTE_ALERTS.filter(
      (controller) => !CONTROLLER_NAMES.includes(controller),
    )

    expect(stale).toEqual([])
  })

  // The two public controllers and the hand-written rule each one carries in
  // addition to its generated route alert.
  //
  // These were opted OUT until 2026-09, on the argument that a threshold-0 rule
  // would fire permanently on their traffic. Measuring said otherwise — 2 hours
  // out of 168 contained a qualifying error — so they now have both a generated
  // rule and a ratio rule, and the pairing below is about keeping the second half.
  const BESPOKE_COVERAGE: ReadonlyArray<readonly [ControllerName, string]> = [
    ['public-campaigns', 'public-campaigns-lookup-error-ratio'],
    ['public-person-profiles', 'public-person-profiles-error-ratio'],
  ]

  // Both halves do different jobs, and the reason for keeping the ratio rule is
  // the weaker of the two claims, so it is the one that needs a test: the
  // generated rule is what would survive deleting it, which makes the deletion
  // look free. It is not — the ratio rule is what still works if these routes'
  // error volume returns to where it was when the generated rule was judged
  // unusable.
  it('keeps both layers on the two public controllers', () => {
    const slugs = new Set(GLOBAL_ALERTS.map((alert) => alert.slug))

    for (const [controller, slug] of BESPOKE_COVERAGE) {
      expect(
        WATCHED.has(controller),
        `${controller} is public and should not be opted out, so it belongs to a route alert group`,
      ).toBe(true)

      expect(
        slugs.has(slug),
        `${slug} is gone from GLOBAL_ALERTS, leaving ${controller} with only a threshold-0 rule — which is the rule that gets muted if this route's error volume returns`,
      ).toBe(true)
    }
  })

  /** The paths a controller answers on, without their HTTP verbs. */
  const routePaths = (controller: ControllerName) =>
    ROUTE_MAP[controller]
      .map(({ endpoint }) => endpoint.split(' ')[1])
      .filter((path): path is string => Boolean(path))

  // The inverse, and the one that keeps the pairing above from going stale:
  // it only protects what it lists, so a third controller handed a bespoke
  // rule and not listed here is back in the state this block exists to end —
  // one deletion away from silence with nothing to say so.
  //
  // Asks the question by reading what the rules query rather than by how they
  // are spelled. Matching a slug prefix against the controller name is the
  // obvious shortcut and it is wrong: `health-check-probe-failure` starts with
  // `health`, and is the ECS probe alert rather than anything to do with the
  // `health` controller's routes. That test fails the day it is written, and
  // the only way to green it is to record in the pairing that the health
  // controller has bespoke route coverage, which is a lie the next reader
  // inherits. Querying a controller's own paths is the thing actually being
  // claimed, so it is what gets checked.
  it('lists every opted-out controller a hand-written rule already covers', () => {
    const declared = new Set(BESPOKE_COVERAGE.map(([controller]) => controller))

    const undeclared = CONTROLLERS_WITHOUT_ROUTE_ALERTS.filter(
      (controller) =>
        !declared.has(controller) &&
        GLOBAL_ALERTS.some((alert) =>
          routePaths(controller).some((path) => alert.expr.includes(path)),
        ),
    )

    expect(
      undeclared,
      "a hand-written rule in GLOBAL_ALERTS already queries these controllers' routes, but nothing pairs the two — delete that rule and the controller goes silent with every test still green",
    ).toEqual([])
  })
})

// The standing rule is that any qualifying error pages. The one route
// that was exempt, voter-density, skipped real 502s on 2026-09-30 at 17:11 and
// 18:17 because its rule needed more than 2 in ten minutes.
describe('a single error pages', () => {
  const VOTER_DENSITY = 'GET /v1/public-person-profiles/voter-density'

  it('covers voter-density with a rule that fires on one error', () => {
    expect(
      ROUTE_MAP['public-person-profiles'].map(({ endpoint }) => endpoint),
    ).toContain(VOTER_DENSITY)

    const group = groupFor('public-person-profiles')
    const alert = alertFor(group.slug)

    expect(new RegExp(endpointPattern(alert.expr)).test(VOTER_DENSITY)).toBe(
      true,
    )
    expect(alert.threshold).toBe(0)
    expect(alert.message).not.toContain('more than')
  })

  it('fires on one error on every rule', () => {
    for (const alert of ALERTS) {
      expect(alert.threshold, alert.slug).toBe(0)
    }
  })
})

// ENG-11848. The read cap refuses a machine read with a 503 and a Retry-After,
// and on 2026-12-08 that decision paged eleven routes in one minute. The route
// rules now ignore anything that answered with a retry hint, which is only safe
// because the completion line carries that hint: a rename on either side of
// this coupling would silently put the whole wave back in the count, with every
// other test still green.
describe('the machine-read shed is not a route error', () => {
  const RETRY_LATER = 'response_retryAfter = ""'

  it('reads the field the completion line actually carries', () => {
    expect(
      completionResponse({
        statusCode: 503,
        headers: { 'content-length': '82', 'retry-after': '10' },
      }),
    ).toHaveProperty('retryAfter', '10')

    // `response` is the key pino-http logs the serializer under and OTel
    // prefixes a nested field with it, so `response_retryAfter` is the
    // rule-side spelling of the `retryAfter` asserted above.
    for (const alert of ALERTS) {
      expect(alert.expr, alert.slug).toContain(RETRY_LATER)
    }
  })

  // The exclusion is the mark, never the status: a real 503 from the same
  // routes still pages on its first occurrence, which is the whole reason this
  // is not `response_statusCode != 503`.
  it('still counts a server error that did not answer with a retry hint', () => {
    for (const alert of ALERTS) {
      expect(alert.expr, alert.slug).toMatch(/response_statusCode >= (400|500)/)
      expect(alert.expr, alert.slug).not.toContain('response_statusCode != 503')
      expect(alert.expr, alert.slug).not.toContain('response_statusCode = 503')
    }
  })

  // The null-status clause is the other way a request fails, and a refusal
  // always writes a status, so the two cannot overlap.
  it('keeps counting a request that never answered', () => {
    for (const alert of ALERTS) {
      expect(alert.expr, alert.slug).toContain('response_statusCode = ""')
      expect(alert.expr, alert.slug).toContain('responseTimeMs > 30000')
    }
  })
})
