# Alerting

## Overview

gp-api has an automated alerting system that provisions [Grafana alert rules](https://goodparty.grafana.net) via Pulumi. **Only `prod` provisions alerting**, into `PROD Alerts (provisioned via gp-api)`, each rule carrying an `environment` label. A dev deploy creates no alert rule, recording rule or alert folder: the notification policy sends every non-prod alert to the `nowhere` contact point, so a dev rule would page nobody while still paying for its Loki reads on every evaluation.

There are two categories of alerts:

### Route Alerts (auto-generated)

Two rules cover every route in the service:

- **Error count**: Fires when requests to a route return error status codes (≥ 400, excluding 400/401/402/403/404/409/498) **or no status at all** within a 60-second window that ends 30 seconds before each evaluation. A group whose controllers are in `SERVER_ERRORS_ONLY` uses `≥ 500` instead -- see [Server-errors-only controllers](#server-errors-only-controllers). The null-status clause is [No status is also a fault](#no-status-is-also-a-fault).

These are generated from the controllers in the codebase -- you don't write them by hand -- and bucketed into the smallest number of Loki queries that can still say the right thing. See [Route alerts are two grouped rules](#route-alerts-are-two-grouped-rules). Every controller's routes are covered except the few deliberately left out in `CONTROLLERS_WITHOUT_ROUTE_ALERTS` (see [Coverage](#coverage)).

One more rule covers the election read cap, and it is not an error count: **Election read cap refusing machine reads for 40 minutes** (`machine-read-shed`) fires when machine reads have been refused in every ten-minute window for about 40 minutes, across every route at once. A refusal is a decision the cap made, not a broken route, and the route rules deliberately ignore it -- see [A deliberate "come back later" is not a route error](#a-deliberate-come-back-later-is-not-a-route-error).

### Global Alerts (hand-written)

These cover system-wide concerns that aren't tied to a specific endpoint:

- **High CPU utilization** (>80% for 5 min)
- **High memory utilization** (>90% for 5 min)
- **Missing health check logs** (no `/v1/health` requests logged for 2 min)
- **Door-knocking route planner spend ceiling** (>10,000 Geoapify credits across all organizations in 6h, about a fifth of the daily pool) -- the global view nothing else gives, since nothing bounds per-organization spend any more: both limits door knocking had are removed, and one organization preparing a large canvass can legitimately reach this threshold in an evening (incident 99). Reaching it is a reason to look, not evidence of a loop. See gp-api `docs/door-knocking.md` § Spend visibility. Like the four tiers below it reads a recorded metric rather than Loki -- see [Door-knocking spend reads a recorded metric](#door-knocking-spend-reads-a-recorded-metric).
- **Geoapify daily credit budget** at 60 / 80 / 90 / 95% consumed over 24h -- four rules generated from `alerting/geoapify-budget-alerts.ts`, escalating as the whole account approaches the wall. The ceiling above measures the _rate_ of a runaway; these measure how much of the _pool_ is left, which is what decides whether the next knock gets a route at all. **Their denominator is a hand-maintained constant** (`GEOAPIFY_DAILY_CREDIT_POOL`), because the allowance lives in Geoapify's billing console and nothing in gp-api can read it -- if all four fire at once, suspect the constant before the spend.
- **Vendor schema mismatch** (`vendor-schema-mismatch`, any increase of `vendor_schema_mismatch_total` in 1h, one alert per `vendor` and `endpoint`) -- a live vendor response failed its shared Zod schema (drift layer 2, counter from `src/vendors/shared/vendorSchema.metrics.ts`). It has two clauses: `increase()` alone reads 0 for the first mismatch ever seen on a vendor and endpoint, because a new counter series starts at 1 with nothing to subtract, so a second clause catches a pair that did not exist an hour ago. The message points at `src/vendors/<vendor>/schemas/` and the `Vendor response did not match schema` Loki line, which carries the failing `issuePaths` and an `issues` list giving each field's Zod code and expected vs received type (`missing` for an absent key), never the value. The counter exists only after a first mismatch, so the global `noDataState: OK` is what keeps it quiet.
- **Vendor mock rows in prod** (`vendor-mock-record-rows-in-prod`, `max(vendor_mock_record_rows) > 0`) -- the TDD's "should never happen" guard: mock rows are written only by the non-prod vendor mocks. gp-api has no DB-backed alert path, so `VendorMockRecordAuditService` (`src/vendorMocks/`) runs prod-only on the daily `vendorMockRecordAudit` pg-boss schedule (11:17 UTC), counts `vendor_mock_record`, and records the gauge. It is standalone, not part of the nightly vendor drift probe. **The gauge is written by one task once a day**, so a page can be up to a day behind, and the series goes stale when that task is replaced by a deploy, which resolves the alert (no data is OK) until the next count.
- **Clerk dev instance nearing its user cap** (`clerk-dev-user-cap-headroom`, `max(clerk_users{deployment_environment_name="dev", population="all"}) > 40000`) -- the dev Clerk instance has a hard 50,000-user cap, and every E2E run, preview, the dev deploy and people all create users in it; it hit the cap on 2026-09-29. The hourly `testUserSweep` schedule (`UsersService.reportClerkUserCounts`) records the instance's total and its `@test.goodparty.org` count as the `clerk_users` gauge (`population="all"` and `"test_domain"`) with two `/users/count` calls, **before** it deletes anything, so the reading is the hour's high-water mark. It is the one global rule pinned to an environment other than `$ENV`: only prod provisions alerting, and the instance at risk is dev's. A dev deploy drops the series until the next hourly count, so the rule keeps firing for 90 minutes past its last breach rather than resolving and re-paging on every deploy. Routes to `dev-alerts`.
- Both vendor drift rules route to `dev-alerts`, the default receiver, so `EXPECTED_PROD_RECEIVERS` is unchanged. Whether drift should instead go to the 10DLC channel (`bot-10dlc-compliance`) is an open question; it needs a new contact point.
- **A recording rule has stopped writing its metric** (`gp_api:door_knocking_credits:sum1m` absent for 30 min) -- the five rules above are blind while it fires, and nothing else can tell that state from quiet. See [Door-knocking spend reads a recorded metric](#door-knocking-spend-reads-a-recorded-metric).
- **Public campaign lookup failing** (>10% of resolvable `GET /v1/public-campaigns` lookups returning 5xx over 10 min) -- a rate-based rule for a route the generated one can't serve. See [High-volume routes](#high-volume-routes-prefer-a-ratio).
- **Door-knocking pack build failed mid-response** -- `GET /v1/door-knocking/pack` streams, so it commits a 200 before it starts building and a later failure cannot be a status code. The generated route alert is structurally blind to it; this log-line rule is the only signal. See gp-api `docs/door-knocking.md` § The pack.
- **Loki active stream count approaching the cap** (80% of `max_global_streams_per_user`) -- past the cap Loki rejects writes for new streams and logs are dropped, not queued. Measured against the live limit rather than a constant, since the limit is Grafana's to raise.
- **Alert rule evaluations are failing** (>20% of evaluations erroring for 5 minutes) -- the rule that says _alerting itself is blind_. See [When alerting cannot check](#when-alerting-cannot-check).
- **Queue message discarded** (`queue-message-discarded`, any "Message processing failed with non-retryable error, discarding message" line, one instance per `queueMessageType`) -- the queue consumer deleted an SQS message after a permanent error, so its job never ran and nothing retries it.
- **Race target lookup failed** (`race-target-details-failed`, any `RaceTargetDetailsFailed` line) -- `ElectionsService.buildRaceTargetDetails` returns null on error so callers fall back, which no route alert can see. A missing projected turnout row is a no-match and is not logged.
- **Organization points at a deleted election-db row** (`organization-stale-election-row`, any "Organization references an election database row" line) -- `OrganizationsService.makeFriendly` returns the org without its position/district rather than 404 the whole list, so the request succeeds and no route alert can see it, and `resolveServeContext` returns no serve context rather than throw, so a dispatch job skips its org instead of failing. The row does not come back on its own: the line carries the org `slug` and the stale `positionId` or `overrideDistrictId`, and clearing that column is the repair. ENG-11615 is the case it was added for, where one dangling override sent a candidate through onboarding on every login for four days; ENG-11628 is the dispatch case, where three such orgs dead-lettered a queue and paged the on-call.
- **Forward Email rejected a domain** (`win-domain-email-forwarding-rejected`, any "Forward Email rejected email forwarding setup; not retrying" line, held 24h) -- the `domainEmailForwarding` job completes on a permanent Forward Email 4xx instead of retrying to a dead letter, so no job alert sees it. The line names the `domainId`, `domainName` and `status`. Every task boot sends the job again for a domain still without forwarding, which is why the rule holds for a day rather than paging every deploy.
- **HubSpot sync errors** (`hubspot-sync-errors`, more than 25 error lines from `CrmCampaignsService` or `CrmOfficeHolderService` in an hour, evaluated hourly) -- company and Office Holder sync is failing. Since 2026-10-20 the worst prod hour was 9.
- **HubSpot form submission failed** (`hubspot-form-submission-failed`, any "HubSpot form submission failed" line) -- `POST /v1/subscribe` does not await the submission, so a failure there never reaches a route alert.
- **gp-marketing people sitemaps failed** (`gp-marketing-people-sitemaps-failed`, any "generate-people-sitemaps failed" line on `{service_name="gp-marketing", job="generate-people-sitemaps"}`) -- gp-marketing's sitemap workflow pushes that line to Loki only when a run fails, with `failing_step` and `run_url`. The stream is empty otherwise and reads zero.

Operational errors do not post to Slack. `SlackService.errorMessage()` takes an explicit channel, and `#bot-dev` is for features whose normal job is to post there. An error someone on call would act on gets a log line and, if no route alert already covers it, a rule here.

### Synthetic monitoring (prod only)

`grafana.ts` provisions one Synthetic Monitoring check, `gp-api-<env>-health`, hitting `/v1/health` from three probes every 60s. It feeds the `health-check-probe-failure` rule, which is the only signal for "the service is unreachable from outside", as distinct from the in-process metrics every other global alert reads.

The rule fires when more than 30% of probe executions fail over 5 minutes, sustained for 2 minutes. `rate()` over 5 minutes of a once-a-minute counter sees 4 intervals per probe, so the window holds 12 executions across the three probes, and each failed run stays in it for about 4 minutes. At the old 0.1 threshold two failed runs in the same minute (2/12) paged. That happened twice in the 30 days to 2026-10-16 (2026-10-08 07:41Z and 2026-10-09 07:27Z, ENG-11243): one gp-api task stalled for about 20 seconds under a traffic burst, two probes hit it and timed out at 10s, and the ALB served no 5xx. No other window in those 30 days went above 2/12. A full outage fails all three probes every minute: 3/12 after one minute, 6/12 after two, so it clears 30% within about two minutes and pages about 4 minutes after it starts.

That is too slow for a full outage, so a second rule reads the same probes. `gp-api-fleet-down` fires when every location failed its latest check (`1 - max(probe_success)`), with no `for`, in the default 60s rule group. It pages about 70 seconds after a full outage starts on average: up to 60s for the next probe round, 10s for the probe to time out, then up to 60s for the next evaluation. It cannot evaluate faster: this stack's `min_interval` is 1m, and Grafana rejects a faster rule group. The notification policy has a child route for this slug with `group_wait: 0s`, so Slack gets it without the root policy's 30s wait. In the 90 days to 2026-11-06 all three locations failed together in only three rounds, each a real fault the ALB also saw (2026-09-14, 2026-10-19, 2026-11-04), while one location failed alone 90 times. On 2026-11-04 the fleet froze for 3m42s and the 5m-rate rule fired 29 seconds after recovery; this rule would have fired 71 seconds in (18:23:40 UTC). It costs nothing extra: it adds no probe executions, and alert rule evaluations are not billed. The 5m-rate rule stays for partial failures, where one or two locations fail for minutes.

**It is enabled in prod only.** Check executions bill against a single account-wide allowance (100,000/month) that every environment shares, and three probes a minute is 129,600/month per environment. Dev's copy was ~43% of our synthetic monitoring volume and bought nothing, because probe failures raise an alert whose `environment` label sends it to the `nowhere` contact point (see [Overview](#overview)). The dev check stays provisioned but disabled; dev has no alert rules for it to raise, so re-enabling it would also mean provisioning alerting there.

The allowance is shared and account-wide, so this is the one alerting knob where **adding a check in any environment can put a different team's checks into overage**. Budget before adding probes or raising frequency: prod's three probes are 129,600/month and the Delegate swarm check below is 43,200/month, against the 100,000 included.

**The Delegate agent swarm is probed from here too**, though it is not part of gp-api: the prod deploy provisions `delegate-swarm-health`, hitting `https://delegate-swarm.infra.goodparty.org/health` from two probes every 2 minutes, and the `delegate-swarm-probe-failure` rule. The swarm lives in the ops repo, which has no Grafana provider, so this deploy owns its probe. The rule reads 10 minutes, about 8 executions: one failed round (2/8) stays under the 30% threshold, two consecutive failed rounds page, so a full outage pages about 6 minutes in. The failure it was added for is the swarm host running out of memory, which freezes the single-threaded swarm API, and with it Slack, for minutes at a time (2026-10-19 and 2026-10-21). Runbook: `agent-swarm/README.md` in ops.

## Route alerts are two grouped rules

`routeAlertGroups()` in `deploy/components/alerting/route-alerts.ts` buckets every watched controller by the only thing that differs between these rules: whether `SERVER_ERRORS_ONLY` applies. That is a property of the rule rather than of the series it returns, so controllers that agree on it share one rule; the anchored endpoint alternation is what keeps them apart. That is two rules, `route-errors` and `route-errors-server-errors`, where there was once one per controller.

Each is `sum by (request_endpoint) (count_over_time({service_name="gp-api", deployment_environment_name="$ENV"} |= "Request completed" | <status filter> | request_endpoint =~ "<the group's routes>" | keep request_endpoint [1m]))`, evaluated every 60 seconds over `relativeTimeRange {from: 90, to: 30}`. Every rule pages on a single qualifying error.

**Paging is still per route.** `sum by (request_endpoint)` returns one series per failing route, Grafana raises one alert instance per series, and `summaryDetail` puts the endpoint in the title. A grouped rule pages exactly as a per-controller rule did. What it no longer does is name the controller, which the endpoint already implies.

**Delivery is per route too.** The notification policy groups by `alert_slug`, `request_endpoint`, `queueMessageType` and `queue` (`deploy/components/alerting/alert-routing.policy.json`), so a second route failing on the same rule gets its own group and its own 30-second `group_wait` delivery. Grouped by slug alone, it joined the group the first route had already notified and waited for the 5-minute `group_interval`. A one-minute window has resolved it by then, so it went out as resolved, which pages nobody -- `POST /v1/domains/purchase` was lost exactly this way on 2026-09-30. `queue-message-discarded` pages per `queueMessageType` and the two job rules (`jobs-dead-letter`, `jobs-backed-up`) page per `queue`, all without `keepFiringFor` for the same reason, so the policy splits on those labels too. Any rule that pages once per series without `keepFiringFor` needs its labels in the policy's `group_by`; `alert-routing.test.ts` checks it. Alerts without any of those labels still group by slug alone. The policy tree is hand-edited in Grafana Cloud, not provisioned; the snapshot is what the tests check and what the deploy compares the live tree against.

**The window equals the interval.** A window fetched once per window means each log line is read exactly once, which is the floor for a rule that cannot afford to miss an error -- see [Query cost](#query-cost). That floor is one unit of the allowance whatever the window's width, so a minute costs exactly what ten minutes costs. A one-minute count is part of the ten-minute count containing it, so no quiet window becomes a page, and measured bursts all arrive inside a single minute: 2026-09-14 was 5 errors inside 14:39 and 47 inside 14:50, 2026-09-25 was 269/449/105 in three consecutive minutes, and 2026-09-29 was 7 inside 8 seconds.

**The window ends 30 seconds behind real time.** gp-api's logs land in Loki a few seconds behind the request (4.6s measured on 2026-09-29). A window ending at `now` cannot see a line that has not arrived, and the next window starts after that line's timestamp, so an error at the edge of a window used to be read by no evaluation at all. Each evaluation at `t` now reads `[t-90s, t-30s]` and the next reads `[t-30s, t+30s]`: back to back, no gap and no overlap, and any line that lands within 30 seconds of its request is counted. The price is 30 seconds of detection latency: an error is seen 30 to 90 seconds after it happens, where it was 0 to 60.

Nothing here is a liveness check; `health-check-probe-failure` is, and it is unaffected.

**`noDataState` is `OK`, and reading Loki is what makes that safe.** A Loki rule that cannot evaluate raises an execution error, which `execErrState: 'Alerting'` pages on; only a rule that evaluated fine and matched nothing reports no data. So "this route is fine" and "this alert is broken" are distinguishable states.

**There is deliberately no parser.** `request_endpoint`, `response_statusCode` and `responseTimeMs` arrive as structured metadata, so the filter reads them directly; a `| json` here collided with all three and Loki renamed its output to `*_extracted`, which meant the parser was contributing nothing to the result and a per-line label set to the cost. The trailing `| keep` bounds the counted vector to the number of distinct endpoints -- 119 across a measured hour of prod, ceiling `ROUTE_MAP`'s 421 -- rather than letting `requestId`, `trace_id` and `span_id` size it by traffic. The status filter runs before the endpoint regex because it is a cheap numeric test that discards nearly every line, leaving the expensive alternation to see only errors.

One consequence to know about. The `max_query_series` cap on a Loki metric query is **500**, and a grouped rule returns one series per erroring route across every controller it covers. The cap only bites if more than 500 _distinct_ endpoints error inside the same window, which is a total outage rather than a regression -- and a total outage is what the CPU, memory and synthetic-probe rules are for, none of which touch Loki. `route-alerts.test.ts` fails if a rule's own route list reaches the cap, so the bound is visible before it is reached.

## A deliberate "come back later" is not a route error

The election read cap (`src/elections/interceptors/serviceReadConcurrency.interceptor.ts`) refuses a machine read with `503` and `Retry-After: 10` when the pool is saturated: a decision, answered in about a second, that the caller should come back later. A fault is a `503` with nothing to act on. The counted `Request completed` line carries only the status, so the route rules counted both alike, and one gp-marketing crawl wave on 2026-12-08 (594 refusals on 11 routes between 09:53Z and 10:02Z) paged eleven times in one minute (ENG-11848).

**The refusal's identity is on its own completion line.** `completionResponse` in `src/observability/logging/logger-module.ts` writes the response's `retry-after` onto the completion line as `response_retryAfter`, because a reply that tells the caller when to come back is by definition not a fault. Both generated rules exclude that mark (`response_retryAfter = ""`), so the exclusion is never a status code: a real `503` from the same routes still pages on its first occurrence, and `HttpExceptionFilter` is the only writer of `Retry-After` in the service. **Answer a real fault with a status, not with a retry hint** -- anything that answers `Retry-After` is silently excluded from the route rules.

**The mark is a class, and the read shed is only its first member.** The Stripe webhook's Win SMS hold guard is the second: an authentic `checkout.session.completed` whose card authorization is not live yet is rethrown as a 500 so Stripe redelivers, which is the right answer and used to page on every replay of the same stranded checkout session (ENG-11887). It throws `WebhookRedeliveryRequestedException` (`src/exceptions/webhookRedelivery.exception.ts`) instead of a plain `Error`, `HttpExceptionFilter` answers it with `Retry-After: 60`, and the route rules exclude it with no rule change. The status stays 500 on purpose -- a 2xx would ack work that was never done, and a 4xx is acked as a permanent rejection -- so the guard still throws and buyer protection is unchanged. The hint is narrower than the throw: it is only for the caller that redelivers (the webhook, not the browser redirect on `complete-checkout-session`) and only for a state a redelivery can change (a `processing` or `requires_action` hold, not a `canceled` one). Every other refusal in the same guard is a plain `Error`, so it pages on its first occurrence.

**A crawl wave does not page; a cap that never stops refusing does.** `machine-read-shed` counts the cap's own warn line (`Machine read refused`) across every route with no route label, over ten minutes, evaluated every ten minutes. It fires on any refusal held for `for: 30m`, so it needs about four consecutive windows with refusals in them, and it holds for `keepFiringFor: 20m` with the `or vector(0)` tail. It used to page above a volume floor (1,500 in ten minutes), and ENG-11943 showed that no floor works. The harmful 2026-12-01 wave (5,072 in about two minutes) came from the unbounded waiting room starving the event loop, which the interceptor no longer allows. The benign 2026-12-17 wave (1,761 in 30.6 seconds) refused faster than it did. And a fixed window can split a short wave in half. Every measured wave was over within one or two windows. A cap still refusing after four is wedged or permanently outgrown, and nothing else sees that, because humans are not gated and the route rules ignore the refusal. Task replacement, which is what made 2026-12-01 harmful, pages through `gp-api-fleet-down` and the synthetic probe rule. See `docs/adr/2026-12-17-read-cap-pages-on-persistence-not-volume.md`.

## Door-knocking spend reads a recorded metric

A recording rule runs a query on a schedule and writes its result into Prometheus as a metric. `DOOR_KNOCKING_SPEND_RECORDING_RULE` in `alerting/door-knocking-spend.ts` is the only one we provision, and it is the exception rather than the pattern.

Five rules want the `DoorKnockingSpend` log line: the four Geoapify budget tiers over a 24h window every 15 minutes, and the 6h fast-burn ceiling every 5 minutes. Read from Loki that is 96x ingest for each tier and 72x for the ceiling; measured in prod the tiers alone scanned 1,038 GB/day against a 1,056 GB/day allowance. No evaluation interval makes a 24h window affordable, which is why this one is recorded: the rule reads one minute of those lines once a minute and writes `gp_api:door_knocking_credits:sum1m`, every alert `sum_over_time(...)`s over it, and the windows are assembled in PromQL where they cost nothing.

Three properties of that rule are load-bearing:

- **Its query has to say `queryType: "instant"` inside the model JSON.** That key is what Loki's backend reads to decide instant versus range; the `query_type` beside the model is the DataQuery level and the `instant`/`range` booleans in it are the query editor's own state, and neither changes what runs. Miss it and the rule fetches a point per step instead of one value, the frame is `timeseries-multi`, and the writer refuses it -- the same message the series-count fault below produces, from a completely different cause. Measured against prod Loki on this rule's own expression and window: with the key, `numeric-multi` and one point, accepted; without it, `timeseries-multi` and 61 points, rejected. It cost 3 hours of blind Geoapify budget alerting on 2026-09-29 (incident 84) and is pinned by `grafana.test.ts`.
- **It aggregates to a single unlabelled series.** Grafana's recording-rule writer only accepts a wide frame, and a Loki query returning one series per label set is `timeseries-multi`, which it rejects. The rejection is silent -- the rule reports `health: ok` and `lastError: null`, because a minute after a failed write there is nothing left to write. A bare `sum()` is the shape the writer accepts, so **anything that needs a dimension preserved reads Loki directly** and pays for it in rule count.
- **Its query ends in `or vector(0)`.** Without it the rule writes nothing in a minute with no spend, which is most minutes, and an absent metric means both "nothing was spent" and "the rule is broken". The explicit zero makes absence mean one thing, which is what `recorded-metric-not-writing` watches: `absent_over_time(gp_api:door_knocking_credits:sum1m{environment="$ENV"}[30m])`. **Watch a recording rule's output, not its health** -- health cannot distinguish a rule that works from one that merely runs. Read the health anyway once that alert fires, though: `GET /api/prometheus/grafana/api/v1/rules` returns `health` and `lastError` per rule, and in the 2026-09-29 case it reported `health: error` with the rejection quoted verbatim, which is the fastest route to the cause even though it could not have raised the alarm. Any recording rule added here has to hold the same property or it cannot be watched this way.

One measurement worth carrying forward: **the result cache is not a substitute for not reading.** The four tiers deliberately share one expression, and the claim was that Loki's query-frontend cache therefore served tiers 2-4 from tier 1's work. Per-rule attribution says it did not: 13.6, 11.2, 11.2 and 7.2 GB/h. Identical text is still worth keeping, but for consistency of measurement rather than for cost.

## Where do alerts show up?

When an alert fires, Grafana sends a notification to the `#dev-alerts` Slack channel. The notification includes:

- The environment the alert fired in, tagged `[DEV]` or `[PROD]` on both the title and the body (which of the two a contact point shows is Grafana's default templating to decide, so neither omits it)
- The alert name and a description with guidance on how to investigate
- A link back to the alert in Grafana

You can also view all alert states in the [Grafana Alerting UI](https://goodparty.grafana.net/alerting/list).

## Coverage

Every controller gets a route alert unless it is listed in `CONTROLLERS_WITHOUT_ROUTE_ALERTS` in `deploy/components/alerts.ts` with a reason. A new controller is watched by default; there is nothing to opt in.

## Key files

All alerting configuration lives in `deploy/`:

| File                                                  | Purpose                                                                                                                                    |
| ----------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| `deploy/components/alerts.ts`                         | The route alert opt-out list, the per-controller status override, and the global alerts                                                    |
| `deploy/components/alerting/route-alerts.ts`          | The route groups and the two Loki rules they become, plus the one shed rule; the Slack body links to the fired route's exception lines     |
| `deploy/components/alerting/door-knocking-spend.ts`   | The one recording rule, and the helper every Geoapify alert reads it through                                                               |
| `deploy/components/alerting/vendor-drift-alerts.ts`   | The vendor schema mismatch and prod mock row alerts                                                                                        |
| `deploy/components/alerting/frontend-error-alerts.ts` | gp-webapp's browser-error alerts, read from Grafana Frontend Observability's exception stream; see the root `docs/observability.md`        |
| `deploy/components/alerting/provisioned-alerts.ts`    | The recording-rule list, the provider dialect their expressions have to be written in, and the one list of provisioned slugs routing walks |
| `deploy/components/alerting/alerts.types.ts`          | Type definitions for `Alert` and `RecordingRule`                                                                                           |
| `deploy/components/alerting/alert-notification.ts`    | Notification title and body: environment tag, evaluation-error note                                                                        |
| `deploy/components/grafana.ts`                        | Converts alerts into Grafana rule groups via Pulumi                                                                                        |

## How to opt out a controller

Add it to `CONTROLLERS_WITHOUT_ROUTE_ALERTS` in `deploy/components/alerts.ts` with a comment saying why its failures are not worth a page. The controller name is the string from the `@Controller('...')` decorator (e.g., `@Controller('contacts')` -> `'contacts'`), and will be typesafe and autocompleted by your editor.

### High-volume routes: prefer a ratio

The generated rule has a threshold of 0: one error in the window pages. That is
the right default for a route that should never error, and the wrong one for a
route with enough traffic to carry a standing error rate. `public-campaigns`
serves roughly 2 req/s from the marketing site's candidate pages; opting it in
would have paged continuously and been muted within a day, which is no better
than the no-coverage state it was actually in.

For a route like that, hand-write a global alert expressing error _share_
rather than error _count_ -- see `public-campaigns-lookup-error-ratio` in
`deploy/components/alerts.ts`. Two things are worth copying from it: pick a
denominator that excludes statuses the route returns by design (there, the 404
that means "candidate hasn't claimed a profile", ~95% of its traffic), and
`and` in a minimum-volume clause so a quiet window can't turn one stray error
into a page. Below that floor the query returns no data, which `grafana.ts`
maps to OK, not Alerting.

## Which statuses count as unexpected

`EXCLUDED_STATUS_CODES` in `deploy/components/alerting/route-alerts.ts` is the global list, and the Slack message reads from that same constant so the two cannot drift:

```typescript
const EXCLUDED_STATUS_CODES = [400, 401, 402, 403, 404, 409, 498]
```

Each one is a status the API returns to say something true about the request rather than to report a fault: unauthenticated (401), card declined (402), not entitled (403), not found (404), conflicting with current state (409), client went away (498).

**400 is on this list, and that is the deliberate part.** A 400 is never evidence of a fault on its own. In gp-api it is overwhelmingly designed vocabulary -- Zod rejecting a payload, an eligibility refusal, a Serve organization asking for a Win-only filter, the 100k id-set cap -- and nothing in a generated rule can distinguish one of those from an accidental one. Counting it meant paging on the product working: the Pro gate did exactly that with a single free-tier user before it moved to 403, and any route that validates input can be made to fire by a user typing a bad value.

The cost is accepted rather than avoided: a 400 that really is a bug -- the webapp sending a payload the API stopped accepting, say -- no longer pages, and reaches us as a support report or through the logs. What still pages is the range that cannot be explained by a caller's input: 5xx, the 4xx not on the list, and **no status at all**.

## Server-errors-only controllers

`SERVER_ERRORS_ONLY` in `deploy/components/alerts.ts` lists controllers whose generated route alerts fire on `≥ 500` instead of the default `≥ 400`-minus-exclusions:

```typescript
export const SERVER_ERRORS_ONLY: ControllerName[] = [
  'door-knocking',
  'contacts',
  'campaigns/tcr-compliance',
]
```

The default filter assumes an unexcluded 4xx on your controller is a bug. That holds for most of them and breaks for a controller whose 4xx responses are the product's own vocabulary. `door-knocking` answers an over-budget knock with **429**, which the default filter does count -- so under the default rule normal pilot use would page, and an alert that fires on designed behavior gets muted. What is left is the range worth waking up for: a missing `GEOAPIFY_API_KEY` (502), a Route Planner outage (502), and unhandled 500s. A plan that misses stops used to sit in that list and no longer does: the vendor is answering fine and the turf holds an address nothing can route to, so it is a 400 naming that address, traced by the `door-knocking turf contains stops the route planner cannot reach` warn line instead of a page.

This list narrowed in scope once **400 joined the global exclusions**. Door knocking's other designed 4xx -- an empty or oversized turf, and an ineligible district the webapp renders as a state -- are 400s, so every controller now drops those. 429 is the part still doing work here. A controller whose only designed 4xx is a 400 no longer needs to be listed at all.

`campaigns/tcr-compliance` is the **422** case. `POST /:id/submit-cv-pin` answers 422 `Invalid PIN` when a candidate mistypes the 6-digit Campaign Verify PIN, and only after the code has confirmed Peerly's CV status is `APPROVED` -- so a PIN provably existed and the digits provably did not match. A PIN that was never issued answers 409 instead (`CampaignVerifyPinNotIssuedException`), specifically so the frontend can say "verification is still in progress" rather than blaming the candidate's input (ENG-10866). A PIN that verified but whose token Peerly then refuses because TCR tagged the brand 501(c) tax-exempt also answers 422, with `errorCode: 'CAMPAIGN_VERIFY_TAX_EXEMPT_BRAND'` (ENG-11389): no retry can succeed and support has to fix the brand, so it no longer pages as a 502. None of these is a fault. Measured over the 30 days to 2026-09-27, those 31 mistyped PINs were the controller's entire counted 4xx vocabulary, against 19 successful submissions -- a ~40% standing rate paging `@win-bugs` about twice a week. What the entry keeps is the signal that matters: 96 × 502 on `POST /submit-to-peerly`, 2 × 502 on `resend-cv-pin`, and a 500 on `GET /mine`.

The cost: a genuine bug that surfaces as a 4xx on a listed controller no longer pages. Add a controller only when its 4xx vocabulary is deliberate, documented, and **not already excluded globally**. Everything else keeps the `≥ 400`-minus-exclusions rule.

Per-route granularity, Slack routing, and the rest of the generated machinery are unchanged -- this only swaps the status filter and the wording of the Slack message.

## No status is also a fault

Both filters above carry an `or ( response_statusCode = "" and responseTimeMs > 30000 )` clause, and it is not a rounding error in the range. **A request the gateway kills in flight logs `statusCode: null`** -- gp-api never wrote one -- so it is neither 4xx nor 5xx and every status-range filter missed it. That made a route's worst failure mode, _no answer at all_, structurally invisible to its own alert: two `GET /v1/door-knocking/pack` timeouts in the seven days to 2026-08-25 paged nobody, and both were 120-second hangs a candidate sat through.

Three details:

- **Empty string, not `null`.** A null status never becomes structured metadata at all, and a label filter reads a missing label as empty, so the empty-string comparison matches whether the label is absent or present-and-blank. A numeric comparison can only ever miss it. Verified against prod: over the hour to 2026-09-28 19:19 UTC the filter matches exactly one line, a single gateway-severed request timeout, with and without a parser in the pipeline.
- **The 30-second floor is what makes it usable.** A null status also covers the caller hanging up, which is not a fault and was four fifths of what the clause matched. 30s is well clear of any real handler and well under the gateway's ~120s idle timeout. The measurements are in `route-alerts.ts`.
- **It re-admits no 4xx.** A null status is the _absence_ of one, so the clause cannot overlap with the 429 and 400 vocabulary `SERVER_ERRORS_ONLY` exists to suppress. It is safe on the default filter for the same reason.

When one of these fires, check `responseTimeMs` on the matching lines: a cluster at ~120,000ms is the gateway's idle timeout rather than anything the handler did. The fix for that is to make the endpoint write bytes while it works -- see gp-api `docs/door-knocking.md` § The pack for a worked example.

## How to add a new global alert

Add an entry to `GLOBAL_ALERTS` in `deploy/components/alerts.ts`:

```typescript
{
  slug: 'my-new-alert',                    // unique identifier
  name: 'Something bad happened',          // shown in Grafana and Slack
  type: 'log',                             // 'log' | 'metric' (Loki / Prometheus)
  expr: 'count_over_time({service_name="gp-api", deployment_environment_name="$ENV"} |= "something bad" [5m])',
  threshold: 1,                            // fires when expr result exceeds this value
  for: '5m',                               // must exceed threshold for this long before firing
  message: 'Description of what happened and how to investigate.',
}
```

See the inline documentation on alert entries for more details and references to documentation.

Key things to know:

- Use `$ENV` in your expression -- it gets replaced with the environment name (`prod`) at deploy time.
- `type: 'log'` queries go to Loki (structured logs) and are **metered by bytes scanned** -- read [Query cost](#query-cost) first. `type: 'metric'` queries go to Prometheus, including the metric our own recording rule writes. `type: 'usage'` goes to `grafanacloud-usage`, which carries Grafana Cloud's billing and alerting-health metrics; use it for a rule that must not depend on the system it is watching.
- `notify` is optional. If omitted, the alert still fires but won't mention a Slack group.

- The `for` field is a grace period -- the threshold must be continuously exceeded for that duration before the alert actually fires.
- `threshold` is compared with `>`, so `threshold: 0` means "fire if the value is greater than 0".
- **Log rules are instant queries, so the range vector is the window.** `grafana.ts` puts `queryType: "instant"` in each log rule's model, and Loki reads exactly the vectors in `expr`, ending `timeRangeOffsetSeconds` before the evaluation. Set `timeRangeSeconds` equal to the widest vector (`global-alerts.test.ts` enforces it) so the window Grafana shows is the one read, and make sure any window your `message` quotes is that one.
- **A rule that pages on any occurrence reads one minute.** A `[1m]` vector every 60s with a 30s offset, `for: '0m'`, a `keepFiringFor`, and an expression ending in `or vector(0)` (without it an idle minute is no data, which resets the alert and skips the hold): one read of the stream a day, and a page 30 to 90 seconds after the line. `keepFiringFor` is what holds one incident open as one page; do not widen the window for that. See EVENT RULES in `deploy/components/alerts.ts`.
- **A wider window means a slower interval.** Evaluation defaults to every 60s, and each evaluation is billed for every range vector in `expr`, so the two together set the rule's cost -- see [Query cost](#query-cost). Grafana evaluates a rule group as a unit, so `grafana.ts` buckets the global alerts into one group per distinct interval; setting the field is all you need to do. Keep `for` a whole multiple of the interval, since `for` is counted in whole evaluations and an interval that does not divide it evenly quietly pushes firing out to the next one.

For more details on configuring alerts, see the [Grafana Alerting documentation](https://grafana.com/docs/grafana/latest/alerting/fundamentals/alert-rule-evaluation/).

## Counters need per-task identity, or `rate()` and `increase()` invent numbers

Dev and prod both run more than one task (`desiredCount` in `deploy/components/service.ts`). Our OTLP counters are **cumulative**, so each task exports its own running total — and two tasks whose resource attributes are identical land on one Prometheus series that oscillates between their two totals. Every step down looks like a counter reset, which `rate()` and `increase()` handle by adding the whole subsequent value again.

The distortion is not marginal. On `person_profile_completion_request_event_count_total` the raw series read `1..3` across a 24h window while `increase()[24h]` over the same window returned **1702**. A ratio alert with a `> 20` volume floor — a floor that existed specifically to stop it firing on a handful of samples — was cleared by that inflation and fired on four real submissions.

`src/otel.ts` now sets `service.instance.id` on the metric and trace resource, which gives each task its own series and makes the counters addable again. The log resource deliberately omits it -- Loki would promote it to a stream label -- and carries the value in the JSON body as `service_instance_id` instead. Two things follow:

- **Do not add a rule that depends on counter magnitude without checking the series first.** Query the bare metric over your window and look at the values. If a `sum(increase(...))` is orders of magnitude above what the raw series plausibly accumulated, identity is missing somewhere and the number is an artifact.
- **Counting log lines is the ground truth when magnitude matters.** `sum(count_over_time({...} |= "..." [24h]))` cannot be inflated this way. It costs Loki bytes (see below), so it is a verification tool rather than a default, but it is what settles a disagreement between a counter and reality.

`threshold: 0` rules on a `failed` result are largely immune, since "is anything failing" survives inflation. Ratios, volume floors, and anything quoting an absolute count are not.

## Baseline event-loop stalls per task

Use the existing `nodejs_eventloop_delay_max_seconds` gauge in [Grafana Explore](https://goodparty.grafana.net/explore), datasource `grafanacloud-prom`. [`src/otel.ts`](../src/otel.ts) enables the Node runtime instrumentation in dev and prod and collects once a minute. The [runtime collector](https://github.com/open-telemetry/opentelemetry-js-contrib/blob/instrumentation-runtime-node-v0.31.0/packages/instrumentation-runtime-node/src/metrics/eventLoopDelayCollector.ts) uses Node's 10 ms event-loop timer, reports the maximum since its last reset, and resets only after collecting at least five timer observations. An idle loop still reads around 10 ms. Each task has its own `service_instance_id`. PR previews do not send telemetry to Grafana.

**Maximum and coverage.** Start with a one-hour range and a **5m query step** for the first two expressions (matching the range selectors so every published sample can land in a bucket). Use `{{service_instance_id}}` in the legend, milliseconds for delay, and leave gaps visible. Replace `prod` with `dev` to look at dev separately. Read the maximum and its export coverage together:

```promql
1000 * max_over_time(nodejs_eventloop_delay_max_seconds{
  service_name="gp-api", deployment_environment_name="prod", service_instance_id!=""
}[5m])
```

```promql
count_over_time(nodejs_eventloop_delay_max_seconds{
  service_name="gp-api", deployment_environment_name="prod", service_instance_id!=""
}[5m])
```

A steady task usually has five exported samples in a five-minute bucket. To see how many tasks have sent delay telemetry recently, evaluate this separately (1m step for a graph, instant for a current stat):

```promql
count(present_over_time(nodejs_eventloop_delay_max_seconds{
  service_name="gp-api", deployment_environment_name="prod", service_instance_id!=""
}[2m])) or vector(0)
```

The zero above means **zero reporting tasks**. This query lists tasks with recent OTLP resource telemetry but no recent delay point:

```promql
present_over_time(target_info{
  service_name="gp-api", deployment_environment_name="prod", service_instance_id!=""
}[2m])
unless on (service_instance_id)
present_over_time(nodejs_eventloop_delay_max_seconds{
  service_name="gp-api", deployment_environment_name="prod", service_instance_id!=""
}[2m])
```

Compare reporting tasks with ECS running tasks, rollout or replacement events, and ALB target health. `target_info` shares the OTLP pipeline and cannot account for a task that stops exporting entirely. Export counts are **not** counts of fresh Node timer observations: the SDK can carry forward the last gauge value after a collection with too few observations. A delay spike is reported when the task can run its timer and exporter again; a task killed before then may leave a gap and no spike. Sample timestamps are collection times, so look into the preceding export interval when correlating a spike. Existing health probes still cover reachability independently.

**Correlate the same task and time range.** Use `nodejs_eventloop_utilization_ratio` for time the loop was active, `rate(process_cpu_time_seconds_total[5m])` summed by task for CPU cores used, and `increase(v8js_gc_duration_seconds_sum[5m])` summed by task for reported time in GC. Keep the same gp-api and environment filters. For workload volume, use the existing server spans; `target_info` maps their `instance` to the metric's `service_instance_id` and selects the environment:

```promql
sum by (service_instance_id) (
  sum by (instance) (
    rate(traces_spanmetrics_calls_total{
      service="gp-api", span_kind="SPAN_KIND_SERVER", instance!=""
    }[5m])
  )
  * on (instance) group_left (service_instance_id)
    max by (instance, service_instance_id) (target_info{
      service_name="gp-api", deployment_environment_name="prod",
      service_instance_id!="", instance!=""
    })
)
```

For pg-boss work, replace `span_kind="SPAN_KIND_SERVER"` with `span_name=~"process .+", span_name!~".* __pgboss__.*"`, as in the [background jobs dashboard](https://goodparty.grafana.net/d/gp-api-prod-background-jobs/). These are span completion rates, not counts of work in flight. A task can stop completing spans during a stall and complete them on recovery. Use nearby route and job timing to identify candidates for investigation; a long request can be waiting asynchronously, and overlap alone does not identify what stalled the loop.

**Initial read-only baseline, 2026-12-20 16:00 to 2026-12-21 16:00 UTC.** Production had 1,172 reporting task-buckets over 288 nonoverlapping five-minute windows; 1,153 buckets contained five exports. The per-task bucket maximum was 506 ms at p50, 1,588 ms at p95, and 4,857 ms at its highest. A 1s threshold would have marked 271 of those task-buckets (23%). Four tasks reported in the two-minute availability lookback at 285 of 288 evaluation points; eight reported at the other three. At the largest peak (window ending 00:25 UTC), all four tasks had five exports. The affected task's peak utilization was 90% versus 37–40% on peers, while its server-span completion rate was 7.3/s versus 9.6–9.7/s on peers. Both HTTP and pg-boss span joins returned all four task IDs at that point; the data do not attribute the stall to a specific workload. Dev also returned distinct per-task max series; this distribution is prod-only.

A local check used the same runtime-instrumentation version (0.31.0) and metric SDK (2.12.0), Node 24.24.0 on macOS arm64, and manual collections about 600 ms apart with an in-memory exporter. In five paired trials the same 400 ms elapsed as a synchronous busy loop or an asynchronous timer: maxima were **400.3–408.9 ms** with the block, **11.1–12.5 ms** with the async wait, and **11.1–12.0 ms** in the recovery windows. The initial collection had no delay point; a collection 3 ms after the blocked window repeated its value at a new timestamp in all five trials, confirming why exported sample counts are only a coverage check.

Keep the signal advisory. One day of exported maxima, with missing or recycled observations possible, does not establish which peaks are user-visible or how many unrecovered stalls are missed. Before adding a paging rule, baseline across normal and peak workload, deploys, and verified health/latency impact; check missing-data behavior and compare candidate thresholds and persistence against the existing probe signal.

## Query cost

The general model -- what Loki bills, why a line filter does not make a query cheaper, and how to bound an ad-hoc query -- lives in `docs/observability.md`. Read it before writing any `type: 'log'` rule. What follows is only the part specific to **alert rules**, which spend that budget on a schedule rather than when a human types something.

**A Loki-backed rule's daily read volume, as a multiple of the stream it selects, is the sum of its range vectors divided by its evaluation interval.** Log rules run as instant queries, which read each vector once and nothing else; a ratio with `[10m]` on both sides of the division reads twenty minutes per evaluation. Gapless coverage needs window ≥ interval, so **1 is the floor for any rule that must not miss anything**, and the only other lever is how many rules there are.

**`queryType: "instant"` has to be in the model JSON**, as it does for the recording rule below; Loki ignores the DataQuery-level field. Without it a log rule runs as a range query, which reads its fetch window on top of the vector (2.4x the instant read on a 10-minute rule and 3x on an hour, measured on 2026-10-09) and, through `reduce: last`, looks back that whole span rather than the window its message states. `grafana.test.ts` pins it.

**The allowance is 100x ingest, and it is one allowance.** It is shared by every rule and by whatever anyone types into Explore or asks an agent to run -- about 300 GB/day over the week to 2026-10-09, which nothing in a test can bound. So `global-alerts.test.ts` sums vectors ÷ interval across every log-backed global alert, every route alert and every recording rule, and fails a PR whose **total** exceeds `MAX_TOTAL_REREAD_FACTOR`: 120 days of the gp-api prod stream, at 2-3 GB/day per unit, a fifth to a quarter of the allowance. A per-rule ceiling of 24 sits under it. The set totals 102 today: 19 for the rules at the floor of 1 (the event rules, the two job rules among them, and the hourly HubSpot sync and poll review rules), 2 for the route rules, 1 for the shed rule, 1 for the door-knocking recording rule, and 79 for the six rules that need a window wider than their interval.

Three rules follow, and they are what 2026-09-28 and 2026-09-29 cost to learn:

- **Rule count is a budget line, so group rules that differ only in a filter.** Every Loki rule selects the entire gp-api stream before narrowing to its slice, because that is the only shape LogQL offers and the narrowing is free rather than cheap. 75 per-controller route rules, each at the floor, were 75x ingest: 2,690 GB/day measured. Grafana Cloud answered with HTTP 429, every log-backed rule failed to evaluate, and because `execErrState` is `Alerting` all 154 of them fired at once, each naming its own route, on a production that was healthy throughout.
- **A wide window needs a slow interval, and an hours-wide window needs a recorded metric.** A 6h window left on the default 60s interval re-reads the same six hours 1,440 times a day. A 24h window is unaffordable on Loki at any interval the per-rule cap allows.
- **A recording rule has to aggregate to one unlabelled series, and has to write an explicit zero.** Anything else is rejected silently, and the alerts reading it go quiet rather than loud: two route recording rules did exactly that, taking 168 alert rules blind with them while reporting `health: ok`. A query that needs a dimension preserved therefore reads Loki and pays in rule count. See [Door-knocking spend reads a recorded metric](#door-knocking-spend-reads-a-recorded-metric).

Where a Loki rule is the right answer, `summaryDetail` set to a `{{ $labels.<field> }}` template keeps per-dimension paging: Grafana raises one alert instance per returned series either way.

Ingest is the denominator, so cutting log volume also cuts the free query budget -- reducing ingest is not a fix for a query overage. No alert rule watches the spend: the 6h ratio is driven by ad-hoc Grafana reads that no rule change bounds, so check it by hand with the per-rule attribution query in `docs/observability.md`. The datasources are in `docs/observability.md`.

## When alerting cannot check

`grafana.ts` provisions every rule with `execErrState: 'Alerting'`: a rule that cannot evaluate fires. That is deliberate and it stays. The alternative -- a rule that goes quiet when its datasource is unreachable -- is a monitoring system that reports "all clear" precisely when it has stopped looking.

The cost is that a datasource outage fires _everything_, and on 2026-09-28 that meant 154 simultaneous pages each naming a different API route, none of which was broken. The fix for that is not to soften `execErrState`; it is `alerting-rule-evaluations-failing`, which makes the telling **singular**. It reads Grafana Cloud's own evaluation counters on the `grafanacloud-usage` Prometheus datasource rather than anything gp-api emits, specifically so that it survives the failure it reports, and its message says what the situation actually is: alerting is blind, every firing alert is unverified and every silent one unchecked.

When it fires, read it first and the others second.

**A route page that could not evaluate now says so, in the page itself.** A rule that fails to evaluate returns no series, so its alert instance carries none of the labels `sum by (request_endpoint)` would have produced -- and Go's template renders a missing key as the literal `[no value]`. On 2026-09-29 at 17:37Z a five-minute network timeout between the alerting engine and Grafana's own Prometheus (`dial tcp 98.85.154.20:443: i/o timeout`) therefore paged as ``[PROD] [priorities] Route errors detected `[no value]` ``, with a body asserting that `[no value]` had returned error responses and an "open this route's error lines" link filtered to `request_endpoint = "<no value>"`, which can only open on an empty screen. The routes it named had served no requests at all that hour. So `routeErrorAlerts` wraps its `summaryDetail` and `message` in `{{ if $labels.request_endpoint }}`, and the other branch says the rule did not run, drops every claim about a route, and links the evaluation-failure share on `grafanacloud-usage` instead. `execErrState` is untouched -- the page still arrives, it just stops describing an outage that was never measured.

That `{{ if }}` is honest rather than a guess at the state, which is what makes it available here and not in `buildAlertDescription`: annotation templating cannot see `grafana_state_reason`, but a route rule either carries a route label or does not, and on these rules it does not exactly when it failed to run. A no-data evaluation cannot be confused with it, because `noDataState` is `OK` and never notifies. An alert whose series carry no per-instance label have no such test and get the standing note instead.

The threshold on `alerting-rule-evaluations-failing` is 0.2 with `for: 5m`, deliberately above a transient -- the 2026-09-29 blip peaked at 7.6% of evaluations in one five-minute bucket and correctly did not fire it. That gap is the case the conditional text above covers: one rule, one failed evaluation, a page that has to explain itself because nothing else will.

**Every other notification carries a standing note instead.** A rule whose series carry no per-instance label has no such test available, and `alerting-rule-evaluations-failing` only helps a reader who spots it among the pile. So `buildAlertDescription` appends `EVALUATION_ERROR_NOTE` to every description this repo provisions -- global and generated alike -- and it says the one thing that distinguishes the two cases: a state reason of `Error` and values of `-1` mean the rule could not evaluate, so the numbers above measured nothing and this page is unverified. It is a standing line rather than a conditional one, which costs a sentence on pages that do not need it and is the cheaper half of that trade.

That line exists because on 2026-09-28 Grafana Cloud's internal datasource-query service degraded for 84 minutes (`received a non-200 response from the query service: 500`, `unable to load data source configuration`, and `context deadline exceeded` posting to `query-grafana-app-main.grafana-datasources.svc.cluster.local:6443`) and **190 of 216 rules fired**, each naming its own subject. Prod was healthy: one 5xx in the whole window. The memory page read "System memory utilization has exceeded 90% for 5 minutes... If the service is at risk of OOM, consider restarting it" while memory sat at 17%, which is worse than noise -- it aims the responder at restarting a healthy service. The global rules are exactly the ones with no label to test: that memory page, the external health probe and the nightly person-id sweep each paged with nothing wrong, and three separate incidents were opened off them.

To confirm the shape of one of these after the fact, the rule's own state history carries both the error text and the last good value:

```logql
{from="state-history", orgID="1"} | json | ruleUID="<uid>"
```

on the `grafanacloud-alert-state-history` datasource, which is Grafana's own stream and does not bill against our Loki allowance. `sum by (ruleUID) (count_over_time({from="state-history", orgID="1"} | json | current="Alerting (Error)" | keep ruleUID [2h]))` counts how much of the estate went with it.

**Its routing is the part this repo cannot express.** Like `alert-notification-delivery-failing`, it must reach Slack by a path that does not depend on what broke -- in particular not on anything that has to evaluate a query before it can deliver, since a broken query path is exactly the scenario this rule exists to announce. The notification policy tree is hand-maintained in Grafana Cloud and is not provisioned here, so that is an ops step, not a code one.
