import axios from 'axios'
import { APICallError } from 'ai'
import { afterEach, describe, expect, it, vi, type TestContext } from 'vitest'
import type { Annotate } from './annotation'
import {
  definePairwiseAgentEvalSuite,
  MAX_RECHECKS,
  registerPairwiseSuite,
  type PairwiseGrading,
  type PairwiseVitest,
} from './pairwise'
import type { SuiteVerdict } from './stats'
import { createPairwiseAgentEvalSuite, type EvalCase } from './suite'

const { generateText, provision } = vi.hoisted(() => ({
  generateText: vi.fn(),
  provision: vi.fn(),
}))
vi.mock('ai', async (importOriginal) => ({
  ...(await importOriginal<typeof import('ai')>()),
  generateText,
}))
vi.mock('@goodparty_org/test-users', () => ({
  createTestUser: provision,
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
  cases: EvalCase<object>[] = definition.cases,
) => {
  const tests: { id: string; run: (context: TestContext) => Promise<void> }[] =
    []
  const meta: Record<string, unknown> = {}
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
    'JUDGE_WEB_SEARCH',
  ])
    vi.stubEnv(key, env[key])
  registerPairwiseSuite(
    createPairwiseAgentEvalSuite('example', { ...definition, cases }),
    globals,
  )
  return { tests, hooks, skip, meta }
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

type Winner = 'base' | 'candidate' | 'same'

// Fake arms behind axios's fetch adapter, and a fake general grader.
// `commit` answers each arm's /v1/version, `failed` decides whether the nth
// agent run on that host fails, and `winner` is the grader's preference for
// its nth call.
const fakeArms = ({
  commit = (host: string) => `${host}-sha`,
  failed = () => false,
  winner,
}: {
  commit?: (host: string) => string
  failed?: (run: number, host: string) => boolean
  winner: (call: number, prompt: string) => Winner
}) => {
  const runs: Record<string, number> = {}
  let calls = 0
  const prompts: string[] = []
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
      error: failed(run, hostname) ? 'run failed' : null,
      artifact: hostname,
    })
  })
  provision.mockImplementation(async ({ apiRoot }: { apiRoot: string }) => ({
    client: axios.create({ baseURL: apiRoot }),
    clerkUserId: 'user',
    orgSlug: 'org',
  }))
  generateText.mockImplementation(async ({ prompt }: { prompt: string }) => {
    const index = ++calls
    prompts.push(prompt)
    const baseIsA = prompt.includes('OUTPUT A\nbase.invalid')
    const side = winner(index, prompt)
    const preference =
      side === 'same' ? 'same' : (side === 'base') === baseIsA ? 'A' : 'B'
    return {
      output: { preference, reason: `${side} read` },
      usage: { inputTokens: 1, outputTokens: 1 },
      totalUsage: { inputTokens: 1, outputTokens: 1 },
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
    prompts,
    restore: () => {
      axios.defaults.adapter = adapter
      axios.defaults.env = axiosEnv
    },
  }
}

const runSuite = async (
  cases: EvalCase<object>[] = [{ id: 'first', input: {} }],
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
    hooks,
    tests,
    verdict: meta.pairwiseVerdict as SuiteVerdict,
  }
}

