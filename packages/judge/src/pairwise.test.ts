import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi, type TestContext } from 'vitest'
import axios from 'axios'
import { APICallError, LoadAPIKeyError } from 'ai'
import { DEFAULT_DIMENSIONS } from './grade'
import {
  definePairwiseAgentEvalSuite,
  MAX_RECHECKS,
  registerPairwiseSuite,
  type PairwiseReply,
  type PairwiseVitest,
} from './pairwise'
import { forgetStop } from './stop'
import { createPairwiseAgentEvalSuite } from './suite'
import { OUTPUT_EXCERPT_LIMIT, type Annotate } from './annotation'
import type { SuiteVerdict } from './stats'

const { generateObject, provision } = vi.hoisted(() => ({
  generateObject: vi.fn(),
  provision: vi.fn(),
}))
vi.mock('ai', async (importOriginal) => ({
  ...(await importOriginal<typeof import('ai')>()),
  generateObject,
}))
vi.mock('@goodparty_org/test-users', () => ({
  createTestUser: provision,
  // The arm renews its token through this when a run outlives it. Nothing here
  // outlives anything, so it hands back the token the user already has.
  renewTestUserToken: async (user: { token: string }) => user.token,
  vercelBypassHeaders: () => ({}),
}))

const definition = {
  mode: 'serve' as const,
  profile: {},
  cases: [
    { id: 'first', input: {} },
    { id: 'second', input: {} },
  ],
  run: async (_input: object, ctx: import('./suite').EvalContext) => {
    const result = await ctx.runAgent('fixture', {})
    if (result.error) throw new Error(result.error)
    return String(result.artifact)
  },
}

const collect = (
  env: NodeJS.ProcessEnv,
  cases: { id: string; input: object }[] = definition.cases,
  { keepStop = false } = {},
) => {
  // Each test is one invocation: a stop one test recorded must not leak into the
  // next, or every later suite would skip itself. A test that wants the second
  // suite of one invocation keeps it.
  if (!keepStop) forgetStop()
  const tests: { id: string; run: (context: TestContext) => Promise<void> }[] =
    []
  const meta: {
    pairwiseVerdict?: { message: string }
    pairwiseNotJudged?: { message: string }
    pairwiseArms?: { base: string[]; candidate: string[] }
    pairwiseVoid?: boolean
    pairwiseStopped?: { type: string; message: string }
  } = {}
  const hooks: { before?: () => Promise<void>; after?: () => Promise<void> } =
    {}
  const describe = vi.fn((_name: string, body: () => void) => body())
  const skip = vi.fn(describe.getMockImplementation())
  const globals = {
    describe: Object.assign(describe, { skip }),
    it: {
      concurrent: (id: string, run: (context: TestContext) => Promise<void>) =>
        tests.push({ id, run }),
    },
    beforeAll: (hook: () => Promise<void>) => {
      hooks.before = hook
    },
    afterAll: (hook: (_context: object, task: { meta: object }) => void) => {
      hooks.after = async () => hook({}, { meta })
    },
  } as unknown as PairwiseVitest
  for (const [key, value] of Object.entries(globals)) vi.stubGlobal(key, value)
  for (const key of [
    'JUDGE_BASE_URL',
    'JUDGE_CANDIDATE_URL',
    'JUDGE_REQUIRE_PAIRWISE',
    'JUDGE_MODEL',
    'CLERK_SECRET_KEY',
    'JUDGE_STOP_FILE',
  ])
    vi.stubEnv(key, env[key])
  registerPairwiseSuite(
    createPairwiseAgentEvalSuite('example', { ...definition, cases }),
    globals,
  )
  return { tests, hooks, skip, describe, meta }
}

afterEach(() => {
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
  vi.clearAllMocks()
})

const env = {
  JUDGE_BASE_URL: 'https://base.invalid',
  JUDGE_CANDIDATE_URL: 'https://candidate.invalid',
  JUDGE_MODEL: 'anthropic/example',
  CLERK_SECRET_KEY: 'fake',
}

it('registers pairwise suite definitions as skipped even with both URLs', () => {
  const skip = vi.fn((_name: string, body: () => void) => body())
  const register = vi.fn()
  vi.stubGlobal('describe', Object.assign(vi.fn(), { skip }))
  vi.stubGlobal('it', register)
  for (const [key, value] of Object.entries(env)) vi.stubEnv(key, value)
  definePairwiseAgentEvalSuite('example', definition)
  expect(skip).toHaveBeenCalledWith('example', expect.any(Function))
  expect(register.mock.calls.map(([id]) => id)).toEqual(['first', 'second'])
  expect(provision).not.toHaveBeenCalled()
})

