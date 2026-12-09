import { APICallError } from 'ai'
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
  type TestContext,
} from 'vitest'
import { createArmContext } from '../arm'
import { definePairwiseAgentEvalSuite } from '../pairwise'
import type { EvalContext } from '../suite'
import { checkPair } from './case'
import { compareOutputs } from './grader'
import { renderCaseResults } from './reporter'

vi.mock('./grader', () => ({ compareOutputs: vi.fn() }))
vi.mock('../arm', () => ({ createArmContext: vi.fn() }))

const compare = vi.mocked(compareOutputs)
const pair = {
  base: async () => 'The fee is $125.',
  candidate: async () => 'The fee is $150.',
}

beforeEach(() => {
  compare.mockReset()
})

describe('pairwise cases', () => {
  it.for([false, true])(
    'fails a worse candidate (candidate first: %s)',
    async (candidateFirst, test) => {
      compare.mockResolvedValue({
        preference: candidateFirst ? 'B' : 'A',
        reason: 'The fee is wrong.',
      })
      await expect(
        checkPair(test, { ...pair, candidateFirst }),
      ).rejects.toThrow('Candidate was worse')
      expect(compare).toHaveBeenCalledExactlyOnceWith(
        candidateFirst ? 'The fee is $150.' : 'The fee is $125.',
        candidateFirst ? 'The fee is $125.' : 'The fee is $150.',
      )
      expect(test.task.meta).toMatchObject({
        pairwiseCase: {
          pass: false,
          verdict: 'Worse',
          reason: 'The fee is wrong.',
        },
      })
    },
  )

  it('passes a tie without inventing a preference', async (test) => {
    compare.mockResolvedValue({ preference: 'same', reason: 'Same facts.' })
    await checkPair(test, pair)
    expect(test.task.meta).toMatchObject({
      pairwiseCase: {
        pass: true,
        verdict: 'No difference',
        reason: 'Same facts.',
      },
    })
  })

  it('passes a better candidate', async (test) => {
    compare.mockResolvedValue({
      preference: 'B',
      reason: 'The fee is correct.',
    })
    await checkPair(test, { ...pair, candidateFirst: false })
    expect(test.task.meta).toMatchObject({
      pairwiseCase: { pass: true, verdict: 'Better' },
    })
  })

  it('passes a known regression only when the fixture expects it', async (test) => {
    compare.mockResolvedValue({ preference: 'A', reason: 'The fee is wrong.' })
    await checkPair(test, { ...pair, candidateFirst: false, expected: 'Worse' })
    expect(test.task.meta).toMatchObject({
      pairwiseCase: { pass: true, verdict: 'Worse' },
    })
  })

  it('fails a wrong fixture verdict even when it would pass a live comparison', async (test) => {
    compare.mockResolvedValue({ preference: 'same', reason: 'Same facts.' })
    await expect(
      checkPair(test, { ...pair, expected: 'Better' }),
    ).rejects.toThrow('Expected Better, got No difference')
    expect(test.task.meta).toMatchObject({
      pairwiseCase: { pass: false, verdict: 'No difference' },
    })
  })

  it('fails without a verdict when an arm gives no usable output', async (test) => {
    await expect(
      checkPair(test, { ...pair, candidate: async () => ' ' }),
    ).rejects.toThrow('Candidate returned an empty or invalid output')
    expect(compare).not.toHaveBeenCalled()
    expect(test.task.meta).toMatchObject({
      pairwiseCase: { pass: false, verdict: null },
    })
  })

  it('names an authentication failure without printing the provider error', async (test) => {
    compare.mockRejectedValue(
      new APICallError({
        message: 'Private provider detail',
        url: 'https://model.example.invalid',
        requestBodyValues: {},
        statusCode: 401,
      }),
    )
    await expect(checkPair(test, pair)).rejects.toThrow(
      'Grader model refused authentication (HTTP 401)',
    )
    expect(test.task.meta).toMatchObject({
      pairwiseCase: {
        pass: false,
        verdict: null,
        reason: 'Grader model refused authentication (HTTP 401)',
      },
    })
  })

  it('fails without a verdict when grading fails', async (test) => {
    compare.mockRejectedValue(
      new Error('Private content from a provider error'),
    )
    await expect(checkPair(test, pair)).rejects.toThrow(
      'Grader did not return a judgment',
    )
    expect(test.task.meta).toMatchObject({
      pairwiseCase: {
        pass: false,
        verdict: null,
        reason: 'Grader did not return a judgment',
      },
    })
  })
})

