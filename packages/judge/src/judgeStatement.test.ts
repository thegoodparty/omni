import { MockLanguageModelV3 } from 'ai/test'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { judgeStatement } from './judgeStatement'
import { resolveJudgeModel } from './model'

vi.mock('./model', () => ({ resolveJudgeModel: vi.fn() }))

const answerWith = (text: string) => {
  const model = new MockLanguageModelV3({
    doGenerate: {
      content: [{ type: 'text', text }],
      finishReason: { unified: 'stop', raw: 'stop' },
      usage: {
        inputTokens: { total: 1, noCache: 1, cacheRead: 0, cacheWrite: 0 },
        outputTokens: { total: 1, text: 1, reasoning: 0 },
      },
      warnings: [],
    },
  })
  vi.mocked(resolveJudgeModel).mockReturnValue(model)
  return model
}

beforeEach(() => {
  vi.stubEnv('JUDGE_MODEL', 'anthropic/test')
  vi.mocked(resolveJudgeModel).mockReset()
})

afterEach(() => vi.unstubAllEnvs())

it('judges one statement about the supplied text without tools', async () => {
  const statement = 'The briefing states the permit fee.'
  const on = 'The re-roof permit fee is $125.'
  const model = answerWith('{"holds":true,"reason":"It names a $125 fee."}')

  await expect(judgeStatement(statement, { on })).resolves.toEqual({
    holds: true,
    reason: 'It names a $125 fee.',
  })
  expect(resolveJudgeModel).toHaveBeenCalledWith('anthropic/test')
  expect(model.doGenerateCalls).toHaveLength(1)
  expect(model.doGenerateCalls[0]).toMatchObject({
    maxOutputTokens: 128_000,
    responseFormat: { type: 'json' },
    prompt: expect.arrayContaining([
      {
        role: 'user',
        content: [
          { type: 'text', text: JSON.stringify({ statement, text: on }) },
        ],
      },
    ]),
  })
  expect(model.doGenerateCalls[0]?.tools ?? []).toEqual([])
})

it('returns a negative finding as a judgment, not an error', async () => {
  answerWith('{"holds":false,"reason":"It does not give a fee."}')
  const { holds, reason } = await judgeStatement('States the permit fee.', {
    on: 'The city council met on Friday.',
  })
  expect(holds, reason).toBe(false)
})

it('does not turn an invalid model answer into a negative finding', async () => {
  vi.useFakeTimers()
  try {
    answerWith('{"holds":"false","reason":"It does not give a fee."}')
    const result = judgeStatement('States the permit fee.', {
      on: 'No fee listed.',
    }).then(
      () => undefined,
      (error: unknown) => error,
    )
    await vi.runAllTimersAsync()
    expect(await result).toMatchObject({ name: 'GradingFailedError' })
  } finally {
    vi.useRealTimers()
  }
})
