import { UnauthorizedException } from '@nestjs/common'
import { NestFastifyApplication } from '@nestjs/platform-fastify'
import { Prisma, User } from './generated/prisma'
import axios, { AxiosInstance } from 'axios'
import { randomBytes } from 'crypto'
import http from 'node:http'
import { relative } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import jwt from 'jsonwebtoken'
import { Client } from 'pg'
import { afterAll, beforeAll, beforeEach, vi } from 'vitest'
import { bootstrap } from './app'
import {
  AUTH_PROVIDER_TOKEN,
  AuthProvider,
} from './authentication/interfaces/auth-provider.interface'
import './configrc'
import { PrismaService } from './prisma/prisma.service'
import {
  TEMPLATE_LOCK_KEY,
  TEST_POOL_LIMIT,
  templateDbName,
  testPostgresUri,
  withDatabase,
} from './test-postgres'
import { ElectionsService } from './elections/services/elections.service'
import { ElectionReadCacheInterceptor } from './elections/interceptors/electionReadCache.interceptor'
import { PositionsService } from './electionDb/positions/positions.service'
import { District } from './elections/types/elections.types'
import { JobsService } from './jobs/jobs.service'
import type { ScheduleName } from './jobs/jobs.registry'
import { EVENT_LOOP_REPLAY_PROBE_PATH } from './shared/test-utils/eventLoopReplay'
import { createRouteTestHeartbeat } from './shared/test-utils/routeTestHeartbeat'

export const TEST_CLERK_ID = 'user_test_123'

// The reset below is a few tens of milliseconds of work. This ceiling is here
// only to survive real pathology (a starved runner, a lock held by work that
// outlived the test that started it) — vitest's 10s default was tight enough
// that ordinary CI contention tripped it, and a tripped reset is what starts
// the cascade that `pendingReset` guards against.
const RESET_TIMEOUT_MS = 30_000

// Both the clone in beforeAll and the drop in afterAll contend with every
// other run on a shared server, and a tripped afterAll leaks the clone it was
// dropping — the one thing that keeps that server from accumulating a
// database per suite. vitest's 10s default already trips on a contended
// machine during a full-suite run. This is a ceiling for pathology, not a
// budget.
const HOOK_TIMEOUT_MS = 60_000

// Under vitest's 30s testTimeout, so a stuck job fails with settle()'s
// message, which names it, rather than a bare test timeout.
const SETTLE_TIMEOUT_MS = 20_000
const SETTLE_POLL_MS = 100

/**
 * Empty the test tables, then seed the one user the suite authenticates as.
 *
 * DELETE, not TRUNCATE. A test leaves a handful of rows, and TRUNCATE swaps
 * in a new relation file for every table it touches, which invalidates each
 * pooled connection's cached view of those tables and costs ~55ms a reset
 * plus slower queries after it. DELETE on 88 near-empty tables is ~5ms in one
 * round trip. Replica mode skips the foreign key checks, so order does not
 * matter; all test tables are emptied, so nothing is left dangling.
 */
const resetDatabase = async (
  prisma: PrismaService,
  tables: string[],
): Promise<User> => {
  // pgboss.job too, so a job one test queued never runs in the next. Its
  // queue rows stay: JobsService creates them once, at boot.
  await prisma.$executeRawUnsafe(
    `DO $$ BEGIN SET LOCAL session_replication_role = replica; ` +
      tables.map((table) => `DELETE FROM "public"."${table}";`).join(' ') +
      ` DELETE FROM "staff_agent_history"."archived_run";` +
      ` DELETE FROM "pgboss"."job"; END $$`,
  )

  return prisma.user.create({
    data: {
      id: 123,
      clerkId: TEST_CLERK_ID,
      email: 'tests@goodparty.org',
      firstName: 'Johnny',
      lastName: 'Goodparty',
    },
  })
}

export type JobsSettleOptions = {
  /** Default 20s, under vitest's 30s test timeout. */
  timeoutMs?: number
  /** Return dead letters instead of throwing on them. */
  allowDeadLetters?: boolean
}