describe('registerPairwiseSuite', () => {
  it('registers a skipped suite with a diagnostic when an arm is missing', () => {
    const log = vi.spyOn(console, 'info').mockImplementation(() => {})
    const { skip, tests, hooks } = collect({
      JUDGE_BASE_URL: env.JUDGE_BASE_URL,
    })
    expect(skip).toHaveBeenCalledOnce()
    expect(tests.map(({ id }) => id)).toEqual(['first', 'second'])
    expect(log).toHaveBeenCalledWith(
      expect.stringContaining('JUDGE_CANDIDATE_URL'),
    )
    expect(hooks.before).toBeUndefined()
  })

  it('fails before spending when an arm is required', async () => {
    const { hooks } = collect({
      ...env,
      JUDGE_BASE_URL: undefined,
      JUDGE_REQUIRE_PAIRWISE: 'true',
    })
    await expect(hooks.before?.()).rejects.toThrow('JUDGE_BASE_URL')
    expect(provision).not.toHaveBeenCalled()
  })

  it.each([
    ['base', 'WORSE'],
    ['candidate', 'BETTER'],
    ['tie', 'NO DIFFERENCE FOUND'],
    ['failure', "CAN'T JUDGE"],
  ] as const)(
    'grades %s through both orders and gates the suite as %s',
    async (winner, label) => {
      let users = 0
      const reasoning = `first\n${'a'.repeat(31)}`
      const fetch = vi.fn<typeof globalThis.fetch>(async (input) => {
        const request = new Request(input)
        const { hostname, pathname } = new URL(request.url)
        if (pathname === '/v1/version')
          return Response.json({ commit: `${hostname}-sha` })
        if (request.method === 'POST')
          return Response.json({ runId: `run-${users}` })
        if (!request.headers.has('x-organization-slug'))
          return Response.json({ message: 'Unauthorized' }, { status: 401 })
        return Response.json({
          status: winner === 'failure' ? 'failed' : 'completed',
          engine: 'fake-engine',
          artifact: hostname,
        })
      })
      const adapter = axios.defaults.adapter
      const axiosEnv = axios.defaults.env
      axios.defaults.adapter = 'fetch'
      axios.defaults.env = { ...axiosEnv, fetch }
      try {
        provision.mockImplementation(
          async ({ apiRoot }: { apiRoot: string }) => {
            const id = ++users
            return {
              client: axios.create({ baseURL: apiRoot }),
              clerkUserId: `user-${id}`,
              orgSlug: `org-${id}`,
            }
          },
        )
        generateObject.mockImplementation(
          async ({ prompt }: { prompt: string }) => ({
            object: {
              reasoning,
              // Slot A names whichever arm's host is in prompt A. A candidate
              // reaching the same arm in both orders is a confirmed change; a
              // model that always prefers slot A is a disagreement, and a
              // `tie` row reads no change at all.
              changes: Object.keys(DEFAULT_DIMENSIONS).map((criterion) => ({
                criterion,
                better:
                  winner === 'tie'
                    ? 'none'
                    : prompt.includes(`OUTPUT A\n${winner}.invalid`)
                      ? 'A'
                      : 'B',
                evidence: `${criterion}: A said one thing, B another`,
              })),
            },
            usage: { inputTokens: 1, outputTokens: 1 },
            finishReason: 'stop',
          }),
        )
        const { hooks, tests, meta } = collect(env)
        expect(tests.map(({ id }) => id)).toEqual(['first', 'second'])
        await hooks.before?.()
        const annotate = vi.fn<Annotate>()
        const context = {
          annotate,
          task: { meta: {} },
        } as unknown as TestContext
        const results = await Promise.allSettled(
          tests.map(({ run }) => run(context)),
        )
        expect(results.map(({ status }) => status)).toEqual(
          Array(2).fill(winner === 'failure' ? 'rejected' : 'fulfilled'),
        )
        // A case that regresses runs a second pass of three attempts.
        const runs = winner === 'base' ? 24 : 12
        expect(provision).toHaveBeenCalledTimes(runs)
        expect(generateObject).toHaveBeenCalledTimes(
          winner === 'failure' ? 0 : runs,
        )
        expect(
          annotate.mock.calls.filter(([, type]) => type === 'pairwise-run'),
        ).toHaveLength(runs)
        expect(annotate).toHaveBeenCalledWith(
          expect.stringContaining('fake-engine'),
          'pairwise-run',
        )
        // A reading is JSON the producer writes straight through, so a reader
        // gets the reasoning a grader wrote, not a version of it.
        const readings = annotate.mock.calls.filter(
          ([, type]) =>
            type === 'pairwise-order' || type === 'pairwise-decision',
        )
        if (winner !== 'failure') {
          expect(readings).toHaveLength((runs / 2) * 3)
          for (const [message] of readings)
            expect(() => JSON.parse(message)).not.toThrow()
          const orders = readings.filter(([, type]) => type.includes('order'))
          for (const [message] of orders)
            expect(JSON.parse(message).reasoning).toBe(reasoning)
        }
        if (label === 'WORSE' || label === "CAN'T JUDGE")
          await expect(hooks.after?.()).rejects.toThrow(label)
        else await expect(hooks.after?.()).resolves.toBeUndefined()
        const verdict = meta.pairwiseVerdict?.message
        expect(JSON.parse(String(verdict))).toMatchObject({ label })
        if (winner === 'tie')
          expect(JSON.parse(String(verdict))).toMatchObject({
            judged: 6,
            notJudged: 0,
            cases: [
              expect.objectContaining({ ties: 3 }),
              expect.objectContaining({ ties: 3 }),
            ],
          })
        expect(meta.pairwiseArms).toEqual({
          base: ['base.invalid-sha'],
          candidate: ['candidate.invalid-sha'],
        })
        expect(meta.pairwiseVoid).toBe(false)
        const notJudged = JSON.parse(String(meta.pairwiseNotJudged?.message))
        expect(notJudged).toHaveLength(winner === 'failure' ? 12 : 0)
        if (winner === 'failure')
          expect(notJudged[0]).toMatchObject({
            side: expect.stringMatching(/^(base|candidate)$/),
            runs: [{ runId: expect.stringMatching(/^run-/), status: 'failed' }],
            error: 'run failed',
          })
      } finally {
        axios.defaults.adapter = adapter
        axios.defaults.env = axiosEnv
      }
    },
  )

  it('keeps the not-judged list valid JSON when an error has a newline before a run ID', async () => {
    const runId = 'b5474767-7a55-4029-8b43-e720f85e53b8'
    const fetch = vi.fn<typeof globalThis.fetch>(async (input) => {
      const request = new Request(input)
      const { hostname, pathname } = new URL(request.url)
      if (pathname === '/v1/version')
        return Response.json({ commit: `${hostname}-sha` })
      if (request.method === 'POST') return Response.json({ runId })
      if (!request.headers.has('x-organization-slug'))
        return Response.json({ message: 'Unauthorized' }, { status: 401 })
      return Response.json({
        status: 'failed',
        error: `Agent run failed\n${'a'.repeat(31)}\n${runId}`,
      })
    })
    const adapter = axios.defaults.adapter
    const axiosEnv = axios.defaults.env
    axios.defaults.adapter = 'fetch'
    axios.defaults.env = { ...axiosEnv, fetch }
    try {
      provision.mockImplementation(
        async ({ apiRoot }: { apiRoot: string }) => ({
          client: axios.create({ baseURL: apiRoot }),
          clerkUserId: 'user',
          orgSlug: 'org',
        }),
      )
      const { hooks, tests, meta } = collect(env)
      await hooks.before?.()
      const context = {
        annotate: vi.fn<Annotate>(),
        task: { meta: {} },
      } as unknown as TestContext
      await Promise.allSettled(tests.map(({ run }) => run(context)))
      await hooks.after?.().catch(() => {})
      const notJudged = JSON.parse(String(meta.pairwiseNotJudged?.message))
      expect(notJudged[0].error).toContain(`\n${'a'.repeat(31)}\n${runId}`)
    } finally {
      axios.defaults.adapter = adapter
      axios.defaults.env = axiosEnv
    }
  })

  it('voids the suite and starts no more runs once the candidate changes', async () => {
    let pushed = false
    let candidateRuns = 0
    const fetch = vi.fn<typeof globalThis.fetch>(async (input) => {
      const request = new Request(input)
      const { hostname, pathname } = new URL(request.url)
      if (pathname === '/v1/version') {
        if (hostname !== 'candidate.invalid')
          return Response.json({ commit: 'base-sha' })
        return Response.json({ commit: pushed ? 'second-sha' : 'first-sha' })
      }
      if (request.method === 'POST') {
        if (hostname === 'candidate.invalid') candidateRuns += 1
        return Response.json({ runId: 'run' })
      }
      if (!request.headers.has('x-organization-slug'))
        return Response.json({ message: 'Unauthorized' }, { status: 401 })
      return Response.json({ status: 'completed', artifact: hostname })
    })
    const adapter = axios.defaults.adapter
    const axiosEnv = axios.defaults.env
    axios.defaults.adapter = 'fetch'
    axios.defaults.env = { ...axiosEnv, fetch }
    try {
      provision.mockImplementation(
        async ({ apiRoot }: { apiRoot: string }) => ({
          client: axios.create({ baseURL: apiRoot }),
          clerkUserId: 'user',
          orgSlug: 'org',
        }),
      )
      generateObject.mockResolvedValue({
        object: { reasoning: 'r', changes: [] },
        usage: { inputTokens: 1, outputTokens: 1 },
      })
      const { hooks, tests, meta } = collect(env)
      await hooks.before?.()
      pushed = true
      const context = {
        annotate: vi.fn<Annotate>(),
        task: { meta: {} },
      } as unknown as TestContext
      const [first] = tests
      await first?.run(context).catch(() => {})
      await hooks.after?.().catch(() => {})
      expect(candidateRuns).toBe(0)
      expect(meta.pairwiseArms?.candidate).toEqual(['first-sha', 'second-sha'])
      expect(meta.pairwiseVoid).toBe(true)
      await expect(hooks.after?.()).rejects.toThrow('example: VOID')
    } finally {
      axios.defaults.adapter = adapter
      axios.defaults.env = axiosEnv
    }
  })
})

