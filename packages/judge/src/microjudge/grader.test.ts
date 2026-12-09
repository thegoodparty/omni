import { MockLanguageModelV3 } from 'ai/test'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { resolveJudgeModel } from '../model'
import { compareOutputs, judgeStatement } from './grader'

vi.mock('../model', () => ({ resolveJudgeModel: vi.fn() }))

const usage = {
  inputTokens: { total: 1, noCache: 1, cacheRead: 0, cacheWrite: 0 },
  outputTokens: { total: 1, text: 1, reasoning: 0 },
}
const answer = (text: string) => ({
  content: [{ type: 'text' as const, text }],
  finishReason: { unified: 'stop' as const, raw: 'stop' },
  usage,
  warnings: [],
})

const usesSearch = (query: string) => {
  const model = new MockLanguageModelV3({
    doGenerate: [
      {
        content: [
          {
            type: 'tool-call',
            toolCallId: 'search-1',
            toolName: 'web_search',
            input: JSON.stringify({ query }),
          },
        ],
        finishReason: { unified: 'tool-calls', raw: 'tool-calls' },
        usage,
        warnings: [],
      },
      answer('{"preference":"B","reason":"Only B gives the correct fee."}'),
    ],
  })
  vi.mocked(resolveJudgeModel).mockReturnValue(model)
  return model
}

beforeEach(() => {
  vi.stubEnv('JUDGE_MODEL', 'anthropic/test')
  vi.stubEnv('BRAVE_API_KEY', 'test-key')
})

afterEach(() => {
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
})

it('searches Brave and uses the result to complete the same grading loop', async () => {
  const model = usesSearch('published permit fee')
  const fetch = vi.fn(async (_url: URL, _init: RequestInit) =>
    Response.json({
      web: {
        results: [
          {
            title: 'Fee schedule',
            url: 'https://example.org/fees',
            description: 'The fee is $125.',
          },
        ],
      },
    }),
  )
  vi.stubGlobal('fetch', fetch)

  const a = 'The fee is $150.'
  const b = 'The fee is $125.'
  await expect(compareOutputs(a, b)).resolves.toEqual({
    preference: 'B',
    reason: 'Only B gives the correct fee.',
  })
  expect(fetch).toHaveBeenCalledOnce()
  expect(fetch.mock.calls[0]?.[0].searchParams.get('q')).toBe(
    'published permit fee',
  )
  expect(fetch.mock.calls[0]?.[1].headers).toMatchObject({
    'X-Subscription-Token': 'test-key',
  })
  expect(model.doGenerateCalls).toHaveLength(2)
  expect(model.doGenerateCalls[0]?.prompt).toContainEqual({
    role: 'user',
    content: [{ type: 'text', text: JSON.stringify({ A: a, B: b }) }],
  })
  expect(JSON.stringify(model.doGenerateCalls[1]?.prompt)).toContain(
    'Fee schedule',
  )
})

it('does not search for an email or turn a refused search into a verdict', async () => {
  usesSearch('private@example.org')
  const fetch = vi.fn()
  vi.stubGlobal('fetch', fetch)
  await expect(compareOutputs('first', 'second')).rejects.toThrow(
    'Grader could not complete its web search',
  )
  expect(fetch).not.toHaveBeenCalled()
})

it('returns a native boolean with a reason for a statement', async () => {
  const model = new MockLanguageModelV3({
    doGenerate: answer('{"holds":false,"reason":"There is no dollar figure."}'),
  })
  vi.mocked(resolveJudgeModel).mockReturnValue(model)
  await expect(
    judgeStatement('Cites a dollar figure from the budget.', {
      on: 'The council met.',
    }),
  ).resolves.toEqual({
    holds: false,
    reason: 'There is no dollar figure.',
  })
  expect(model.doGenerateCalls[0]?.tools ?? []).toEqual([])
})
