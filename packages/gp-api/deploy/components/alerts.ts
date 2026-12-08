import { ControllerName } from '../../src/generated/route-types'
import { Alert } from './alerting/alerts.types'
import { geoapifyBudgetAlerts } from './alerting/geoapify-budget-alerts'
import { jobAlerts } from './alerting/job-alerts'
import { sesReputationAlerts } from './alerting/ses-reputation-alerts'
import { vendorDriftAlerts } from './alerting/vendor-drift-alerts'
import { doorKnockingCredits } from './alerting/door-knocking-spend'

/**
 * Controllers deliberately left without a route alert.
 *
 * Every controller not listed here gets a route alert, including one added
 * tomorrow, so the default is to be watched. This list is short on purpose —
 * each entry is a claim that failure here is not worth waking anyone for.
 *
 * `health` is covered better elsewhere. `health-check-probe-failure` watches it
 * with a synthetic probe from outside, which tests reachability rather than just
 * whether the handler threw, so a log-based route alert on the same endpoint
 * would duplicate it and add nothing.
 *
 * `test-fixtures` returns 404 outside dev and preview, so prod traffic to it is
 * by definition not ours; paging on it means paging for a broken test, which CI
 * already reports.
 *
 * `dev-env` is `test-fixtures`' twin: it 404s outside dev, it vends local
 * `.env` values to a contributor setting a laptop up, and a failure there
 * stalls one person's `npm run setup` — they are looking at the error already.
 * There is no product surface behind it to page for.
 *
 * `version` echoes the build version — a development poke, not a product
 * route. Nothing downstream depends on it answering.
 *
 * Every entry is now a claim of that kind, which was not true until 2026-09-17.
 * `mcp` sat here because it had no ROUTE_MAP entries at all — its only handler
 * is `@All()`, which generate-route-types.ts did not recognise — so
 * no group could claim it and there was no rule to enable.
 * Being listed here made it look reviewed while POST /v1/mcp served 24,736 real
 * requests in 30 days and answered 19 of them with nothing. The generator now
 * expands `@All()` and refuses outright to emit a controller with no routes, so
 * a controller can only reach this list by someone deciding it belongs.
 */
export const CONTROLLERS_WITHOUT_ROUTE_ALERTS: ControllerName[] = [
  'health',
  'test-fixtures',
  'test-fixtures/vendor-mocks',
  'dev-env',
  'version',
  // 404s outside mock mode (non-prod only); prod traffic is by definition
  // not ours, same posture as test-fixtures.
  'vendor-mocks/geoapify',
  // Same posture: non-prod only, 404 in live mode.
  'vendor-mocks/peerly',
  'vendor-mocks/vercel',
  'vendor-mocks/route53',
  'vendor-mocks/ses',
  'vendor-mocks/ses/cloudwatch',
  'vendor-mocks/callhub',
]

/**
 * Controllers whose generated route alerts fire on 5xx only.
 *
 * The default filter calls every status >= 400 outside the excluded list a
 * fault. That is right for a controller whose 4xx responses are all bugs and
 * wrong for one whose 4xx responses are the feature working: door knocking
 * answers an over-budget knock with 429, which that filter counts. Under the
 * default rule normal pilot use would page, and an alert that fires on
 * designed behavior gets muted.
 *
 * This list needs to carry less than it used to. Door knocking's other
 * designed 4xx — an empty or oversized turf, an ineligible district the
 * webapp renders as a state, a turf holding an address the road network
 * cannot reach — are 400s, and EXCLUDED_STATUS_CODES now drops those on every
 * controller. 429 is what still requires the entry. A controller whose only
 * designed 4xx is a 400 does not belong here.
 *
 * What is worth waking someone for is the 5xx range: a missing
 * GEOAPIFY_API_KEY (502), a Route Planner outage (502), and unhandled 500s. A
 * plan that skips a stop is NOT in that range any more — the vendor is
 * working and the turf is the problem, so it answers 400 naming the address.
 * Its only trace is the `door-knocking turf contains stops the route planner
 * cannot reach` warn line, which is deliberate: it is a data fix, not a page.
 *
 * And, since 2026-08-25, a completion with NO status — see `noStatusFilter` in
 * alerting/route-alerts.ts. That is a request gp-api never answered, so
 * it is a fault on any controller and it carries none of the 4xx noise this
 * list exists to suppress.
 *
 * The cost is real — a genuine bug that surfaces as a 4xx on these
 * controllers no longer pages, and nothing here can tell a designed 429 from
 * an accidental one. So add a controller only when its 4xx vocabulary is
 * deliberate and documented; every other controller keeps the >= 400 rule.
 *
 * `contacts` was measured against 30 days of dev logs before being added, and
 * its entire counted 4xx vocabulary is three deliberate gates, all raised as
 * `BadRequestException` from `HttpExceptionFilter`:
 *
 *   843  "Filtering voter data is only available for pro campaigns"
 *   230  "Precinct filtering is not available for this organization"
 *    75  "This feature is only available for pro campaigns"
 *
 * against 9 genuine 5xx in the same window (two 500s, seven 504s), which this
 * keeps. Those 1148 gate responses were driving `contacts-route-errors` to 344
 * firings in 30 days — the single largest source of alert traffic in the
 * estate, and all of it a pro gate refusing non-pro test traffic correctly.
 *
 * TWO CONTROLLERS WERE MEASURED AND DELIBERATELY LEFT OUT, because they look
 * like they belong here and do not:
 *
 *   `elected-office` fires on 197 responses that are 400 to a client and a
 *   server fault in fact: `PrismaExceptionFilter` maps P2028 (interactive
 *   transaction expired, 5000ms budget) onto 400, so `POST /v1/elected-office`
 *   reports a database timeout as a bad request. Adding it here would silence
 *   197 real bugs. The misclassification is the thing to fix.
 *
 *   `organizations` has NO counted 4xx at all — its 76 firings are Clerk 502s.
 *   Adding it would change nothing today while telling the next reader its 4xx
 *   had been reviewed and found deliberate.
 *
 * `campaigns/tcr-compliance` was measured over 30 days of prod logs to
 * 2026-09-27. Its entire counted 4xx vocabulary is one response:
 *
 *    31  422 "Invalid PIN" on POST /:id/submit-cv-pin
 *
 * against 19 successful submissions in the same window — a ~40% standing rate,
 * because it is what the route answers when a candidate mistypes the 6-digit
 * Campaign Verify PIN. It is thrown only after the code has confirmed Peerly's
 * CV status is APPROVED, so a PIN provably existed and the digits provably did
 * not match; a PIN that was never issued answers 409 instead
 * (CampaignVerifyPinNotIssuedException), precisely so the FE can distinguish
 * the two (ENG-10866). There is no fault to report either way.
 *
 * Spread across ~25 separate 10-minute windows, that was paging about
 * twice a week for people typing a wrong number. Two of the four users in the
 * 2026-09-25 firing retried and got a 200 minutes later, which is the whole
 * argument: verify_pin accepts a correct PIN, so the integration is healthy and
 * the page carried no action.
 *
 * What this keeps, from the same 30 days: 96 × 502 on POST /submit-to-peerly,
 * 2 × 502 on POST /admin/:campaignId/resend-cv-pin, and 1 × 500 on GET /mine.
 * The 502s are a real Peerly-side failure mode and by far the most valuable
 * signal this controller has, so the entry is only defensible because it leaves
 * them counted.
 *
 * The 422s this drops are not the controller's only designed 422 — the
 * submit-to-peerly stage gate and the resend-PIN preconditions raise one too —
 * and none of them is a fault. The cost is the usual one: a genuine bug here
 * that surfaces as a 4xx now reaches us through the logs rather than a page.
 */
export const SERVER_ERRORS_ONLY: ControllerName[] = [
  'door-knocking',
  'contacts',
  'campaigns/tcr-compliance',
]

/*
 * Single routes that get no route alert although their controller does.
 *
 * `POST /v1/email/webhooks/sns` answers 503 on purpose: when
 * EMAIL_INBOUND_TOPIC_ENV is unset, or the signing certificate or the
 * subscription URL cannot be fetched, the 503 is what makes SNS redeliver. On
 * dev and preview, where inbound mail is not wired, that is the steady state.
 * A real inbound-mail outage shows up as replies not arriving, which is not an
 * emergency, so no response from this route is worth a page. The controller's
 * other routes (unsubscribe, forward-confirm) stay watched.
 */
export const ROUTES_WITHOUT_ROUTE_ALERTS: string[] = [
  'POST /v1/email/webhooks/sns',
]

/*
 * Controllers whose 504 does not page. gp-api itself answers 504 in exactly one
 * place: a Databricks voter query that outran its ceiling, with the message
 * "Narrow the audience and try again" and errorCode VOTER_QUERY_TIMEOUT. On
 * `contacts` that is a user building an audience too broad to count or list
 * (POST /v1/contacts/count, GET /v1/contacts), and the response tells them what
 * to do. In the 7 days to 2026-10-18 prod answered 193 such 504s on
 * GET /v1/contacts alone, so paging on each one trains people to ignore the
 * rule that also catches the faults on these routes.
 *
 * Only the 504 status is dropped. A warehouse that is down answers 502
 * (VOTER_DATA_UNREACHABLE), a handler bug answers 500, and a request the
 * gateway severs has no status at all; all three still page. door-knocking is
 * deliberately not listed: its pack-scan timeout is a fault there, not a
 * question the caller can answer by narrowing anything.
 */
export const VOTER_QUERY_TIMEOUTS_NOT_PAGED: ControllerName[] = ['contacts']

/*
 * EVENT RULES. A log rule with `threshold: 0` that pages on any occurrence of a
 * line reads a [1m] window, every minute, ending 30 seconds before the
 * evaluation, with `for: 0m` and a `keepFiringFor`.
 *
 * The window only has to cover the gap between evaluations to see every line,
 * and the 30-second offset is what lets it see the late ones: windows tile
 * [t-90s, t-30s], [t-30s, t+30s], so nothing is read twice and nothing falls
 * between (see MINUTE_WINDOW in alerting/route-alerts.ts, which works the same
 * way). That is one read of the stream per day, 1x ingest, and a page 30 to 90
 * seconds after the line is written.
 *
 * The query ends in `or vector(0)`, and the hold depends on it. An idle
 * `sum(count_over_time(...))` returns no series, which `noDataState: OK`
 * turns straight back into Normal and skips `keepFiringFor` entirely, so a
 * burst a minute apart would page twice. The explicit zero makes an idle
 * minute a real evaluation that fails the threshold, which is the only state
 * `keepFiringFor` holds through. It costs nothing to read.
 *
 * These rules used to carry 5-minute to 1-hour windows, read as range queries,
 * and the width was doing a different job: holding the alert open after the
 * event, so a burst spread over a few minutes stayed one page. `keepFiringFor`
 * does that now without reading anything. Set it to how long a reader should
 * see one incident as one page.
 */
