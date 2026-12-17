import { APICallError, RetryError } from 'ai'
import { MockLanguageModelV3 } from 'ai/test'
import { describe, expect, it, vi } from 'vitest'
import {
  buildGradingPrompt,
  compareOutputs,
  comparisonSchema,
  GRADING_MAX_OUTPUT_TOKENS,
  GRADING_TRIES,
  GradingFailedError,
  generateJudgment,
  gradingFailure,
  retryDelayMs,
  type GradingPromptRequest,
} from './grade'

const usage = { inputTokens: 10, outputTokens: 4 }

const request: GradingPromptRequest = {
  task: 'Summarize the race.',
  grading: {
    condition: 'the race is uncontested',
    handledWhen: 'the output says the race is uncontested',
    dimensions: { tone: 'Is the tone appropriate?' },
  },
  a: 'base output',
  b: 'candidate output',
}

describe('buildGradingPrompt', () => {
  it('names both outputs and never which arm produced them', () => {
    const prompt = buildGradingPrompt(request)
    expect(prompt).toContain('OUTPUT A\nbase output')
    expect(prompt).toContain('OUTPUT B\ncandidate output')
    expect(prompt).not.toContain('candidate arm')
    expect(prompt).not.toContain('base arm')
  })

  it('passes the case condition, pass rule and dimensions as context', () => {
    const prompt = buildGradingPrompt(request)
    expect(prompt).toContain('WHAT THIS CASE IS TESTING')
    expect(prompt).toContain('the race is uncontested')
    expect(prompt).toContain('PASS RULE')
    expect(prompt).toContain('the output says the race is uncontested')
    expect(prompt).toContain('tone: Is the tone appropriate?')
  })

  it('omits the optional context when a case has none', () => {
    const prompt = buildGradingPrompt({ ...request, grading: {} })
    expect(prompt).not.toContain('PASS RULE')
    expect(prompt).not.toContain('WHAT THIS CASE IS TESTING')
    expect(prompt).not.toContain('DIMENSIONS TO CONSIDER')
  })

  it('asks for one preference and rules out style preferences', () => {
    const prompt = buildGradingPrompt(request)
    expect(prompt).toContain('Answer "A" if output A is materially better')
    expect(prompt).toContain('or "same" if neither is')
    expect(prompt).toContain('Ignore preferences about wording, style, tone')
  })
})

describe('comparisonSchema', () => {
  it('accepts A, B or same with a non-empty reason', () => {
    for (const preference of ['A', 'B', 'same']) {
      expect(
        comparisonSchema.safeParse({ preference, reason: 'concrete' }).success,
      ).toBe(true)
    }
    expect(
      comparisonSchema.safeParse({ preference: 'A', reason: '' }).success,
    ).toBe(false)
    expect(
      comparisonSchema.safeParse({ preference: 'C', reason: 'x' }).success,
    ).toBe(false)
  })
})

const jsonModel = (text: string) =>
  new MockLanguageModelV3({
    doGenerate: async () => ({
      content: [{ type: 'text', text }],
      finishReason: { unified: 'stop', raw: 'stop' },
      usage: {
        inputTokens: { total: 7, noCache: 7, cacheRead: 0, cacheWrite: 0 },
        outputTokens: { total: 3, text: 3, reasoning: 0 },
      },
      warnings: [],
    }),
  })

