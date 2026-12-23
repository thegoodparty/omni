# Observability and incident debugging

When something is broken, reach for the MCP tools before guessing. They are
configured in `.mcp.json`; required env vars are in `docs/mcp.md`.

## Grafana Cloud (logs, metrics, traces)

- **URL:** https://goodparty.grafana.net
- **Datasource UIDs:** Loki `grafanacloud-logs`, Tempo `grafanacloud-traces`,
  Prometheus `grafanacloud-prom`
- **Stream labels, and there are only these two:**
  - `service_name`: `gp-api`, or `gp-webapp-server` for gp-webapp's
    server-side request errors
  - `deployment_environment_name`: `dev` | `prod`

gp-webapp's browser errors are the exception, with labels of their own; see
[Front-end errors](#front-end-errors-grafana-frontend-observability).

gp-api PR preview stacks send nothing to Grafana: no logs, metrics, traces or
profiles. Their task gets no Grafana Cloud token
(`packages/gp-api/deploy/gp-api-secret-keys.ts`), so OpenTelemetry never
starts. Each preview otherwise exported its own copy of every metric series,
under instance ids that changed on every deploy. Read a preview's logs in
CloudWatch, log group
`/sst/cluster/gp-pr-<N>-fargateCluster/gp-api-pr-<N>/gp-api-pr-<N>`.

That is the entire set you can narrow on. Everything else a log line carries —
`request_endpoint`, `response_statusCode`, `responseTimeMs`, `exception_type`,
`service_instance_id`, the controller that served the request — is **not** a
way to read less.

Those fields are **structured metadata**, not JSON body: Grafana Cloud promotes
OTel log-record attributes to per-line labels, so they are already there to
filter on and `| json` is not needed to reach them. Reach for the parser only
for a field that is genuinely body-only. Worth knowing because a `| json` that
names one of these collides with the label that already exists and Loki renames
the parser's output to `response_statusCode_extracted` — so the filter you
write goes on reading the structured metadata and the parser silently does
nothing but widen every line's label set.

Grafana Cloud's Loki promotes a fixed list of 17 OTel **resource** attributes to
stream labels and offers no mechanism to promote anything else, so this list
cannot be extended with a per-request field however useful it would be. Do not
go looking for a narrower selector than the two above; there isn't one.

## What a Loki query costs

Loki bills decompressed bytes. Only the stream selector and the time range
change that number. Line filters, `| json` and label filters run on data you
have already paid for.

Always pass an explicit time range. Start at 1h. Widen only when 1h was
genuinely not enough, and never past 24h without a specific reason. A 30-day
query on the prod gp-api stream reads more than the whole organisation ingests
in a fortnight.

```logql
# Bounded and narrow
{service_name="gp-api", deployment_environment_name="prod"} |= "error"
start=now-1h  end=now
```

Use `count_over_time` to find the shape before pulling lines.

```logql
# How many, and when — before asking for the lines themselves
sum by (request_endpoint) (count_over_time(
  {service_name="gp-api", deployment_environment_name="prod"}
    |= "error" | keep request_endpoint [5m]
))
```

`| keep` is doing real work there. Structured metadata carries `requestId`,
`trace_id` and `span_id`, all unique per request, and they are part of the
identity of the vector `count_over_time` counts — so without it that inner
vector is about one series per log line. It costs no extra bytes either way,
but a bare `count_over_time` on this stream fails outright with `maximum number
of series (500) reached`, and dropping to just the label you group by is what
makes the query return at all.

Because the selector cannot get narrower than service plus environment, **the
time range is the only lever you have.** Three habits follow, and they are the
whole of it:

- **Bound every query, always.** An unbounded query on the prod gp-api stream is
  the most expensive thing anyone in this repo can type, and nothing later in
  the pipeline makes it cheaper.
- **Narrowing by a log field is free, not cheap.** A `| request_endpoint = ...`
  filter costs exactly as much as reading every gp-api line in the window. It
  makes the answer precise, not smaller.
- **Count first, read second.** `count_over_time` over a 1h window tells you
  whether the thing you are chasing is there at all, and a `limit` on the
  follow-up read changes nothing about the bill. A `limit` bounds what comes
  back, not what was scanned.

The plan includes log queries up to **100x** what we ingest. Ingest is the
denominator, so cutting log volume also cuts the free query budget — reducing
ingest is not a fix for a query overage. No alert rule watches the query spend
on its own (the 6h ratio is driven by ad-hoc Grafana reads, which no rule
change bounds), so check it by hand. `grafana-spend-anomaly` (below) only
catches the whole account's spend growing much faster than usual.

Live usage is on the `grafanacloud-usage` Prometheus datasource
(`grafanacloud_logs_instance_query_bytes:rate5m` against
`grafanacloud_logs_instance_billable_bytes_received_per_second`). When the
spend looks high, the question is _which query_ — that is the
`grafanacloud-usage-insights` Loki datasource:

```logql
topk(10, sum by (rule_name) (sum_over_time(
  {instance_type="logs"} | logfmt | __error__="" | source="grafana-alert"
  | unwrap total_bytes [24h]
)))
```

Drop the `source="grafana-alert"` matcher to see ad-hoc queries alongside the
alert rules. This datasource is Grafana's own usage stream and does not bill
against our allowance, so it is safe to query over 24h.

## How alert rules read the logs

gp-api's per-route and per-queue alerts query Loki directly, each as a
one-minute instant read every minute, so every log line is read once per
rule. Only a query that sums to one unlabelled series can be a Loki
**recording rule** that writes a Prometheus metric (door knocking's credit
spend is the one there is); Grafana's writer rejects anything with a label
left on it. See `packages/gp-api/docs/observability.md`.

## Background jobs are watched through their logs

gp-api's jobs system (pg-boss) has no per-queue metrics except wait
pressure, which one task reports. Its two alerts count `JobsService` log
lines: `job dead-lettered` and `job queue backed up`. pg-boss's spans stay
on, so a job's `process <queue>` span links to the request that sent it,
and the jobs dashboard reads Grafana's span metrics. See
`packages/gp-api/src/jobs/AGENTS.md` § Metrics, dashboard and alerts.

## Peerly report sizing and processing

Use `grafanacloud-prom` and scope to `gp-api` and one deployment environment.
The `report` label is `cdr` or `question_responses`; all labels are fixed:

| OpenTelemetry instrument | What it measures |
| --- | --- |
| `peerly.report.attempts` | One outcome (`complete`, `capped`, or `failed`) per service call, after internal retries. |
| `peerly.report.body.size` | Complete bodies only: streamed CDR bytes (500 MiB cap) or ZIP archive bytes (100 MiB cap). |
| `peerly.report.rows` | CSV data rows in complete reports. CDR also records the rows retained after outbound filtering. |
| `peerly.report.phase.duration` | Elapsed milliseconds for each phase reached, labeled with the attempt's final outcome. |

CDR `stream_parse` includes time waiting for body chunks, yielding between
batches, parsing, and validating retained rows. Question responses time
`zip_decode` (archive read and CSV extraction) and `csv_parse` (including
validation) separately. Phase timings exclude report-link requests and are
wall time, so compare HTTP latency and event-loop gaps before attributing a
long phase to event-loop blocking. Size and row distributions exclude partial
attempts; read the attempt outcomes alongside them. The ZIP body size measures
the archive and does not bound the size of the decoded CSV.
Metrics are best-effort: instrumentation errors are logged without changing
the report result.

## Operational errors are alerts, not Slack posts

An error someone on call would act on gets a log line and a prod alert rule,
which files a Bugs-board ticket. It does not post to Slack: `#bot-dev` is for
features whose normal job is to post there, and an error posted into that
volume is not seen. `SlackService.errorMessage()` takes an explicit channel so
nothing lands there by default. Rules that replaced former `#bot-dev` error
posts, all in `packages/gp-api/deploy/components/alerts.ts`:

- `queue-message-discarded`: the queue consumer dropped a message after a
  non-retryable error, one instance per `queueMessageType`.
- `race-target-details-failed`: a swallowed projected turnout lookup error.
- `hubspot-sync-errors`: more than 25 HubSpot company or Office Holder sync
  errors in an hour.
- `hubspot-form-submission-failed`: a HubSpot form submission failed.
- `gp-marketing-people-sitemaps-failed`: gp-marketing's people sitemap run
  failed (reads the `service_name="gp-marketing"` stream).

Grafana Cloud's own spend is watched the same way. `grafana-spend-anomaly`, in
the same file, reads `grafanacloud_org_total_overage` on `grafanacloud-usage`
and fires when the last 24h of overage growth is more than 2.5x the median day
of the week before, above a small floor. It does not evaluate before the 5th of
the month (UTC), because Grafana re-estimates the overage in the first days of
each month.

When it fires, the overage is month-to-date money, so it answers "did we spend
more than usual lately" and nothing else. Ask the gauges, in this order:

1. **Which product, and is it still growing.** The 24h growth of every overage
   gauge. `total` is the account sum the rule reads, so read the others. This
   ran at 03:07Z on 2026-11-14 and returned `metrics 537.76`, `traces 14`,
   `logs 4`, `total 562.17`.

   ```promql
   sum by (product) (label_replace({__name__=~"grafanacloud_org_.*_overage"}, "product", "$1", "__name__", "grafanacloud_org_(.*)_overage"))
     - sum by (product) (label_replace({__name__=~"grafanacloud_org_.*_overage"} offset 1d, "product", "$1", "__name__", "grafanacloud_org_(.*)_overage"))
   ```

   `label_replace` is load-bearing: `sum by (__name__)` keeps the metric name as
   a label, but a binary operator drops `__name__` from the match, so both sides
   collapse into one empty match group and the query fails with "found duplicate
   series" as soon as there is more than one product.

2. **Is it series, and are they still arriving.** `grafanacloud_org_metrics_billable_series`
   is the count the metrics overage is billed on; `grafanacloud_org_metrics_included_series`
   is the allowance (10,000). Then split where they come from:
   `grafanacloud_instance_active_series` and `grafanacloud_instance_active_target_info_series`
   are scraped, `grafanacloud_instance_active_otlp_series` was pushed. Pushed
   series rising while the target count holds still means whole series sets are
   being exported from a new place, not one metric gaining labels.
3. **Only then the code.** On 2026-11-10 to 11-14 the pushed count went 5,650 to
   193,317 and metrics overage went $266.67 (11-11 12:00Z) to $1,261.15 (11-14
   03:00Z): gp-api pull-request preview stacks, each exporting a full copy of
   gp-api's series under its own `service_instance_id`. That is removed by
   withholding the Grafana Cloud token from previews
   (`docs/adr/2026-11-14-gp-api-previews-send-no-telemetry.md`); a preview that
   was already running keeps its token until it is redeployed, so retire it with
   `PREVIEW_IDLE_DAYS=0` (`packages/gp-api/scripts/find-stale-preview-stacks.ts`).

Both numbers lag. The billable count is a window, not a live gauge: on 11-14 it
was still climbing an hour after the pushed count had fallen from 175,770 to
2,068, and the overage is cumulative month-to-date money, so it never comes back
down. The rule therefore keeps firing for about a day after the incident ends.
Read the gauges before the ticket, or you will investigate a fix that already
merged.

## Log redaction

Every log line gp-api writes passes through `redactLine`
(`packages/nest-common/src/observability/log-redaction.ts`), wired in as pino's
`hooks.streamWrite`. It scrubs the literal values of the env vars named in
`SECRETS_MANAGER_KEYS`, sensitive query parameters, connection-string passwords, and
`Authorization` credentials for any scheme — in the raw header form
(`Authorization: Bearer x`), in the JSON-serialized header bag pino emits for an
Axios error (`"Authorization":"JWT x"`), and in the escaped form a caller
produces by `JSON.stringify`-ing an error into a log message. Schemes are left
visible; the credential becomes `[REDACTED]`. Configured values are matched as
strings, including their JSON-escaped form. Keep secret values out of regular
expressions: a CPU profile can export the regex source as a frame name.

The hook only protects _logs_. Anything that leaves the process another way —
Slack notifications, Faro payloads, SQS payloads, HTTP responses — is not
redacted, so don't hand a serialized Axios error (its `config.headers` carries
the credential) to those paths.

