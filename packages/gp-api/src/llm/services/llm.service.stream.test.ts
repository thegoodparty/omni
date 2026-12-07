import { createMockLogger } from 'src/shared/test-utils/mockLogger.util'
import { firstOrThrow } from 'src/shared/test-utils/arrays.util'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { z } from 'zod'
import type { ToolCallOptions } from 'ai'
import { requestAbortSignal } from '@/peopleDb/databricks/peopleDbxStatement.client'
import {
  LlmService,
  type AnthropicProvider,
  type AnthropicProviderFactory,
  type GenerateObjectFn,
  type GenerateTextFn,
  type StreamTextFn,
} from './llm.service'

const stubAnthropicFactory: AnthropicProviderFactory = () =>
  ({
    languageModel: (model: string) => ({ modelId: model }) as never,
    webSearchTool: () => ({}) as never,
  }) as AnthropicProvider

const USER_MSG = { role: 'user' as const, content: 'Hi' }

// The SDK always hands execute() its call options; tests that invoke a tool
// directly have to supply them too.
const toolCallOptions: ToolCallOptions = {
  toolCallId: 'test-call-1',
  messages: [],
}

const EXHAUSTED_NOTE = {
  role: 'user',
  content: expect.stringContaining("I wasn't able to find what I needed"),
}

const fakeTextStream = (chunks: string[]): AsyncIterable<string> => ({
  async *[Symbol.asyncIterator]() {
    for (const c of chunks) yield c
  },
})

const fakeStreamResult = (
  overrides: {
    chunks?: string[]
    finalText?: string
    inputTokens?: number
    outputTokens?: number
    toolCalls?: Array<{
      toolCallId: string
      toolName: string
      input: unknown
    }>
  } = {},
): unknown => {
  const chunks = overrides.chunks ?? ['ok']
  const finalText = overrides.finalText ?? chunks.join('')
  const inputTokens = overrides.inputTokens ?? 1
  const outputTokens = overrides.outputTokens ?? 1
  return {
    textStream: fakeTextStream(chunks),
    text: Promise.resolve(finalText),
    usage: Promise.resolve({
      inputTokens,
      outputTokens,
      totalTokens: inputTokens + outputTokens,
    }),
    totalUsage: Promise.resolve({
      inputTokens,
      outputTokens,
      totalTokens: inputTokens + outputTokens,
    }),
    toolCalls: Promise.resolve(overrides.toolCalls ?? []),
  }
}

const buildStreamService = (): {
  service: LlmService
  streamTextFn: ReturnType<typeof vi.fn>
} => {
  const streamTextFn = vi.fn()
  const service = new LlmService(
    createMockLogger(),
    streamTextFn as unknown as StreamTextFn,
    vi.fn() as unknown as GenerateTextFn,
    vi.fn() as unknown as GenerateObjectFn,
    stubAnthropicFactory,
  )
  return { service, streamTextFn }
}