type Winner = 'base' | 'candidate' | 'none'

// Fake arms behind axios's fetch adapter, and a fake grader. `commit` answers
// each arm's /v1/version, `failed` decides whether the nth agent run on that
// host fails, `artifact` is what a completed run on that host returns, and
// `winner` is the grader's reading for its nth call. Every count is read after
// the passes, which run one after another for a case.
const fakeArms = ({
  commit = (host) => `${host}-sha`,
  failed = () => false,
  artifact = (_run, host) => host,
  winner,
}: {
  commit?: (host: string) => string
  failed?: (run: number, host: string) => boolean
  artifact?: (run: number, host: string) => string | null
  winner: (call: number) => Winner
}) => {
  const runs: Record<string, number> = {}
  let calls = 0
  const fetch = vi.fn<typeof globalThis.fetch>(async (input) => {
    const request = new Request(input)
    const { hostname, pathname } = new URL(request.url)
    if (pathname === '/v1/version')
      return Response.json({ commit: commit(hostname) })
    if (request.method === 'POST') {
      runs[hostname] = (runs[hostname] ?? 0) + 1
      return Response.json({ runId: `run-${runs[hostname]}` })
    }
    if (!request.headers.has('x-organization-slug'))
      return Response.json({ message: 'Unauthorized' }, { status: 401 })
    const run = Number(pathname.split('-').at(-1))
    return Response.json({
      status: failed(run, hostname) ? 'failed' : 'completed',
      artifact: artifact(run, hostname),
    })
  })
  provision.mockImplementation(async ({ apiRoot }: { apiRoot: string }) => ({
    client: axios.create({ baseURL: apiRoot }),
    clerkUserId: 'user',
    orgSlug: 'org',
  }))
  generateObject.mockImplementation(async ({ prompt }: { prompt: string }) => {
    const side = winner(++calls)
    return {
      object: {
        reasoning: 'r',
        changes: Object.keys(DEFAULT_DIMENSIONS).map((criterion) => ({
          criterion,
          better:
            side === 'none' || criterion !== 'task_success'
              ? 'none'
              : prompt.includes(`OUTPUT A\n${side}.invalid`)
                ? 'A'
                : 'B',
          evidence: `${criterion}: A said one thing, B another`,
        })),
      },
      usage: { inputTokens: 1, outputTokens: 1 },
      finishReason: 'stop',
    }
  })
  const adapter = axios.defaults.adapter
  const axiosEnv = axios.defaults.env
  axios.defaults.adapter = 'fetch'
  axios.defaults.env = { ...axiosEnv, fetch }
  return {
    runs,
    calls: () => calls,
    restore: () => {
      axios.defaults.adapter = adapter
      axios.defaults.env = axiosEnv
    },
  }
}