describe('generateJudgment', () => {
  it('drives generateText with the schema, prompt and output cap', async () => {
    const model = jsonModel(
      JSON.stringify({ preference: 'B', reason: 'B named the street.' }),
    )
    const result = await generateJudgment({
      model,
      schema: comparisonSchema,
      prompt: 'compare',
    })
    expect(result.output).toEqual({
      preference: 'B',
      reason: 'B named the street.',
    })
    expect(result.usage).toEqual({ inputTokens: 7, outputTokens: 3 })
    expect(result.finishReason).toBe('stop')
    expect(result.tries).toBe(1)
    expect(model.doGenerateCalls[0]?.maxOutputTokens).toBe(
      GRADING_MAX_OUTPUT_TOKENS,
    )
    expect(model.doGenerateCalls[0]?.responseFormat).toMatchObject({
      type: 'json',
    })
  })

  it('recovers a prose block before the structured answer', async () => {
    const model = new MockLanguageModelV3({
      doGenerate: async () => ({
        content: [
          { type: 'text', text: 'I compared the two outputs.' },
          {
            type: 'text',
            text: '{"preference":"B","reason":"B gives the correct fee."}',
          },
        ],
        finishReason: { unified: 'stop', raw: 'stop' },
        usage: {
          inputTokens: { total: 7, noCache: 7, cacheRead: 0, cacheWrite: 0 },
          outputTokens: { total: 3, text: 3, reasoning: 0 },
        },
        warnings: [],
      }),
    })
    const result = await generateJudgment({
      model,
      schema: comparisonSchema,
      prompt: 'compare',
    })
    expect(result.output).toEqual({
      preference: 'B',
      reason: 'B gives the correct fee.',
    })
    expect(model.doGenerateCalls).toHaveLength(1)
  })

  it('does not accept a prose block whose JSON fails the schema', async () => {
    const model = new MockLanguageModelV3({
      doGenerate: async () => ({
        content: [
          { type: 'text', text: 'I compared the two outputs.' },
          { type: 'text', text: '{"preference":"unknown","reason":"x"}' },
        ],
        finishReason: { unified: 'stop', raw: 'stop' },
        usage: {
          inputTokens: { total: 7, noCache: 7, cacheRead: 0, cacheWrite: 0 },
          outputTokens: { total: 3, text: 3, reasoning: 0 },
        },
        warnings: [],
      }),
    })
    await expect(
      generateJudgment({
        model,
        schema: comparisonSchema,
        prompt: 'compare',
        sleep: async () => {},
      }),
    ).rejects.toMatchObject({ name: 'GradingFailedError' })
  })

  it('retries an answer that did not parse, through the real generateText', async () => {
    let calls = 0
    const model = new MockLanguageModelV3({
      doGenerate: async () => ({
        content: [
          {
            type: 'text',
            text:
              ++calls === 1
                ? 'not json'
                : JSON.stringify({ preference: 'A', reason: 'A was better.' }),
          },
        ],
        finishReason: { unified: 'stop', raw: 'stop' },
        usage: {
          inputTokens: { total: 7, noCache: 7, cacheRead: 0, cacheWrite: 0 },
          outputTokens: { total: 3, text: 3, reasoning: 0 },
        },
        warnings: [],
      }),
    })
    const sleep = vi.fn(async () => {})
    const result = await generateJudgment({
      model,
      schema: comparisonSchema,
      prompt: 'compare',
      sleep,
    })
    expect(calls).toBe(2)
    expect(sleep).toHaveBeenCalledWith(2_000)
    expect(result.output.preference).toBe('A')
    expect(result.tries).toBe(2)
  })

  it("waits as long as a rate limit's own header asks", async () => {
    const limited = (responseHeaders?: Record<string, string>) =>
      new APICallError({
        message: 'rate_limit_error',
        url: 'https://provider.invalid',
        requestBodyValues: {},
        statusCode: 429,
        responseHeaders,
      })
    let call = 0
    const model = new MockLanguageModelV3()
    const sleep = vi.fn(async () => {})
    const result = await generateJudgment({
      model,
      schema: comparisonSchema,
      prompt: 'compare',
      sleep,
      generateTextFn: async () => {
        call += 1
        if (call === 1) throw limited({ 'retry-after': '7' })
        if (call === 2)
          throw new RetryError({
            message: 'Failed after 3 attempts',
            reason: 'maxRetriesExceeded',
            errors: [limited(), limited({ 'retry-after-ms': '1500' })],
          })
        return {
          output: { preference: 'same', reason: 'Tie.' },
          finishReason: 'stop',
          totalUsage: { inputTokens: 7, outputTokens: 3 },
        }
      },
    })
    expect(result.tries).toBe(3)
    expect(sleep.mock.calls).toEqual([[7_000], [1_500]])
  })

  it(`stops after ${GRADING_TRIES} tries and names the failure`, async () => {
    const limited = new APICallError({
      message: 'rate_limit_error',
      url: 'https://provider.invalid',
      requestBodyValues: {},
      statusCode: 429,
      responseHeaders: { 'retry-after-ms': '0' },
    })
    const model = new MockLanguageModelV3({
      doGenerate: async () => {
        throw limited
      },
    })
    const sleep = vi.fn(async () => {})
    const failed = await generateJudgment({
      model,
      schema: comparisonSchema,
      prompt: 'compare',
      sleep,
    }).then(
      () => undefined,
      (error: unknown) => error,
    )
    expect(failed).toBeInstanceOf(GradingFailedError)
    expect((failed as GradingFailedError).failedTries).toEqual([
      { failure: 'rate_limited' },
      { failure: 'rate_limited' },
      { failure: 'rate_limited' },
    ])
    expect((failed as GradingFailedError).message).toContain(
      'The grader failed 3 tries, the last on a rate limit.',
    )
    expect(sleep.mock.calls).toEqual([[0], [0]])
  })

  it('reports each try of an answer cut off at the cap', async () => {
    const model = new MockLanguageModelV3({
      doGenerate: async () => ({
        content: [{ type: 'text', text: '{"preference": "A' }],
        finishReason: { unified: 'length', raw: 'max_tokens' },
        usage: {
          inputTokens: {
            total: 9_000,
            noCache: 9_000,
            cacheRead: 0,
            cacheWrite: 0,
          },
          outputTokens: { total: 4_096, text: 40, reasoning: 4_056 },
        },
        warnings: [],
      }),
    })
    const failed = await generateJudgment({
      model,
      schema: comparisonSchema,
      prompt: 'compare',
      sleep: async () => {},
    }).then(
      () => undefined,
      (error: unknown) => error,
    )
    expect(failed).toBeInstanceOf(GradingFailedError)
    const cutOff = {
      failure: 'unparseable',
      finishReason: 'length',
      usage: { inputTokens: 9_000, outputTokens: 4_096 },
    }
    expect((failed as GradingFailedError).failedTries).toEqual([
      cutOff,
      cutOff,
      cutOff,
    ])
  })

  it.each([
    [
      'a refused credential',
      new APICallError({
        message: 'invalid x-api-key',
        url: 'https://provider.invalid',
        requestBodyValues: {},
        statusCode: 401,
      }),
    ],
    ['any other error', new Error('grading unavailable')],
  ])('throws %s on its first try, unchanged', async (_, error) => {
    let calls = 0
    const model = new MockLanguageModelV3({
      doGenerate: async () => {
        calls += 1
        throw error
      },
    })
    const sleep = vi.fn(async () => {})
    await expect(
      generateJudgment({
        model,
        schema: comparisonSchema,
        prompt: 'compare',
        sleep,
      }),
    ).rejects.toBe(error)
    expect(calls).toBe(1)
    expect(sleep).not.toHaveBeenCalled()
  })
})