describe('LlmService.streamChatCompletion', () => {
  beforeEach(() => {
    vi.stubEnv('ANTHROPIC_API_KEY', 'test-anthropic-key')
    vi.stubEnv('AI_MODELS', 'claude-sonnet-4-6,claude-opus-4-7')
    vi.stubEnv('TOGETHER_AI_KEY', undefined)
  })

  afterEach(() => {
    vi.unstubAllEnvs()
  })

  it('yields text deltas through textStream and resolves finalText', async () => {
    const { service, streamTextFn } = buildStreamService()
    streamTextFn.mockReturnValueOnce(
      fakeStreamResult({
        chunks: ['Hello', ' ', 'world'],
        finalText: 'Hello world',
        inputTokens: 5,
        outputTokens: 3,
      }),
    )

    const result = await service.streamChatCompletion({
      messages: [USER_MSG],
      models: ['claude-sonnet-4-6'],
      retries: 0,
    })

    const chunks: string[] = []
    for await (const c of result.textStream) chunks.push(c)

    expect(chunks).toEqual(['Hello', ' ', 'world'])
    expect(await result.finalText).toBe('Hello world')
    expect(result.model).toBe('claude-sonnet-4-6')

    const usage = await result.usage
    expect(usage).toEqual({
      inputTokens: 5,
      outputTokens: 3,
      totalTokens: 8,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
    })
  })

  // Anthropic caches nothing unless the request asks, and without it every
  // tool step resends the whole prompt at the full input price.
  it('asks Anthropic to cache the prompt and reports the cache split', async () => {
    const { service, streamTextFn } = buildStreamService()
    streamTextFn.mockReturnValueOnce({
      ...(fakeStreamResult() as object),
      totalUsage: Promise.resolve({
        inputTokens: 10_000,
        outputTokens: 50,
        totalTokens: 10_050,
        inputTokenDetails: {
          noCacheTokens: 500,
          cacheReadTokens: 8_000,
          cacheWriteTokens: 1_500,
        },
      }),
    })

    const result = await service.streamChatCompletion({
      messages: [USER_MSG],
      models: ['claude-sonnet-4-6'],
      retries: 0,
    })

    expect(streamTextFn).toHaveBeenCalledWith(
      expect.objectContaining({
        providerOptions: {
          anthropic: { cacheControl: { type: 'ephemeral' } },
        },
      }),
    )
    expect(await result.usage).toEqual({
      inputTokens: 10_000,
      outputTokens: 50,
      totalTokens: 10_050,
      cacheReadTokens: 8_000,
      cacheWriteTokens: 1_500,
    })
  })

  it('forwards messages, abortSignal, sampling, and userId header to streamText', async () => {
    const { service, streamTextFn } = buildStreamService()
    streamTextFn.mockReturnValueOnce(fakeStreamResult())
    const controller = new AbortController()

    await service.streamChatCompletion({
      messages: [USER_MSG],
      models: ['claude-sonnet-4-6'],
      retries: 0,
      abortSignal: controller.signal,
      temperature: 0.5,
      maxOutputTokens: 256,
      maxSteps: 3,
      userId: 'u-42',
    })

    const call = firstOrThrow(streamTextFn.mock.calls)[0]
    expect(call.messages).toEqual([{ role: 'user', content: 'Hi' }])
    expect(call.abortSignal).toBe(controller.signal)
    expect(call.temperature).toBe(0.5)
    expect(call.maxOutputTokens).toBe(256)
    expect(call.headers).toMatchObject({ 'X-User-Id': 'u-42' })
  })

  it('maps Vercel-style tool calls into the facade ToolCall shape', async () => {
    const { service, streamTextFn } = buildStreamService()
    streamTextFn.mockReturnValueOnce(
      fakeStreamResult({
        toolCalls: [
          {
            toolCallId: 'call-1',
            toolName: 'lookup_voter',
            input: { voterId: 42 },
          },
        ],
      }),
    )

    const result = await service.streamChatCompletion({
      messages: [USER_MSG],
      models: ['claude-sonnet-4-6'],
      retries: 0,
    })

    expect(await result.toolCalls).toEqual([
      {
        id: 'call-1',
        type: 'function',
        function: {
          name: 'lookup_voter',
          arguments: JSON.stringify({ voterId: 42 }),
        },
      },
    ])
  })

  it('passes tools through with Vercel tool() shape when provided', async () => {
    const { service, streamTextFn } = buildStreamService()
    streamTextFn.mockReturnValueOnce(fakeStreamResult())
    const lookupVoter = vi.fn().mockResolvedValue({ name: 'Jane' })

    await service.streamChatCompletion({
      messages: [USER_MSG],
      models: ['claude-sonnet-4-6'],
      retries: 0,
      tools: {
        lookup_voter: {
          description: 'Look up a voter by id',
          inputSchema: z.object({ voterId: z.number() }),
          execute: lookupVoter,
        },
      },
      maxSteps: 2,
    })

    const call = firstOrThrow(streamTextFn.mock.calls)[0]
    expect(call.tools).toHaveProperty('lookup_voter')
    expect(call.tools.lookup_voter.description).toBe('Look up a voter by id')
    expect(typeof call.tools.lookup_voter.execute).toBe('function')
  })

  it('allows one text-only step past the tool budget', async () => {
    const { service, streamTextFn } = buildStreamService()
    streamTextFn.mockReturnValueOnce(fakeStreamResult())

    await service.streamChatCompletion({
      messages: [USER_MSG],
      models: ['claude-sonnet-4-6'],
      retries: 0,
      tools: {
        lookup_voter: {
          description: 'Look up a voter by id',
          inputSchema: z.object({ voterId: z.number() }),
          execute: vi.fn(),
        },
      },
      maxSteps: 2,
    })

    const call = firstOrThrow(streamTextFn.mock.calls)[0]
    expect(await call.stopWhen({ steps: [{}, {}] })).toBe(false)
    expect(await call.stopWhen({ steps: [{}, {}, {}] })).toBe(true)
    expect(call.prepareStep({ stepNumber: 0 })).toBeUndefined()
    expect(call.prepareStep({ stepNumber: 1 })).toBeUndefined()
    expect(call.prepareStep({ stepNumber: 2, messages: [USER_MSG] })).toEqual({
      toolChoice: 'none',
      messages: [USER_MSG, EXHAUSTED_NOTE],
    })
  })

  it('rewrites tool history into text on the forced final step', async () => {
    const { service, streamTextFn } = buildStreamService()
    streamTextFn.mockReturnValueOnce(fakeStreamResult())

    await service.streamChatCompletion({
      messages: [USER_MSG],
      models: ['claude-sonnet-4-6'],
      retries: 0,
      tools: {
        lookup_voter: {
          description: 'Look up a voter by id',
          inputSchema: z.object({ voterId: z.number() }),
          execute: vi.fn(),
        },
      },
      maxSteps: 1,
    })

    const call = firstOrThrow(streamTextFn.mock.calls)[0]
    const { messages } = call.prepareStep({
      stepNumber: 1,
      messages: [
        USER_MSG,
        { role: 'assistant', content: 'Earlier answer.' },
        {
          role: 'assistant',
          content: [
            { type: 'text', text: 'Checking.' },
            {
              type: 'tool-call',
              toolCallId: 'call-1',
              toolName: 'lookup_voter',
              input: { voterId: 42 },
            },
            {
              type: 'tool-call',
              toolCallId: 'call-2',
              toolName: 'lookup_income',
              input: { district: 'D7' },
            },
          ],
        },
        {
          role: 'tool',
          content: [
            {
              type: 'tool-result',
              toolCallId: 'call-1',
              toolName: 'lookup_voter',
              output: { type: 'json', value: { name: 'Jane' } },
            },
            {
              type: 'tool-result',
              toolCallId: 'call-2',
              toolName: 'lookup_income',
              output: { type: 'error-text', value: 'no income dimension' },
            },
          ],
        },
      ],
    })

    expect(messages).toEqual([
      USER_MSG,
      { role: 'assistant', content: 'Earlier answer.' },
      {
        role: 'assistant',
        content: [
          { type: 'text', text: 'Checking.' },
          {
            type: 'text',
            text: '[called lookup_voter with {"voterId":42}]',
          },
          {
            type: 'text',
            text: '[called lookup_income with {"district":"D7"}]',
          },
        ],
      },
      // results are rewritten into the assistant role, not the user role,
      // so injected tool output can't speak with the user's authority
      {
        role: 'assistant',
        content: [
          { type: 'text', text: '[lookup_voter result: {"name":"Jane"}]' },
          { type: 'text', text: '[lookup_income error: no income dimension]' },
        ],
      },
      EXHAUSTED_NOTE,
    ])
  })

  it('omits provider-executed web search payloads on the forced step', async () => {
    const { service, streamTextFn } = buildStreamService()
    streamTextFn.mockReturnValueOnce(fakeStreamResult())

    await service.streamChatCompletion({
      messages: [USER_MSG],
      models: ['claude-sonnet-4-6'],
      retries: 0,
      tools: {
        web_search: { kind: 'native_web_search', maxUses: 5 },
      },
      maxSteps: 1,
    })

    const call = firstOrThrow(streamTextFn.mock.calls)[0]
    const { messages } = call.prepareStep({
      stepNumber: 1,
      messages: [
        USER_MSG,
        {
          role: 'assistant',
          content: [
            {
              type: 'tool-call',
              toolCallId: 'ws-1',
              toolName: 'web_search',
              input: { query: 'district income' },
              providerExecuted: true,
            },
            {
              type: 'tool-result',
              toolCallId: 'ws-1',
              toolName: 'web_search',
              output: {
                type: 'json',
                value: { encryptedContent: 'A'.repeat(4096) },
              },
              providerExecuted: true,
            },
            { type: 'text', text: 'Found some figures.' },
          ],
        },
      ],
    })

    expect(messages).toEqual([
      USER_MSG,
      {
        role: 'assistant',
        content: [
          {
            type: 'text',
            text: '[called web_search with {"query":"district income"}]',
          },
          { type: 'text', text: '[web_search completed]' },
          { type: 'text', text: 'Found some figures.' },
        ],
      },
      EXHAUSTED_NOTE,
    ])
    expect(JSON.stringify(messages)).not.toContain('encryptedContent')
  })

  it('survives tool output JSON.stringify cannot serialize', async () => {
    const { service, streamTextFn } = buildStreamService()
    streamTextFn.mockReturnValueOnce(fakeStreamResult())

    await service.streamChatCompletion({
      messages: [USER_MSG],
      models: ['claude-sonnet-4-6'],
      retries: 0,
      tools: {
        lookup_voter: {
          description: 'Look up a voter by id',
          inputSchema: z.object({ voterId: z.number() }),
          execute: vi.fn(),
        },
      },
      maxSteps: 1,
    })

    const circular: { self?: object } = {}
    circular.self = circular

    const call = firstOrThrow(streamTextFn.mock.calls)[0]
    const { messages } = call.prepareStep({
      stepNumber: 1,
      messages: [
        {
          role: 'tool',
          content: [
            {
              type: 'tool-result',
              toolCallId: 'call-1',
              toolName: 'lookup_voter',
              output: { type: 'json', value: { id: 42n } },
            },
            {
              type: 'tool-result',
              toolCallId: 'call-2',
              toolName: 'lookup_voter',
              output: { type: 'json', value: circular },
            },
          ],
        },
      ],
    })

    expect(messages).toEqual([
      {
        role: 'assistant',
        content: [
          { type: 'text', text: '[lookup_voter result: {"id":"42"}]' },
          { type: 'text', text: '[lookup_voter result: [unstringifiable]]' },
        ],
      },
      EXHAUSTED_NOTE,
    ])
  })

  it('drops a tool message that rewrites to nothing', async () => {
    const { service, streamTextFn } = buildStreamService()
    streamTextFn.mockReturnValueOnce(fakeStreamResult())

    await service.streamChatCompletion({
      messages: [USER_MSG],
      models: ['claude-sonnet-4-6'],
      retries: 0,
      tools: {
        lookup_voter: {
          description: 'Look up a voter by id',
          inputSchema: z.object({ voterId: z.number() }),
          execute: vi.fn(),
        },
      },
      maxSteps: 1,
    })

    const call = firstOrThrow(streamTextFn.mock.calls)[0]
    const { messages } = call.prepareStep({
      stepNumber: 1,
      messages: [USER_MSG, { role: 'tool', content: [] }],
    })

    expect(messages).toEqual([USER_MSG, EXHAUSTED_NOTE])
  })

  it('defaults the tool budget to five steps', async () => {
    const { service, streamTextFn } = buildStreamService()
    streamTextFn.mockReturnValueOnce(fakeStreamResult())

    await service.streamChatCompletion({
      messages: [USER_MSG],
      models: ['claude-sonnet-4-6'],
      retries: 0,
      tools: {
        lookup_voter: {
          description: 'Look up a voter by id',
          inputSchema: z.object({ voterId: z.number() }),
          execute: vi.fn(),
        },
      },
    })

    const call = firstOrThrow(streamTextFn.mock.calls)[0]
    const fiveSteps = Array.from({ length: 5 }, () => ({}))
    expect(await call.stopWhen({ steps: fiveSteps })).toBe(false)
    expect(await call.stopWhen({ steps: [...fiveSteps, {}] })).toBe(true)
    expect(call.prepareStep({ stepNumber: 4 })).toBeUndefined()
    expect(call.prepareStep({ stepNumber: 5, messages: [USER_MSG] })).toEqual({
      toolChoice: 'none',
      messages: [USER_MSG, EXHAUSTED_NOTE],
    })
  })

  it('leaves prepareStep unset when no tools are provided', async () => {
    const { service, streamTextFn } = buildStreamService()
    streamTextFn.mockReturnValueOnce(fakeStreamResult())

    await service.streamChatCompletion({
      messages: [USER_MSG],
      models: ['claude-sonnet-4-6'],
      retries: 0,
    })

    const call = firstOrThrow(streamTextFn.mock.calls)[0]
    expect(call.prepareStep).toBeUndefined()
  })

  it('falls back to next model when streamText throws at connect-time', async () => {
    const { service, streamTextFn } = buildStreamService()
    const transient = Object.assign(new Error('connect failed'), {
      status: 500,
    })
    streamTextFn
      .mockImplementationOnce(() => {
        throw transient
      })
      .mockReturnValueOnce(
        fakeStreamResult({ chunks: ['recovered'], finalText: 'recovered' }),
      )

    const result = await service.streamChatCompletion({
      messages: [USER_MSG],
      models: ['claude-sonnet-4-6', 'claude-opus-4-7'],
      retries: 0,
    })

    expect(result.model).toBe('claude-opus-4-7')
    expect(await result.finalText).toBe('recovered')
    expect(streamTextFn).toHaveBeenCalledTimes(2)
  })

  it('does not fall back on permanent 4xx connect errors', async () => {
    const { service, streamTextFn } = buildStreamService()
    const perm = Object.assign(new Error('unauthorized'), { status: 401 })
    streamTextFn.mockImplementationOnce(() => {
      throw perm
    })

    await expect(
      service.streamChatCompletion({
        messages: [USER_MSG],
        models: ['claude-sonnet-4-6', 'claude-opus-4-7'],
        retries: 0,
      }),
    ).rejects.toThrow('unauthorized')

    expect(streamTextFn).toHaveBeenCalledTimes(1)
  })

  it('uses default models when none provided', async () => {
    const { service, streamTextFn } = buildStreamService()
    streamTextFn.mockReturnValueOnce(fakeStreamResult())

    const result = await service.streamChatCompletion({
      messages: [USER_MSG],
      retries: 0,
    })

    expect(result.model).toBe('claude-sonnet-4-6')
  })

  it('routes model names through the anthropic provider', async () => {
    const anthropicResolve = vi.fn((model: string) => ({
      provider: 'anthropic',
      modelId: model,
    }))
    const anthropicProviderFactory: AnthropicProviderFactory = vi.fn(() => ({
      languageModel: anthropicResolve as never,
      webSearchTool: vi.fn() as never,
    }))

    const streamTextFn = vi.fn().mockReturnValue(fakeStreamResult())
    const service = new LlmService(
      createMockLogger(),
      streamTextFn as unknown as StreamTextFn,
      vi.fn() as unknown as GenerateTextFn,
      vi.fn() as unknown as GenerateObjectFn,
      anthropicProviderFactory,
    )

    await service.streamChatCompletion({
      messages: [USER_MSG],
      models: ['claude-sonnet-4-6'],
      retries: 0,
    })

    expect(anthropicProviderFactory).toHaveBeenCalledWith({
      apiKey: 'test-anthropic-key',
    })
    expect(anthropicResolve).toHaveBeenCalledWith('claude-sonnet-4-6')
    expect(firstOrThrow(streamTextFn.mock.calls)[0].model).toEqual({
      provider: 'anthropic',
      modelId: 'claude-sonnet-4-6',
    })
  })

  it('registers Anthropic native web search and sets onChunk', async () => {
    const nativeTool = { __native: true }
    const webSearchTool = vi.fn(() => nativeTool)
    const anthropicProviderFactory: AnthropicProviderFactory = () => ({
      languageModel: ((m: string) => ({
        provider: 'anthropic',
        modelId: m,
      })) as never,
      webSearchTool: webSearchTool as never,
    })
    const streamTextFn = vi.fn().mockReturnValue(fakeStreamResult())
    const service = new LlmService(
      createMockLogger(),
      streamTextFn as unknown as StreamTextFn,
      vi.fn() as unknown as GenerateTextFn,
      vi.fn() as unknown as GenerateObjectFn,
      anthropicProviderFactory,
    )

    const spec = { kind: 'native_web_search' as const, maxUses: 3 }
    await service.streamChatCompletion({
      messages: [USER_MSG],
      models: ['claude-sonnet-4-6'],
      tools: { web_search: spec },
      retries: 0,
    })

    expect(webSearchTool).toHaveBeenCalledWith(spec)
    const call = firstOrThrow(streamTextFn.mock.calls)[0]
    expect(call.tools.web_search).toBe(nativeTool)
    expect(typeof call.onChunk).toBe('function')
  })

  it('fires tool hooks for native web search from onChunk', async () => {
    const anthropicProviderFactory: AnthropicProviderFactory = () => ({
      languageModel: ((m: string) => ({
        provider: 'anthropic',
        modelId: m,
      })) as never,
      webSearchTool: (() => ({})) as never,
    })
    const streamTextFn = vi.fn().mockReturnValue(fakeStreamResult())
    const service = new LlmService(
      createMockLogger(),
      streamTextFn as unknown as StreamTextFn,
      vi.fn() as unknown as GenerateTextFn,
      vi.fn() as unknown as GenerateObjectFn,
      anthropicProviderFactory,
    )
    const onToolCallStart = vi.fn()
    const onToolCallEnd = vi.fn()

    await service.streamChatCompletion({
      messages: [USER_MSG],
      models: ['claude-sonnet-4-6'],
      tools: { web_search: { kind: 'native_web_search' } },
      onToolCallStart,
      onToolCallEnd,
      retries: 0,
    })

    const { onChunk } = firstOrThrow(streamTextFn.mock.calls)[0]
    onChunk({
      chunk: {
        type: 'tool-call',
        toolName: 'web_search',
        input: { q: 'x' },
        toolCallId: 'native-call-1',
      },
    })
    onChunk({
      chunk: {
        type: 'tool-result',
        toolName: 'web_search',
        input: { q: 'x' },
        output: { results: [] },
        toolCallId: 'native-call-1',
      },
    })

    expect(onToolCallStart).toHaveBeenCalledWith({
      name: 'web_search',
      input: { q: 'x' },
      toolCallId: 'native-call-1',
    })
    expect(onToolCallEnd).toHaveBeenCalledWith({
      name: 'web_search',
      input: { q: 'x' },
      output: { results: [] },
      toolCallId: 'native-call-1',
    })
  })

  it('logs an error surfaced through streamText onError', async () => {
    const streamTextFn = vi.fn().mockReturnValue(fakeStreamResult())
    const logger = createMockLogger()
    const service = new LlmService(
      logger,
      streamTextFn as unknown as StreamTextFn,
      vi.fn() as unknown as GenerateTextFn,
      vi.fn() as unknown as GenerateObjectFn,
      stubAnthropicFactory,
    )

    const onStreamError = vi.fn()
    await service.streamChatCompletion({
      messages: [USER_MSG],
      models: ['claude-sonnet-4-6'],
      retries: 0,
      onStreamError,
    })

    // streamText swallows generation errors by default (they surface only via
    // the onError callback, never thrown), so the service must register one and
    // both log it AND forward it via onStreamError — otherwise a mid-generation
    // provider failure is silent and the consumer treats the turn as clean.
    const { onError } = firstOrThrow(streamTextFn.mock.calls)[0]
    expect(typeof onError).toBe('function')
    const boom = new Error('provider exploded mid-generation')
    onError({ error: boom })

    expect(logger.error).toHaveBeenCalledWith(
      expect.objectContaining({ err: boom }),
      'streamText error during generation',
    )
    expect(onStreamError).toHaveBeenCalledWith(boom)
  })

  it('leaves no unhandled rejection when the stream ends with no output', async () => {
    // Like the SDK, the rejections exist only once a getter is read.
    const noOutput = new Error(
      'No output generated. Check the stream for errors.',
    )
    const { service, streamTextFn } = buildStreamService()
    streamTextFn.mockReturnValueOnce({
      textStream: fakeTextStream([]),
      get text() {
        return Promise.reject(noOutput)
      },
      get toolCalls() {
        return Promise.reject(noOutput)
      },
      get totalUsage() {
        return Promise.reject(noOutput)
      },
    })
    const unhandled = vi.fn()
    process.on('unhandledRejection', unhandled)
    try {
      const result = await service.streamChatCompletion({
        messages: [USER_MSG],
        models: ['claude-sonnet-4-6'],
        retries: 0,
      })
      await new Promise((resolve) => setImmediate(resolve))

      expect(unhandled).not.toHaveBeenCalled()
      await expect(result.finalText).rejects.toBe(noOutput)
    } finally {
      process.off('unhandledRejection', unhandled)
    }
  })
})