export type DeadLetter = {
  /** The job's queue: a JOBS or SCHEDULES key. */
  name: string
  data: Prisma.JsonValue
  /** The last attempt's error message. */
  error: string | null
}

export type JobsSettleResult = { deadLetters: DeadLetter[] }

/** Needs `useTestService({ jobs: true })`. src/jobs/AGENTS.md § Tests. */
export type TestJobs = {
  /**
   * Wait until no job in any of our queues is queued, retrying or running,
   * so every job the test triggered, and every job those sent, has finished.
   * Throws on a timeout, naming what is still unfinished, and on any dead
   * letter in this test unless `allowDeadLetters` is set.
   */
  settle: (options?: JobsSettleOptions) => Promise<JobsSettleResult>
  /**
   * Run a schedule as if its cron came due: queue one run of it the way
   * pg-boss does, then settle(), so the run and its fan-out finish.
   */
  runSchedule: (
    name: ScheduleName,
    options?: JobsSettleOptions,
  ) => Promise<JobsSettleResult>
}

export type TestServiceContext = {
  /** A client targeting the test service. */
  client: AxiosInstance

  /** The NestJS application instance. */
  app: NestFastifyApplication

  /** The user currently logged in to the test service. */
  user: User

  /** A Prisma client instance. */
  prisma: PrismaService

  /** Run background jobs to completion. Needs `{ jobs: true }`. */
  jobs: TestJobs
}

/**
 * Provides an abstraction for testing the NestJS API via a test harness. Provides an
 * Axios client that can be used to make requests to the test service, which is backed
 * by a "real" Postgres database in Docker.
 *
 * @example
 * ```typescript
 * import { expect, test } from 'vitest'
 * import { useTestService } from './test-service'
 *
 * const service = useTestService()
 *
 * test('should fetch posts', async () => {
 *   const result = await service.client.get('/v1/posts')
 *   expect(result.status).toBe(200)
 * })
 * ```
 */
export type TestServiceOptions = {
  /**
   * Register the app's `@Cron`, `@Interval` and `@Timeout` jobs and let them
   * fire on real timers. Off by default, so no job writes rows mid-suite; a
   * test runs a job by calling its method on the service instead.
   */
  scheduler?: boolean
  /**
   * Start the pg-boss workers, so a job a test sends runs through its
   * worker (src/jobs/jobs.registry.ts). Off by default: sent jobs stay
   * queued. Wait for them with `service.jobs.settle()`, and run a schedule
   * with `service.jobs.runSchedule(name)` (src/jobs/AGENTS.md § Tests).
   */
  jobs?: boolean
}

