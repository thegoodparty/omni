import {
  APICallError,
  generateText,
  NoObjectGeneratedError,
  type LanguageModelUsage,
} from 'ai'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import {
  productMapReference,
  SCORING_PROMPT,
  SECOND_READ_PROMPT,
  secondReadMessage,
} from '../caseScout.prompts'
import { SecondReadCallError } from '../util/gate.util'
import {
  CaseScoutModelService,
  ScoreParseError,
} from './caseScoutModel.service'

vi.mock('ai', async (importOriginal) => ({
  ...(await importOriginal<typeof import('ai')>()),
  generateText: vi.fn(),
}))

const CACHED = {
  anthropic: { cacheControl: { type: 'ephemeral' } },
}

const signal = new AbortController().signal

const lastCall = () => vi.mocked(generateText).mock.calls.at(-1)?.[0]

// 2,000 uncached input tokens at $5 a million and 1,000 cache reads at $0.50,
// 400 output at $25: $0.0205.
const USAGE: LanguageModelUsage = {
  inputTokens: 3_000,
  inputTokenDetails: {
    noCacheTokens: 2_000,
    cacheWriteTokens: 0,
    cacheReadTokens: 1_000,
  },
  outputTokens: 400,
  outputTokenDetails: { textTokens: 400, reasoningTokens: undefined },
  totalTokens: 3_400,
}

// generateText calls onFinish once the API answers, before it parses the
// reply; then answers or throws.
const answerWith = (answer: () => object) =>
  vi.mocked(generateText).mockImplementation(async (options) => {
    await options.onFinish?.({ totalUsage: USAGE } as never)
    return answer() as never
  })

beforeEach(() => {
  vi.mocked(generateText).mockReset()
})

describe('CaseScoutModelService', () => {
  it('scores with the scope product knowledge first, both cached', async () => {
    vi.mocked(generateText).mockResolvedValue({
      output: { session_id: 's', requests: [] },
    } as never)
    await new CaseScoutModelService().scoreTranscript(
      'chief_of_staff',
      '# session s',
      signal,
    )
    expect(lastCall()?.system).toEqual([
      {
        role: 'system',
        content: productMapReference('chief_of_staff'),
        providerOptions: CACHED,
      },
      { role: 'system', content: SCORING_PROMPT, providerOptions: CACHED },
    ])
    expect(lastCall()?.prompt).toBe('# session s')
    expect(lastCall()?.providerOptions).toEqual({
      anthropic: { structuredOutputMode: 'outputFormat' },
    })
    expect(lastCall()?.tools).toBeUndefined()
    expect(lastCall()?.maxRetries).toBe(0)
  })

  it('drafts from its instructions alone, without the product map', async () => {
    vi.mocked(generateText).mockResolvedValue({ text: '{}' } as never)
    await new CaseScoutModelService().draftCase(
      'the drafting instructions',
      '# session s',
      signal,
    )
    expect(lastCall()?.system).toBe('the drafting instructions')
    expect(lastCall()?.prompt).toBe('# session s')
    expect(lastCall()?.tools).toBeUndefined()
    expect(lastCall()?.maxRetries).toBe(0)
  })

  it('gives the second read the draft and the real chat', async () => {
    vi.mocked(generateText).mockResolvedValue({ text: '[]' } as never)
    expect(
      await new CaseScoutModelService().secondRead(
        'the draft',
        'the real chat',
        signal,
      ),
    ).toBe('[]')
    expect(lastCall()?.system).toBe(SECOND_READ_PROMPT)
    expect(lastCall()?.prompt).toBe(
      secondReadMessage('the draft', 'the real chat'),
    )
    expect(lastCall()?.tools).toBeUndefined()
    expect(lastCall()?.maxRetries).toBe(0)
  })

  it('retries a transient drafting call error before failing', async () => {
    vi.useFakeTimers()
    try {
      vi.mocked(generateText)
        .mockRejectedValueOnce(
          new APICallError({
            message: 'Cannot connect to API',
            url: 'https://api.anthropic.com/v1/messages',
            requestBodyValues: {},
            isRetryable: true,
          }),
        )
        .mockResolvedValueOnce({ text: '{"outcome":"coveredBy"}' } as never)
      const pending = new CaseScoutModelService().draftCase(
        'the drafting instructions',
        '# session s',
        signal,
      )
      await vi.runAllTimersAsync()
      await expect(pending).resolves.toBe('{"outcome":"coveredBy"}')
      expect(generateText).toHaveBeenCalledTimes(2)
    } finally {
      vi.useRealTimers()
    }
  })

  it('does not retry a drafting call error that is not transient', async () => {
    vi.mocked(generateText).mockRejectedValue(
      new APICallError({
        message: 'invalid request',
        url: 'https://api.anthropic.com/v1/messages',
        requestBodyValues: {},
        statusCode: 400,
        isRetryable: false,
      }),
    )
    await expect(
      new CaseScoutModelService().draftCase(
        'the drafting instructions',
        '# session s',
        signal,
      ),
    ).rejects.toThrow('invalid request')
    expect(generateText).toHaveBeenCalledTimes(1)
  })

  it('turns a failed second read call into a SecondReadCallError', async () => {
    vi.mocked(generateText).mockRejectedValue(new Error('overloaded'))
    const meter = vi.fn()
    await expect(
      new CaseScoutModelService().secondRead('d', 's', signal, meter),
    ).rejects.toBeInstanceOf(SecondReadCallError)
    // A call that never answered reports no usage.
    expect(meter).not.toHaveBeenCalled()
  })

  it('tells the meter what each call cost', async () => {
    const meter = vi.fn()
    const model = new CaseScoutModelService()
    answerWith(() => ({ output: { session_id: 's', requests: [] } }))
    await model.scoreTranscript('chief_of_staff', '# session s', signal, meter)
    answerWith(() => ({ text: '{}' }))
    await model.draftCase('the drafting instructions', '# s', signal, meter)
    answerWith(() => ({ text: '[]' }))
    await model.secondRead('the draft', 'the real chat', signal, meter)

    expect(meter.mock.calls.map(([costUsd]) => costUsd)).toEqual([
      expect.closeTo(0.0205, 10),
      expect.closeTo(0.0205, 10),
      expect.closeTo(0.0205, 10),
    ])
  })

  it('counts a scoring reply that fails to parse', async () => {
    const meter = vi.fn()
    answerWith(() => {
      throw new NoObjectGeneratedError({
        response: { id: 'r', timestamp: new Date(), modelId: 'm' },
        usage: USAGE,
        finishReason: 'stop',
      })
    })
    await expect(
      new CaseScoutModelService().scoreTranscript(
        'chief_of_staff',
        '# session s',
        signal,
        meter,
      ),
    ).rejects.toBeInstanceOf(ScoreParseError)
    expect(meter).toHaveBeenCalledOnce()
  })
})