describe('LlmService.buildToolSet (via streamChatCompletion)', () => {
  beforeEach(() => {
    vi.stubEnv('ANTHROPIC_API_KEY', 'test-anthropic-key')
    vi.stubEnv('AI_MODELS', 'claude-sonnet-4-6')
    vi.stubEnv('TOGETHER_AI_KEY', undefined)
  })

  afterEach(() => {
    vi.unstubAllEnvs()
  })

  it('fires onToolCallStart before execute and onToolCallEnd after with output', async () => {
    const streamTextFn = vi.fn().mockReturnValue(fakeStreamResult())
    const logger = createMockLogger()
    const service = new LlmService(
      logger,
      streamTextFn as unknown as StreamTextFn,
      vi.fn() as unknown as GenerateTextFn,
      vi.fn() as unknown as GenerateObjectFn,
      stubAnthropicFactory,
    )

    const events: Array<{
      phase: 'start' | 'end'
      name: string
      input: unknown
      output?: unknown
    }> = []

    await service.streamChatCompletion({
      messages: [USER_MSG],
      models: ['claude-sonnet-4-6'],
      retries: 0,
      tools: {
        lookup_voter: {
          description: 'Look up voter',
          inputSchema: z.object({ voterId: z.number() }),
          execute: async (input: unknown) => {
            const { voterId } = input as { voterId: number }
            return Promise.resolve({ id: voterId, name: 'Jane' })
          },
        },
      },
      onToolCallStart: ({ name, input }) => {
        events.push({ phase: 'start', name, input })
      },
      onToolCallEnd: ({ name, input, output }) => {
        events.push({ phase: 'end', name, input, output })
      },
    })

    const passedTools = firstOrThrow(streamTextFn.mock.calls)[0]
      .tools as Record<
      string,
      {
        execute: (input: unknown, options: ToolCallOptions) => Promise<unknown>
      }
    >
    await passedTools.lookup_voter?.execute({ voterId: 7 }, toolCallOptions)

    expect(events).toEqual([
      { phase: 'start', name: 'lookup_voter', input: { voterId: 7 } },
      {
        phase: 'end',
        name: 'lookup_voter',
        input: { voterId: 7 },
        output: { id: 7, name: 'Jane' },
      },
    ])
  })

  it('fires onToolCallError with the call id when execute throws, and still throws', async () => {
    const streamTextFn = vi.fn().mockReturnValue(fakeStreamResult())
    const service = new LlmService(
      createMockLogger(),
      streamTextFn as unknown as StreamTextFn,
      vi.fn() as unknown as GenerateTextFn,
      vi.fn() as unknown as GenerateObjectFn,
      stubAnthropicFactory,
    )
    const onToolCallEnd = vi.fn()
    const onToolCallError = vi.fn()
    const boom = new Error('warehouse down')

    await service.streamChatCompletion({
      messages: [USER_MSG],
      models: ['claude-sonnet-4-6'],
      retries: 0,
      tools: {
        lookup_voter: {
          description: 'Look up voter',
          inputSchema: z.object({ voterId: z.number() }),
          execute: () => Promise.reject(boom),
        },
      },
      onToolCallEnd,
      onToolCallError,
    })

    const passedTools = firstOrThrow(streamTextFn.mock.calls)[0]
      .tools as Record<
      string,
      {
        execute: (input: unknown, options: ToolCallOptions) => Promise<unknown>
      }
    >
    await expect(
      passedTools.lookup_voter?.execute({ voterId: 7 }, toolCallOptions),
    ).rejects.toBe(boom)

    expect(onToolCallError).toHaveBeenCalledWith({
      name: 'lookup_voter',
      input: { voterId: 7 },
      toolCallId: toolCallOptions.toolCallId,
      error: boom,
    })
    expect(onToolCallEnd).not.toHaveBeenCalled()
  })

  it.each(['request', 'sdk', 'neither'] as const)(
    'cancels rather than exposing a private tool error (%s abort)',
    async (source) => {
      const { service, streamTextFn } = buildStreamService()
      streamTextFn.mockReturnValueOnce(fakeStreamResult())
      const request = new AbortController()
      const sdk = new AbortController()
      const cancellation = new DOMException('synthetic abort', 'AbortError')
      const privateFailure = new Error('SYNTHETIC_PRIVATE_TOOL_DETAIL')
      const onToolCallError = vi.fn()
      const onToolCallEnd = vi.fn()
      const onStreamError = vi.fn()
      const execute = (_input: object, options?: ToolCallOptions) => {
        if (source === 'request') request.abort(cancellation)
        if (source === 'sdk') sdk.abort(cancellation)
        options?.abortSignal?.throwIfAborted()
        throw privateFailure
      }

      await requestAbortSignal.run(request.signal, () =>
        service.streamChatCompletion({
          messages: [USER_MSG],
          abortSignal: sdk.signal,
          retries: 0,
          tools: {
            query_people_data: {
              description: 'Read synthetic people data',
              inputSchema: z.object({ sql: z.string() }),
              execute,
            },
          },
          onToolCallEnd,
          onToolCallError,
          onStreamError,
        }),
      )
      const call = firstOrThrow(
        streamTextFn.mock.calls,
      )[0] as Parameters<StreamTextFn>[0]
      const tool = call.tools?.query_people_data
      if (!tool?.execute) throw new Error('expected query_people_data tool')
      const input = { sql: 'SELECT Synthetic FROM people_data' }
      const pending = tool.execute(input, {
        ...toolCallOptions,
        abortSignal: sdk.signal,
      })

      if (source === 'neither') {
        await expect(pending).rejects.toThrow(/^People data tool failed$/)
        expect(onToolCallError).toHaveBeenCalledWith({
          name: 'query_people_data',
          input,
          toolCallId: toolCallOptions.toolCallId,
          error: new Error('People data tool failed'),
        })
      } else {
        await expect(pending).rejects.toBe(cancellation)
        expect(call.abortSignal?.aborted).toBe(true)
        expect(onToolCallError).not.toHaveBeenCalled()
        await call.onError?.({ error: cancellation })
        expect(onStreamError).not.toHaveBeenCalled()
      }
      expect(onToolCallEnd).not.toHaveBeenCalled()
    },
  )

  it('does not report a throwing onToolCallEnd hook as a failed tool call', async () => {
    const streamTextFn = vi.fn().mockReturnValue(fakeStreamResult())
    const service = new LlmService(
      createMockLogger(),
      streamTextFn as unknown as StreamTextFn,
      vi.fn() as unknown as GenerateTextFn,
      vi.fn() as unknown as GenerateObjectFn,
      stubAnthropicFactory,
    )
    const hookError = new Error('hook broke')
    const onToolCallEnd = vi.fn(() => {
      throw hookError
    })
    const onToolCallError = vi.fn()

    await service.streamChatCompletion({
      messages: [USER_MSG],
      models: ['claude-sonnet-4-6'],
      retries: 0,
      tools: {
        lookup_voter: {
          description: 'Look up voter',
          inputSchema: z.object({ voterId: z.number() }),
          execute: () => Promise.resolve({ id: 7 }),
        },
      },
      onToolCallEnd,
      onToolCallError,
    })

    const passedTools = firstOrThrow(streamTextFn.mock.calls)[0]
      .tools as Record<
      string,
      {
        execute: (input: unknown, options: ToolCallOptions) => Promise<unknown>
      }
    >
    await expect(
      passedTools.lookup_voter?.execute({ voterId: 7 }, toolCallOptions),
    ).rejects.toBe(hookError)

    expect(onToolCallEnd).toHaveBeenCalledTimes(1)
    expect(onToolCallError).not.toHaveBeenCalled()
  })

  it('logs tool execution success with tool name and input preview', async () => {
    const streamTextFn = vi.fn().mockReturnValue(fakeStreamResult())
    const logger = createMockLogger()
    const service = new LlmService(
      logger,
      streamTextFn as unknown as StreamTextFn,
      vi.fn() as unknown as GenerateTextFn,
      vi.fn() as unknown as GenerateObjectFn,
      stubAnthropicFactory,
    )

    await service.streamChatCompletion({
      messages: [USER_MSG],
      models: ['claude-sonnet-4-6'],
      retries: 0,
      tools: {
        lookup_voter: {
          description: 'Look up voter',
          inputSchema: z.object({ voterId: z.number() }),
          execute: async (input: unknown) => {
            const { voterId } = input as { voterId: number }
            return Promise.resolve({ id: voterId, name: 'Jane' })
          },
        },
      },
    })

    const passedTools = firstOrThrow(streamTextFn.mock.calls)[0]
      .tools as Record<
      string,
      {
        execute: (input: unknown, options: ToolCallOptions) => Promise<unknown>
      }
    >
    const lookupVoterTool = passedTools.lookup_voter
    if (!lookupVoterTool) throw new Error('expected lookup_voter tool')
    const wrapped = lookupVoterTool.execute

    await wrapped({ voterId: 42 }, toolCallOptions)

    expect(logger.info).toHaveBeenCalledWith(
      expect.objectContaining({
        toolName: 'lookup_voter',
        inputPreview: JSON.stringify({ voterId: 42 }),
      }),
      'LLM tool executed',
    )
  })

  it('wraps tool execute() so failures are logged with tool name and input preview', async () => {
    const streamTextFn = vi.fn().mockReturnValue(fakeStreamResult())
    const logger = createMockLogger()
    const service = new LlmService(
      logger,
      streamTextFn as unknown as StreamTextFn,
      vi.fn() as unknown as GenerateTextFn,
      vi.fn() as unknown as GenerateObjectFn,
      stubAnthropicFactory,
    )

    const upstream = new Error('upstream broke')
    await service.streamChatCompletion({
      messages: [USER_MSG],
      models: ['claude-sonnet-4-6'],
      retries: 0,
      tools: {
        broken_tool: {
          description: 'Always fails',
          inputSchema: z.object({ id: z.number() }),
          execute: () => {
            throw upstream
          },
        },
      },
    })

    const passedTools = firstOrThrow(streamTextFn.mock.calls)[0]
      .tools as Record<
      string,
      {
        execute: (input: unknown, options: ToolCallOptions) => Promise<unknown>
      }
    >
    const brokenTool = passedTools.broken_tool
    if (!brokenTool) throw new Error('expected broken_tool tool')
    const wrapped = brokenTool.execute

    await expect(wrapped({ id: 7 }, toolCallOptions)).rejects.toBe(upstream)

    expect(logger.error).toHaveBeenCalledWith(
      expect.objectContaining({
        err: upstream,
        toolName: 'broken_tool',
        inputPreview: JSON.stringify({ id: 7 }),
      }),
      'LLM tool execution failed',
    )
  })

  it('produces a safe inputPreview when input contains BigInt', async () => {
    const streamTextFn = vi.fn().mockReturnValue(fakeStreamResult())
    const logger = createMockLogger()
    const service = new LlmService(
      logger,
      streamTextFn as unknown as StreamTextFn,
      vi.fn() as unknown as GenerateTextFn,
      vi.fn() as unknown as GenerateObjectFn,
      stubAnthropicFactory,
    )

    const upstream = new Error('boom')
    await service.streamChatCompletion({
      messages: [USER_MSG],
      models: ['claude-sonnet-4-6'],
      retries: 0,
      tools: {
        bigint_tool: {
          description: 'BigInt input',
          inputSchema: z.unknown(),
          execute: () => {
            throw upstream
          },
        },
      },
    })

    const passedTools = firstOrThrow(streamTextFn.mock.calls)[0]
      .tools as Record<
      string,
      {
        execute: (input: unknown, options: ToolCallOptions) => Promise<unknown>
      }
    >

    await expect(
      passedTools.bigint_tool?.execute({ big: 5n }, toolCallOptions),
    ).rejects.toBe(upstream)

    const call = firstOrThrow(
      (logger.error as ReturnType<typeof vi.fn>).mock.calls,
    )[0] as {
      inputPreview: string
    }
    expect(typeof call.inputPreview).toBe('string')
    expect(call.inputPreview.length).toBeGreaterThan(0)
  })
})