const runSuite = async (
  cases: { id: string; input: object }[] = [{ id: 'first', input: {} }],
  overrides: NodeJS.ProcessEnv = {},
) => {
  const { hooks, tests, meta } = collect({ ...env, ...overrides }, cases)
  await hooks.before?.()
  const annotate = vi.fn<Annotate>()
  const context = {
    annotate,
    task: { meta: {} },
  } as unknown as TestContext
  const results = await Promise.allSettled(tests.map(({ run }) => run(context)))
  const after = await hooks.after?.().then(
    () => undefined,
    (error: Error) => error.message,
  )
  return {
    after,
    results,
    meta,
    annotate,
    verdict: JSON.parse(String(meta.pairwiseVerdict?.message)) as SuiteVerdict,
  }
}

// Two grading calls per attempt, three attempts per pass: a single case's
// first six calls are pass 1.
const PASS_ONE_CALLS = 6

describe('the replies', () => {
  it("keeps every attempt's whole output from both arms, and why an arm had none", async () => {
    const long = (host: string) =>
      `${host}\n${'x'.repeat(OUTPUT_EXCERPT_LIMIT + 1)}`
    const arms = fakeArms({
      winner: () => 'none',
      artifact: (_run, host) => long(host),
      failed: (run, host) => run === 2 && host === 'candidate.invalid',
    })
    try {
      const { hooks, tests } = collect(env, [{ id: 'first', input: {} }])
      await hooks.before?.()
      const annotate = vi.fn<Annotate>()
      const context = {
        annotate,
        task: { meta: {} },
      } as unknown as TestContext
      // The failed run leaves a pair unjudged, which fails the case; its
      // replies are kept all the same.
      await expect(tests[0]!.run(context)).rejects.toThrow()
      const { pairwiseReplies } = context.task.meta as {
        pairwiseReplies: PairwiseReply[]
      }
      const replies = [...pairwiseReplies].sort(
        (left, right) => left.attempt - right.attempt,
      )
      expect(replies.map(({ attempt }) => attempt)).toEqual([1, 2, 3])
      for (const { base } of replies)
        expect(base).toEqual({ output: long('base.invalid') })
      // Which attempt dispatched the candidate's second run is the
      // scheduler's call, so only the count is fixed.
      const candidates = replies.map(({ candidate }) => candidate)
      expect(
        candidates.filter(({ output }) => output === long('candidate.invalid')),
      ).toHaveLength(2)
      expect(
        candidates.filter(
          ({ output, error }) => output === undefined && error !== undefined,
        ),
      ).toHaveLength(1)
      // The annotation stays an excerpt; the meta is the whole reply.
      const runs = annotate.mock.calls.filter(
        ([, type]) => type === 'pairwise-run',
      )
      expect(runs).toHaveLength(6)
      for (const [message] of runs)
        expect(message).not.toContain('x'.repeat(OUTPUT_EXCERPT_LIMIT + 1))
    } finally {
      arms.restore()
    }
  })
})

