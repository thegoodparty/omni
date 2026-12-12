# Jobs (pg-boss)

Background jobs on [pg-boss](https://pgboss.io): a job queue that lives in the
gp-api Postgres database, schema `pgboss`. Workers run inside every gp-api
task. All of gp-api's background work runs here, scheduled work included
(§ Schedules). CI enforces it: `npm run check:legacy-background-work` fails
on any `@Cron` or `@Interval` in `src`, and on any `QueueType` value that is
not in `INBOX_QUEUE_TYPES` (`scripts/check-legacy-background-work.ts`).
Messages other systems send still arrive on SQS, and the consumer forwards
each one to the job of the same name here (`src/queue/AGENTS.md` § Inbox
messages). Work on one task's own memory is a plain timer on that task, not
a schedule (`docs/scheduled-jobs.md`).

## Key files

| Path                           | Purpose                                                                         |
| ------------------------------ | ------------------------------------------------------------------------------- |
| `jobs.registry.ts`             | `JOBS` and `SCHEDULES`: every job and schedule, its worker and its few settings |
| `jobs.service.ts`              | `send()`, `sendMany()`, queue and schedule setup, workers, logging, metrics     |
| `jobs.module.ts`               | `@Global()`: any provider can inject `JobsService`                              |
| `scripts/pg-boss-migration.ts` | Writes the Prisma migration for the pgboss schema                               |
| `scripts/jobs-dead-letter.ts`  | Lists, redrives or deletes dead-lettered jobs                                   |

## Adding a job

Add an entry to `JOBS` in `jobs.registry.ts`, wrapped in `defineJob()` so the
worker's payload type comes from the schema:

```ts
myJob: defineJob({
  schema: z.object({ thingId: z.uuid() }),
  worker: (job, { get }) => get(ThingService).process(job),
  alertAfterWaitingMinutes: 10, // required
  timeoutMinutes: 15, // default 15: one attempt's limit
  attempts: 3, // default 3: tries in total, then dead-letter
  concurrency: 1, // default 1: jobs of this type per gp-api task
  maxConcurrent: 2, // optional: jobs of this type across every task
}),
```

That is the whole configuration. Everything else is the same for every
queue and set in `JobsService`: strict FIFO per group, retry backoff from 30
seconds to at most 10 minutes, a 60-second heartbeat, a dead-letter queue,
NOTIFY wake-ups, and the tracing, dashboard and alerts below.

- `schema`: identifiers only. Payloads are logged, so never put PII or a
  credential in one; pass an id and load the rest in the worker.
  Validate an id with `z.guid()` unless you know a standard generator made
  it. `z.uuid()` also demands an RFC version and variant digit (the 4th group
  must start with 8, 9, a or b), and some stored ids fail that. Prod
  `elected_office` ids from a 2024 bulk batch have a `c` there, and one such
  row dead-lettered the whole briefing fan-out because `sendMany` validates
  the batch before inserting. Use `z.string().min(1)` for a TEXT column with
  no format constraint.
- `worker`: keep it thin, fetch the service that owns the work and call it.
  `get` reaches any provider in the app.
- `alertAfterWaitingMinutes`: when a job has waited this long to start,
  `jobs-backed-up` pages, and dev and prod add tasks from half of it
  (§ Scaling).
  Set it to the longest a user or a downstream step can wait.
- `concurrency`: per task. Autoscaling adds tasks, so without
  `maxConcurrent` the fleet runs up to `concurrency` times the task count.
  When no task count should be part of the limit, set it to `maxConcurrent`
  and the cap alone governs: the agent queues do (§ Fleet-wide cap).
- `maxConcurrent` (optional): at most this many jobs of the queue run at
  once across the whole fleet, however many tasks there are. Use it when a
  job shares something that does not scale with tasks: a vendor rate limit,
  a database's connections, an expensive model. See § Fleet-wide cap.
- `dispatchable` (optional): staff may queue this job by hand from
gp-admin (§ Dispatchable jobs). Set it on a backfill or a replay, never on
  a job whose normal sender guards it.

Only `jobs.module.ts` imports the registry at runtime. Workers import feature
services, and feature services import `JobsService`, so `jobs.service.ts`
imports it as types only and receives it through Nest. Keep it that way.

## Sending

```ts
await this.jobs.send('myJob', { thingId }, { group, tx })
```

- `send()` throws when the data fails its schema or the insert fails. Nothing
  is swallowed; let it propagate or handle it. It resolves to the job id.
- `group` (optional): jobs that share a group run one at a time, in the
  order they were sent (see § Ordering). Without one, a job runs whenever a
  worker is free.
- `tx` (optional): a client from `this.client.$transaction(async (tx) =>
...)`. The job commits or rolls back with your writes, so a row that says
  "queued" always has a job. Use it whenever a status change and a job go
  together (`contactUploads.service.ts` is the reference).
- `startAfter` (optional): the earliest time the job can run.
- `key` (optional): derives a stable job id, as in `sendMany()`. Sending the
  same key again skips the insert while the job remains in the queue.

## Sending many (`sendMany`)

```ts
await this.jobs.sendMany(
  'myJob',
  things.map((thing) => ({
    data: { thingId: thing.id },
    key: `${thing.id}:${weekStart}`,
  })),
  { tx }, // optional
)
```

- `key` (required) names the item and the occurrence. The job id is a uuid
  derived from the job name and the key, so a retried fan-out inserts nothing
  for a job that is still in the queue. A finished job is deleted a minute
  later (§ Ordering), so after that the same key queues it again: the worker
  must still be safe to run twice.
- Every item is checked against the schema before anything is inserted.
  Two items with one key throw.
- Inserts run in chunks of 1,000. Without `tx` each chunk commits on its own;
  a retry fills in the rest.
- `group` per item works as on `send()`. One `jobs sent` log line per call,
  with the count and chunk count, not each payload.
- `getJobState(name, key)` returns the pg-boss state of the job queued
  under that key (`created`, `retry`, `active`, `completed`,
  `cancelled` or `failed`), or null when there is no row. It reports the row
  and nothing more: a settled job is deleted a minute later, so null can mean
  the job finished, or never existed, and `failed` and a deleted job look the
  same afterwards. What a state means for a caller is the caller's call
  (`GET /v1/priorities/onboarding` reads `created`, `retry` and `active` as
  still searching).

## Schedules

A schedule runs a worker on a cron. Add an entry to `SCHEDULES` in
`jobs.registry.ts`, wrapped in `defineSchedule()`:

```ts
myDigest: defineSchedule({
  cron: '0 4 * * 1', // five fields, always UTC: minute precision
  worker: (_job, { get }) => get(MyDigestService).fanOut(),
  alertAfterWaitingMinutes: 30, // required, as on JOBS
  timeoutMinutes: 15, // default 15
  attempts: 3, // default 3
}),
```

- Each schedule gets its own queue, named by its key, set up exactly like a
  job's queue: retries, dead letters, dashboard and alerts. A
  schedule name must not also be a `JOBS` name; boot fails if one is.
- No payload. The worker gets a `JobRun` with empty `data` and reads what it
  needs when it runs. `send()` and `sendMany()` take only `JOBS` names.
- `sendScheduleRun(name)` queues one run now, exactly as the cron does, in
  the schedule's group.
- pg-boss checks schedules every 30 seconds and sends one job per
  occurrence, however many tasks are running. Minute precision only.
- Crons are always read in UTC; there is no time zone setting. Convert a
  local time yourself, and say in a comment what it is locally, since UTC
  does not move with daylight saving.
- Runs of one schedule share one group (the schedule's name), so they run
  one at a time: a slow run delays the next instead of overlapping it.
- Missed occurrences are skipped (`missed: 'skip'`): one that came due
  while no task was checking schedules (a full outage; a rolling deploy
  keeps checking) never runs late. The next occurrence does the work, so a
  schedule must not depend on every occurrence running.
- Synced with the code at boot: every task registers each `SCHEDULES` entry
  and removes any schedule in the database that is not one. Deleting an
  entry stops it; its queue stays. To drop the queue too, add its name to
  `RETIRED_QUEUES` in `jobs.service.ts`, which boot deletes with its
  dead-letter queue (the same goes for a removed `JOBS` entry).
- Logs: `schedule registered` and `schedule removed` at boot; each run is a
  job and logs like one (§ Logs).
- `JobsService.sendScheduleRun(name)` queues one run now, in the
  schedule's group, so it waits behind any run already queued. The E2E
  test fixtures (`src/testFixtures/`) use it to run a schedule on a preview
  without waiting for its cron; it returns once the run is queued.

**Every scheduled job must be safe to run twice.** A run can fail after doing
part of its work and be retried, and a worker that only looked dead can still
be running when its retry starts.

## Fan-out

A scheduled job that touches many records must not loop over them doing the
work. It finds the records and sends one job per record with `sendMany`,
keyed by the record and the occurrence (`${campaignId}:${windowStart}`), so
each record retries, dead-letters and alerts on its own and one failure
cannot stop the rest. The per-record job does the work.
`weeklyTasksDigest` and `weeklyTasksDigestCampaign` are the reference.
A schedule with no natural window (every minute, every ten) can key by
its own run, `${recordId}:${job.id}`: a retry of the run keeps its job
id, so it sends nothing new (`feedbackPendingTranscription`).

## Ordering

Every queue works like an SQS FIFO queue (pg-boss's `key_strict_fifo`):

- Jobs in one group run strictly in send order, one at a time across every
  task. A job waiting on a retry holds its group: nothing behind it runs
  until it completes or dead-letters.
- Different groups never wait on each other. A job sent without a group is
  its own group.
- After a job dead-letters, its group moves on within about two minutes.
  pg-boss holds a group while it has a failed job, so finished jobs are
  deleted from `pgboss.job` after a minute and cleanup runs every minute.
  The record of a job is its log lines (§ Logs) and, for a dead letter, its
  dead-letter copy.

Group by the thing whose work must not overlap or reorder, usually an org
slug (contact imports group by org). Prefer no group: a group serializes work, and a slow job holds up
everything behind it in its group.

## Workers

- Workers must be retry-safe and idempotent: running a job twice, or
  resuming after an attempt died halfway, must leave the same result. A task
  can die mid-job, a deploy stops every task, and a worker that only looked
  dead can still be running when its retry starts.
- Return to complete the job. Throw to fail the attempt; it retries until
  `attempts` is spent, then the job is dead-lettered.
- `job.retryCount >= job.retryLimit` is the last attempt. Use it to record a
  user-visible failure before throwing, but not a throw because
  `job.signal` aborted: during shutdown that throw is requeued, not
  dead-lettered.
- **Wake-ups.** A worker that just ran a job fetches the next one at once,
  so a backlog or a group drains as fast as the workers run it. An idle
  worker wakes on the NOTIFY a send makes, or after 30 seconds. A retry
  coming due sends no NOTIFY, so it can start up to 30 seconds after its
  delay ends when its queue is otherwise idle.
- **Shutdown.** A deploy never spends an attempt (§ Shutdown).
  `job.signal` aborts the moment the task starts shutting down, so a job
  that can run longer than a few seconds should check `job.signal.aborted`
  at safe points, throw, and resume on the next run. It also aborts when
  pg-boss times the attempt out, and that attempt is spent. A worker that
  undoes its work differently for a deploy checks
  `job.signal.reason instanceof JobShutdownError`
  (`p2pPhoneListUpload.service.ts`).

## Shutdown

On SIGTERM (a deploy, a scale-in) a task stops taking jobs, aborts every
running job's `job.signal`, and gives running jobs 20 seconds (ECS kills
the task at 30). A job that ends in that time ends as usual: return
completes it. Every other way a job ends during shutdown puts it back in
its queue **without spending an attempt**:

- It throws, after noticing `job.signal` or for any other reason. A real
  failure thrown during shutdown is free too; it counts next time.
- It is still running when the 20 seconds end. `JobsService` requeues every
  job this task still runs in one statement, scoped to their ids and the
  attempts this task holds, and leaves the handler running until the
  process exits, as pg-boss does with one past its timeout. Its outcome no
  longer settles anything, and the job does not start again until ECS has
  killed this task (below).

The mechanism (`requeue()` in `jobs.service.ts`): pg-boss adds an attempt
when it claims a job whose `started_on` is set. A requeue sets the job to
`retry` with `started_on` cleared, so the next claim is the same attempt,
which is how pg-boss's own `restore()` gives back a job. `retry`, not
`created`, so the job keeps its place: a group stays held until it runs
(§ Ordering). Its `start_after` moves 60 seconds out
(`REQUEUE_DELAY_SECONDS`), twice ECS's 30-second stop timeout: a job
requeued at the end of the grace may still be running here until ECS kills
the task, so it must not start elsewhere before that. The delay also lets
this task's own settle of the job, fenced to the same attempt number the
next claim carries, find nothing first. A deploy therefore delays an
interrupted job by about a minute. pg-boss's stop timeout is 25 seconds, so its own end-of-grace fail, which
spends an attempt, only runs if the requeue itself failed.

Real failures and the timeout still count. A task that dies without
SIGTERM (a crash, an OOM kill) is caught by the heartbeat, and its job
retries within about two minutes, spending the attempt.

## Payload changes

Old and new code run side by side during a deploy, and both work the same
queues. A payload change must be readable by the previous release: add
fields as optional, never rename or remove one in the same release that
starts sending the new shape. When correct handling requires the new code,
use a new queue rather than an optional field on a shared one.

Paid compliance kickoffs keep the original `agenticComplianceKickoff`
payload. Native workers send all deferred kickoffs to
`agenticComplianceKickoffContinuation`, which compat workers never consume.
FIFO groups and keyed dedup are scoped to one queue; both queues rely on
the same filing claim and row lock to prevent duplicate agent dispatch.

## Logs

`JobsService` logs every step of every job, under the `JobsService`
context, with `job`, `jobId`, `group`, and `attempt`/`attempts`:

| Message                          | Also carries                |
| -------------------------------- | --------------------------- |
| `job sent`                       | `data`, `inTransaction`     |
| `jobs sent` (`sendMany`)         | `count`, `chunks`; no id    |
| `job started`                    | `waitedSeconds`             |
| `job completed`                  | `durationMs`                |
| `job attempt failed; will retry` | `err`, `durationMs`         |
| `job dead-lettered`              | `err`, `durationMs`, `data` |
| `job requeued at shutdown`       | `durationMs`; `err` if any  |

One task also logs `job queue backed up` (warn) once a minute for each queue
whose oldest ready job has waited longer than its
`alertAfterWaitingMinutes`, with `queue`, `waitedSeconds` and
`alertAfterWaitingMinutes` (§ Metrics, dashboard and alerts).

To rebuild a job's history, search Loki for its `jobId`. An attempt lost to
a crash, a stale heartbeat or the timeout never reaches the worker's error
handling: it shows as a `job started` with no outcome, followed by the next
attempt's `job started`. A shutdown logs `job requeued at shutdown`, and
the next `job started` carries the same `attempt`. A `job sent` with
`inTransaction: true` and no `job started` may be a send whose transaction
rolled back.

## Metrics, dashboard and alerts

Every queue gets these with no code of its own. The jobs system is watched
through its logs: the only per-queue metric is wait pressure, from one task
(ADR `2026-11-14-jobs-observed-through-logs.md`).

- **Traces.** pg-boss's OpenTelemetry stays on for its spans: a job's work
  runs under its `process <queue>` span, which links to the request that
  sent it. pg-boss's own metrics are dropped in gp-api's OTel setup
  (`src/observability/otel/metricViews.ts`, meter `pg-boss`), since they
  were labelled per queue and exported by every task.
- **The one metric:** `jobs_wait_pressure` (label `queue`), the number dev
  and prod scale on (§ Scaling), exported only by the **queue reporter**:
  the dev or prod task holding the `gp-api:jobs:queue-reporter` session
  advisory lock, on a connection of its own. When that task stops, the
  next one to try takes the lock within a minute. Previews and local runs
  have no reporter.
- **Dashboard:** "gp-api {env} - background jobs" in Grafana
  (`deploy/components/jobsDashboard.ts`): sends, processed and failed
  attempts, failure rate and run time per queue from Grafana's span metrics
  on pg-boss's spans (joined to `target_info` for the environment, since
  span metrics carry none), and wait pressure. Dead letters: the
  `jobs-dead-letter` script below.
- **Alerts** (`deploy/components/alerting/job-alerts.ts`), Loki rules, one
  instance per `queue`: `jobs-dead-letter` on each new `job dead-lettered`
  line, and `jobs-backed-up` on the `job queue backed up` line the queue
  reporter logs once a minute while a queue's oldest ready job has waited
  past `alertAfterWaitingMinutes` (pg-boss's `readyOldestSeconds`, recorded
  with `persistQueueStats` on).

## Fleet-wide cap

`maxConcurrent` is pg-boss's own `groupConcurrency`, which counts a pg-boss
group's active jobs in the database, across every task. That group is not
ours (§ Ordering uses `singletonKey`): `send()` and `sendMany()` put every
job of a capped queue in one pg-boss group named by the queue, and the
queue's workers fetch with `groupConcurrency: maxConcurrent`. pg-boss
re-counts after each claim and gives back a job that raced past the cap,
so the cap holds under concurrent fetches. FIFO per group is unchanged.

- Only jobs sent while the queue has a cap carry the pg-boss group. Jobs
  already queued when a cap is added run uncapped; jobs queued under a cap
  that is then removed run uncapped too.
- A job held by the cap is not backlog a new task could start, so wait
  pressure leaves it out (§ Scaling) and the fleet does not scale out for
  it. `jobs-backed-up` still pages when it has waited past
  `alertAfterWaitingMinutes`, since a cap too low for the work is a
  problem; set the wait with the cap in mind.
- **A queue whose cap is the only limit wants `concurrency` equal to it.**
  `agentRun` caps runs at 50, per task and fleet-wide. The cap limits paid
  model loops (`docs/adr/2026-11-19-the-agent-run-cap-is-the-cap-per-task.md`).
  A run is 20 to 50 minutes of waiting on the provider, so a task count in the
  middle of it only decides which task holds a wait. Every other queue's
  `concurrency` × tasks is what its work needs.
- **The consequence: one task can be handed the whole cap.** A single task
  may run all model loops admitted by the cap at once, and jobs held by the
  cap are not backlog a new task could start (§ Scaling), so this queue does
  not scale the fleet out. What bounds the runs is the cap and
  the task's memory, not the task count: a loop holds its whole conversation
  in memory (up to 120 steps, a reply of up to 64k output tokens each).

## Dispatchable jobs

A one-off backfill or replay is a job in this registry with
`dispatchable: true`, not a script under `scripts/`. That flag is the whole
surface: gp-admin's Jobs page lists every dispatchable job and renders a form
from the payload schema the job already declares (`z.toJSONSchema`), so
adding a backfill needs no console change and a removed one disappears from
the page.

```ts
winOfficeResearchBackfill: defineJob({
  schema: z.object({
    campaignId: z.number().int().positive(),
    cohort: z.enum(['confirmed', 'prepared']),
    electionDate: z.iso.date(),
  }),
  worker: (job, { get }) => get(WinOfficeService).runResearchBackfill(job),
  alertAfterWaitingMinutes: 60,
  concurrency: 3,
  maxConcurrent: 3,
  dispatchable: true,
}),
```

- **The operator is the fan-out.** The console can only send the payload it
  collected, so a job that touches many records is sent once per record by the
  person dispatching it, or it reads its own scope from the payload
  (`electionDate`, `cohort`). Either way set `maxConcurrent`: it is the only
  thing pacing a dispatch, and the console does not know how many records one
  click means. What that cap holds back is not backlog a task could start
  (§ Scaling).
- **Dispatch skips the normal sender's gates.** Whatever guard the app's own
  path has (`MEETINGS_AUTOMATION_ENABLED`, a feature flag, a paid-vendor
  switch) does not run. Put the guard in the worker when dispatching it must
  still respect one.
- **Offer a dry run.** Not required, but a job whose scope is a database
  query should count what it would touch before it touches it: the console
  cannot preview it, so `dryRun` in the payload is the only preview there is.
- **Ids are typed in by staff,** so a dispatch can name a row that does not
  exist. It queues, fails, retries, and dead-letters like any other bad
  payload; § Dead letters is where it ends up.

The endpoints are gp-api's `admin/jobs` (`M2MOnly`): `GET` lists the
`dispatchable` entries with their JSON Schemas, and `POST :name` queues one
with `send()`, so the payload is checked against the job's own schema and a
name that is not a dispatchable entry is a 404. `JobsService.listDispatchable()`
and `dispatch(name, data)` are the two methods; nothing else may import the
registry at runtime (see § Adding a job).

Two older routes still dispatch a job themselves, and neither is a reason to
add a third. `POST admin/elected-office/welcome-research/backfill` resolves a
cohort into campaign ids before it fans out, which is a query the console
cannot express, so it stays a route until it takes its cohort as a payload.
`POST outreach/admin/sms/backfill-replies` is a plain `send()` of
`winReplyBackfill` and duplicates the Jobs page; fold it in when the SMS
console next changes.

`userClerkIdBackfill` is the reference for a backfill whose scope is a query
rather than a record id. Three things it had to get right, and a new backfill
with a query scope has the same three:

- **A limit needs a closed window.** `clerk_id IS NULL ORDER BY id LIMIT n`
  re-runs from a different place on a retry, because the rows attempt one bound
  drop out of the predicate. `count` reports the highest id it would touch and
  `mint` requires it as `maxUserId`, so a retry stays inside the batch the
  operator reviewed instead of processing rows they never saw.
- **A refusal is per row, not per payload.** `cohort: 'all'` contains the risky
  rows too, so a guard keyed on the payload lets the unsafe combination through
  by asking for more rather than less.
- **Order side effects so a failure stays retryable.** That job locks a Clerk
  identity before binding it, because a bound row drops out of the next
  attempt's scope and a lock that failed once would never run again. It also
  treats a duplicate-identity error from the create as "reuse what a previous
  attempt made", so a retry cannot mint a second credential for one person.

## Dead letters

Every job's queue has a dead-letter queue, `<name>-dlq`, that no worker
reads. A dead letter keeps the job's payload and last error for 14 days.
Handle one with `scripts/jobs-dead-letter.ts`, with `DATABASE_URL` set to the
gp-api database of the affected environment:

```bash
npm run jobs:dead-letter -w packages/gp-api -- list
npm run jobs:dead-letter -w packages/gp-api -- redrive <job name> [job id]
npm run jobs:dead-letter -w packages/gp-api -- delete <job name> <job id>
```

`list` prints each dead job's data and the error from its last attempt.
`redrive` moves jobs back to their queue as fresh jobs with attempts reset,
at the back of their group; fix the cause first. `delete` drops one for
good. The alert pages once per dead letter and resolves on its own; the dead
letter stays until it is redriven, deleted, or 14 days pass.

One dead letter can also be read, redriven and deleted through gp-api's
`admin/job-dead-letters` (`M2MOnly`: a machine token only). `GET` lists them newest first, optionally narrowed to one
`sourceQueue`; `GET :id` reads one; `POST :id/redrive` moves one; `DELETE :id`
drops one. There is no batch endpoint: the console loops over these.
Both use the provenance pg-boss records on the dead letter itself: the list
reports `sourceQueue` from the job's `source_name`, and the redrive routes
back to that queue rather than to a queue the caller names. A dead letter
that records no source queue is listed and refused (404) instead of being
guessed at. The move is pg-boss's own single statement, so it is atomic and
a second redrive of the same dead letter finds it gone (404) rather than
queueing it twice. A source queue that no longer exists, or that still holds
a job under the dead letter's `singletonKey`, answers 409 and leaves the dead
letter in place.

Redrive agent jobs in gp-admin, not from the CLI. For an agent that allows
it, redrive reopens a failed run and requeues its job in one transaction. The
run keeps its messages and any saved artifact. A refused reopen returns 409
and keeps the dead letter for product-specific recovery. See the
[per-agent policy](../agents/AGENTS.md#dead-letter-redrive-policy-by-agent).

## Scaling

Dev and prod scale out on **wait pressure**: per queue, how long the oldest
job a free worker could start has waited, divided by its
`alertAfterWaitingMinutes`; the highest queue wins, and 0 means nothing
waits. A job count would be the wrong unit: 5 waiting 2-hour jobs are a
backlog, 5 waiting 50ms jobs are nothing.

- **Claimable jobs only.** A job behind an active, retrying or failed job
  of its group cannot start on a new task, so it does not count. The query
  in `refreshWaitPressure()` picks each group's head the way pg-boss's
  fetch does (`job_i10`). Nor does a job of a queue already running
  `maxConcurrent` jobs (§ Fleet-wide cap). pg-boss's `readyOldestSeconds`
  counts held jobs, which is why the alert and the scaling can disagree.
- **Where.** On dev and prod, every task runs the query once a minute and
  publishes the result to CloudWatch (`GpApi/Jobs` `JobWaitPressure`,
  dimension `Environment`), because ECS autoscaling can only read
  CloudWatch. The queue reporter alone also exports it per queue as the
  `jobs_wait_pressure` gauge (§ Metrics, dashboard and alerts).
- **Target tracking** (`deploy/components/service.ts`, dev and prod):
  policy `gp-api-<env>-job-wait-tracking` tracks the maximum of its own
  environment's metric at 0.5, so tasks are added before a job has used
  half its allowed wait, up to 24 on prod and 6 on dev. Scale-out
  cooldown 1 minute, scale-in cooldown 10 minutes.
- **Scale-in veto.** AWS scales out when any target-tracking policy asks
  and scales in only when all of them agree. Jobs wait on I/O, so CPU and
  memory read idle during a backlog and want to remove tasks; while
  pressure is above target this policy says no. A step policy has no vote,
  so CPU and memory removed each task it added (ADR
  `2026-11-09-job-wait-pressure-scales-by-target-tracking.md`). Pressure
  is 0 most of the time, which counts as ready to scale in, so CPU and
  memory decide scale-in then.
- **Overshoot.** Target tracking sizes scale-out as if the metric fell in
  proportion to tasks added. Wait time does not, so a burst can scale to
  the cap before pressure drops. Accepted; the cap bounds the cost.
- **Needs data.** With no data points the policy's alarms go
  `INSUFFICIENT_DATA` and it does not act until data returns. Every dev and
  prod task publishes once a minute, so that means publishing broke.
- **Stuck workers.** Workers that stop taking jobs make pressure climb, and
  scaling runs to the cap (24 prod, 6 dev) without helping.
  `jobs-backed-up` and `jobs-dead-letter` still page.

## Schema and migrations

Prisma migrations own the `pgboss` schema; pg-boss runs with
`migrate: false` and `start()` throws if the installed schema is not the
version it expects. After installing or upgrading `pg-boss`:

```bash
npm run migrate:pg-boss -w packages/gp-api
```

It writes `prisma/schema/migrations/<ts>_pg_boss_v<N>/migration.sql` from
pg-boss's own SQL. Do not edit it. Prisma only diffs the `public` schema, so
`migrate diff` ignores `pgboss`. Read the pg-boss release notes before an
upgrade.

## Tests

**Test a job at the edge, as you would a route.** Drive the real trigger,
let the real workers run inside the test app, and assert on outcomes:
database rows, Segment events, vendor calls. Never call the worker's service
method with a hand-built `JobRun`: that tests which method a worker happens
to call, and skips the schema, retries and fan-out.

`useTestService({ jobs: true })` starts the workers and gives the test
`service.jobs` (`src/test-service.ts`):

- `settle({ timeoutMs?, allowDeadLetters? })` waits until no job in our
  queues is queued, retrying or running, including jobs those jobs sent.
  It throws on a dead letter, naming the job, its data and its last error,
  unless `allowDeadLetters` is set; then it returns
  `{ deadLetters: [{ name, data, error }] }`. On a timeout (default 20s) it
  throws naming every unfinished job.
- `runSchedule(name, options?)` queues one run of a `SCHEDULES` entry
  exactly as its cron would, then `settle(options)`.

Event-driven work: call the route that sends the job, then settle
(`contactUploads/tests/contactUploadProcess.jobs.test.ts`):

```ts
await service.client.post(`/v1/contact-uploads/${uploadId}/uploaded`)
await service.jobs.settle()
const upload = await service.prisma.contactUpload.findUniqueOrThrow({
  where: { id: uploadId },
})
expect(upload.status).toBe(ContactUploadStatus.complete)
```

Scheduled work: seed the data, run the schedule, assert what it and its
fan-out did (`weeklyTasksDigestHandler.service.integration.test.ts` in
`campaigns/tasks/services/`). To pick the time it runs at, fake only
`Date`: `vi.useFakeTimers({ toFake: ['Date'], now })`.

```ts
const track = vi.spyOn(service.app.get(AnalyticsService), 'track')
track.mockResolvedValue({ event: 'tracked', userId: 'tracked' })
await service.jobs.runSchedule('weeklyTasksDigest')
expect(track).toHaveBeenCalledTimes(2) // one per eligible campaign
```

Failure: make a dependency fail with `vi.spyOn`, and assert both the dead
letter and that the rest of the work still happened:

```ts
track.mockImplementation(async (userId, event) => {
  if (userId === failing.userId) throw new Error('Segment down')
  return { event, userId: String(userId) }
})
const { deadLetters } = await service.jobs.runSchedule('weeklyTasksDigest', {
  allowDeadLetters: true,
})
expect(deadLetters).toEqual([
  {
    name: 'weeklyTasksDigestCampaign',
    data: { campaignId: failing.id, windowStart, windowEnd },
    error: 'Segment down',
  },
])
```

Under `NODE_ENV=test` a retry starts at once (no delay, no backoff), so a
job goes through every attempt to its dead letter in a few seconds.
Production keeps the backoff. The per-test reset empties `pgboss.job`,
dead letters included, so no job or dead letter reaches the next test.
It also releases every job still running (`releaseRunningForTest`): the
job's signal aborts and its worker is freed at once, as at the end of the
shutdown grace. A job one test left hanging then cannot hold its queue's
workers and time out the next test's `settle()`. The released handler's
result settles nothing and it does not retry. A handler that ignores its
signal keeps running in the background, so stop at `job.signal`.

A test app's workers wake the way production's do, on NOTIFY when a job
is sent, and otherwise poll only every 5 seconds. Polling every queue
every half second, four suites at once, saturated CI's Postgres and timed
out `settle()`. pg-boss sends no NOTIFY for a retry or a group's next job,
so under test a worker fetches again as soon as each job ends, and
`settle()` wakes the queues it is waiting on (`wakeWorkersForTest`). A
test that waits on a job some other way than `settle()` still sees a
retry start at once.

Don't:

- Call a worker's service method (`process(job)`, `sendCampaignDigest(job)`)
  with a hand-built `JobRun` to test what the job does. Existing tests that
  do, such as the direct
  `process()` calls in `contactUploads.routes.test.ts`, are a pattern to
  migrate when you next touch that file.
- Assert on `pgboss.job` rows instead of outcomes. Only tests of the job
  system itself (`jobs.test.ts`) read them.
- Wait with `app.get(JobsService).getSpy(name)`. It still works, but it
  waits on one job and misses what that job sent; prefer `settle()`.

Pure logic a worker uses (building an event's properties, grouping rows) can
still be unit-tested with mocks; that tests the logic, not the job. With `useTestService()` (workers off) a sent job
stays queued, and `service.jobs` throws, saying it needs `{ jobs: true }`.

Schedules never fire on their cron in tests (pg-boss's `schedule` is off);
`runSchedule()` is how a test runs one. `jobs.test.ts` drives the real cron
pass on a pg-boss `TestClock` with two instances, which is how to prove a
schedule change sends one job per occurrence.

Tests poll every half second with NOTIFY off, which hides how fast prod
workers pick up work. `jobs.drain.test.ts` boots a task with prod's NOTIFY
and polling settings, which is how to prove a change to how workers fetch.

## Gotchas

- Every gp-api process connected to a database works its queues. Pointing a
  local gp-api at the shared dev database makes your laptop a dev worker.
- Each task holds its own pg pool for pg-boss: 10 connections, 3 on
  previews, plus one held open for NOTIFY. Dev and prod tasks hold one
  more for the queue reporter lock.
- A running job holds no pool connection: one is borrowed to fetch it and
  again to complete it. However many workers a queue's `concurrency` spawns,
  they do not pin that many connections while their handlers run.