describe('gradingFailure', () => {
  it('reads a 429 inside the SDK retry error as a rate limit, and nothing else', () => {
    const limited = new APICallError({
      message: 'rate_limit_error',
      url: 'https://provider.invalid',
      requestBodyValues: {},
      statusCode: 429,
    })
    expect(gradingFailure(limited)).toBe('rate_limited')
    expect(
      gradingFailure(
        new RetryError({
          message: 'x',
          reason: 'maxRetriesExceeded',
          errors: [limited],
        }),
      ),
    ).toBe('rate_limited')
    expect(gradingFailure(new Error('x'))).toBeUndefined()
  })
})

describe('retryDelayMs', () => {
  const limited = (responseHeaders?: Record<string, string>) =>
    new APICallError({
      message: 'rate_limit_error',
      url: 'https://provider.invalid',
      requestBodyValues: {},
      statusCode: 429,
      responseHeaders,
    })

  it('backs off exponentially, longer for a rate limit with no header', () => {
    expect(retryDelayMs(new Error('x'), 'unparseable', 1)).toBe(2_000)
    expect(retryDelayMs(new Error('x'), 'unparseable', 2)).toBe(4_000)
    expect(retryDelayMs(limited(), 'rate_limited', 1)).toBe(15_000)
    expect(retryDelayMs(limited(), 'rate_limited', 2)).toBe(30_000)
  })

  it('takes the header, capped at a minute', () => {
    expect(
      retryDelayMs(limited({ 'retry-after-ms': '250' }), 'rate_limited', 1),
    ).toBe(250)
    expect(
      retryDelayMs(limited({ 'retry-after': '600' }), 'rate_limited', 1),
    ).toBe(60_000)
    expect(
      retryDelayMs(limited({ 'retry-after': 'soon' }), 'rate_limited', 1),
    ).toBe(15_000)
  })
})