describe('the re-check', () => {
  it('calls a regression that repeats on the same criterion WORSE, after 12 runs', async () => {
    const arms = fakeArms({ winner: () => 'base' })
    try {
      const { after, verdict } = await runSuite()
      expect(after).toBe('example: WORSE')
      expect(provision).toHaveBeenCalledTimes(12)
      expect(verdict.cases[0]?.recheck?.outcome).toBe('confirmed')
      expect(verdict.confirmed[0]?.attempts).toHaveLength(6)
      expect(verdict.judged).toBe(6)
      expect(verdict.notJudged).toBe(0)
    } finally {
      arms.restore()
    }
  })

  it('lists a regression that does not repeat as possible, not WORSE', async () => {
    const arms = fakeArms({
      winner: (call) => (call <= PASS_ONE_CALLS ? 'base' : 'none'),
    })
    try {
      const { after, verdict } = await runSuite()
      expect(after).toBeUndefined()
      expect(provision).toHaveBeenCalledTimes(12)
      expect(verdict.label).toBe('NO DIFFERENCE FOUND')
      expect(verdict.notJudged).toBe(0)
      expect(verdict.cases[0]?.recheck?.second).toMatchObject({
        judged: 3,
        ties: 3,
      })
      expect(verdict.possible).toEqual([
        expect.objectContaining({
          caseId: 'first',
          criterion: 'task_success',
          outcome: 'not_repeated',
        }),
      ])
    } finally {
      arms.restore()
    }
  })

  it('runs no second pass for a case that did not regress', async () => {
    const arms = fakeArms({ winner: () => 'candidate' })
    try {
      const { verdict } = await runSuite()
      expect(provision).toHaveBeenCalledTimes(6)
      expect(verdict.label).toBe('BETTER')
      expect(verdict.cases[0]?.recheck).toBeUndefined()
    } finally {
      arms.restore()
    }
  })

  it('re-checks at most four cases and lists the rest as over the cap', async () => {
    const arms = fakeArms({ winner: () => 'base' })
    try {
      const cases = Array.from({ length: MAX_RECHECKS + 1 }, (_, index) => ({
        id: `case-${index}`,
        input: {},
      }))
      const { verdict } = await runSuite(cases)
      expect(provision).toHaveBeenCalledTimes(MAX_RECHECKS * 12 + 6)
      expect(verdict.label).toBe('WORSE')
      const capped = verdict.cases.filter(
        ({ recheck }) => recheck?.reason === 'over_cap',
      )
      expect(capped).toHaveLength(1)
      expect(capped[0]?.possible[0]).toMatchObject({
        outcome: 'not_rechecked',
        reason: 'over_cap',
      })
    } finally {
      arms.restore()
    }
  })

  it('starts no second pass when the base changed after pass 1', async () => {
    let calls = () => 0
    const arms = fakeArms({
      commit: (host) =>
        host === 'base.invalid' && calls() >= PASS_ONE_CALLS
          ? 'base-after'
          : `${host}-sha`,
      winner: () => 'base',
    })
    calls = arms.calls
    try {
      const { after, verdict, meta } = await runSuite()
      expect(provision).toHaveBeenCalledTimes(6)
      expect(after).toBe("example: CAN'T JUDGE")
      expect(verdict.cases[0]?.recheck).toEqual({
        outcome: 'not_rechecked',
        reason: 'base_changed',
      })
      expect(meta.pairwiseArms?.base).toEqual([
        'base.invalid-sha',
        'base-after',
      ])
    } finally {
      arms.restore()
    }
  })

  it('starts no second pass, and voids the suite, when the candidate changed after pass 1', async () => {
    let calls = () => 0
    const arms = fakeArms({
      commit: (host) =>
        host === 'candidate.invalid' && calls() >= PASS_ONE_CALLS
          ? 'candidate-after'
          : `${host}-sha`,
      winner: () => 'base',
    })
    calls = arms.calls
    try {
      const { after, verdict, meta } = await runSuite()
      expect(arms.runs['candidate.invalid']).toBe(3)
      expect(provision).toHaveBeenCalledTimes(6)
      expect(verdict.cases[0]?.recheck?.reason).toBe('candidate_changed')
      expect(meta.pairwiseVoid).toBe(true)
      expect(after).toBe('example: VOID')
    } finally {
      arms.restore()
    }
  })

  it("is CAN'T JUDGE when every arm run in pass 2 fails", async () => {
    const arms = fakeArms({
      failed: (run) => run > 3,
      winner: () => 'base',
    })
    try {
      const { after, verdict } = await runSuite()
      expect(provision).toHaveBeenCalledTimes(12)
      expect(generateObject).toHaveBeenCalledTimes(PASS_ONE_CALLS)
      expect(after).toBe("example: CAN'T JUDGE")
      expect(verdict.cases[0]?.recheck).toMatchObject({
        outcome: 'not_rechecked',
        reason: 'unjudged_pairs',
      })
      expect(verdict.possible).toHaveLength(1)
      expect(verdict.judged).toBe(3)
      expect(verdict.notJudged).toBe(3)
    } finally {
      arms.restore()
    }
  })
})