## Chat and agent runs (Grafana Agent Observability)

https://goodparty.grafana.net/a/grafana-agento11y-app

Every chat turn's model calls and tool calls appear as generations in Agent
Observability, grouped by conversation and labelled with the chat scope the
caller declares (`chief_of_staff`, `campaign_assistant`, `ordinance_flow`,
`priority_flow`), or `chat` when it declares none. Briefing chat declares no
scope (scope also decides attachment injection and which product a citation is
attributed to), so its route names its agent on the turn instead and appears as
`briefing_annotation`. Its **Conversations** view answers what a
single turn did — which tools ran, in what order, what each model call cost —
without a Tempo query.

Spans reach it through the same OTel exporter as everything else. What gets
them in is `agentTrace.ts`, which stamps `agento11y.record`,
`gen_ai.conversation.id` and `gen_ai.agent.name` on the AI SDK's spans and names
each one's operation. This tracer is for chat turns; background runs use their
own span processor. Other LLM calls appear as plain Tempo traces.

Prompt and reply text are **not** recorded (`recordInputs` and `recordOutputs`
are off in `llm.service.ts`), because prompts here carry voter and campaign
data. A span shows the model, the token counts, the finish reason and the tool
names — never a message body, tool arguments or a tool result. Don't turn those
on to debug a prompt; use the stored `AgentMessage` rows.