describe('compareOutputs', () => {
  it('asks for one preference verdict over the two outputs', async () => {
    const model = jsonModel(
      JSON.stringify({ preference: 'B', reason: 'B cited the source.' }),
    )
    const result = await compareOutputs({
      model,
      task: 'task',
      grading: {},
      a: 'base',
      b: 'candidate',
    })
    expect(result.output).toEqual({
      preference: 'B',
      reason: 'B cited the source.',
    })
    const calls = model.doGenerateCalls
    expect(calls).toHaveLength(1)
    expect(calls[0]?.prompt).toContainEqual({
      role: 'user',
      content: [
        {
          type: 'text',
          text: expect.stringContaining('OUTPUT A\nbase'),
        },
      ],
    })
    expect(JSON.stringify(calls[0]?.prompt)).toContain('OUTPUT B\\ncandidate')
    expect(calls[0]?.tools ?? []).toEqual([])
  })

  it('reserves the last step for the verdict when tools are supplied', async () => {
    const model = new MockLanguageModelV3({
      doGenerate: [
        {
          content: [
            {
              type: 'tool-call',
              toolCallId: 'search-1',
              toolName: 'web_search',
              input: JSON.stringify({ query: 'permit fee' }),
            },
          ],
          finishReason: { unified: 'tool-calls', raw: 'tool-calls' },
          usage: {
            inputTokens: {
              total: 7,
              noCache: 7,
              cacheRead: 0,
              cacheWrite: 0,
            },
            outputTokens: { total: 3, text: 3, reasoning: 0 },
          },
          warnings: [],
        },
        {
          content: [
            {
              type: 'text',
              text: JSON.stringify({ preference: 'B', reason: 'B is right.' }),
            },
          ],
          finishReason: { unified: 'stop', raw: 'stop' },
          usage: {
            inputTokens: {
              total: 7,
              noCache: 7,
              cacheRead: 0,
              cacheWrite: 0,
            },
            outputTokens: { total: 3, text: 3, reasoning: 0 },
          },
          warnings: [],
        },
      ],
    })
    const { tool } = await import('ai')
    const { z } = await import('zod')
    const result = await compareOutputs({
      model,
      task: 'task',
      grading: {},
      a: 'first',
      b: 'second',
      tools: {
        web_search: tool({
          description: 'search',
          inputSchema: z.object({ query: z.string() }),
          execute: async () => ({ title: 'Fee', url: 'https://x', snippet: 'y' }),
        }),
      },
    })
    expect(result.output.preference).toBe('B')
    expect(model.doGenerateCalls).toHaveLength(2)
    expect(model.doGenerateCalls[0]?.tools).toMatchObject([
      { name: 'web_search' },
    ])
  })
})