export const useTestService = ({
  scheduler = false,
  jobs = false,
}: TestServiceOptions = {}): TestServiceContext => {
  let baseConnectionUri: string
  let app: NestFastifyApplication
  let client: AxiosInstance
  let user: User
  let uniqueDbName: string
  let tables: string[] = []
  const heartbeatLog = process.env.GP_API_ROUTE_HEARTBEAT_LOG
  let routeHeartbeat = heartbeatLog
    ? createRouteTestHeartbeat(heartbeatLog)
    : undefined

  // When a hook exceeds its timeout vitest rejects the hook's promise but
  // cannot cancel the queries already in flight, so an abandoned reset runs to
  // completion regardless. Unordered, its user insert lands after the NEXT
  // test's delete and every later test in the file dies on a duplicate id —
  // which is how one slow reset used to fail a whole file. Chaining keeps an
  // abandoned reset strictly ahead of its successor, so it costs one test.
  let pendingReset: Promise<unknown> = Promise.resolve()

  beforeAll(async () => {
    // Generate unique database name for this test suite. It's important to use unique
    // database names per suite to ensure that suites are isolated from each other.
    uniqueDbName = `test_db_${randomBytes(8).toString('hex')}`

    baseConnectionUri = await testPostgresUri()

    // Clone the schema template that globalSetup built once, rather than
    // replaying every migration here. The copy is a near-instant Postgres
    // operation, which is what keeps 60+ suites off a per-suite migration
    // replay against the one shared container.
    //
    // Held in shared mode against globalSetup's exclusive lock. Nothing
    // rebuilds a template in place any more, but globalSetup does sweep
    // superseded ones, and this is what stops a sweep dropping the template
    // this clone is reading.
    const admin = new Client({ connectionString: baseConnectionUri })
    await admin.connect()
    try {
      await admin.query(`SELECT pg_advisory_lock_shared(${TEMPLATE_LOCK_KEY})`)
      await admin.query(
        `CREATE DATABASE ${uniqueDbName} TEMPLATE ${templateDbName()}`,
      )
    } finally {
      await admin.query(
        `SELECT pg_advisory_unlock_shared(${TEMPLATE_LOCK_KEY})`,
      )
      await admin.end()
    }

    // One server serves every checkout on the machine, so the pool Prisma
    // would size itself (cores * 2 + 1 per worker) lets concurrent runs
    // exhaust max_connections.
    const cloneUri = withDatabase(baseConnectionUri, uniqueDbName)
    const databaseUrl = `${cloneUri}?connection_limit=${TEST_POOL_LIMIT}`
    // Set DATABASE_URL for Prisma with the unique database
    process.env.DATABASE_URL = databaseUrl

    // Read by AppModule's ScheduleModule factory during bootstrap.
    process.env.TEST_SCHEDULER = scheduler ? 'on' : 'off'
    // Read by JobsService during bootstrap.
    process.env.TEST_JOBS = jobs ? 'on' : 'off'

    // Constructing PrismaClient loads packages/gp-api/.env again, which CI
    // does not have. Drop what it adds, as test-file-cleanup.ts does on import.
    const envBeforeBoot = new Set(Object.keys(process.env))

    // Create NestJS application using the same bootstrap function as production
    app = await bootstrap({ loggingEnabled: false })

    for (const key of Object.keys(process.env)) {
      if (!envBeforeBoot.has(key)) delete process.env[key]
    }

    const authProvider = app.get<AuthProvider>(AUTH_PROVIDER_TOKEN)
    vi.spyOn(authProvider, 'verifySessionToken').mockImplementation(
      async (token: string) => {
        const decoded = jwt.verify(token, process.env.TRANSCRIPTION_SECRET!)
        const sub = typeof decoded === 'object' ? decoded.sub : undefined
        if (!sub) {
          throw new UnauthorizedException('Invalid test token')
        }
        return { externalUserId: sub }
      },
    )

    // Stub the two election lookups route tests reach through. These used to
    // be HTTP calls to election-api and are now in-process reads against the
    // election database, which no test has: ElectionDbService fails soft at
    // boot and `.instance` throws at query time, so without these every route
    // that resolves a district (door-knocking, phone-banking, outreach — 138
    // tests) would fail.
    //
    // Both are only reached when the org carries the corresponding id, so this
    // cannot manufacture a district for an org that has none — the "no
    // position/district" paths still resolve to null. The L2 fields are what
    // make VoterFileDownloadAccess.canDownload eligible, which is what the live
    // service used to return here. A suite needing specific data re-spies these
    // and its own mock wins.
    const electionsService = app.get(ElectionsService)
    vi.spyOn(electionsService, 'getDistrict').mockImplementation(
      (id: string): Promise<District> =>
        Promise.resolve({
          id,
          state: 'IL',
          L2DistrictType: 'City Council',
          L2DistrictName: 'District 1',
        }),
    )
    // Null rather than a synthetic position: the ids these suites invent do
    // not exist upstream, so "not found" is what the live service already gave
    // them, and callers fall back to campaign.details (normalizedOffice,
    // ballotLevel) accordingly. Manufacturing one here would silently take that
    // fallback away. Suites that need a real position stub it themselves.
    vi.spyOn(electionsService, 'getPositionById').mockResolvedValue(null)
    // PeopleDatasetService reads the position straight from PositionsService
    // for every org with serve-import-contacts on, which is every org here:
    // the placeholder Amplitude key turns flags on. A position with no
    // district, so the overlay gets the same no-district answer the stub
    // above gives ContactsService.
    vi.spyOn(app.get(PositionsService), 'getPositionById').mockImplementation(
      async ({ id }) => ({
        id,
        brPositionId: id,
        brDatabaseId: id,
        state: 'IL',
        level: null,
        isWinIcp: null,
        isServeIcp: null,
      }),
    )

    if (routeHeartbeat) {
      if (jobs)
        app.get(JobsService).observeRouteTestJobs(routeHeartbeat.startJob)
      app
        .getHttpAdapter()
        .getInstance()
        .addHook('onRequest', (req, reply, done) => {
          if (routeHeartbeat) {
            const template = req.routeOptions.url
            const route = template ? `${req.method} ${template}` : '<unmatched>'
            reply.raw.once('close', routeHeartbeat.startRequest(route))
          }
          done()
        })
    }

    if (
      process.env.EVENT_LOOP_REPLAY_LOG &&
      process.env.EVENT_LOOP_REPLAY_PROBE === '1'
    ) {
      app
        .getHttpAdapter()
        .getInstance()
        .get(EVENT_LOOP_REPLAY_PROBE_PATH, () => 'ok')
    }

    // Start the application on a random available port
    await app.listen({ port: 0, host: '127.0.0.1' })

    // Get the actual port the app is listening on
    const address = app.getHttpServer().address()
    const port =
      typeof address === 'string'
        ? 3000
        : // @ts-expect-error - address is not well-ttyped
          address.port

    // Create Axios client targeting the test server
    client = axios.create({
      baseURL: `http://127.0.0.1:${port}`,
      // We should frequently be testing for non-200 status codes. So, disable
      // automatic throwing on status codes, in favor of using explicit assertions
      // for success/failure in the test code.
      validateStatus: () => true,
      // A test that awaits a burst of identical requests opens one connection
      // each, and the kernel resets every connect past the listen backlog
      // (macOS clamps it to kern.ipc.somaxconn, 128). A 200-request wave then
      // fails with ECONNRESET before the app sees it, and the test reads that
      // as the route failing. Keep the client's concurrent connects under the
      // backlog so a burst measures the route, not the socket limit.
      httpAgent: new http.Agent({ keepAlive: true, maxSockets: 64 }),
    })

    // Add a user authentication token to every request
    client.interceptors.request.use((config) => {
      if (!config.headers.Authorization) {
        const authToken = jwt.sign(
          { sub: TEST_CLERK_ID, email: user.email },
          process.env.TRANSCRIPTION_SECRET!,
          { expiresIn: '1h' },
        )
        config.headers.Authorization = `Bearer ${authToken}`
      }
      return config
    })

    // Read once: the database is cloned from the template and never migrated
    // again, so the reset would otherwise re-ask for the same 88 names before
    // every single test. The retained reporting table is not product test data.
    tables = (
      await app.get(PrismaService).$queryRaw<Array<{ tablename: string }>>`
        SELECT tablename FROM pg_tables WHERE schemaname = 'public'
        AND tablename <> 'experiment_run'
      `
    ).map(({ tablename }) => tablename)
  }, HOOK_TIMEOUT_MS)

  beforeEach(async ({ task }) => {
    // The election read cache is keyed by URL alone, so a 200 the previous test
    // warmed would answer this test's identical URL from the previous test's
    // rows — a page read is asserted against rows this test just wrote.
    ElectionReadCacheInterceptor.clear()
    const reset = pendingReset
      .catch(() => undefined)
      .then(() => {
        // A handler the last test left running would otherwise keep its
        // queue's only worker busy, and fail this test's settle() too.
        if (jobs) app.get(JobsService).releaseRunningForTest()
        return resetDatabase(app.get(PrismaService), tables)
      })
    // Keep the chain itself settled, so one failed reset doesn't reject every
    // reset after it.
    pendingReset = reset.catch(() => undefined)
    user = await reset

    if (!routeHeartbeat) return
    const finish = routeHeartbeat.startTest(
      relative(process.cwd(), task.file.filepath),
      task.id,
    )
    return async () => {
      try {
        await finish()
      } catch (error) {
        console.warn(
          '[route-test heartbeat] Could not record measurement',
          error,
        )
        routeHeartbeat = undefined
        if (jobs) app.get(JobsService).observeRouteTestJobs()
      }
    }
  }, RESET_TIMEOUT_MS)

  afterAll(async () => {
    // Close the NestJS application
    if (app) {
      await app.close()
    }

    // Drop this suite's clone. Nothing else does, so a reused container
    // otherwise carries every database every suite ever created — a long-lived
    // local one had accumulated 248 — and autovacuum keeps working through all
    // of them, which is what leaves a "warm" container measurably slower to
    // test against than a fresh one. FORCE covers any connection app.close()
    // left behind.
    if (!baseConnectionUri) return
    const admin = new Client({ connectionString: baseConnectionUri })
    await admin.connect()
    try {
      await admin.query(`DROP DATABASE IF EXISTS ${uniqueDbName} WITH (FORCE)`)
    } finally {
      await admin.end()
    }
  }, HOOK_TIMEOUT_MS)

  const requireWorkers = () => {
    if (!jobs) {
      throw new Error(
        'service.jobs needs useTestService({ jobs: true }): without workers ' +
          'a sent job never runs',
      )
    }
  }

  const settle = async ({
    timeoutMs = SETTLE_TIMEOUT_MS,
    allowDeadLetters = false,
  }: JobsSettleOptions = {}): Promise<JobsSettleResult> => {
    requireWorkers()
    const prisma = app.get(PrismaService)
    // performance, not Date: a test may fake Date to move the schedule.
    const deadline = performance.now() + timeoutMs
    for (;;) {
      // A dead letter sits in its -dlq queue in state created forever: no
      // worker reads one. pg-boss's own __pgboss__ queues are not ours.
      const unfinished = await prisma.$queryRaw<
        Array<{ name: string; state: string; data: Prisma.JsonValue }>
      >`SELECT name, state::text, data FROM pgboss.job
        WHERE NOT starts_with(name, '__pgboss__')
          AND name NOT LIKE '%-dlq'
          AND state IN ('created', 'retry', 'active')
        ORDER BY created_on`
      if (unfinished.length === 0) break
      if (performance.now() > deadline) {
        throw new Error(
          `settle(): jobs still unfinished after ${timeoutMs}ms:\n` +
            unfinished
              .map(
                (job) =>
                  `- ${job.name} (${job.state}) ${JSON.stringify(job.data)}`,
              )
              .join('\n'),
        )
      }
      app
        .get(JobsService)
        .wakeWorkersForTest([...new Set(unfinished.map((job) => job.name))])
      // timers/promises: fake timers do not reach it.
      await sleep(SETTLE_POLL_MS)
    }
    // The per-test reset empties pgboss.job, so every dead letter here is
    // from this test.
    const deadLetters = await prisma.$queryRaw<DeadLetter[]>`
      SELECT source_name AS name, data,
        COALESCE(source_output->>'message', source_output::text) AS error
      FROM pgboss.job WHERE name LIKE '%-dlq' ORDER BY created_on`
    if (deadLetters.length > 0 && !allowDeadLetters) {
      throw new Error(
        `settle(): ${deadLetters.length} job(s) dead-lettered. Pass ` +
          '{ allowDeadLetters: true } if the test expects it:\n' +
          deadLetters
            .map(
              (letter) =>
                `- ${letter.name} ${JSON.stringify(letter.data)}: ` +
                `${letter.error}`,
            )
            .join('\n'),
      )
    }
    return { deadLetters }
  }

  const testJobs: TestJobs = {
    settle,
    runSchedule: async (name, options) => {
      requireWorkers()
      await app.get(JobsService).sendScheduleRunForTest(name)
      return settle(options)
    },
  }

  // Return the context object
  // Note: This object is returned immediately, but the actual values
  // (client, app, etc.) are populated in the before hook
  return {
    jobs: testJobs,

    get client() {
      return client
    },

    get app() {
      return app
    },

    get user() {
      return user
    },

    get prisma() {
      return app.get(PrismaService)
    },
  }
}