Background agents (`packages/gp-api/src/agents`) reach the same app on their own
path: `agentRunSpanProcessor` stamps the run's id and agent on every span, so a
run's `execute_tool <name>` spans answer whether that agent's tools worked. Each
one reports a failure the standard OTel way, per the GenAI `gen_ai.execute_tool`
span: status `ERROR` and `error.type` set to the tool's code (`rejected`,
`timeout`, `no_scope`), `schema` or `no_data` for a refused `submitOutput`,
`thrown` for a throw, `_OTHER` when there is no clean code. A tool that worked
sets neither, so its span reads `UNSET`. `error.type` is a code only, never a
URL, SQL or message text; see `src/agents/AGENTS.md` § Observability.

Grafana Cloud must have Agent Observability enabled on the stack before
data appears. If the Conversations view is empty but Tempo has the spans, check
that before the instrumentation.

## Front-end errors (Grafana Frontend Observability)

gp-webapp's browser errors go to Grafana Cloud Frontend Observability through
the Faro Web SDK (`packages/gp-webapp/instrumentation-client.ts`), from product
routes only (`isProductRoute`). There is one Frontend Observability app per
environment: `gp-webapp-prod` takes Vercel Production, and `gp-webapp-dev`
takes Vercel Preview, which is both dev.goodparty.org and every PR preview.
The browser posts to a same-origin relay, `/fx` (`app/fx/route.ts`), so ad
blockers do not drop it. Faro does not start in an automated browser
(`navigator.webdriver`, or the `gp-e2e` user-agent marker the E2E Playwright
config adds), since each one is a billed session, and it stops sending once an
E2E or QA test user is signed in.