describe('toModelMessages conversion', () => {
  beforeEach(() => {
    vi.stubEnv('ANTHROPIC_API_KEY', 'test-anthropic-key')
    vi.stubEnv('AI_MODELS', 'claude-sonnet-4-6')
    vi.stubEnv('TOGETHER_AI_KEY', undefined)
  })

  afterEach(() => {
    vi.unstubAllEnvs()
  })

  it('passes a plain user string through to streamText as a ModelMessage', async () => {
    const { service, streamTextFn } = buildStreamService()
    streamTextFn.mockReturnValueOnce(fakeStreamResult())

    await service.streamChatCompletion({
      messages: [{ role: 'user', content: 'hello' }],
      models: ['claude-sonnet-4-6'],
      retries: 0,
    })

    expect(firstOrThrow(streamTextFn.mock.calls)[0].messages).toEqual([
      { role: 'user', content: 'hello' },
    ])
  })

  it('converts user array text parts to AI SDK text parts', async () => {
    const { service, streamTextFn } = buildStreamService()
    streamTextFn.mockReturnValueOnce(fakeStreamResult())

    await service.streamChatCompletion({
      messages: [
        {
          role: 'user',
          content: [
            { type: 'text', text: 'hello' },
            { type: 'text', text: ' world' },
          ],
        },
      ],
      models: ['claude-sonnet-4-6'],
      retries: 0,
    })

    expect(firstOrThrow(streamTextFn.mock.calls)[0].messages).toEqual([
      {
        role: 'user',
        content: [
          { type: 'text', text: 'hello' },
          { type: 'text', text: ' world' },
        ],
      },
    ])
  })

  it('throws when the messages list contains an unsupported role', async () => {
    const { service } = buildStreamService()

    await expect(
      service.streamChatCompletion({
        messages: [
          { role: 'function', name: 'old_fn', content: 'legacy' } as never,
        ],
        models: ['claude-sonnet-4-6'],
        retries: 0,
      }),
    ).rejects.toThrow(
      'Unsupported message role for AI SDK conversion: function',
    )
  })
})
