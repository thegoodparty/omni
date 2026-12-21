# Testing

## Conventions (all TypeScript packages)

- **Vitest**, not Jest. gp-api uses the SWC transform (required for NestJS decorator
  metadata).
- Test files are named **`*.test.ts`** — never `.spec.ts`, never `import 'node:test'`.
- Tests load `.env.test`; mocks are cleared between tests.

## What to test through, and what to test directly

For code that sits behind an HTTP route — controllers and the services they depend on
— **drive tests through the API using the project's test harness, not direct
instantiation with mocks.** Test the interface, not the unit. In gp-api that harness
is `useTestService()`, which boots the real app against a Postgres container and
exercises the full request pipeline.

A test at the interface checks what a caller actually sees, and it stays valid when
everything behind the route is refactored. A test that builds a controller or service
with mocks pins today's internal wiring and breaks on the next refactor.

The same goes for background work. Drive the trigger (the route that sends a
job, or the schedule), let the real workers run inside the test app, and
assert on outcomes, not on which method a worker calls. In gp-api that is
`useTestService({ jobs: true })` with `service.jobs.settle()` and
`runSchedule()`; see `packages/gp-api/src/jobs/AGENTS.md` § Tests.

Testing detailed behavior inside a service directly is fine, for example many cases
of one method that would each need heavy route setup. In gp-api, call the method on
the booted app so the database stays real. Pure logic with no API surface (utilities,
parsers, formatters, date projections, etc.) is fine to test directly too. Worked
examples live in `packages/gp-api/docs/writing-tests.md`.

## Never test a config file by reading it

Do not write a test that reads a GitHub workflow, YAML, Dockerfile, or other
config or source file as text and asserts on its contents (`toContain`, regex,
a parsed shape). Such a test only repeats the file back at itself. It fails when
someone edits the file on purpose and passes when the file is broken. Never test
GitHub workflows this way. If a workflow calls a script with real logic, test the
script directly. If a rule needs enforcing across workflows (pinned actions,
permissions), use a linter in CI such as `actionlint` or `zizmor`.

## Running

```bash
npm run test -w gp-api                                  # vitest for a package
npm run verify -w gp-api                                # lint + tsc --noEmit + vitest (the gate)
npx vitest run packages/gp-api/src/path/to/file.test.ts # single file
npx vitest run --testNamePattern "name"                 # by test name
```

### gp-api route-test heartbeat

Every gp-api test shard measures the largest gap in a 10 ms heartbeat for
tests using `useTestService()`. The shard summary reports HTTP route templates
and pg-boss job names that overlapped that exact gap. Overlap is context:
the work may have caused the gap, waited on I/O, or been delayed by another
task. HTTP timing starts at the application request hook, so it cannot see
how long bytes waited before the hook ran. The final partial interval still
counts when a test ends before the timer fires.

The 250 ms budget is advisory. The instrumentation runs after the harness
resets the database and requires no new run or opt-in by individual tests.
Each shard retains a JSON artifact for 30 days with flagged and unflagged
measurements and run metadata. The report identifies tests by source file and
Vitest task ID; parameter values in runtime-generated titles are excluded.
Missing measurements and a failed test step are distinct from a run with no
flags. A test that never returns may not emit a measurement; the focused
replay below keeps its separate watchdog. Locally,
set `GP_API_ROUTE_HEARTBEAT_LOG` to a fresh absolute file path before running
tests, then run
`node packages/gp-api/scripts/report-route-test-heartbeat.mjs` with the same
environment variable to summarize the results. Set `GP_API_ROUTE_HEARTBEAT_REPORT`
to an absolute path to retain the JSON report locally. Set
`GP_API_ROUTE_HEARTBEAT_DIAGNOSTICS=1` for a targeted run to collect same-thread
CPU time and GC overlap for the worst gap.

### gp-api event-loop replay

Shard 1 of `gp-api` CI reports the longest gap in a 10 ms heartbeat during
the statewide Civic Panel route tests, a 61 MB synthetic Peerly parser replay,
and a real scheduled Peerly sweep with synthetic replies and opt-outs. Both
Peerly fixtures receive the report over loopback HTTP. The advisory step leaves
the required status unchanged. It reports gaps over 250 ms, workload duration,
test correctness, missing measurements, and setup, workload, or teardown timeouts
separately. Each invocation has a 90-second external watchdog, so a stalled
worker cannot prevent its own timeout from running.

The focused replay also reports same-thread CPU time and GC during the
workload. A separate process sends requests over a warmed loopback connection
and measures time to first byte (including wait before the server's request
hook) and to response completion. The report separates these from sender
scheduling delay, skipped sends and timeouts. Keep the probe in focused runs;
it adds traffic and is not a replacement for the heartbeat.

