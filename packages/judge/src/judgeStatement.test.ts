import { MockLanguageModelV3 } from 'ai/test'
import { afterEach, expect, it, vi } from 'vitest'
import { judgeStatement } from './general-grader'

const model = () =>
  new MockLanguageModelV3({
    doGenerate: {
      content: [
        {
          type: 'text',
          text: '{"holds":true,"reason":"It names a $125 fee."}',
        },
      ],
      finishReason: { unified: 'stop', raw: 'stop' },
      usage: {
        inputTokens: { total: 1, noCache: 1, cacheRead: 0, cacheWrite: 0 },
        outputTokens: { total: 1, text: 1, reasoning: 0 },
      },
      warnings: [],
    },
  })

afterEach(() => vi.unstubAllEnvs())

it('judges one statement about the supplied text without tools', async () => {
  const statement = 'The briefing states the permit fee.'
  const on = 'The re-roof permit fee is $125.'
  const judge = model()

  await expect(
    judgeStatement(statement, { on, model: judge }),
  ).resolves.toEqual({
    holds: true,
    reason: 'It names a $125 fee.',
  })
  expect(judge.doGenerateCalls).toHaveLength(1)
  expect(judge.doGenerateCalls[0]).toMatchObject({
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
  expect(judge.doGenerateCalls[0]?.tools ?? []).toEqual([])
})

it('returns a negative finding as a judgment, not an error', async () => {
  const negative = new MockLanguageModelV3({
    doGenerate: {
      content: [
        {
          type: 'text',
          text: '{"holds":false,"reason":"It does not give a fee."}',
        },
      ],
      finishReason: { unified: 'stop', raw: 'stop' },
      usage: {
        inputTokens: { total: 1, noCache: 1, cacheRead: 0, cacheWrite: 0 },
        outputTokens: { total: 1, text: 1, reasoning: 0 },
      },
      warnings: [],
    },
  })
  const { holds, reason } = await judgeStatement('States the permit fee.', {
    on: 'The city council met on Friday.',
    model: negative,
  })
  expect(holds, reason).toBe(false)
})

it('does not turn an invalid model answer into a negative finding', async () => {
  vi.useFakeTimers()
  try {
    const invalid = new MockLanguageModelV3({
      doGenerate: {
        content: [
          {
            type: 'text',
            text: '{"holds":"false","reason":"It does not give a fee."}',
          },
        ],
        finishReason: { unified: 'stop', raw: 'stop' },
        usage: {
          inputTokens: { total: 1, noCache: 1, cacheRead: 0, cacheWrite: 0 },
          outputTokens: { total: 1, text: 1, reasoning: 0 },
        },
        warnings: [],
      },
    })
    const result = judgeStatement('States the permit fee.', {
      on: 'No fee listed.',
      model: invalid,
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