describe('unjudged pairs', () => {
  it.each([
    [1, 'base', 'run failed'],
    [1, 'candidate', 'Agent run completed without an artifact'],
    [1, 'grader', 'grading unavailable'],
    [2, 'base', 'run failed'],
    [2, 'candidate', 'The suite returned a blank string'],
    [2, 'grader', 'grading unavailable'],
  ] as const)(
    'fails pass %i when %s leaves a pair unjudged',
    async (pass, side, error) => {
      const firstAttempt = pass === 1 ? 1 : 4
      const arms = fakeArms({
        failed: (run, host) =>
          side === 'base' && host === 'base.invalid' && run === firstAttempt,
        artifact: (run, host) => {
          if (
            side === 'candidate' &&
            host === 'candidate.invalid' &&
            run === firstAttempt
          )
            return pass === 1 ? null : ' \n '
          return host
        },
        winner: (call) => {
          if (side === 'grader' && call === 2 * firstAttempt)
            throw new Error(error)
          return 'base'
        },
      })
      try {
        const { after, results, meta, verdict } = await runSuite()
        expect(provision).toHaveBeenCalledTimes(pass * 6)
        expect(after).toBe("example: CAN'T JUDGE")
        expect(verdict).toMatchObject({
          label: "CAN'T JUDGE",
          judged: pass * 3 - 1,
          notJudged: 1,
          confirmed: [],
        })
        expect(verdict.stopped).toBeUndefined()
        expect(verdict.cases[0]?.recheck).toMatchObject({
          outcome: 'not_rechecked',
          reason: 'unjudged_pairs',
        })
        const diagnostics = JSON.parse(String(meta.pairwiseNotJudged?.message))
        expect(diagnostics).toEqual([
          expect.objectContaining({
            caseId: 'first',
            side,
            error: expect.stringContaining(error),
          }),
        ])
        const attempt = diagnostics[0].attempt
        expect(attempt).toBeGreaterThanOrEqual(firstAttempt)
        expect(attempt).toBeLessThan(firstAttempt + 3)
        expect(results).toEqual([
          {
            status: 'rejected',
            reason: expect.objectContaining({
              message: expect.stringContaining(
                `case first: attempt ${attempt} (${side})`,
              ),
            }),
          },
        ])
      } finally {
        arms.restore()
      }
    },
  )
})

describe('a grading call that recovers on retry', () => {
  it("judges the pair, so the suite is not CAN'T JUDGE", async () => {
    const arms = fakeArms({
      winner: (call) => {
        // The provider's own header asks for no wait, so the test spends none.
        if (call === 1)
          throw new APICallError({
            message: 'rate_limit_error',
            url: 'https://provider.invalid',
            requestBodyValues: {},
            statusCode: 429,
            responseHeaders: { 'retry-after-ms': '0' },
          })
        return 'none'
      },
    })
    try {
      const { after, meta, annotate, verdict } = await runSuite()
      expect(after).toBeUndefined()
      expect(generateObject).toHaveBeenCalledTimes(PASS_ONE_CALLS + 1)
      expect(verdict).toMatchObject({
        label: 'NO DIFFERENCE FOUND',
        judged: 3,
        notJudged: 0,
      })
      expect(JSON.parse(String(meta.pairwiseNotJudged?.message))).toEqual([])
      const orders = annotate.mock.calls
        .filter(([, type]) => type === 'pairwise-order')
        .map(([message]) => JSON.parse(message))
      expect(orders).toHaveLength(PASS_ONE_CALLS)
      expect(orders.map(({ tries }) => tries).sort()).toEqual([
        1, 1, 1, 1, 1, 2,
      ])
      for (const order of orders)
        expect(order).toMatchObject({
          finishReason: 'stop',
          usage: { inputTokens: 1, outputTokens: 1 },
        })
    } finally {
      arms.restore()
    }
  })

  it('keeps every failed try of a grading that never recovers', async () => {
    const arms = fakeArms({
      winner: () => {
        throw new APICallError({
          message: 'rate_limit_error',
          url: 'https://provider.invalid',
          requestBodyValues: {},
          statusCode: 429,
          responseHeaders: { 'retry-after-ms': '0' },
        })
      },
    })
    try {
      const { after, meta } = await runSuite()
      expect(after).toContain("example: CAN'T JUDGE")
      const notJudged = JSON.parse(String(meta.pairwiseNotJudged?.message))
      expect(notJudged).toHaveLength(3)
      for (const attempt of notJudged)
        expect(attempt).toMatchObject({
          side: 'grader',
          failedTries: Array(3).fill({ failure: 'rate_limited' }),
        })
    } finally {
      arms.restore()
    }
  })
})