- **Report an error.** Faro catches uncaught errors and unhandled
  rejections on its own. The `error.tsx` boundaries (`app/error.tsx`,
  `app/dashboard/error.tsx`, `app/global-error.tsx`) report what they catch,
  except when they can retry a script chunk load. They log the retry as a
  warning and reload once per route per tab in a minute. If loading fails
  again within that window, or the browser cannot store the retry marker,
  they report the exception. A chunk load that fails outside a boundary (an
  `import()` nothing awaited, or one a call site catches) leaves the page up,
  so it is not reloaded: `reportChunkLoadFailure`
  (`app/shared/observability/reportChunkLoadFailure.ts`) logs the first one on
  a route as a warning, along with any in the 5 seconds after it (one dropped
  connection fails every chunk in flight), and reports one later in that
  minute. For
  uncaught ones, `instrumentation-client.ts` adds a capture-phase listener on
  window that runs before Faro's own and stops the event, so Faro never sees
  it as an exception. A call site that catches an `import()` rejection checks
  `isChunkLoadError` and calls `reportChunkLoadFailure` rather than
  `reportClientError`.
  Code that catches an error it still wants seen calls
  `reportClientError` (`app/shared/observability/reportClientError.tsx`),
  the one way to push an error to Faro. A failure the browser raises about
  something we asked it for, which no change of ours can prevent, is a log
  line instead (`faro.api.pushLog`) so it stays queryable without reading as
  an exception we shipped. For example, see the service worker registration
  refusal in `app/shared/AppServiceWorker.tsx`. A guard that engaged, whose
  measurements a later report needs, is the same kind of line: the walk's
  route fit logs the canvas and sheet heights behind its band
  (`reportClientInterruption`, ENG-11804) rather than pushing an exception
  that would page on every device the guard protects. So does a browser that
  refuses a WebGL context: `createMap`
  (`app/dashboard/shared/mapCanvas.ts`) answers null, renders
  `MAP_UNAVAILABLE_MESSAGE`, and logs `map refused on <surface>` with the
  surface and the browser's own message (ENG-11869).