const decisions = (annotate: ReturnType<typeof vi.fn<Annotate>>) =>
  annotate.mock.calls
    .filter(([, type]) => type === 'pairwise-decision')
    .map(([message]) => JSON.parse(message) as PairwiseGrading)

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

  it('fails before spending when the probe finds no run routes', async () => {
    const fetch = vi.fn<typeof globalThis.fetch>(async (input) => {
      const request = new Request(input)
      const { pathname } = new URL(request.url)
      if (pathname === '/v1/version')
        return Response.json({ commit: 'base-sha' })
      if (pathname.startsWith('/v1/agents/runs/'))
        return Response.json(
          { message: `Cannot GET ${pathname}` },
          { status: 404 },
        )
      return Response.json({})
    })
    const adapter = axios.defaults.adapter
    const axiosEnv = axios.defaults.env
    axios.defaults.adapter = 'fetch'
    axios.defaults.env = { ...axiosEnv, fetch }
    try {
      const { hooks } = collect(env)
      await expect(hooks.before?.()).rejects.toThrow('may not have the run')
      expect(provision).not.toHaveBeenCalled()
    } finally {
      axios.defaults.adapter = adapter
      axios.defaults.env = axiosEnv
    }
  })

  it.each([
    ['base', 'WORSE', true],
    ['candidate', 'BETTER', false],
    ['same', 'NO DIFFERENCE FOUND', false],
  ] as const)(
    'runs 3 attempts and gates a %s preference as %s',
    async (winner, label, rechecked) => {
      const arms = fakeArms({ winner: () => winner })
      try {
        const { after, verdict, meta, annotate } = await runSuite()
        const expectedRuns = rechecked ? 12 : 6
        expect(provision).toHaveBeenCalledTimes(expectedRuns)
        expect(generateText).toHaveBeenCalledTimes(expectedRuns / 2)
        expect(decisions(annotate)).toHaveLength(expectedRuns / 2)
        // Alternating presentation order: base first on attempts 1 and 3,
        // candidate first on attempt 2; the re-check mirrors the first pass.
        const byAttempt = new Map(
          decisions(annotate).map(({ attempt, aArm }) => [attempt, aArm]),
        )
        expect(byAttempt.get(1)).toBe('base')
        expect(byAttempt.get(2)).toBe('candidate')
        expect(byAttempt.get(3)).toBe('base')
        if (rechecked) {
          expect(byAttempt.get(4)).toBe('base')
          expect(byAttempt.get(5)).toBe('candidate')
          expect(byAttempt.get(6)).toBe('base')
        }
        expect(after).toBe(
          label === 'WORSE' ? 'example: WORSE' : undefined,
        )
        expect(verdict.label).toBe(label)
        expect(verdict.judged).toBe(rechecked ? 6 : 3)
        expect(verdict.notJudged).toBe(0)
        expect(meta.pairwiseVoid).toBe(false)
        expect(meta.pairwiseArms).toEqual({
          base: ['base.invalid-sha'],
          candidate: ['candidate.invalid-sha'],
        })
      } finally {
        arms.restore()
      }
    },
  )

  it('passes the case grading fields to the general grader as prompt context, with no tools by default', async () => {
    const arms = fakeArms({ winner: () => 'same' })
    try {
      let seen: Record<string, unknown> | undefined
      generateText.mockImplementation(async (options: Record<string, unknown>) => {
        seen = options
        return {
          output: { preference: 'same', reason: 'Tie.' },
          totalUsage: { inputTokens: 1, outputTokens: 1 },
          finishReason: 'stop',
        }
      })
      await runSuite([
        {
          id: 'first',
          input: {},
          grading: {
            condition: 'the district had no meetings',
            handledWhen: 'the reply says so',
            dimensions: { specificity: 'Names the decision.' },
          },
        },
      ])
      expect(seen).toBeDefined()
      const prompt = String(seen?.prompt)
      expect(prompt).toContain('the district had no meetings')
      expect(prompt).toContain('the reply says so')
      expect(prompt).toContain('specificity: Names the decision.')
      expect('tools' in (seen ?? {})).toBe(false)
    } finally {
      arms.restore()
    }
  })

  it("fails the case as CAN'T JUDGE when any pair is unjudged", async () => {
    const arms = fakeArms({
      winner: () => 'same',
      failed: (run, host) => host === 'candidate.invalid' && run === 2,
    })
    try {
      const { after, verdict, meta, results } = await runSuite()
      expect(after).toBe("example: CAN'T JUDGE")
      expect(verdict).toMatchObject({
        label: "CAN'T JUDGE",
        judged: 2,
        notJudged: 1,
      })
      expect(results[0]).toMatchObject({
        status: 'rejected',
        reason: expect.objectContaining({
          message: expect.stringContaining("CAN'T JUDGE case first"),
        }),
      })
      expect(meta.pairwiseNotJudged).toEqual([
        expect.objectContaining({
          caseId: 'first',
          side: 'candidate',
          error: 'run failed',
        }),
      ])
    } finally {
      arms.restore()
    }
  })

  it('keeps the grader failed tries when a grader call never recovers', async () => {
    const arms = fakeArms({ winner: () => 'same' })
    generateText.mockImplementation(async () => {
      throw new APICallError({
        message: 'rate_limit_error',
        url: 'https://provider.invalid',
        requestBodyValues: {},
        statusCode: 429,
        responseHeaders: { 'retry-after-ms': '0' },
      })
    })
    try {
      const { after, meta, verdict } = await runSuite()
      expect(after).toBe("example: CAN'T JUDGE")
      expect(verdict).toMatchObject({ judged: 0, notJudged: 3 })
      const notJudged = meta.pairwiseNotJudged as { side: string; failedTries: unknown[] }[]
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

  it('judges a pair when the grader recovers on retry', async () => {
    let call = 0
    const arms = fakeArms({ winner: () => 'same' })
    generateText.mockImplementation(async () => {
      call += 1
      if (call === 1)
        throw new APICallError({
          message: 'rate_limit_error',
          url: 'https://provider.invalid',
          requestBodyValues: {},
          statusCode: 429,
          responseHeaders: { 'retry-after-ms': '0' },
        })
      return {
        output: { preference: 'same', reason: 'Tie.' },
        totalUsage: { inputTokens: 1, outputTokens: 1 },
        finishReason: 'stop',
      }
    })
    try {
      const { after, verdict, annotate } = await runSuite()
      expect(after).toBeUndefined()
      expect(generateText).toHaveBeenCalledTimes(4)
      expect(verdict).toMatchObject({ label: 'NO DIFFERENCE FOUND', judged: 3 })
      expect(decisions(annotate).map(({ tries }) => tries).sort()).toEqual([
        1, 1, 2,
      ])
    } finally {
      arms.restore()
    }
  })

  it('re-checks a regressed case at most MAX_RECHECKS times', async () => {
    const arms = fakeArms({ winner: () => 'base' })
    try {
      const cases = Array.from({ length: MAX_RECHECKS + 1 }, (_, index) => ({
        id: `case-${index}`,
        input: {},
      }))
      const { verdict, after } = await runSuite(cases)
      expect(provision).toHaveBeenCalledTimes(MAX_RECHECKS * 12 + 6)
      expect(after).toBe('example: WORSE')
      expect(verdict.label).toBe('WORSE')
      const capped = verdict.cases.filter(
        ({ recheck }) => recheck?.reason === 'over_cap',
      )
      expect(capped).toHaveLength(1)
    } finally {
      arms.restore()
    }
  })

  it('voids the suite when the candidate served a new commit mid-run', async () => {
    let pushed = false
    const arms = fakeArms({
      commit: (host) =>
        host === 'candidate.invalid' && pushed ? 'second-sha' : `${host}-sha`,
      winner: () => 'same',
    })
    try {
      const { hooks, tests, meta } = collect(env, [{ id: 'first', input: {} }])
      await hooks.before?.()
      pushed = true
      const context = {
        annotate: vi.fn<Annotate>(),
        task: { meta: {} },
      } as unknown as TestContext
      await Promise.allSettled(tests.map(({ run }) => run(context)))
      await expect(hooks.after?.()).rejects.toThrow('example: VOID')
      expect(meta.pairwiseVoid).toBe(true)
      expect(meta.pairwiseArms).toEqual({
        base: ['base.invalid-sha'],
        candidate: ['candidate.invalid-sha', 'second-sha'],
      })
    } finally {
      arms.restore()
    }
  })

  it('keeps grading other cases when one case renders WORSE', async () => {
    const arms = fakeArms({ winner: () => 'base' })
    try {
      const { verdict, after } = await runSuite([
        { id: 'first', input: {} },
        { id: 'second', input: {} },
      ])
      expect(verdict.label).toBe('WORSE')
      expect(verdict.cases).toHaveLength(2)
      expect(after).toBe('example: WORSE')
    } finally {
      arms.restore()
    }
  })
})