// A grader whose every call fails the way a refused credential does: the AI
// SDK's own error, with no provider message carried through.
const refused = () =>
  generateObject.mockRejectedValue(
    new LoadAPIKeyError({ message: 'ANTHROPIC_API_KEY is not set' }),
  )

describe('a run that stops at a configuration failure', () => {
  it("is CAN'T JUDGE, and re-checks nothing, when the grader refuses credentials", async () => {
    const arms = fakeArms({ winner: () => 'base' })
    refused()
    try {
      const cases = [
        { id: 'first', input: {} },
        { id: 'second', input: {} },
      ]
      const { after, verdict, meta } = await runSuite(cases)
      expect(after).toContain("example: CAN'T JUDGE")
      expect(after).toContain('the grader could not load its provider API key')
      expect(verdict.label).toBe("CAN'T JUDGE")
      expect(verdict.judged).toBe(0)
      expect(verdict.stopped).toMatchObject({
        side: 'grader',
        caseId: expect.stringMatching(/^(first|second)$/),
        reason: 'the grader could not load its provider API key',
      })
      expect(meta.pairwiseStopped).toMatchObject({ type: 'pairwise-stopped' })
      // A re-check would spend twice on the same refusal, and a stopped run's
      // readings decide nothing anyway.
      expect(verdict.cases.every(({ recheck }) => recheck === undefined)).toBe(
        true,
      )
    } finally {
      arms.restore()
    }
  })

  it('stops on a provider refusal that arrives through the real generateObject', async () => {
    const arms = fakeArms({ winner: () => 'base' })
    // The model layer itself refuses, the way an unmapped or revoked key does.
    // `generateObject` does not retry a 401 (only a retryable provider error is
    // retried), so the refusal reaches the judge as the SDK's own error.
    generateObject.mockRejectedValue(
      new APICallError({
        message: 'invalid x-api-key: sk-ant-should-not-be-printed',
        url: 'https://api.anthropic.test/v1/messages',
        requestBodyValues: { messages: 'the case input' },
        statusCode: 401,
        isRetryable: false,
      }),
    )
    try {
      const { after, verdict } = await runSuite([
        { id: 'first', input: {} },
        { id: 'second', input: {} },
      ])
      expect(after).toContain("example: CAN'T JUDGE")
      expect(verdict.stopped?.side).toBe('grader')
      expect(verdict.stopped?.reason).toBe(
        "the grader's provider refused its credentials (401)",
      )
      expect(after).not.toContain('sk-ant-should-not-be-printed')
      expect(after).not.toContain('the case input')
    } finally {
      arms.restore()
    }
  })

  it('names the record store, not the credential, in the failure it surfaces', async () => {
    const arms = fakeArms({ winner: () => 'base' })
    generateObject.mockRejectedValue(
      new APICallError({
        message: 'invalid x-api-key: sk-ant-secret-value',
        url: 'https://api.anthropic.test/v1/messages',
        requestBodyValues: { model: 'x', messages: 'case input here' },
        statusCode: 401,
        isRetryable: false,
      }),
    )
    try {
      const { after, verdict } = await runSuite()
      expect(after).not.toContain('sk-ant-secret-value')
      expect(after).not.toContain('case input here')
      expect(after).not.toContain('api.anthropic.test')
      expect(verdict.stopped?.reason).toBe(
        "the grader's provider refused its credentials (401)",
      )
    } finally {
      arms.restore()
    }
  })

  it("is CAN'T JUDGE when a case judged no pair, and starts no later case", async () => {
    const arms = fakeArms({ failed: () => true, winner: () => 'base' })
    try {
      const cases = [
        { id: 'first', input: {} },
        { id: 'second', input: {} },
      ]
      const { after, verdict } = await runSuite(cases)
      expect(after).toContain("example: CAN'T JUDGE")
      expect(verdict.stopped).toMatchObject({
        side: 'suite',
        caseId: 'first',
        reason:
          'no pair could be judged for this case (the base failed to answer, the candidate failed to answer)',
      })
      // No grading call: there was no pair to grade.
      expect(generateObject).not.toHaveBeenCalled()
      // Both cases had already dispatched their arms when the first one finished
      // with nothing to judge, so both are reported and neither is graded.
      expect(verdict.cases.map(({ caseId }) => caseId)).toEqual([
        'first',
        'second',
      ])
      expect(verdict.cases.every(({ judged }) => judged === 0)).toBe(true)
    } finally {
      arms.restore()
    }
  })

  it('records the stop so the next file of the same invocation starts nothing', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'judge-stop-'))
    try {
      const stopFile = join(dir, 'stop.json')
      const arms = fakeArms({ winner: () => 'base' })
      refused()
      const first = await runSuite([{ id: 'first', input: {} }], {
        JUDGE_STOP_FILE: stopFile,
      })
      expect(first.after).toContain("CAN'T JUDGE")
      expect(JSON.parse(readFileSync(stopFile, 'utf8'))).toMatchObject({
        side: 'grader',
      })
      arms.restore()

      const next = fakeArms({ winner: () => 'base' })
      try {
        vi.clearAllMocks()
        const { hooks, tests, meta } = collect(
          { ...env, JUDGE_STOP_FILE: stopFile },
          [{ id: 'later', input: {} }],
        )
        // The inherited stop is a real failure in this file, not a skip: its
        // exit code has to speak for the shard that ran it.
        await expect(hooks.before?.()).rejects.toThrow("CAN'T JUDGE")
        const context = {
          annotate: vi.fn<Annotate>(),
          task: { meta: {} },
        } as unknown as TestContext
        await Promise.allSettled(tests.map(({ run }) => run(context)))
        await hooks.after?.().catch(() => {})
        expect(provision).not.toHaveBeenCalled()
        expect(next.calls()).toBe(0)
        expect(JSON.parse(String(meta.pairwiseVerdict?.message))).toMatchObject(
          { label: "CAN'T JUDGE", stopped: { side: 'grader' } },
        )
        expect(meta.pairwiseStopped).toMatchObject({ type: 'pairwise-stopped' })
      } finally {
        next.restore()
      }
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('keeps grading the rest of the suite when a case renders WORSE', async () => {
    const arms = fakeArms({ winner: () => 'base' })
    try {
      const cases = [
        { id: 'first', input: {} },
        { id: 'second', input: {} },
      ]
      const { verdict, after } = await runSuite(cases)
      // A regression is a real finding: every case runs and every flagged case
      // is re-checked before the ordinary gate decides.
      expect(verdict.label).toBe('WORSE')
      expect(verdict.stopped).toBeUndefined()
      expect(verdict.cases).toHaveLength(2)
      expect(after).toBe('example: WORSE')
    } finally {
      arms.restore()
    }
  })

  it('keeps grading later cases but fails a suite with partial coverage', async () => {
    // Both arms fail in the same attempt, so it counts as one missing pair.
    const arms = fakeArms({ failed: (run) => run === 1, winner: () => 'none' })
    try {
      const cases = [
        { id: 'first', input: {} },
        { id: 'second', input: {} },
      ]
      const { after, verdict, meta } = await runSuite(cases)
      expect(verdict.stopped).toBeUndefined()
      expect(verdict.cases).toHaveLength(2)
      expect(after).toBe("example: CAN'T JUDGE")
      expect(verdict.notJudged).toBe(1)
      expect(JSON.parse(String(meta.pairwiseNotJudged?.message))).toHaveLength(
        2,
      )
    } finally {
      arms.restore()
    }
  })

  it('does not stop on a retryable provider error while the case still judged pairs', async () => {
    const arms = fakeArms({ winner: () => 'none' })
    // One grading call fails after the SDK handled retries. The suite fails but
    // the invocation keeps grading other cases.
    let calls = 0
    generateObject.mockImplementation(async () => {
      calls += 1
      if (calls === 2)
        throw new APICallError({
          message: 'Overloaded',
          url: 'https://api.anthropic.test/v1/messages',
          requestBodyValues: {},
          statusCode: 529,
          isRetryable: true,
        })
      return {
        object: {
          reasoning: 'r',
          changes: Object.keys(DEFAULT_DIMENSIONS).map((criterion) => ({
            criterion,
            better: 'none',
            evidence: 'nothing material differs',
          })),
        },
        usage: { inputTokens: 1, outputTokens: 1 },
      }
    })
    try {
      const cases = [
        { id: 'first', input: {} },
        { id: 'second', input: {} },
      ]
      const { after, verdict } = await runSuite(cases)
      expect(verdict.stopped).toBeUndefined()
      expect(verdict.cases).toHaveLength(2)
      expect(after).toBe("example: CAN'T JUDGE")
      expect(verdict.label).toBe("CAN'T JUDGE")
      expect(verdict.notJudged).toBe(1)
    } finally {
      arms.restore()
    }
  })

  it('registers the next suite of the same invocation without starting anything', async () => {
    const arms = fakeArms({ winner: () => 'base' })
    refused()
    try {
      await runSuite([{ id: 'first', input: {} }])
      arms.restore()
      // The refusal is one process fact, not one suite's: the second suite of
      // the same invocation begins with the reason already recorded.
      vi.clearAllMocks()
      const next = fakeArms({ winner: () => 'base' })
      try {
        // No stop file: this is the in-process guard, for a worker running more
        // than one suite file.
        const { hooks, tests } = collect(env, [{ id: 'later', input: {} }], {
          keepStop: true,
        })
        // The hook fails, which is what makes the suite's exit code speak for
        // the invocation, and it spends nothing.
        await expect(hooks.before?.()).rejects.toThrow("CAN'T JUDGE")
        expect(tests.map(({ id }) => id)).toEqual(['later'])
        expect(provision).not.toHaveBeenCalled()
        expect(next.calls()).toBe(0)
      } finally {
        next.restore()
      }
    } finally {
      arms.restore()
    }
  })
})