- **Find an error.** Grafana, Frontend, Frontend Apps, `gp-webapp-prod`,
  Errors. Stack traces are source-mapped when the build uploaded its maps
  (`scripts/upload-faro-sourcemaps.mjs`), and each error carries the user, the
  page and the session.
- **Query it.** Exceptions are logfmt lines on
  `{service_name="gp-webapp-prod", kind="exception"}` (or `gp-webapp-dev`).
  `service_name` is the Frontend Observability app's name, not the SDK's
  `app.name`, so `{service_name="gp-webapp"}` matches nothing. The dev app
  takes dev and every PR preview, so narrow on the parsed `app_environment`
  field (`prod` | `dev` | `preview` | `local`). The message is `value`;
  `type`, `session_id`, `user_id`, `user_email`, `user_attr_campaignSlug`,
  `user_attr_organizationSlug` and `page_url` are there too. The cost rules
  above apply: bound the window.

  ```logql
  {service_name="gp-webapp-prod", kind="exception"} | logfmt | app_environment="prod"
  ```

- **Watch the session.** Signed-in users who are not test users are
  recorded with Faro session replay
  (`app/shared/observability/ObservabilityIdentifier.tsx`): inputs
  masked, other text and media not. Open a session from an error, or from
  the app's Sessions tab; a recording can take 5 minutes to appear and is
  kept 30 days. Session replay is a Grafana public preview feature, so
  expect rough edges and breaking changes.
- **Server-side errors** (render, route handler, server action, middleware)
  come from `onRequestError` in `instrumentation.ts` as OTLP log lines on
  `{service_name="gp-webapp-server", deployment_environment_name="prod"}`, with
  `exception_*`, `url_path` and `next_route_path` as structured metadata.