Run `node packages/gp-api/scripts/event-loop-replay.mjs --controls` to compare
400 ms of synchronous work with an asynchronous wait of the same duration.
Run `node packages/gp-api/scripts/event-loop-replay.mjs --pdf` to measure the
public briefing PDF route with a 33-item synthetic agenda. It compares a
warmed missing-row request with the first and repeat render and reports time
spent on artifact preparation, layout and finalization. The fixture is a
representative workload for diagnosis, not a maximum document size.

On macOS or Linux, run `node packages/gp-api/scripts/event-loop-replay.mjs`
after setting up gp-api for tests. Add `--eager` to run the diagnostic with
prebuffered Peerly chunks instead. Historical validation used Civic Panel at
`4ad69bbaed` and Peerly before #2968 at `92faaf116a`.

The Peerly CDR stream yields before parsing its next 64 KiB batch so even
prebuffered outbound rows leave room for other tasks. The existing total-byte
cap and row validation still apply.

For a focused local CDR diagnostic, set `EVENT_LOOP_REPLAY_PEERLY_NEAR_CAP=1`
and `EVENT_LOOP_REPLAY_LOG` to a fresh absolute path, then run
`peerlyJobResults.service.test.ts` filtered to `replays a 450 MiB Peerly report`.
This uses the same synthetic rows at 90% of the streaming cap. It is a stress
case, not a production report size estimate.

### Workload-sensitive routes and jobs

Use the smallest realistic synthetic fixture that reliably reproduces the
historical regression on PR runners. Exercise the actual route or job and the
expensive phase (for example, stream the report rather than mocking parsed
rows), and assert correctness at the caller's boundary. Record the fixture's
workload size and delivery shape. When the largest workload we intend to
support is too costly for PRs, exercise it separately in a controlled run.

Keep the shared heartbeat advisory. Before considering an individual replay
as a gate, collect at least two normal CI weeks and 50 eligible first attempts
for that replay, with headroom below 250 ms, zero unexplained would-blocks,
visible setup failures and missing data, and a positive control that still
reproduces the regression. Use the raw gap for the flag; CPU, GC, and request
latency can explain the result but do not remove a flag.

To measure the shared heartbeat's CI cost, compare the same shard on the
same runner and commit with and without the heartbeat. Start both arms from
the same module and test-ordering caches and alternate which runs first
across shards. Count the report and replay steps separately from test time.

## Agent evals

See [Writing agent evals](agent-evals.md) for known-answer and pairwise suites.

## E2E (Playwright)

gp-webapp's suite runs against a deployed Vercel preview; how to write and run
it is `packages/gp-webapp/e2e-tests/AGENTS.md`. Its config blocks service
workers in every browser (`serviceWorkers: 'block'`). With the worker on, each
fresh browser downloads the worker's precache from the preview, and the worker
fetches same-origin GETs itself, where `page.route` stubs never see them. A
spec that tests the worker's own behavior opts back in with
`test.use({ serviceWorkers: 'allow' })`.

## Docker for testcontainers (OrbStack, macOS)

`useTestService()` suites need Docker. Under OrbStack two exports are required, and
**non-interactive shells — agent shells, subagent shells, anything that isn't a
login shell — never inherit them**:

```bash
export PATH="$HOME/.orbstack/bin:$PATH"
export DOCKER_HOST="unix://$HOME/.orbstack/run/docker.sock"
```

The `docker` CLI lives in `~/.orbstack/bin`, and OrbStack has no
`/var/run/docker.sock` — testcontainers-node cannot resolve the OrbStack docker
context on its own.

Without them, docker and testcontainers **hang for minutes instead of failing
fast**, so an agent run just burns its watchdog timeout with no error to read.
Other symptoms: `Could not find a working container runtime strategy`, or
`docker info` reporting a missing socket. The same hang shows up after the machine
sleeps. **Don't restart OrbStack** — it is already running and `orb start` will
say so; exporting `DOCKER_HOST` fixes it immediately.

## Running without a Docker socket

Where testcontainers cannot run at all — an ECS Fargate task, for example —
point `OMNI_TEST_POSTGRES_URL` at a Postgres started alongside the tests and
gp-api's harness will use it instead of starting its
own. It has to be loopback and its maintenance database has to be named
`postgres`; anything else throws instead of silently falling back. Details and
the flags that server needs: `packages/gp-api/AGENTS.md` § Verify.

### In gp-pi

gp-pi's sandbox has no Docker socket either. From the host, give the instance a
test database once:

```bash
scripts/gp-pi-testdb.sh [gp-pi instance]
```

It starts the harness's Postgres as a `gp-pi sidecar` on the sandbox's own
loopback, and gp-pi re-creates it after the instance restarts. Then, inside the
sandbox:

```bash
export OMNI_TEST_POSTGRES_URL=postgresql://test_user:test_password@127.0.0.1:55432/postgres
```

If the harness says that address is unreachable, the engineer re-runs the
script on the host; an agent inside cannot.

`ECONNREFUSED 127.0.0.1:5432` is a different failure — that suite wants a _local_
Postgres, not a testcontainer.