afterEach(() => {
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
})

it('runs the existing suite contract without grading a missing artifact', async (test) => {
  vi.stubEnv('JUDGE_PAIRWISE', 'agentic')
  vi.stubEnv('JUDGE_BASE_URL', 'https://base.invalid')
  vi.stubEnv('JUDGE_CANDIDATE_URL', 'https://candidate.invalid')
  for (const key of ['CLERK_SECRET_KEY', 'JUDGE_MODEL'])
    vi.stubEnv(key, 'unused')
  vi.stubGlobal('describe', (_name: string, register: () => void) => register())
  const registered =
    vi.fn<(id: string, run: (test: TestContext) => Promise<void>) => void>()
  vi.stubGlobal('it', registered)
  vi.mocked(createArmContext).mockImplementation(async ({ arm, baseUrl }) => ({
    user: {
      user: {
        id: 1,
        email: 'fixture@example.invalid',
        firstName: 'Test',
        lastName: 'User',
        name: 'Test User',
        zip: '',
        phone: '',
        password: 'unused',
      },
      clerkUserId: 'test-user',
      orgSlug: arm,
    },
    ctx: {
      api: { get: vi.fn(), post: vi.fn(), put: vi.fn() },
      postEventStream: vi.fn(),
      annotate: vi.fn(),
      baseUrl,
      org: { slug: arm },
      runAgent: async () => ({
        runId: 'fixture-run',
        status: 'completed',
        artifact: arm === 'base' ? { fee: 125 } : null,
        error: null,
      }),
    },
  }))
  const setup = vi
    .fn<(ctx: EvalContext) => Promise<void>>()
    .mockResolvedValue(undefined)
  definePairwiseAgentEvalSuite('briefing', {
    mode: 'serve',
    profile: {},
    cases: [{ id: 'fee', input: 'briefing', setup }],
    run: async (name, ctx) =>
      JSON.stringify((await ctx.runAgent(name, {})).artifact),
  })
  expect(registered).toHaveBeenCalledTimes(1)
  const [id, run] = registered.mock.calls[0]!
  expect(id).toBe('fee')
  await expect(run(test)).rejects.toThrow('Candidate did not produce an output')
  expect(setup).toHaveBeenCalledTimes(2)
  expect(compare).not.toHaveBeenCalled()
})

it('renders one row per case for both terminal and PR comments', () => {
  const report = renderCaseResults([
    {
      name: 'briefing > fee',
      result: {
        pass: false,
        verdict: 'Worse',
        reason: 'The fee changed.\n@team | https://example.org',
      },
    },
    {
      name: 'briefing > no change',
      result: { pass: true, verdict: 'No difference', reason: 'Same facts.' },
    },
    {
      name: 'briefing > failed run',
      result: {
        pass: false,
        verdict: null,
        reason: 'Base did not produce an output',
      },
    },
  ])
  expect(report).toBe(
    [
      '| Case | Result | Verdict | Why |',
      '| --- | --- | --- | --- |',
      '| briefing &#62; fee | Fail | Worse | The fee changed. &#64;team &#124; https:&#47;&#47;example.org |',
      '| briefing &#62; no change | Pass | No difference | Same facts. |',
      '| briefing &#62; failed run | Fail | - | Base did not produce an output |',
      '',
    ].join('\n'),
  )
})