- **Alerts**, prod only, defined in
  `packages/gp-api/deploy/components/alerting/frontend-error-alerts.ts`. They
  go through the normal notification policy to `dev-alerts`, and so to
  Delegate, which files a Bugs-board ticket.
  - _Front-end error hitting several users_ (`frontend-error-spreading`): one
    error group seen in 3 or more sessions in the last hour.
  - _New front-end error in prod_ (`frontend-error-new`): an error group seen
    in the last hour and not in the 7 days before it.

  An error group is its type and message. Each firing carries them as
  `error_type` and `error_message`, which is what a ticket is deduplicated
  on. Both rules also drop network failures (`Failed to fetch`, `Load failed`
  and the like), and — the filter that does most of the work — they count only
  an exception with a stack frame in code we wrote: a frame at the
  `turbopack:///[project]/packages/gp-webapp/<source dir>/…` or
  `…/packages/styleguide/src/…` path Faro source-maps our own source to (the
  styleguide is transpiled from source, not built), a frame at
  `/_next/static/…`, or a React render error, which React throws from inside
  react-dom and names by its minified code in the message
  (`Minified React error #31`, `#130`, `#310`, and the hydration family
  `#418`/`#419`/`#421`–`#425`). A render invariant is ours although its stack
  runs entirely through
  `packages/gp-webapp/node_modules/next/dist/compiled/react-dom/…`: React calls
  our component, so the component never gets a frame, and the code names the
  invariant it broke.

  The test used to ask only whether a frame was in the bundle we shipped, and
  the bundle contains every dependency, so a library's own throw counted as
  ours: ENG-11833 (2026-12-02) was a ticket on Clerk's script loader failing to
  fetch a script from Clerk's own CDN, thrown entirely inside `node_modules`.
  Naming the source roots is what fixes that; another message filter would not
  have. `frontend-error-alerts.test.ts` walks the top-level directories of both
  roots and fails when one that compiles into the bundle is missing from the
  pattern, so a new one cannot silently drop out of the alerts.

  That one condition is why a browser-injected script cannot page a human. A
  script the browser or an extension injects runs in the page's own context,
  so its frame is the DOCUMENT URL with a synthetic line and column, not
  `chrome-extension://`: on 2026-11-11 Brave's wallet injector on iOS threw
  `window.ethereum.selectedAddress = undefined` 12 times in one session and
  every event framed at `https://app.goodparty.org/dashboard:1:16`. The same
  filter drops the redacted `Script error.` a cross-origin script produces, a
  third-party tag runtime (Google Tag Manager's `gtag` failing to load), and
  an exception with no stack at all. In the 7 days to 2026-11-11 those were 76
  of the stream's 85 exception lines — 72 with no frame in our build and 4
  network failures — so the 9 that reached a group were real app errors.

  The cost: an error thrown by inline script in our own HTML has no chunk
  frame and is dropped with them, and so is a frame in one of gp-webapp's
  root-level entry files (`instrumentation-client.ts`, `appEnv.ts`), which the
  pattern does not name. gp-webapp's app code is all chunks, and no line in the
  14 days to 2026-12-03 framed at one of those files.

  They also drop a DOM `NotFoundError` whose message is the standard's "is not
  a child of this node": `insertBefore` or `removeChild` failing because
  something outside React moved a node under it, which on 2026-11-11 was Chrome
  translating an English page for a `ko-KR` browser. The frame is react-dom, in
  our bundle, so the frame filter keeps it; the message filter drops it.

## Debugging an incident with the MCPs

A workable default playbook:

1. **Read the deployed code, not your local copy.** Deployed behavior is whatever
   is on the remote branch, not what your working tree happens to be — and this
   checkout is shared, so `HEAD` may be stale or moved under you by another session.
   Env → branch: `main` is the only branch. `origin/main` is what's on dev; prod
   runs whatever commit automated promotion last shipped from `main`. The deployed
   people-api service (dev/prod only) no longer has a repo package or branch-driven
   deploy in omni — it's frozen at whatever was last deployed before the
   people-db cutover; use its own logs to diagnose it, not this repo's HEAD.
   Before forming a hypothesis: `git fetch origin <branch>`, check how far
   behind you are (`git rev-list --count HEAD..origin/<branch>`), and read the
   deployed source with `git show origin/<branch>:path/to/file`. A stale checkout
   makes you reason about code that isn't deployed and misread every symptom.
2. **Write the selector and the window before the query.** Service and
   environment — that is the whole selector available. One hour, ending now
   unless you already know the incident started earlier. This is the step that
   decides what the investigation costs; nothing after it does.
3. **Count before you read.** `count_over_time` over that selector says whether
   the errors are there, how many, and when they started. If the count is zero,
   the selector is wrong and pulling lines would only have shown you that more
   slowly and more expensively.
4. **Pull the lines, then narrow with the pipeline.** `| json | exception_type
!= ""` on the window you already paid for. Widen the window only when the
   count in step 3 showed the spike starting before it — and say why.
5. **Trace it.** Grab a representative trace from Tempo (`grafanacloud-traces`) to
   see where time or the failure went across services.
6. **Frontend?** If it surfaced in the browser, open the error in Frontend
   Observability (`gp-webapp-prod`) for the stack trace, the page and the
   session; see [Front-end errors](#front-end-errors-grafana-frontend-observability).
7. **Confirm before stamping.** A 2xx or a webhook hit is evidence of a _request_,
   not a _state_. Verify against the source of truth before concluding it's fixed.

If an investigation genuinely needs a 7-day or 30-day view, take it once, with
`count_over_time` and a coarse `sum by`, and reuse the answer. Repeating a
wide query because it was easier than writing down the first result is how a
single session reaches a month of ingest.