export const GLOBAL_ALERTS: Alert[] = [
  // ------ Global Shared Alerts ------ //
  {
    slug: 'high-cpu',
    name: 'High CPU utilization',
    type: 'metric',
    expr: 'avg(process_cpu_utilization{service_name="gp-api", deployment_environment_name="$ENV"}) * 100',
    threshold: 80,
    for: '5m',
    message: [
      'Process CPU utilization has exceeded 80% for 5 minutes.',
      'Click *View in Grafana* to check the CPU & Memory dashboard, and look for recent deployments or traffic spikes that may be driving the increase. If sustained, consider scaling up the service or profiling for hot code paths.',
    ].join('\n\n'),
  },
  {
    slug: 'high-memory',
    name: 'High memory utilization',
    type: 'metric',
    expr: 'avg(system_memory_utilization{service_name="gp-api", deployment_environment_name="$ENV", system_memory_state="used"}) * 100',
    threshold: 90,
    for: '5m',
    message: [
      'System memory utilization has exceeded 90% for 5 minutes.',
      'Click *View in Grafana* to check memory trends on the CPU & Memory dashboard. Look for memory leaks (steadily climbing usage) or a recent deployment that increased baseline consumption. If the service is at risk of OOM, consider restarting it and then investigating the root cause.',
    ].join('\n\n'),
  },
  {
    slug: 'health-check-probe-failure',
    name: 'Health check probe failures',
    type: 'metric',
    expr: '1 - (sum(rate(probe_all_success_sum{job="gp-api-$ENV-health"}[5m])) / sum(rate(probe_all_success_count{job="gp-api-$ENV-health"}[5m])))',
    threshold: 0.3,
    for: '2m',
    // A query to Grafana Cloud Prometheus timing out (2026-10-21 06:46Z,
    // ENG-11393) paged as a probe failure with the endpoint never measured.
    // Keep the last real answer instead; a broken query path is reported by
    // `alerting-rule-evaluations-failing`.
    execErrState: 'KeepLast',
    message:
      'Synthetic monitoring probes are failing against the health endpoint — the service may be unreachable externally.',
  },
  {
    slug: 'gp-api-fleet-down',
    name: 'gp-api is not answering from any probe location',
    type: 'metric',
    // Every location failing the same round is the signal, not a share of a
    // window. On 2026-11-04 the fleet froze for 3m42s and the 5m-rate rule
    // above fired 29 seconds after it had recovered. In the 90 days to
    // 2026-11-06 all three locations failed together in only three rounds
    // (2026-09-14 14:50, 2026-10-19 21:52, 2026-11-04 18:23) and the ALB saw a
    // real fault each time, while a single location failed alone 90 times. So
    // this fires on the first such round and leaves partial failures to the
    // rule above. It evaluates every minute because this stack rejects rule
    // groups faster than its 1m `min_interval`.
    expr: '1 - max(probe_success{job="gp-api-$ENV-health"})',
    threshold: 0.5,
    for: '0m',
    execErrState: 'KeepLast',
    message: [
      'Every synthetic probe location failed its latest check of `/v1/health`, so no gp-api task is answering within 10 seconds. Users are likely seeing errors or hung requests on every page.',
      'Check the gp-api prod ECS service and the `master-gpapimasterLoadBa` load balancer (HealthyHostCount, 5xx) in CloudWatch, and look for a deploy or a request that is blocking the event loop.',
    ].join('\n\n'),
  },
  {
    slug: 'delegate-swarm-probe-failure',
    name: '[Ops] Delegate agent swarm unreachable',
    type: 'metric',
    // Two probes every 2 minutes, so 10 minutes holds about 8 executions. One
    // failed round (2/8) stays under 30%; two consecutive rounds page.
    expr: '1 - (sum(rate(probe_all_success_sum{job="delegate-swarm-health"}[10m])) / sum(rate(probe_all_success_count{job="delegate-swarm-health"}[10m])))',
    threshold: 0.3,
    for: '2m',
    message: [
      'Synthetic probes to https://delegate-swarm.infra.goodparty.org/health are failing, so Delegate is probably not answering Slack mentions either.',
      'The usual cause is the swarm host running out of memory: the single-threaded API stalls on disk and logs `[db-client] slow sync statement blocked the event loop` in the `agent-swarm-api-1` stream of CloudWatch Logs `/delegate-swarm/containers` (infrastructure account 394495727159). It normally recovers on its own once the build that caused it is killed. Diagnosis and restart steps are in the ops repo, `agent-swarm/README.md`.',
    ].join('\n\n'),
  },
  {
    slug: 'shared-synthesis-prompt-fallback',
    name: '[Shared] Synthesis fell back to the in-repo theme prompt',
    type: 'log',
    // The polls and issue-feedback synthesis pipeline (packages/gp-ai) loads
    // its cluster-naming prompt from Braintrust in strict mode: a hosted
    // placeholder the code does not supply raises, and the pipeline falls
    // back to its in-repo prompt and still completes the run — themes still
    // land, so nothing on screen looks wrong. gp-api logs this one line
    // from both the pollAnalysisComplete and feedbackSynthesisComplete jobs,
    // whichever product the run was for, with `promptFallbackReason` saying
    // which of the two failures it was.
    expr: [
      'sum(count_over_time(',
      '{service_name="gp-api", deployment_environment_name="$ENV"}',
      '|= "Synthesis run used the in-repo theme prompt"',
      '[1m])) or vector(0)',
    ].join(' '),
    threshold: 0,
    for: '0m',
    // An event rule: see EVENT RULES above GLOBAL_ALERTS.
    timeRangeSeconds: 60,
    timeRangeOffsetSeconds: 30,
    keepFiringFor: '5m',
    message: [
      'A polls (Serve) or issue-feedback (Win and Serve) synthesis run named its cluster themes from the in-repo fallback prompt instead of the hosted Braintrust one, in the 60 seconds ending 30 seconds before this check. The run still produced themes from the older in-repo prompt — nothing in the report looks wrong, so this is the only signal.',
      'Click *View in Grafana* to find the line (search "Synthesis run used the in-repo theme prompt") for the pollId, or the sourceType and sourceId, naming the run, and read its `promptFallbackReason`.',
      '`mismatch`: the hosted prompt rendered but strict mode refused the variables the code sends. Compare the hosted Braintrust prompt placeholders against the variables `cluster_analyzer.py` (packages/gp-ai/serve/hierarchical_discovery/stages) supplies — a placeholder the hosted prompt asks for that those variables do not cover is what raises.',
      '`unavailable`: the prompt could not be fetched at all, so no comparison of prompt text will explain it. The usual cause is a revoked or rotated `BRAINTRUST_API_KEY` in `AI_SECRETS_PROD`/`AI_SECRETS_DEV`, which every gp-ai service reads at task start; the pipeline task logs the SDK error (`Invalid API Key [401]`) in CloudWatch `/ecs/serve-analyze-<env>` next to `Failed to load prompt`. A network failure or a slug missing from the `hierarchical-discovery` project look the same way.',
    ].join('\n\n'),
  },
  // ------ Serve Alerts ------ //
  {
    slug: 'serve-background-job-failed',
    name: '[Serve] Background job failed',
    type: 'log',
    // Poll-job failures only. The consumer logs the SQS message in
    // message_Body; match its `type` (pollCreation / pollExpansion /
    // pollAnalysisComplete) so sibling jobs that share the consumer (AI
    // content, websites) don't page.
    expr: 'sum(count_over_time({service_name="gp-api", deployment_environment_name="$ENV"} | json | context = "QueueConsumerService" | detected_level = "error" | message_Body =~ `"type":"poll.*` [1m])) or vector(0)',
    threshold: 0,
    for: '0m',
    // An event rule: see EVENT RULES above GLOBAL_ALERTS.
    timeRangeSeconds: 60,
    timeRangeOffsetSeconds: 30,
    keepFiringFor: '5m',
    message: [
      'A Serve-related background SQS job failed in the 60 seconds ending 30 seconds before this check.',
      'Click *View in Grafana* to find the failing log lines, then check the associated error message and stack trace to understand what went wrong. Look at the SQS message payload to identify which job failed and whether it can be safely retried.',
    ].join('\n\n'),
  },
  {
    slug: 'serve-managed-panel-wave-failed',
    name: '[Serve] Managed civic panel wave job failed a step',
    type: 'log',
    // A step that throws retries and dead-letters as a pg-boss job
    // (jobs-dead-letter pages for it). A failed Slack notice does not throw,
    // so these are the two lines ops relies on.
    expr: [
      'sum(count_over_time(',
      '{service_name="gp-api", deployment_environment_name="$ENV"}',
      '|~ "Managed panel (fulfilment notice failed|cap notice failed)"',
      '[1m])) or vector(0)',
    ].join(' '),
    threshold: 0,
    for: '0m',
    // An event rule: see EVENT RULES above GLOBAL_ALERTS.
    timeRangeSeconds: 60,
    timeRangeOffsetSeconds: 30,
    keepFiringFor: '5m',
    message: [
      'The managed civic panel wave job could not post a notice to #bot-tevyn-api in the 60 seconds ending 30 seconds before this check. A failed stall notice is retried on the next hourly run; until a notice goes through, ops is not told that a wave is waiting on its replies or closed without them.',
      'Click *View in Grafana* to find the line (search "Managed panel") and its header, then the error beside it.',
    ].join('\n\n'),
  },
  {
    slug: 'serve-poll-review-overdue',
    name: '[Serve] Paid poll waiting on staff review past 2 business days',
    type: 'log',
    // OutreachPollReviewOverdueService logs this line once an hour per paid
    // poll still unreviewed, so an hour-wide vector read once an hour sees
    // each emission exactly once and costs 1x ingest.
    expr: [
      'sum(count_over_time(',
      '{service_name="gp-api", deployment_environment_name="$ENV"}',
      '|= "Poll awaiting review past its business-day SLA"',
      '[1h])) or vector(0)',
    ].join(' '),
    threshold: 0,
    for: '0m',
    timeRangeSeconds: 3600,
    timeRangeOffsetSeconds: 30,
    evaluationIntervalSeconds: 3600,
    message: [
      'At least one paid Serve poll has been waiting on staff review for more than 2 business days. Nothing sends until it is approved, and the official has already paid.',
      'Click *View in Grafana* and read `outreachId` and `organizationSlug` off the matched lines, then approve, edit or deny each poll from the gp-admin poll queue.',
    ].join('\n\n'),
  },
  // The two managed civic panel free-send safety alarms. Both read
  // managed_panel.funding_alarm.count, which gp-api seeds with a zero at boot
  // so `increase()` sees the first event (see managedPanelFunding.metrics.ts).
  // Each should never fire: a send skipping payment is a money event.
  {
    slug: 'serve-managed-panel-unfunded-send-refused',
    name: '[Serve] Text send refused: neither paid nor a managed panel wave',
    type: 'metric',
    expr: 'sum(increase(managed_panel_funding_alarm_count_total{service_name="gp-api", deployment_environment_name="$ENV", kind="send_refused"}[10m])) or vector(0)',
    threshold: 0,
    for: '0m',
    keepFiringFor: '1h',
    message: [
      'The text delivery layer refused a Serve send that had neither a paid Stripe checkout nor a live managed civic panel wave behind it. Nothing was handed off and no CSV was written, so no constituent was texted.',
      'Click *View in Grafana*, then search the logs for "CRITICAL managed panel funding: unfunded text send refused" to read `outreachId`, `sendSeq` and `reason`. A Slack notice with the same ids went to #bot-tevyn-api. Find what moved the row to `pending` without payment: only the SERVE_TEXT purchase claim and ManagedWaveFundingService.claimFree may. `flag_off` or `enrollment_stopped` on a pilot wave means serve-citizen-panels was turned off for the approving official, or the panel was stopped, after the claim, which is expected; anything else is a bug to fix before more sends go out.',
    ].join('\n\n'),
  },
  {
    slug: 'serve-managed-panel-funding-mismatch',
    name: '[Serve] Daily reconciliation found a send with no funding',
    type: 'metric',
    expr: 'sum(increase(managed_panel_funding_alarm_count_total{service_name="gp-api", deployment_environment_name="$ENV", kind="reconcile_mismatch"}[10m])) or vector(0)',
    threshold: 0,
    for: '0m',
    keepFiringFor: '1h',
    message: [
      'The daily managed panel funding reconciliation found Serve text or poll sends created in the last week that moved past checkout with neither a paid Stripe session nor a valid managed civic panel wave. These may already have been texted. It repeats daily until each is resolved, for up to a week.',
      'Click *View in Grafana*, then search the logs for "CRITICAL managed panel funding: send past pending with no funding" to read the `mismatches` list (outreachId, sendSeq, organizationSlug, status). The same list went to #bot-tevyn-api. Check each in the gp-admin outreach console and find how it skipped payment before anything else sends.',
    ].join('\n\n'),
  },
  // Hand-off rows a person has to pick up. Reads
  // managed_panel.handoff_alarm.count, which each 15-minute overdue sweep adds
  // to for every stuck row whose wave is still open, so a row left alone keeps
  // these firing until its wave closes or its replies land (see
  // managedPanelHandoff.metrics.ts).
  {
    slug: 'serve-managed-panel-handoff-needs-human',
    name: '[Serve] Text wave hand-off needs a person',
    type: 'metric',
    expr: 'sum(increase(managed_panel_handoff_alarm_count_total{service_name="gp-api", deployment_environment_name="$ENV", kind="needs_human"}[20m])) or vector(0)',
    threshold: 0,
    for: '0m',
    keepFiringFor: '1h',
    message: [
      'At least one managed panel text wave hand-off has no replies 54 hours after its send time (the 48-hour reply window plus 6 hours). Either the swarm never uploaded its Scale to Win export, or the wave was never sent at all, and gp-api cannot tell the two apart.',
      'The outreach ids are in the log line "Text hand-offs flagged as overdue", and the wave job starts posting a stall notice for the wave to #bot-tevyn-api two days past its window. A Slack notice with the official, outreach id, wave and send time went there when the row was first flagged. Check the send in Scale to Win, then export its replies and upload them in gp-admin. It fires while the wave is open and stops when its replies land or the wave closes without them (five days past its window).',
    ].join('\n\n'),
  },
  // ------ Win Warnings ------ //
  {
    slug: 'win-peerly-warnings',
    name: '[Win] Peerly endpoint errors detected',
    type: 'log',
    expr: [
      'sum(count_over_time(',
      '{service_name="gp-api", deployment_environment_name="$ENV"}',
      // Scope to genuine Peerly vendor API errors only. Keying off
      // request_endpoint matched every error logged during a p2p/tcr/outreach
      // request (LLM, election-api, etc.), not Peerly — 5/5 fires were collateral.
      '|= "Peerly API ERROR"',
      '| json',
      '| detected_level = "error"',
      '| context =~ "Peerly.+Service"',
      '[1m])) or vector(0)',
    ].join(' '),
    threshold: 0,
    // Zero, because one error has always paged here and a one-minute window
    // sees it on exactly one evaluation, which a `for` of 1m would ignore.
    // An event rule: see EVENT RULES above GLOBAL_ALERTS.
    for: '0m',
    timeRangeSeconds: 60,
    timeRangeOffsetSeconds: 30,
    keepFiringFor: '10m',
    message: [
      'Peerly API errors were logged in the 60 seconds ending 30 seconds before this check.',
      'Dashboard: https://goodparty.grafana.net/d/peerly-prod/peerly-e28094-prod',
    ].join('\n\n'),
  },
  {
    slug: 'win-outreach-paid-not-scheduled-warning',
    name: '[Win] P2P outreach paid but not scheduled',
    type: 'log',
    // Draft-first outreach: the campaign is persisted as a pending_payment
    // draft before checkout and finalized (Peerly + Slack) by the post-purchase
    // handler after payment. This fires when that finalize fails AFTER money
    // was taken — the row reverts to pending_payment and Stripe's webhook
    // retries. Successor to the campaign 318735 incident alert (2026-07-01),
    // which keyed off webhook-path free-texts redemption; that signal is
    // healthy behavior under draft-first (async payments and recovered
    // client drops finalize via webhook by design).
    expr: [
      'sum(count_over_time(',
      '{service_name="gp-api", deployment_environment_name="$ENV"}',
      '|= "P2P outreach finalize failed after payment"',
      '[1m])) or vector(0)',
    ].join(' '),
    threshold: 0,
    // An event rule: see EVENT RULES above GLOBAL_ALERTS. This used to read a
    // [1h] window every 5 minutes (12x ingest, and 5 to 10 minutes before it
    // paged); the hour was only ever holding the alert open, which
    // `keepFiringFor` now does without reading anything.
    for: '0m',
    timeRangeSeconds: 60,
    timeRangeOffsetSeconds: 30,
    keepFiringFor: '1h',
    message: [
      'A paid P2P outreach draft failed to submit to Peerly in the 60 seconds ending 30 seconds before this check. The candidate has paid or has a hold on their card, and no texts are scheduled.',
      'Click *View in Grafana* to find the log line (search "P2P outreach finalize failed after payment") for the outreachId, the campaignId, the checkout session that paid (`chargeRef`) and the underlying Peerly error. A CAS failure Slack message fires alongside this alert.',
      'Then decide from that error whether a retry can help, because the two cases end differently for the candidate. A content rejection — a banned link or a banned word in the message — is permanent: nothing we retry will get past it, and the candidate has to edit the message and schedule again, which takes a second payment. Anything else is redelivered by Stripe and usually settles itself; confirm the same outreachId later reaches "Outreach <id> finalized after payment" before you close this.',
      'For a content rejection, check how the first payment was taken. If the outreachId has an `outreach_p2p_sms` row in settle_state `authorized`, the card was only held, not charged: the stranded-authorized sweep voids the hold once the send date passes, and you can void its `authorization_intent_id` in Stripe sooner. With no such row, the checkout charged the card, so the charge named on the log line (`chargeRef`) is the one to refund in Stripe, and nothing refunds it for us. Then add the refused word or link to the pre-checkout check in contracts (`checkSmsStandards`), so the next candidate is stopped before paying.',
      'The draft reverts to pending_payment either way, and holds everything needed for a manual submission (script, image URL, phone list, identity).',
    ].join('\n\n'),
  },
  {
    slug: 'win-domain-email-forwarding-rejected',
    name: '[Win] Forward Email rejected a domain, so it gets no email forwarding',
    type: 'log',
    // DomainsService.setupEmailForwardingJob completes the
    // domainEmailForwarding job on a permanent 4xx instead of retrying it to
    // a dead letter, so this line is the only thing that reports it.
    expr: [
      'sum(count_over_time(',
      '{service_name="gp-api", deployment_environment_name="$ENV"}',
      '|= "Forward Email rejected email forwarding setup; not retrying"',
      '[1m])) or vector(0)',
    ].join(' '),
    threshold: 0,
    // An event rule: see EVENT RULES above GLOBAL_ALERTS. Held for a day:
    // every task boot sends the job again for a domain still without
    // forwarding, so one rejected domain would otherwise page every deploy.
    for: '0m',
    timeRangeSeconds: 60,
    timeRangeOffsetSeconds: 30,
    keepFiringFor: '24h',
    message: [
      'Forward Email refused to set up email forwarding for a candidate domain with a 4xx in the 60 seconds ending 30 seconds before this check. The domain gets no `info@<domain>` campaign email, and retrying will not change the answer.',
      'Click *View in Grafana* and search "Forward Email rejected email forwarding setup; not retrying". The line names the `domainId`, `domainName` and `status`, and the error carries Forward Email\'s reason. Fix what it objects to (the domain record or its DNS), and the next deploy sends the job again for any domain still without forwarding.',
    ].join('\n\n'),
  },
  {
    slug: 'win-domain-registrar-order-rejected',
    name: '[Win] Registrar refused a domain purchase order, so Pro campaigns cannot buy domains',
    type: 'log',
    // DomainsService.completeDomainRegistration answers a refused order with a
    // 409 (`DOMAIN_REGISTRAR_ORDER_REJECTED`), and 409 is deliberately not a
    // route error, so nothing else reports it. This line is the only signal,
    // and it is account-wide: the order is billed to GoodParty's own Vercel
    // team payment method, so a declined charge fails every campaign's
    // purchase until a person fixes billing — a billing problem that used to
    // page as a gp-api gateway fault (ENG-11775). The line also carries
    // `paid`, because the paid checkout path charges the candidate first: a
    // refusal there is a charge with no domain, not a no-op.
    expr: [
      'sum(count_over_time(',
      '{service_name="gp-api", deployment_environment_name="$ENV"}',
      '|= "Domain registrar rejected the purchase order; not retryable"',
      '[1m])) or vector(0)',
    ].join(' '),
    threshold: 0,
    // An event rule: see EVENT RULES above GLOBAL_ALERTS. Held for an hour so
    // the retries inside one incident read as one page, which is how it
    // arrived on 2026-11-24 (three refused orders in 47 seconds, a fourth
    // eleven minutes later).
    for: '0m',
    timeRangeSeconds: 60,
    timeRangeOffsetSeconds: 30,
    keepFiringFor: '1h',
    message: [
      "The registrar refused a domain purchase order in the last 60 seconds. The order is billed to GoodParty's own Vercel team payment method, so this is not one campaign's problem: while the charge stays declined, no Pro campaign can buy any domain, and every attempt places another order that fails the same way. Nothing was registered.",
      'Click *View in Grafana* and search "Domain registrar rejected the purchase order; not retryable". The line names the `domainId`, `domainName`, `orderId`, `registrarCode` and `paid`; a `registrarCode` of `payment-failed` means Vercel could not charge our own card.',
      "`paid: true` means the candidate's own Stripe payment had already succeeded before the registrar refused: that candidate was charged and got no domain, and someone must refund the charge or finish the purchase once billing works. `paid: false` means nothing was charged, because the order came from the agent reservation path.",
      'A person with access to the GoodParty Vercel team must open Billing and find why the charge was declined (card, limit, expiry, unpaid invoice), then look up that `orderId` in the registrar. Nothing in gp-api can fix this, and retrying the purchase before billing is fixed just leaves another failed order.',
      'Once billing works, the campaign can purchase again: a refusal suppresses a repeat call for 15 minutes and then the next attempt buys normally. With `paid: false`, tell the campaign owner the domain was not bought and to retry after the fix.',
    ].join('\n\n'),
  },
  {
    slug: 'win-robocall-critical',
    name: '[Win] Robocall send/settlement CRITICAL',
    type: 'log',
    // The robocall send + settlement chain (staging, dial, capture,
    // fresh-charge, completion poll, hold recovery) logs `CRITICAL robocall ...`
    // on every exceptional path a human must look at: a permanently-failed send
    // (`send_failed`, hold voided), a delivered run we could NOT collect
    // (a fresh-charge decline — money may be owed; a merely lapsed hold is
    // recovered by the fresh-charge sweep and only warns), a CallHub
    // response-schema mismatch stranding a delivered run, a dial commit-miss (the campaign may be dialing
    // with no `dialed` record), an audio ETag mismatch refused at staging, or an
    // orphaned-hold cancel. Every one shares the `CRITICAL robocall` prefix, so a
    // single line filter catches every path. They should almost never fire; each
    // is a money- or delivery-integrity event, not routine error noise.
    expr: [
      'sum(count_over_time(',
      '{service_name="gp-api", deployment_environment_name="$ENV"}',
      '|= "CRITICAL robocall"',
      '[1m])) or vector(0)',
    ].join(' '),
    threshold: 0,
    // An event rule, for the reason given on the paid-not-scheduled sibling.
    for: '0m',
    timeRangeSeconds: 60,
    timeRangeOffsetSeconds: 30,
    keepFiringFor: '1h',
    message: [
      'A robocall send/settlement CRITICAL was logged in the 60 seconds ending 30 seconds before this check — a money- or delivery-integrity event that needs a human.',
      'Click *View in Grafana* and search "CRITICAL robocall" for the log line: it names the outreachId and the exact failure (send_failed / fresh-charge decline / schema mismatch / dial commit-miss / ETag mismatch / orphaned-hold). The uncollectable and commit-miss cases are the money-sensitive ones — a delivered run whose fresh charge declined, or a campaign that may be dialing with no record.',
      'These are not self-healing beyond the automatic sweeps; check the settleState and the Stripe hold/charge for the named outreachId before assuming recovery.',
    ].join('\n\n'),
  },
  {
    slug: 'win-sms-critical',
    name: '[Win] p2p SMS send/settlement CRITICAL',
    type: 'log',
    // The Win p2p SMS hold-billing chain (capture, cancel/deny release, and the
    // slice-F reconcile sweeps) logs `CRITICAL win sms ...` on every exceptional
    // money path a human must look at: a hold captured at Stripe whose DB commit
    // was lost, a captured satellite whose PI is not succeeded, a succeeded PI
    // with no charge to refund, a free-texts offer whose restore failed after an
    // unwind, and a stranded `refunding` row the reconcile sweep could not
    // resolve. Every one shares the `CRITICAL win sms` prefix, so a single line
    // filter catches every path. They should almost never fire; each is a money-
    // integrity event, not routine error noise — the p2p SMS counterpart of
    // win-robocall-critical above.
    expr: [
      'sum(count_over_time(',
      '{service_name="gp-api", deployment_environment_name="$ENV"}',
      '|= "CRITICAL win sms"',
      '[1m])) or vector(0)',
    ].join(' '),
    threshold: 0,
    // An event rule, for the reason given on the paid-not-scheduled sibling.
    // It read [5m] every 5 minutes before, which was already one read per log
    // line but paged up to 5 minutes late and, with no offset, could miss a
    // line that reached Loki after its window closed.
    for: '0m',
    timeRangeSeconds: 60,
    timeRangeOffsetSeconds: 30,
    keepFiringFor: '1h',
    message: [
      'A Win p2p SMS send/settlement CRITICAL was logged in the 60 seconds ending 30 seconds before this check — a money-integrity event that needs a human.',
      'Click *View in Grafana* and search "CRITICAL win sms" for the log line: it names the outreachId and the exact failure (capture commit lost / captured-but-PI-not-succeeded / succeeded-PI-no-charge / free-texts restore failed / stranded refunding). The refunding and captured cases are the money-sensitive ones — money owed back that no refund recorded, or a charge in an unexpected state.',
      'These are not self-healing beyond the automatic reconcile sweeps; check the OutreachP2pSms settleState and the Stripe hold/charge/refund for the named outreachId before assuming recovery.',
    ].join('\n\n'),
  },
  {
    slug: 'door-knocking-route-planner-spend-ceiling',
    name: '[Win] Door-knocking route planner spend ceiling',
    type: 'metric',
    // No per-organization spend cap exists — a 500-waypoint daily budget used
    // to sit beside this and was removed, and so was the five-campaigns-a-day
    // allowance (2026-09-24) — and nothing sums across organizations, so the
    // total bill scales with how many orgs hold the flag. This is that missing
    // global view: a ceiling that pages rather than a hard cap, because one
    // org's spend must not be able to fail another org's knock.
    //
    // Reads the DoorKnockingSpend log line rather than
    // geoapify_credits_total: the log is exact and immune to the
    // counter resets a deploy causes, and it's the same source as the per-org
    // spend queries in docs/door-knocking.md. It reaches that line through the
    // recorded metric rather than by scanning Loki itself — same measurement,
    // one read a minute shared with the four budget tiers instead of a 6h
    // window re-scanned every 5 minutes. See alerting/door-knocking-spend.ts.
    //
    // 6h, not the quota's 24h. The runaway this is built to catch — a loop, a
    // wider flag rollout than intended — burns fast, and the tiers are what
    // watch the pool. Assembling the window in PromQL costs nothing, so the
    // choice is now purely about what signal is wanted.
    expr: doorKnockingCredits('6h'),
    // A fifth of Geoapify's ~50k daily pool inside six hours, which is a rate
    // that empties the account in a day and leaves most of it to react in.
    // That is what the number means; it is NOT a count of doors, and the
    // arithmetic that used to sit here ("roughly 900 stops... about six
    // maximum-size turfs... two organizations' daily allowance") was written
    // against pricing we no longer pay. A route is priced per block FACE —
    // ten credits each — plus one credit per door for the street path, so a
    // door costs about two credits all in and a full 150-door list a few
    // hundred. Measured in prod on 2026-10-01: 13,588 credits bought 94 lists
    // and 6,046 doors, ~145 credits a list, 2.2 a door. So 10,000 credits is
    // nearer 70 average lists or 30 maximum-size ones than it is to 900 doors.
    //
    // Which means a firing is NOT by itself evidence of a loop. One campaign
    // preparing a large canvass reaches this legitimately: on 2026-10-01 a
    // single press of Create campaign made ~100 lists and buying a route for
    // each of them cost 13,588 credits, a quarter of the day's pool, with
    // every list billed exactly once (incident 99). The threshold stays at
    // 10,000 anyway — a fifth of the pool in six hours is worth a human look
    // whoever spent it, and erring early is the direction to err in — but the
    // message below has to tell the reader how to tell the two apart, because
    // the remedy for one of them is pulling a paying customer's flag.
    threshold: 10000,
    for: '5m',
    // The [6h] range vector needs a matching fetch window; the default 600s
    // would let the engine see only 10 minutes and never accumulate the sum.
    timeRangeSeconds: 21600,
    // Reading 6h of logs on the 60s default re-read the same six hours 1,440
    // times a day, which made this one of the two most expensive rules we ran.
    // Now that the 6h window is assembled from a recorded metric the read is
    // free, and 5m stays only because the firing behaviour was tuned under it.
    evaluationIntervalSeconds: 300,
    message: [
      'Door-knocking has burned more than 10,000 Geoapify credits in the last 6 hours — about a fifth of the 50,000-credit daily pool every organization shares, at a rate that would empty it inside a day. That is roughly 70 walk lists bought, or 30 maximum-size ones; it is not 900 doors (a door costs about two credits, not ten).',
      'Click *View in Grafana* to see the DoorKnockingSpend lines, then group by organizationSlug (`sum by (organizationSlug) (sum_over_time(... | unwrap credits [24h]))`) to find which organizations are driving it. Queries and the per-org breakdown are in gp-api docs/door-knocking.md § Spend visibility.',
      'Then decide which of two things you are looking at, because the remedy differs. A runaway re-buys: the same turfId appears on more than one spend line, or buys arrive faster than a person can press a button. Legitimate preparation does not: one spend line per turf, ids climbing in creation order, and a finite number of them — one press of Create campaign can make ~100 lists, and routing all of them is ~14,000 credits.',
      'If it is a runaway, pull that org’s flag — there is no cap in the code, so this page is the only thing standing between it and the Geoapify bill. If it is a campaign preparing a real canvass, the spend is legitimate and the question is whether the day’s pool can afford it: check the 24h total against the four geoapify-daily-budget tiers before you touch anybody’s flag, and if this is simply our new normal, raise the threshold or the plan deliberately rather than per page.',
    ].join('\n\n'),
  },
  // The budget half of the same question, at 60/80/90/95% of the account's
  // daily allowance over 24h. The ceiling above measures RATE and fires first
  // on a runaway; these measure how much of the pool is left, which is what
  // decides whether the next knock gets a route at all. Generated rather than
  // written out four times so the four share one expression — see the file for
  // why that matters to the read cost.
  ...geoapifyBudgetAlerts,
  ...vendorDriftAlerts,
  ...sesReputationAlerts,
  ...jobAlerts,
  {
    slug: 'clerk-dev-user-cap-headroom',
    name: '[Ops] Clerk dev instance is nearing its user cap',
    type: 'metric',
    // Pinned to dev rather than `$ENV`: only prod provisions alerting, and the
    // instance at risk is the dev one that every E2E run, preview and person
    // shares. Max across tasks, since one task records the count each hour and
    // a count is not additive.
    expr: 'max(clerk_users{service_name="gp-api", deployment_environment_name="dev", population="all"})',
    // 80% of the dev instance's 50,000-user cap.
    threshold: 40_000,
    for: '0m',
    // The gauge is written once an hour, and a dev deploy drops it until the
    // next count. Held past that gap so a dev instance that stays near the cap
    // is one page, not one per deploy.
    keepFiringFor: '90m',
    evaluationIntervalSeconds: 300,
    message: [
      'The Clerk dev instance holds more than 40,000 users, against a hard cap of 50,000. At the cap Clerk refuses new sign-ups, and every E2E run, preview and dev login that creates a user fails (2026-09-29 to 2026-10-01).',
      'gp-api dev records the count hourly from the `testUserSweep` schedule (`UsersService.reportClerkUserCounts`), before the sweep deletes e2e users older than 3 hours and QA fixture users older than 24. Compare the two series: `clerk_users{deployment_environment_name="dev"}` by `population`. If `test_domain` makes up most of the total, the sweep is falling behind or failing: look for `Test user cleanup pass complete` and `Failed to delete` in the dev gp-api logs. If it does not, the growth is from people or other fixtures, and someone needs to prune users in the Clerk dashboard.',
    ].join('\n\n'),
  },
  {
    slug: 'door-knocking-pack-build-failed',
    name: '[Win] Door-knocking pack build failed mid-response',
    type: 'log',
    // GET /v1/door-knocking/pack commits a 200 and starts writing before it
    // begins building, so the connection is never idle long enough for the
    // gateway to kill it. The cost of that trade is that a build which fails
    // AFTER the first byte can no longer be an HTTP error — the route alert
    // sees a 200 and the browser sees a truncated stream. This is the only
    // signal for it.
    //
    // Not folded into the route alert: that one keys on response_statusCode,
    // and by construction this failure has a successful one.
    expr: [
      'sum(count_over_time(',
      '{service_name="gp-api", deployment_environment_name="$ENV"}',
      // Cheap line filter before | json, as the sibling log alerts do.
      '|= "DoorKnockingPackBuildFailed"',
      '| json',
      '| event = "DoorKnockingPackBuildFailed"',
      '[1m])) or vector(0)',
    ].join(' '),
    threshold: 0,
    // Zero for the reason given on win-peerly-warnings: one failed build has
    // always paged, and a one-minute window sees it on one evaluation only.
    // An event rule: see EVENT RULES above GLOBAL_ALERTS.
    for: '0m',
    timeRangeSeconds: 60,
    timeRangeOffsetSeconds: 30,
    keepFiringFor: '10m',
    message: [
      'A door-knocking voter-map build failed after gp-api had already started the response, in the 60 seconds ending 30 seconds before this check.',
      'The candidate saw the map fail to load. Because the response was already committed as a 200, the per-route error alert cannot see this — the log line is the only signal.',
      'Click *View in Grafana* to find the line (search "DoorKnockingPackBuildFailed") for the organizationSlug, districtId, elapsedMs and the underlying error. A `Databricks statement exceeded` there is the 60s statement timeout on one of the pack\'s batches, and `districtId` is the district whose scan did not fit; anything else is an unhandled build failure. Every line names a `districtId`: the district resolve and the voter-data eligibility gate both run before the response head, so an organization that was never eligible answers 4xx and cannot reach this alert.',
    ].join('\n\n'),
    // The statement timeout is the case this whole registry was built for: the
    // Slack message for it is identical to the message for an unhandled build
    // failure, because the rule counts the event and cannot see the error
    // inside it. Telling them apart has always meant opening Grafana and
    // reading one field, which is exactly the work the filter can do first.
    knownCauses: [
      {
        id: 'people-db-statement-timeout',
        summary:
          "A district large enough that one of the pack's batches exceeds the 60s Databricks statement timeout. The query plan does not scale to districts this size yet, so it is a known capacity limit rather than a regression, and it recurs for the same district until that district is reassigned or the plan is changed.",
        // Narrow: the same line filter the alert uses, plus the JSON parse, so
        // this reads the handful of event lines rather than the window.
        evidence: [
          '{service_name="gp-api", deployment_environment_name="$ENV"}',
          '|= "DoorKnockingPackBuildFailed"',
          '| json',
          '| event = "DoorKnockingPackBuildFailed"',
        ].join(' '),
        confirmedBy:
          'Every matched line carries `Databricks statement exceeded` in its error, names a `districtId`, and has `elapsedMs` at or above 60000. A single line missing any of the three means something other than a timed-out scan is mixed in, and the alert is not this cause. Report the districtId values so the thread names which districts are over the limit.',
        action: 'suppress',
      },
    ],
  },
  // ------ People (public profiles) ------ //
  {
    slug: 'people-profile-revalidation-failing',
    name: '[People] Public profile cache revalidation failing',
    type: 'metric',
    // Outbound cache bust to gp-marketing; failures leave /people pages stale
    // for up to 1h. Windowed because the call is sparse (~1-2/day), which a
    // rate-for-10m rule never caught (ENG-11536).
    expr: '(sum(increase(person_profile_revalidation_count_total{service_name="gp-api", deployment_environment_name="$ENV", result="failed"}[6h])) or vector(0)) - (sum(increase(person_profile_revalidation_count_total{service_name="gp-api", deployment_environment_name="$ENV", result="success"}[6h])) or vector(0))',
    threshold: 0,
    for: '0m',
    keepFiringFor: '6h',
    message: [
      'More failed than successful /people page revalidations in the last 6 hours.',
      'Edits are saved, but the public page stays stale for up to 1 hour. Check the log "Marketing revalidation request failed (non-fatal)". A 429 with `vercelMitigated` set means the gp-marketing Vercel firewall is blocking gp-api: add a Bypass rule for POST /api/revalidate-person. Otherwise check that MARKETING_REVALIDATE_SECRET matches gp-marketing.',
    ].join('\n\n'),
  },
  {
    slug: 'people-completion-request-event-failing',
    name: '[People] Profile completion nudge events failing',
    type: 'metric',
    // person_profile.completion_request_event.count{result="failed"} — the
    // Segment event a HubSpot workflow sends the "complete your profile" email
    // off. A lost event is a lost email, and nothing retries it: the emit is a
    // detached side-effect of a claim request that has already been committed
    // and answered, so the visitor's ask survives while the nudge silently does
    // not. Volume here is low enough that any sustained failure is worth a look
    // rather than needing a ratio.
    expr: 'sum(rate(person_profile_completion_request_event_count_total{service_name="gp-api", deployment_environment_name="$ENV", result="failed"}[5m]))',
    threshold: 0,
    for: '15m',
    message: [
      'gp-api has been failing to emit profile completion-request events for 15 minutes.',
      'Visitors are successfully asking unclaimed people to complete their profiles, but the Segment event that triggers the nudge email is not landing, and nothing retries it. Those asks are stored in `profile_claim_request` and can be replayed once the cause is fixed.',
      'Click *View in Grafana* to see the failures, then check the log line "Profile completion request event failed" for the underlying error — a Segment outage or a bad SEGMENT_WRITE_KEY are the two shapes to expect. `result="no_email"` on the same metric is NOT a failure and does not fire this.',
    ].join('\n\n'),
  },
  {
    slug: 'people-claim-request-crm-sync-failing',
    name: '[People] Candidate profile request counter not syncing',
    type: 'metric',
    // person_profile.claim_request_crm_sync.count{result="failed"} — the
    // `candidate_profile_requests` write on the subject's HubSpot contact.
    //
    // THERE WAS NO RULE ON THIS METRIC AT ALL until now, which is how it sat at
    // a 100% failure rate in prod while the only people alert that did fire
    // fired about a downstream symptom and named the wrong cause. Both halves
    // of the claim-request CRM side-effect are independent, and this is the
    // half nothing was watching.
    //
    // `no_contact` and `unresolved` are ordinary skips (the CRM has never heard
    // of most of the civics spine, and the warehouse is unconfigured off-prod),
    // so only `failed` is a fault. Volume is low enough that a sustained
    // failure is worth a look without needing a ratio.
    expr: 'sum(rate(person_profile_claim_request_crm_sync_count_total{service_name="gp-api", deployment_environment_name="$ENV", result="failed"}[5m]))',
    threshold: 0,
    for: '15m',
    message: [
      "gp-api has been failing to write `candidate_profile_requests` to candidates' HubSpot contacts for 15 minutes.",
      "Visitors' asks are still being stored in `person_profile_claim_request` and the public endpoint is unaffected — this is a detached side-effect. But the counter marketing segments on is drifting, and because the same lookup establishes whether HubSpot holds a contact for the subject at all, nothing downstream can tell an absent contact from an unread one while this is failing.",
      'Click *View in Grafana*, then check the log line "candidate_profile_requests sync failed (non-fatal)" for the underlying error. The counter is a computed total rather than an increment, so it self-heals on the next submission once the cause is fixed — no replay is needed.',
    ].join('\n\n'),
    knownCauses: [
      {
        id: 'databricks-invalid-client',
        summary:
          "The shared Serve Databricks service principal is being rejected, so the person-mart read that resolves the subject's HubSpot contact id never runs.",
        evidence: [
          '{service_name="gp-api", deployment_environment_name="$ENV"}',
          '|= "candidate_profile_requests sync failed"',
          '|= "invalid_client"',
        ].join(' '),
        confirmedBy:
          'Every matched line carries `invalid_client (Client authentication failed)` and names `DatabricksOAuthManager.getTokenM2M` in its stack. A matched line missing either is a different sync failure and this is not the cause. What this confirms is narrow but useful: the token endpoint rejected the DATABRICKS_CLIENT_ID / DATABRICKS_CLIENT_SECRET pair from the GP_API_PROD secret, which is authentication and happens before any warehouse or table grant is consulted — so a permission change cannot be the cause and a deploy cannot be the fix. It does NOT say which of expired, replaced, mistyped, or never-valid-for-this-workspace applies; check the service principal in Databricks against the client id actually in the secret before assuming a rotation is what is needed.',
        action: 'annotate',
      },
    ],
  },
  {
    slug: 'people-person-contact-email-lookup-failing',
    name: '[People] Person contact email lookup failing',
    type: 'log',
    // REPLACES `people-completion-request-no-email-ratio`, which was deleted
    // rather than retuned because both halves of it were unsound:
    //
    //  - It alerted on a share that is ~100% in the steady state. The `sent`
    //    counter has never once been non-zero in prod, so "over 95% of nudges
    //    undeliverable" is this feature's normal condition, not a regression.
    //    A rule that is always true the moment it has volume gets muted.
    //  - Its `> 20` volume floor never was one. It summed increase() over a
    //    counter whose series conflated both prod tasks, so 4 real submissions
    //    read as 1,702 and the floor was cleared by arithmetic rather than by
    //    traffic — which is how it fired in the first place. `service
    //    .instance.id` on the metric resource fixed the conflation (see
    //    src/otel.ts); it did not make the rule worth reinstating.
    //
    // What that rule was reaching for, and could not see, is the lookup
    // ERRORING: resolveContactEmail returns null both for "no address on file"
    // (ordinary, and most of the spine) and for a 404, and logs this line only
    // for a genuine fault — the election database read failing. That
    // is the actionable signal. Address coverage is a data question and belongs
    // on the dashboard, not in #dev-alerts.
    expr: [
      'count_over_time({service_name="gp-api", deployment_environment_name="$ENV"}',
      '|= "Person contact email lookup failed" [5m])',
    ].join(' '),
    threshold: 0,
    for: '15m',
    // A sustained-failure rule, so the window is not shrunk to a minute the
    // way the event rules are: `for` needs a failure inside every window for
    // 15 minutes running, and a 5m window asks for one every 5 minutes rather
    // than every minute. Pinned to the vector's width so Grafana shows the
    // window that is read (5x ingest).
    timeRangeSeconds: 300,
    message: [
      "gp-api has been unable to read subjects' contact addresses from the election database for 15 minutes.",
      "Every profile-completion nudge in this window was skipped for want of an address, which is indistinguishable from ordinary thin coverage in the metric — this log line is the only thing that separates the two. Visitors' asks are unaffected and remain stored in `person_profile_claim_request`.",
      'Click *View in Grafana*, then read the `reason` field on the matched lines: it carries the database error, such as P1001 (cannot reach the database) or P2024 (connection pool timeout). Note the row is deliberately not logged, because on this read the row IS the address.',
    ].join('\n\n'),
  },
  {
    slug: 'people-person-id-repoint-collision',
    name: '[People] Person id repoint blocked, left for manual resolution',
    type: 'log',
    // The one drift outcome that ASKS FOR A HUMAN BY NAME and, until this
    // rule, told none. `resyncLinkedUser` ends in exactly five ways; four are
    // self-correcting (`repointed` fixed it, `unchanged` had nothing to fix,
    // `unresolved` retries tomorrow, `failed` is a transient the next sweep
    // re-attempts). `collision` is the one that does not: the destination
    // civics id already holds another user's rows, so the repoint is abandoned
    // and the stale link stays stale every night until somebody merges the two
    // by hand.
    //
    // Nothing about that is visible from outside. gp-api answers a correct 404
    // at the abandoned id and a correct 200 at the destination, both services
    // report healthy, and the only symptom is a public profile that renders
    // the unclaimed civics spine instead of its owner — or, worse, a takedown
    // that stops being honored because `isRemoved` matches on an id the person
    // no longer renders under. See the header on `resyncLinkedUser`.
    //
    // ON THE LOG RATHER THAN person_profile_person_id_drift_count_total. The
    // log line is exact, it survives the counter reset every deploy causes,
    // and it carries the `userId`, `from`, `to` and `blocker` the responder
    // needs, which the counter's `result` label does not.
    //
    // Both collision branches: the pre-check in `repoint` and the unique
    // violation that loses a race to a concurrent write. Same situation, found
    // at different moments, same manual fix.
    expr: [
      'sum(count_over_time({service_name="gp-api", deployment_environment_name="$ENV"}',
      // Cheap line filter before the alternation, as every sibling log alert does.
      '|= "person_id"',
      '|~ "destination id is already occupied|lost a race to a concurrent write"',
      '[6h]))',
    ].join(' '),
    threshold: 0,
    // No grace period, and none is wanted. The sweep is `0 4 * * *`, so this is
    // one burst a day rather than a signal that can flap across a boundary —
    // a `for` here would only delay the page past the emission that caused it.
    for: '0m',
    // >= the [6h] vector, or the engine's default ten minutes means a rule that
    // only ever sees 03:54-04:04 and reports zero the rest of the day.
    timeRangeSeconds: 21600,
    // 12 re-reads a day. A `0 4 * * *` sweep does not need minute resolution,
    // and a 6h window on the 60s default would re-read those hours 360 times —
    // 360x our ingest for one rule, against an allowance of 100x shared by
    // every rule in both environments. `for` is 0m and nothing retries this, so
    // the only cost is that the page can arrive up to 30 minutes after the
    // nightly sweep emitted the line, on a finding whose remedy is manual.
    evaluationIntervalSeconds: 1800,
    message: [
      'The nightly person-id sweep found a user whose civics id has moved, and could not follow it: the destination id already holds another user’s rows. The link was left stale deliberately, for a human.',
      'Nothing retries this. The stale link survives every subsequent sweep, so the symptom persists until someone acts — that user’s public /people page renders the unclaimed civics spine (wrong name, wrong headshot, no bio) instead of their profile, and if they are under a takedown it silently stops being enforced, because `isRemoved` matches on an id they no longer render under.',
      'Click *View in Grafana* and read `userId`, `from`, `to` and `blocker` off the matched lines. `blocker` names the table standing in the way — `profile`, `removal` or `claim`. Resolve the destination by hand (decide which of the two rows survives, move or delete the loser), then let the 04:00 sweep repoint the link, or call the backfill directly. Afterwards `POST /api/revalidate-person` on BOTH ids, or gp-marketing serves the two versions for up to an hour per edge.',
      'If the two ids turn out to describe DIFFERENT PEOPLE, stop and escalate rather than merging: person clusters are built partly from probabilistic matching, and a collision is one of the few places that surfaces. See ENG-11112.',
    ].join('\n\n'),
  },
  {
    slug: 'public-campaigns-lookup-error-ratio',
    name: '[People] Public campaign lookup failing',
    type: 'log',
    // Written when `public-campaigns` had no generated per-route alert —
    // which is why 5k+ daily 500s on a public endpoint paged nobody. It was
    // left out on the grounds that the generated rule fires on a single error
    // in the window, so on a route serving ~2 req/s it would fire continuously
    // and be muted.
    //
    // It has a generated rule as of 2026-09, because that stopped being true: in the
    // seven days to 09-17 this route produced ZERO errors the generated rule
    // would fire on, and the 5k-a-day era it was reasoning from is over. The
    // two rules now stack rather than substitute — the generated one answers
    // "did anything fail at all" within a minute, this one answers "is the
    // route substantially broken" and carries the known causes below.
    //
    // Keep this rule anyway. It is the one that still works if the volume
    // returns, and the argument above becomes true again the moment it does.
    //
    // Denominator is lookups that resolved to a campaign (non-404), not all
    // traffic. ~95% of requests are 404s — gp-marketing asks "has this
    // candidate claimed their profile?" once per candidate page render, across
    // a candidate universe far larger than the claimed one, so a miss is the
    // feature working. Including them diluted the signal to 0.8-4% over 24h,
    // too close to a plausible threshold to place one safely; against non-404s
    // the same period reads 21-100%, nowhere near the 10% below.
    //
    // The `> 20` on the denominator is a volume floor: below 20 resolvable
    // lookups in the window a ratio is noise, and one stray 500 would page. A
    // comparison without `bool` drops the series that fail it, so under the
    // floor there is nothing to divide by and the query returns no data, which grafana.ts maps to OK (noDataState),
    // not Alerting. The cost is that a large drop in traffic (e.g. if
    // gp-marketing starts caching this call) silences the alert.
    //
    // KNOWN GAP, written down rather than left to be rediscovered: unlike the
    // generated rules and unlike public-person-profiles-error-ratio below,
    // this one does not admit `response_statusCode = ""`, so a request the
    // gateway kills mid-flight is invisible to it — see noStatusFilter in
    // route-alerts.ts for why that is the one failure a status range
    // cannot see. A pure timeout wave on this route would score 0% and page
    // nobody. Closing it is a one-line change on each half, but it moves the
    // firing profile of a live rule, and the numbers quoted above were
    // measured against the narrow expression; it wants its own replay over
    // real traffic rather than being changed in passing here.
    expr: [
      '( sum(count_over_time(',
      '{service_name="gp-api", deployment_environment_name="$ENV"}',
      // Cheap line filter before | json, as the sibling log alerts do.
      '|= "Request completed" | json',
      '| request_endpoint = "GET /v1/public-campaigns"',
      '| response_statusCode >= 500',
      '[10m]))',
      '/',
      '( sum(count_over_time(',
      '{service_name="gp-api", deployment_environment_name="$ENV"}',
      '|= "Request completed" | json',
      '| request_endpoint = "GET /v1/public-campaigns"',
      '| response_statusCode != 404',
      '[10m])) > 20 ) )',
    ].join(' '),
    threshold: 0.1,
    for: '10m',
    // Two reads of the window, where it used to be three: the floor was a
    // separate `and` leg that counted the denominator a second time. Filtering
    // the denominator in place gives the same series (verified against prod
    // on 2026-10-09) for two thirds of the bytes, 20x ingest.
    timeRangeSeconds: 600,
    message: [
      'More than 10% of the campaign lookups that resolved to a claimed candidate returned a server error in the last 10 minutes.',
      'This endpoint backs the public candidate profiles on the marketing site: while it fails, claimed candidates render as unclaimed. 404s are excluded — most requests legitimately miss, because the caller asks about every candidate, not only claimed ones.',
      'Click *View in Grafana* to find the failing requests. Response validation failures are the known shape of this: search context="ZodResponseInterceptor", whose log names the schema path that rejected the response.',
    ].join('\n\n'),
    knownCauses: [
      {
        id: 'zod-response-validation',
        summary:
          'The response failed its own schema validation rather than the handler failing. The 500 is ZodResponseInterceptor rejecting a shape, so the named schema path is the fix site.',
        // DELIBERATELY NOT SCOPED TO THE ENDPOINT, though `request_endpoint`
        // rides on every request-scoped line (app.ts sets `req.route` before
        // pino-http, for exactly this). Filtering it here would make the
        // condition below true of anything the query could return, because the
        // lines that disconfirm the cause — rejections from other routes — are
        // the ones the filter would have removed. The classifier has to be able
        // to see them to reject on them.
        evidence: [
          '{service_name="gp-api", deployment_environment_name="$ENV"}',
          '|= "ZodResponseInterceptor"',
          '| json',
          '| context = "ZodResponseInterceptor"',
        ].join(' '),
        confirmedBy:
          'Every matched line is a rejection on `GET /v1/public-campaigns` — read `request_endpoint` — and names a schema path under `issues`. Matched lines from other routes only means unrelated response-validation noise and is NOT this cause; no matched lines at all means the 500s came from the handler rather than from the response shape, which is also not this cause. Claimed candidates render as unclaimed either way, so confirming this names the cause without making the alert less urgent.',
        action: 'annotate',
      },
    ],
  },
  {
    slug: 'admin-impersonation-email-fallback-spike',
    name: '[Admin] Impersonation falling back to email actor',
    type: 'log',
    expr: 'sum(count_over_time({service_name="gp-api", deployment_environment_name="$ENV"} |= "Actor has no gp-api Clerk account" [10m]))',
    threshold: 5,
    for: '5m',
    // >5 events in 10 minutes, which is what this rule has always said it
    // does. It actually counted [15m] as a range query over a 600s fetch, so
    // it read 25 minutes of logs every minute and counted 15 of them; as an
    // instant query it reads exactly the ten its message quotes (10x ingest).
    timeRangeSeconds: 600,
    message: [
      'More than 5 admin impersonations have used the email-as-actor.sub fallback in the last 10 minutes.',
      "This means actorEmail lookups against gp-api's Clerk instance returned no match for those impersonation requests. Possible causes:",
      '  • Admins without a gp-api Clerk account are impersonating (a routine baseline may exist; we have not yet measured it)',
      '  • Email casing/format regression in gp-admin → SDK → controller',
      '  • Clerk lookup degraded or rate-limited',
      '  • Clerk has begun rejecting non-user_ actor.sub values',
      'Click *View in Grafana* to see the warn log lines (search "Actor has no gp-api Clerk account") and inspect the affected actorEmail values, then verify whether those admins exist in the gp-api Clerk instance.',
    ].join('\n\n'),
  },
  {
    slug: 'district-auto-match-no-district-spike',
    name: '[Serve] District auto-match: no-district spike',
    type: 'log',
    // Count of DISTINCT campaigns whose gold auto-match resolved a position but
    // found NO associated district in the last 6h. Keying off failureKind
    // isolates the *silent* failure mode (the election database has the
    // position but no district for it, or no position at all) from
    // failureKind="error" (the read failing), which already pages via the
    // per-route 5xx controller alerts — so this does not double-alert on
    // genuine election database outages. The distinct-campaign count
    // dedupes a single campaign retrying (the place_id incident logged 30
    // retries from one position). Real no_match volume is ~0 in normal
    // operation, so a spike almost always means the position→district pipeline
    // (dbt mart / district association) broke without erroring.
    expr: [
      'count(sum by (campaignId) (count_over_time(',
      '{service_name="gp-api", deployment_environment_name="$ENV"}',
      // Pin the cheap |= line filter before | json (as the sibling alerts do):
      // it narrows 6h of all gp-api logs down to the handful of DistrictMatch
      // events before the JSON parse, so the every-minute eval stays light and
      // can't time out into a false page (execErrState is Alerting).
      '|= "DistrictMatch"',
      '| json',
      '| event = "DistrictMatch"',
      '| failureKind = "no_match"',
      '[6h])))',
    ].join(' '),
    threshold: 5,
    for: '30m',
    // The [6h] range vector needs a matching fetch window; the default 600s
    // would let the engine see only 10 minutes of logs and never accumulate
    // the 6h count this alert is built on.
    timeRangeSeconds: 21600,
    // As above: 6h of logs re-read every 60s was one of our two costliest
    // rules, and at 5m it was still 72x our daily ingest against a query
    // allowance of 100x that every rule and both environments share. At 30m it
    // is 12x. `for` is 30m, so the rule now fires on the first evaluation past
    // the threshold instead of the sixth: detection moves from ~30 minutes
    // after the fifth campaign to ~30-60. This watches a 6h trend with no
    // automatic remedy, so that is the right thing to make slow.
    evaluationIntervalSeconds: 1800,
    message: [
      'More than 5 distinct campaigns hit a "no matched district" outcome in the last 6h — well above the ~0 baseline.',
      'This usually means the auto-district-matching pipeline broke *silently*: the election database is returning a position with no associated district (or no position) rather than an error. Likely causes: a district-association / dbt mart regression, or an election data load that stopped attaching districts. Note that failed reads (failureKind="error") are excluded here — those page via the per-route error alerts instead.',
      'Click *View in Grafana* to see the failure logs (event="DistrictMatch", failureKind="no_match"), then inspect the affected positionId / ballotreadyPositionId values and confirm whether the election database still has districts for them.',
    ].join('\n\n'),
    // BOTH ARE `annotate`, NOT `suppress`, and the distinction is the whole
    // reason this alert is worth listing at all. The two shapes below are
    // genuinely understood, but this rule fires on a SPIKE across five or more
    // distinct campaigns — and a spike of a known-benign cause is how a real
    // pipeline regression looks on its way in. So the filter says which shape
    // it found and still shows the alert, which saves the reader the Grafana
    // round-trip without deciding on their behalf that nothing happened.
    knownCauses: [
      {
        id: 'position-resolved-without-district',
        summary:
          'The election database has the position but no district attached to it, so the match silently found nothing. Usually a district-association or dbt mart gap for that position rather than an outage.',
        evidence: [
          '{service_name="gp-api", deployment_environment_name="$ENV"}',
          '|= "DistrictMatch"',
          '| json',
          '| event = "DistrictMatch"',
          '| failureKind = "no_match"',
        ].join(' '),
        confirmedBy:
          'The matched lines name positionId / ballotreadyPositionId values and carry no upstream error. A concentration on a handful of positions points at those positions; a spread across many unrelated ones points at the pipeline and is NOT this cause.',
        action: 'annotate',
      },
      {
        id: 'upstream-position-lookup-404',
        summary:
          'The election database has no such position, so there was nothing to match against. Distinct from the read failing, which pages through the per-route controller alerts instead.',
        evidence: [
          '{service_name="gp-api", deployment_environment_name="$ENV"}',
          '|= "DistrictMatch"',
          '| json',
          '| event = "DistrictMatch"',
        ].join(' '),
        confirmedBy:
          'The matched lines carry failureKind="no_match" with a reason naming no position. Any failureKind="error" in the same window means the read itself failed instead, which is a different alert and a different response.',
        action: 'annotate',
      },
    ],
  },
  // ------ The alert about the alerting ------ //
  //
  // LAST IN THE ARRAY ON PURPOSE, despite being the one rule here that guards
  // all the others and belonging at the top on any reading of importance.
  //
  // Grafana rule groups are provisioned as a POSITIONAL list, so a rule
  // inserted at the front renames every rule after it. The first draft of this
  // put it first and the infra diff came back as twelve rewritten rules —
  // high-cpu becoming this one, high-memory becoming high-cpu, and so on down —
  // which is unreviewable, and which asks Grafana to update twelve live rules
  // to add one. Appended, the same change is a single addition.
  //
  // Add new alerts at the end for the same reason.
  {
    slug: 'alert-notification-delivery-failing',
    name: 'Alert notifications are failing to deliver',
    type: 'metric',
    // Grafana Cloud's own alerting metric, so this measures the delivery
    // attempt rather than anything gp-api can see. That is the point: every
    // other rule in this file is invisible if delivery is what broke.
    expr: 'sum(increase(grafanacloud_instance_alerting_notification_send_failures_total[10m]))',
    threshold: 0,
    for: '5m',
    message: [
      'Grafana failed to deliver alert notifications in the last 10 minutes. **Alerts are firing and not arriving.**',
      'The likely cause is the `gpbot-alert-filter` contact point: the filter Lambda is a single point of failure for everything routed through it, so a Lambda that is erroring or timing out stops notifications rather than merely delaying them. Check `/aws/lambda/alert-filter-prod` in CloudWatch, then Grafana Alerting → Contact points → the delivery error on `gpbot-alert-filter`.',
      'To restore alerting immediately, repoint the affected notification policy back at the plain Slack contact point. Alerts resume unfiltered, which is the state this whole feature started from and is always safe to return to.',
    ].join('\n\n'),
    // What makes this alert work is its ROUTE: this rule's whole premise is
    // that the path carrying notifications is broken, so the notification
    // policy must send this slug to a contact point that does not pass through
    // the filter. That cannot be expressed here, because the policy tree is not
    // provisioned by this repo; it is the second half of the ops step in
    // gp-ai/alert_filter/README.md. If it fires unrouted it still appears in
    // Grafana's own alert list, which is the last channel left when every other
    // one depends on the thing that broke.
  },
  {
    slug: 'public-person-profiles-error-ratio',
    name: '[People] Public person profile requests failing',
    type: 'log',
    // The rule that was missing on 2026-08-24, when GET /v1/public-person
    // -profiles/voter-density began answering every single request with a 500
    // and continued for four days. 1,498,324 of them. Nothing fired, because
    // `public-person-profiles` had no generated route rule at the time. It
    // ended when
    // the table it reads was created, not when anyone responded.
    //
    // Same shape as public-campaigns-lookup-error-ratio above. This controller
    // ALSO has a generated route alert, and
    // the two are not redundant: the generated rule trips on a burst of errors
    // and this one only when a route is substantially broken, so the pair
    // separates "something failed" from "this route is down" without either
    // having to guess which it is.
    //
    // The case for not opting the controller in — that a threshold-0 rule on a
    // route serving ~4 req/s would fire permanently and get muted — was worth
    // testing rather than assuming, and did not hold. Over the seven days to
    // 2026-09-17 the errors the generated rule fires on fell in 2 hours out of
    // 168: a 52-error burst and one stray. So it pages about twice a week at
    // worst, and the muting risk was theoretical.
    //
    // `sum by (request_endpoint)` rather than one ratio for the controller:
    // Grafana turns each returned series into its own alert instance, so a
    // route that is entirely broken is judged on its own numbers instead of
    // being averaged out by a busier sibling that is fine. In August the base
    // route was healthy and served more traffic than the one that was down.
    //
    // Prefix regex rather than the exact alternation the generated rules build,
    // so a route added to this controller is covered the day it ships. That is
    // the whole complaint this alert answers, and an alternation would have to
    // be remembered.
    //
    // Denominator excludes 404s for the reason it does on public-campaigns:
    // most requests here legitimately miss (1.8M of them in the last 7 days).
    // gp-marketing asks about every candidate, and a person who maps to no L2
    // district gets no heat map — both are the feature working, and counting
    // them buries a total outage in a rounding error. Against non-404s the
    // August failure reads 100%, and normal weeks read under 0.01%.
    //
    // The volume floor is the same 20-in-the-window guard, per route, applied
    // to the denominator in place: under it the series drops out, which grafana.ts maps to OK via noDataState, so a
    // single 500 on a quiet route does not page. It also means a route that
    // stops being called cannot alert — acceptable, since a route with no
    // traffic has no users to fail.
    //
    // WHAT THIS WILL PAGE FOR, measured rather than guessed. Replayed over the
    // 30 days to 2026-09-16 it produces two firings, both real: the August
    // outage, and a connection-pool exhaustion burst on the base route on
    // 09-14 that held 99% for twenty minutes. The second only counts because
    // P2024 now answers 503 instead of 400 (see prisma-exception.filter.ts) —
    // it was invisible to every 5xx rule at the time. Over the quiet week of
    // 09-09 the expression returns a single datapoint, 0.036%, which is 274x
    // under the threshold. So: roughly two pages a month, and nothing to mute.
    //
    // Both halves admit `response_statusCode = ""` for the reason
    // route-alerts.ts spells out at `noStatusFilter`: a request the
    // gateway kills mid-flight completes with a null status, Loki's json
    // parser drops a null field, and every status-RANGE filter therefore
    // misses it. The generated rules were widened after two door-knocking
    // pack timeouts went unseen that way in August; written the narrow way
    // here, a wave of gateway timeouts on voter-density would be scored 0%
    // and page nobody — the same endpoint, the same silence, one release
    // after this rule was added to end it.
    //
    // It has to be added to the denominator too, not just the numerator. A
    // rule that counted no-status requests as failures but not as traffic
    // would read over 100% during a pure timeout wave, and the volume floor
    // would be measuring a smaller population than the ratio it guards.
    //
    // Both halves drop a reply that carries `Retry-After` (ENG-11850). This
    // controller is behind the election read cap, which refuses a machine
    // read with a 503 and a retry hint; route-alerts.ts explains at
    // `notARetryLater` why that refusal is a decision and not a fault. On
    // 2026-12-08 a gp-marketing crawl paged this rule on three routes at
    // 17:26Z, and every one of the 2,693 5xx lines in the window joined by
    // requestId to a `Machine read refused` line.
    //
    // Dropped from the denominator too, because a refused read was never
    // tried, so it is neither a lookup that resolved nor one that failed.
    // Left in, a wave of refusals dilutes the real errors that come with it,
    // and the floor would count traffic the route never served.
    expr: [
      '( sum by (request_endpoint) (count_over_time(',
      '{service_name="gp-api", deployment_environment_name="$ENV"}',
      '|= "Request completed" | json',
      '| request_endpoint =~ `^[A-Z]+ /v1/public-person-profiles(/.*)?$`',
      '| ( response_statusCode >= 500 ) or ( response_statusCode = "" )',
      '| response_retryAfter = ""',
      '[10m]))',
      '/',
      '( sum by (request_endpoint) (count_over_time(',
      '{service_name="gp-api", deployment_environment_name="$ENV"}',
      '|= "Request completed" | json',
      '| request_endpoint =~ `^[A-Z]+ /v1/public-person-profiles(/.*)?$`',
      '| ( response_statusCode != 404 ) or ( response_statusCode = "" )',
      '| response_retryAfter = ""',
      '[10m])) > 20 ) )',
    ].join(' '),
    threshold: 0.1,
    for: '10m',
    // Two reads of the window rather than three, as on
    // public-campaigns-lookup-error-ratio: the floor filters the denominator
    // in place instead of counting it again in an `and` leg. `sum by` on both
    // sides keeps the division one-to-one per route. 20x ingest.
    timeRangeSeconds: 600,
    summaryDetail: '`{{ $labels.request_endpoint }}`',
    message: [
      'More than 10% of the requests to `{{ $labels.request_endpoint }}` that did not legitimately miss returned a server error, or no status at all, in the last 10 minutes (status ≥ 500 or null).',
      'These routes back the public candidate profiles on the marketing site. 404s are excluded because most requests here are meant to miss: the caller asks about every candidate, and a person who maps to no L2 district has no heat map to return.',
      'A 503 that carries `Retry-After` is not counted at all: it is the election read cap turning a machine read away, which `machine-read-shed` watches.',
      'Click *View in Grafana* to find the failing requests. The voter-density route answers 502 when its election database read fails, so look for a P1001 or P2024 next to those requests.',
      'A **null** status means gp-api never wrote one: the request was killed in flight, usually by the gateway’s ~120s idle timeout. Check `responseTimeMs` on those lines — a cluster at ~120,000ms is the timeout rather than the handler, and points at how long the query takes rather than at what it returned.',
    ].join('\n\n'),
  },
  // ------ Our own Grafana Cloud spend ------ //
  //
  // These exist because on 2026-09-28 the vendor was the first to tell us
  // anything was wrong, and it told us by refusing every Loki query with a 429.
  // 154 alert rules failed to evaluate, `exec_err_state` is `Alerting`
  // (deliberately, and it stays), and every one of them fired at once claiming
  // a specific API route was broken. Production was healthy throughout. The
  // signal we needed was not on any gp-api stream; it was on Grafana Cloud's
  // own usage metrics, which nothing here was reading.
  //
  // They query `grafanacloud-usage`, which is Prometheus and is NOT metered
  // against the log-query allowance they measure. That is the point: a budget
  // alert paid for out of the budget it watches goes silent exactly when it
  // matters.
  {
    slug: 'loki-stream-count-approaching-cap',
    name: 'Loki active stream count approaching the cap',
    type: 'usage',
    // Against the live limit rather than a constant, because the limit is
    // Grafana's to change and a hardcoded 5,000 would silently misreport the
    // day they raise it. `max` rather than `sum`: both are per-stack gauges and
    // the cap is per-stack too.
    expr: [
      'max(grafanacloud_logs_instance_active_streams)',
      '/',
      'max(grafanacloud_logs_instance_limits{limit_name="max_global_streams_per_user"})',
    ].join(' '),
    threshold: 0.8,
    for: '15m',
    message: [
      'More than **80%** of the Loki active stream cap is in use. Past the cap, Loki rejects writes for new streams — logs are dropped, not queued.',
      'A stream is one distinct combination of stream labels, and the label set is deliberately tiny: `service_name` and `deployment_environment_name`. Nothing that varies per request or per task is in it, so the count should be roughly (services x environments) and should not move when a service scales out.',
      'Grafana Cloud promotes a fixed list of OTel **resource** attributes to stream labels and nothing else, so a new label can only arrive by someone adding a resource attribute in `src/otel.ts`. Check there first.',
    ].join('\n\n'),
  },
  {
    slug: 'alerting-rule-evaluations-failing',
    name: 'Alert rule evaluations are failing',
    type: 'usage',
    // THE RULE THAT SAYS ALERTING IS BLIND. On 2026-09-28 this ratio was flat 0
    // all day, 4% at 17:10 UTC, 35% at 17:20 and 94% at 17:30; a threshold of
    // 0.2 with `for: 5m` fires once at ~17:20, about a minute after the flood
    // started. Anything between 0.1 and 0.5 catches it identically. Do not go
    // below 0.1 — a single rule failing on a transient is normal.
    //
    // It reads Prometheus rather than Loki deliberately, so that it survives
    // the exact failure it reports.
    //
    // `or on() vector(0)` because the failures counter has no series at all
    // when nothing is failing, and a rule whose expression returns no data
    // reports nothing rather than reporting zero. Stating the zero explicitly
    // is what makes this rule visibly healthy instead of merely quiet.
    expr: [
      '(sum(grafanacloud_grafana_instance_alerting_rule_evaluation_failures_total:rate5m)',
      'or on() vector(0))',
      '/',
      'sum(grafanacloud_grafana_instance_alerting_rule_evaluations_total:rate5m)',
    ].join(' '),
    threshold: 0.2,
    for: '5m',
    message: [
      'More than **20%** of Grafana alert rule evaluations are failing. **Alerting is blind.** Treat every alert currently firing as unverified and every alert currently silent as unchecked — this says nothing about whether any particular route, job or service is healthy.',
      'Rules that cannot evaluate are configured to fire (`exec_err_state: Alerting`), so a burst of identical-looking pages naming different routes is the symptom of this, not of those routes breaking. Read this rule first and the others second.',
      'The likeliest cause is the datasource refusing queries: Loki answers HTTP 429 when the account is far enough past its query allowance, which fails every log-backed rule at once. Check Grafana Alerting → the rule list for the actual evaluation error.',
    ].join('\n\n'),
  },
  {
    slug: 'grafana-spend-anomaly',
    name: 'Grafana Cloud spend growing much faster than usual',
    type: 'usage',
    // The whole account's month-to-date overage, so a runaway in any product
    // trips it. The last 24h of growth is divided by the median 24h growth of
    // the 7 days ending a day ago, sampled hourly. `>= 0` drops the samples
    // that straddle the monthly reset, where the counter falls back to zero.
    //
    // The floor keeps a quiet week from turning a small day into a large
    // ratio: the last 24h must grow by more than about half of a quiet day.
    //
    // Silent before the 5th (UTC). Grafana re-estimates the overage over the
    // first 2-3 days of each month, and the step reads as a spike: up to 9x on
    // 2026-11-02 to 11-04 without this gate.
    //
    // Backtested hourly over 2026-10-15 to 2026-11-14: quiet until the metrics
    // cardinality incident, when it went above 2.5 at 2026-11-12 06:00 and
    // stayed there. The highest reading before it was 2.06.
    expr: [
      '((sum(grafanacloud_org_total_overage) - sum(grafanacloud_org_total_overage offset 1d))',
      '/ quantile_over_time(0.5, ((sum(grafanacloud_org_total_overage) - sum(grafanacloud_org_total_overage offset 1d)) >= 0)[7d:1h] offset 1d))',
      'and on() ((sum(grafanacloud_org_total_overage) - sum(grafanacloud_org_total_overage offset 1d)) > 25)',
      'and on() (day_of_month() > 4)',
    ].join(' '),
    threshold: 2.5,
    // Two hourly readings in a row, so one odd hour of billing data does not
    // file a ticket.
    for: '60m',
    evaluationIntervalSeconds: 3600,
    message: [
      'Grafana Cloud spend is growing much faster than usual: the account’s overage grew more than 2.5x its typical day in the last 24 hours. Check Billing/Usage and Cardinality management in Grafana Cloud to see which product grew.',
      'To split it by product, compare the 24h growth of the `grafanacloud_org_*_overage` series on the `grafanacloud-usage` datasource, starting with `grafanacloud_org_metrics_overage` and `grafanacloud_org_logs_overage`. A metrics jump is usually a new high-cardinality label; a logs jump is ingest or query volume (see docs/observability.md § What a Loki query costs).',
      'The rule does not evaluate before the 5th of the month (UTC), because Grafana re-estimates the overage in the first days of each month.',
    ].join('\n\n'),
  },
  {
    slug: 'recorded-metric-not-writing',
    name: 'A recording rule has stopped writing its metric',
    type: 'metric',
    // THE ALERT THAT WOULD HAVE CAUGHT 2026-09-28. Two Grafana-managed
    // recording rules were added that day and never wrote a single datapoint:
    // the writer requires a wide frame and a Loki query returning one series
    // per label set is `timeseries-multi`, which it rejects. The rules reported
    // `health: ok` and `lastError: null` on nearly every poll, because a minute
    // after a failed write there is nothing left to write. 168 alert rules read
    // the metric that did not exist, every one with `noDataState: OK`, and none
    // could fire. Nothing noticed, because a blind alert and a
    // quiet alert look identical.
    //
    // Watching the RULE's health could not have caught it and still cannot.
    // This watches the OUTPUT, which is the only thing that distinguishes a
    // rule that works from a rule that merely runs.
    //
    // It works only because the recording rule ends in `or vector(0)`, so the
    // metric carries an explicit zero in every minute with no spend. Without
    // that, absence means "no door knocking happened", which is most minutes,
    // and this rule would page constantly. Any recording rule added here has to
    // hold the same property or it cannot be watched this way — which is a
    // reason to prefer reading Loki directly, as the route alerts now do.
    //
    // 30 minutes rather than something tighter: the rule writes once a minute,
    // and a handful of consecutive failed evaluations is a transient the ruler
    // recovers from on its own. A gap this long is a broken rule.
    expr: 'absent_over_time(gp_api:door_knocking_credits:sum1m{environment="$ENV"}[30m])',
    threshold: 0,
    // Ten minutes of pending on top of the 30-minute window, so the first
    // deploy after this lands does not page. At that moment the metric has
    // genuinely never existed, `absent_over_time` returns 1, and the rule goes
    // pending — then the recording rule writes its first sample within a minute
    // or two and it resolves without notifying anyone. If the rule does NOT
    // write, the pending period elapses and it pages, which is the whole point.
    //
    // Verified against live Prometheus on 2026-09-29: this expression returns 1
    // today, because the metric does not exist. It is meant to.
    for: '10m',
    // Must cover the range vector or the engine fetches the default ten
    // minutes and `absent_over_time` reports on a window it cannot see.
    timeRangeSeconds: 1800,
    message: [
      'The `gp_api:door_knocking_credits:sum1m` recording rule has written nothing for 30 minutes. **Every Geoapify budget alert is blind.** The four daily budget tiers and the 6h fast-burn ceiling all read this metric, so door-knocking spend is currently unwatched — including the case where the account runs dry and list creation starts answering 502 for every organization at once.',
      'This does not mean spend is high. It means we cannot see spend. Read the raw log line directly while this is broken: `sum(sum_over_time({service_name="gp-api", deployment_environment_name="$ENV"} |= "DoorKnockingSpend" | json | event = "DoorKnockingSpend" | unwrap credits [24h]))` in Explore on `grafanacloud-logs`, against the 50,000-credit pool in `GEOAPIFY_DAILY_CREDIT_POOL`.',
      'Read the rule\'s own health first, then its output. `GET /api/prometheus/grafana/api/v1/rules` carries `health` and `lastError` for the rule named `gp-api door-knocking Geoapify credits per minute`, and on 2026-09-29 that field named the cause outright: `remote write failed: failed to read dataframe / unsupported time series type "timeseries-multi"`. Two different faults produce that message. Either the query returns more than one series — check it in Explore, it has to be one unlabelled series — or it ran as a range query and returned a point per step, which is what happens when `queryType: "instant"` is missing from the model JSON in deploy/components/alerting/provisioned-alerts.ts. A `health: ok` with no output at all is a third state, and the original one: the writer failing silently, which is why this alert watches the metric and not the rule.',
    ].join('\n\n'),
  },
  // ------ Operational errors that used to post to #bot-dev ------ //
  //
  // These replaced SlackService.errorMessage() posts. #bot-dev carried ~600
  // posts a day, so on 2026-11-04 the first automated signal of an incident
  // landed there and nobody saw it. An operational error belongs on the Bugs
  // board, which is where a prod rule routes.
  {
    slug: 'queue-message-discarded',
    name: '[Shared] Queue message discarded after a non-retryable error',
    type: 'log',
    // withLegacyErrorSwallowing in queueConsumer.service.ts deletes the SQS
    // message after logging this, so the work is gone and nothing retries it.
    // Zero lines in prod over the 30 days to 2026-11-06, so one pages.
    // Grouped by the message's QueueType so each job type is its own instance.
    expr: [
      'sum by (queueMessageType) (count_over_time(',
      '{service_name="gp-api", deployment_environment_name="$ENV"}',
      '|= "Message processing failed with non-retryable error, discarding message"',
      '| keep queueMessageType',
      '[1m]))',
    ].join(' '),
    threshold: 0,
    // An event rule: see EVENT RULES above GLOBAL_ALERTS. No keepFiringFor,
    // like the per-route rules, because the query is grouped. The notification
    // policy groups by queueMessageType for the same reason it groups by
    // request_endpoint: a second type would otherwise join the first type's
    // already-notified group and go out only as resolved.
    for: '0m',
    timeRangeSeconds: 60,
    timeRangeOffsetSeconds: 30,
    summaryDetail: '`{{ $labels.queueMessageType }}`',
    message: [
      'The queue consumer discarded a `{{ $labels.queueMessageType }}` message after a non-retryable error, in the 60 seconds ending 30 seconds before this check. The message was deleted from SQS, so whatever job it carried did not run and will not be retried.',
      'Click *View in Grafana* and search "Message processing failed with non-retryable error, discarding message". The line carries the `error` and the full SQS `message`, whose Body holds the job payload. A Prisma P2025 or P2002, or an error mentioning validation, is what the consumer treats as permanent (`legacyShouldRequeueError`). Re-enqueue the payload once the cause is fixed if the job still matters.',
    ].join('\n\n'),
  },
  {
    slug: 'race-target-details-failed',
    name: '[Win] Race target lookup failed and was swallowed',
    type: 'log',
    // ElectionsService.buildRaceTargetDetails returns null on any error so
    // callers fall back, which means no route ever answers 5xx for it. A
    // missing projected turnout row is a no-match and is not logged; this
    // line is only a genuine fault.
    expr: [
      'sum(count_over_time(',
      '{service_name="gp-api", deployment_environment_name="$ENV"}',
      '|= "RaceTargetDetailsFailed"',
      '[1m])) or vector(0)',
    ].join(' '),
    threshold: 0,
    // An event rule: see EVENT RULES above GLOBAL_ALERTS.
    for: '0m',
    timeRangeSeconds: 60,
    timeRangeOffsetSeconds: 30,
    keepFiringFor: '1h',
    message: [
      'A projected turnout lookup failed with an error, not a no-match, in the 60 seconds ending 30 seconds before this check. The caller got no win number or voter contact goal and fell back silently, so the candidate sees missing or stale race targets.',
      'Click *View in Grafana* and search "RaceTargetDetailsFailed". The line names the `districtId`, or the `state`, `L2DistrictType` and `L2DistrictName`, plus the `error`. A P1001 or P2024 means the election database was unreachable or out of connections; anything else is a bug in the lookup.',
    ].join('\n\n'),
  },
  {
    slug: 'organization-stale-election-row',
    name: '[Shared] Organization points at a deleted election-db row',
    type: 'log',
    // OrganizationsService tolerates a reference to a row the election database
    // no longer has: makeFriendly returns the org without its position/district
    // rather than 404 the whole list (ENG-11615: one dangling
    // overrideDistrictId bounced a candidate into onboarding for four days),
    // and resolveServeContext returns no context rather than throw, which is
    // what dead-lettered every dispatch job for an org whose position row was
    // gone (ENG-11628). The row never comes back by itself, so this line is the
    // only thing asking for the repair.
    expr: [
      'sum(count_over_time(',
      '{service_name="gp-api", deployment_environment_name="$ENV"}',
      '|= "Organization references an election database row"',
      '[1m])) or vector(0)',
    ].join(' '),
    threshold: 0,
    // An event rule: see EVENT RULES above GLOBAL_ALERTS. Held for a day: the
    // condition is permanent until a human clears the row, so a quiet stretch
    // between requests must not turn one broken organization into a page per
    // visit.
    for: '0m',
    timeRangeSeconds: 60,
    timeRangeOffsetSeconds: 30,
    keepFiringFor: '24h',
    message: [
      'An organization points at a district or position id that no longer exists in the election database, in the 60 seconds ending 30 seconds before this check. The org is still served without a position or district, so a page that needs one will look empty or default, and its daily agent dispatches (community issues, meeting briefings, ordinance refresh) are skipped until the column is cleared. One such organization sent a candidate through onboarding on every login for four days (ENG-11615); three of them dead-lettered a dispatch queue and paged (ENG-11628).',
      'Click *View in Grafana* and search "Organization references an election database row". The line names the `slug` and the stale `positionId` or `overrideDistrictId`. Clear the stale column for that organization (`PATCH /v1/organizations/admin/:slug` takes `overrideDistrictId: null` or `ballotReadyPositionId: null`) or repoint it at the current row, then confirm `GET /v1/organizations` for its owner returns a district.',
    ].join('\n\n'),
  },
  {
    slug: 'hubspot-sync-errors',
    name: '[Shared] HubSpot sync errors',
    type: 'log',
    // Every error CrmCampaignsService and CrmOfficeHolderService log. Measured
    // in prod over the 30 days to 2026-11-06: 5,079 such lines, nearly all in
    // HubSpot 429 bursts from 10-08 to 10-19 (up to 625 an hour) that ended
    // when the admin SMS queue's owner lookups were batched. Since 10-20 the
    // worst hour is 9 and the worst day 14. A further 529 were
    // "get-company-owner" 400s from a lookup with no owner id, which no longer
    // happens. 25 an hour is well clear of today's noise and still well under
    // what a broken integration produces.
    expr: [
      'sum(count_over_time(',
      '{service_name="gp-api", deployment_environment_name="$ENV"}',
      '| detected_level = "error"',
      '| context =~ "CrmCampaignsService|CrmOfficeHolderService"',
      '[1h])) or vector(0)',
    ].join(' '),
    threshold: 25,
    for: '0m',
    // One read of the hour, once an hour: 1x ingest. A sync that is broken
    // stays broken, so an hour of detection latency costs little.
    timeRangeSeconds: 3600,
    timeRangeOffsetSeconds: 30,
    evaluationIntervalSeconds: 3600,
    message: [
      'gp-api logged more than 25 HubSpot sync errors in the last 60 minutes, from CrmCampaignsService (company sync) or CrmOfficeHolderService (Office Holder records). Normal is under 10 an hour. HubSpot companies and office holders are going stale while this lasts.',
      'Click *View in Grafana* and group the lines by `msg` and `error_code`. A 401 or 403 on everything means the HubSpot token is revoked or lost a scope. A 429 means we are over the rate limit, usually a caller looping over companies one at a time. A 400 names the property HubSpot rejected.',
    ].join('\n\n'),
  },
  {
    slug: 'hubspot-form-submission-failed',
    name: '[Shared] HubSpot form submission failed',
    type: 'log',
    // CrmUsersService.submitCrmForm logs this and throws. POST /v1/subscribe
    // does not await it, so a failure there never reaches a route alert.
    // Zero lines in prod over the 30 days to 2026-11-06.
    expr: [
      'sum(count_over_time(',
      '{service_name="gp-api", deployment_environment_name="$ENV"}',
      '|= "HubSpot form submission failed"',
      '[1m])) or vector(0)',
    ].join(' '),
    threshold: 0,
    // An event rule: see EVENT RULES above GLOBAL_ALERTS.
    for: '0m',
    timeRangeSeconds: 60,
    timeRangeOffsetSeconds: 30,
    keepFiringFor: '1h',
    message: [
      'A HubSpot form submission failed after its retry, in the 60 seconds ending 30 seconds before this check. The visitor’s sign-up or subscribe did not reach HubSpot.',
      'Click *View in Grafana* and search "HubSpot form submission failed". The line carries `formId`, `hubspotStatus`, `hubspotCorrelationId` and `hubspotErrorTypes`. An error type like INVALID_EMAIL is the visitor’s input; a 401, 403 or 404 means the token or the form id is wrong.',
    ].join('\n\n'),
  },
  // ------ gp-marketing ------ //
  {
    slug: 'gp-marketing-people-sitemaps-failed',
    name: '[People] gp-marketing people sitemap generation failed',
    type: 'log',
    // gp-marketing's sitemap workflow pushes this line to Loki only when a
    // run fails, so the stream is empty in the steady state. `or vector(0)`
    // keeps an empty stream reading zero rather than no data.
    expr: [
      'sum(count_over_time(',
      '{service_name="gp-marketing", deployment_environment_name="$ENV", job="generate-people-sitemaps"}',
      '|= "generate-people-sitemaps failed"',
      '[1m])) or vector(0)',
    ].join(' '),
    threshold: 0,
    // An event rule: see EVENT RULES above GLOBAL_ALERTS. Held for 2h so an
    // hourly run that keeps failing stays one alert.
    for: '0m',
    timeRangeSeconds: 60,
    timeRangeOffsetSeconds: 30,
    keepFiringFor: '2h',
    message: [
      'A gp-marketing people sitemap run failed in the 60 seconds ending 30 seconds before this check. The /people sitemaps search engines read are not being regenerated.',
      'Click *View in Grafana* and read `failing_step` and `run_url` off the matched line, then open the GitHub Actions run for the failing step’s log.',
    ].join('\n\n'),
  },
]
