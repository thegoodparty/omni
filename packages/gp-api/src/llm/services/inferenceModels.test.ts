import { context, trace } from '@opentelemetry/api'
import { node } from '@opentelemetry/sdk-node'
import {
  InMemorySpanExporter,
  SimpleSpanProcessor,
} from '@opentelemetry/sdk-trace-base'
import { generateText, streamText } from 'ai'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { z } from 'zod'
import { resolveAgentModel } from '@/agents/agentModels'
import { agentRunSpanProcessor, withAgentRunSpan } from '@/agents/agentRunSpans'
import { createMockLogger } from '@/shared/test-utils/mockLogger.util'
import { modelCatalog } from '../modelCatalog'
import { agentTraceTracer } from './agentTrace'
import { resolveInferenceModel } from './inferenceModels'
import {
  bedrockEventStream,
  scannedPdfFixture,
} from './inferenceWire.test-utils'
import { LlmService } from './llm.service'

const sonnet = 'bedrock.anthropic.claude-sonnet-4-6'
const opus = 'bedrock.anthropic.claude-opus-4-7'
const invokeUrl = (modelId: string) =>
  `https://bedrock-runtime.us-west-2.amazonaws.com/model/us.${modelId.slice('bedrock.'.length)}/invoke`

const telemetry = { isEnabled: true, recordInputs: false, recordOutputs: false }
const message = {
  id: 'test-response',
  type: 'message',
  role: 'assistant',
  model: sonnet,
  stop_reason: null,
  stop_sequence: null,
  usage: {
    input_tokens: 20,
    output_tokens: 5,
    cache_creation_input_tokens: 10,
    cache_read_input_tokens: 40,
  },
}
const ok = (text: string, model = sonnet) =>
  Response.json({
    ...message,
    model,
    content: [{ type: 'text', text }],
    stop_reason: 'end_turn',
  })
const streamEvents = [
  { type: 'message_start', message: { ...message, content: [] } },
  {
    type: 'content_block_start',
    index: 0,
    content_block: { type: 'text', text: '' },
  },
  {
    type: 'content_block_delta',
    index: 0,
    delta: { type: 'text_delta', text: 'Synthetic answer.' },
  },
  { type: 'content_block_stop', index: 0 },
  {
    type: 'message_delta',
    delta: { stop_reason: 'end_turn', stop_sequence: null },
    usage: { output_tokens: 5 },
  },
  { type: 'message_stop' },
]

let tracerProvider: node.NodeTracerProvider | undefined

beforeEach(() => {
  vi.stubEnv('NODE_ENV', 'production')
  vi.stubEnv('OTEL_SERVICE_ENVIRONMENT', 'dev')
  vi.stubEnv('ANTHROPIC_API_KEY', undefined)
  vi.stubEnv('AI_MODELS', sonnet)
  vi.stubEnv('AWS_PROFILE', undefined)
  vi.stubEnv('AWS_ACCESS_KEY_ID', 'test-access-key')
  vi.stubEnv('AWS_SECRET_ACCESS_KEY', 'test-secret-key')
  vi.stubEnv('AWS_SESSION_TOKEN', 'test-task-session')
  vi.stubEnv('AWS_BEARER_TOKEN_BEDROCK', 'unused-test-bearer')
})

afterEach(async () => {
  if (tracerProvider) {
    await tracerProvider.shutdown()
    tracerProvider = undefined
    context.disable()
    trace.disable()
  }
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
})

it.each(['dev', 'prod', 'preview'])(
  'uses the exact AWS-owned Claude profiles in %s',
  async (deployment) => {
    vi.stubEnv('OTEL_SERVICE_ENVIRONMENT', deployment)
    const fetch = vi.fn<typeof globalThis.fetch>(async () =>
      ok('Synthetic answer.'),
    )
    vi.stubGlobal('fetch', fetch)
    const ids = modelCatalog.bedrock.map((id) => `bedrock.${id}` as const)
    for (const id of ids) {
      const resolved = resolveAgentModel(id)
      expect(resolved).toMatchObject({
        provider: 'bedrock',
        modelId: id,
        model: {
          provider: 'bedrock.anthropic.messages',
          modelId: `us.${id.slice('bedrock.'.length)}`,
        },
      })
      await generateText({
        model: resolved.model,
        prompt: 'Synthetic prompt.',
        maxRetries: 0,
      })
    }
    expect(fetch.mock.calls.map(([url]) => url)).toEqual(ids.map(invokeUrl))
    for (const [input, init] of fetch.mock.calls) {
      const request = new Request(input, init)
      expect(request.headers.get('authorization')).toMatch(/^AWS4-HMAC-SHA256 /)
      expect(request.headers.get('x-amz-security-token')).toBe(
        'test-task-session',
      )
    }
  },
)

it('rejects models outside the catalog before a deployed call', () => {
  const fetch = vi.fn()
  vi.stubGlobal('fetch', fetch)
  for (const id of [
    'bedrock.anthropic.claude-unknown',
    'fireworks.unknown',
    'claude-haiku-4-5',
  ]) {
    expect(() => resolveInferenceModel(id)).toThrow(
      /Unsupported gp-api inference model/,
    )
  }
  expect(fetch).not.toHaveBeenCalled()
})

it('keeps the direct Anthropic model IDs for local inference', () => {
  vi.stubEnv('NODE_ENV', 'development')
  expect(resolveInferenceModel(sonnet)).toMatchObject({
    modelId: 'claude-sonnet-4-6',
  })
})

it('sends the actual 10DLC vision payload and Zod-validated schema through InvokeModel', async () => {
  const fetch = vi.fn<typeof globalThis.fetch>(async () => ok('{"ready":true}'))
  vi.stubGlobal('fetch', fetch)
  const llm = new LlmService(createMockLogger())
  await expect(
    llm.jsonCompletion({
      messages: [
        {
          role: 'user',
          content: [
            { type: 'text', text: 'Read the synthetic filing.' },
            {
              type: 'file',
              data: new Uint8Array(scannedPdfFixture),
              mediaType: 'application/pdf',
            },
          ],
        },
      ],
      schema: z.strictObject({ ready: z.boolean() }),
      maxTokens: 512,
      userId: 'synthetic-user',
      retries: 0,
    }),
  ).resolves.toMatchObject({ model: sonnet, object: { ready: true } })
  expect(fetch).toHaveBeenCalledOnce()
  const [input, init] = fetch.mock.calls[0] ?? []
  if (!input) throw new Error('Missing scanned PDF request')
  const request = new Request(input, init)
  expect(request.url).toBe(invokeUrl(sonnet))
  expect(request.headers.has('x-user-id')).toBe(false)
  const body = z.json().parse(await request.json())
  expect(body).toMatchObject({
    max_tokens: 512,
    anthropic_version: 'bedrock-2023-05-31',
    output_config: {
      format: { type: 'json_schema', schema: { additionalProperties: false } },
    },
    messages: [
      {
        content: [
          { type: 'text', text: 'Read the synthetic filing.' },
          {
            type: 'document',
            source: {
              type: 'base64',
              media_type: 'application/pdf',
              data: scannedPdfFixture.toString('base64'),
            },
          },
        ],
      },
    ],
  })
  expect(body).not.toHaveProperty('tools')
  expect(body).not.toHaveProperty('model')
})

it('keeps one-off tool schema and ordered same-provider fallback', async () => {
  const realFetch = vi.fn<typeof globalThis.fetch>(async (input) =>
    String(input) === invokeUrl(sonnet)
      ? Response.json({ message: 'Synthetic outage' }, { status: 503 })
      : Response.json({
          ...message,
          model: opus,
          content: [
            {
              type: 'tool_use',
              id: 'tool-1',
              name: 'submit',
              input: { ready: true },
            },
          ],
          stop_reason: 'tool_use',
        }),
  )
  vi.stubGlobal('fetch', realFetch)
  const parameters = {
    type: 'object' as const,
    properties: { ready: { type: 'boolean' as const } },
    required: ['ready'],
  }
  await expect(
    new LlmService(createMockLogger()).toolCompletion({
      messages: [{ role: 'user', content: 'Submit a synthetic result.' }],
      models: [sonnet, opus],
      tools: [{ type: 'function', function: { name: 'submit', parameters } }],
      toolChoice: { type: 'function', function: { name: 'submit' } },
      retries: 0,
    }),
  ).resolves.toMatchObject({
    model: opus,
    toolCalls: [
      {
        id: 'tool-1',
        function: { name: 'submit', arguments: '{"ready":true}' },
      },
    ],
  })
  const [input, init] = realFetch.mock.calls.at(-1) ?? []
  if (!input) throw new Error('Missing forced tool request')
  expect(realFetch.mock.calls.map(([url]) => url)).toEqual([
    invokeUrl(sonnet),
    invokeUrl(sonnet),
    invokeUrl(sonnet),
    invokeUrl(opus),
  ])
  expect(z.json().parse(await new Request(input, init).json())).toMatchObject({
    max_tokens: 64_000,
    tools: [{ name: 'submit', input_schema: parameters }],
    tool_choice: { type: 'tool', name: 'submit' },
  })
})

it('keeps private tools on Bedrock without caching and never switches models on asynchronous stream failure', async () => {
  const fetch = vi.fn<typeof globalThis.fetch>(async () =>
    bedrockEventStream([
      ...streamEvents.slice(0, 4),
      {
        type: 'error',
        error: {
          type: 'overloaded_error',
          message: 'Synthetic private payload',
        },
      },
    ]),
  )
  const onStreamError = vi.fn()
  vi.stubGlobal('fetch', fetch)
  const turn = await new LlmService(createMockLogger()).streamChatCompletion({
    messages: [{ role: 'user', content: 'Synthetic private question.' }],
    models: [sonnet, opus],
    tools: {
      query_people_data: {
        description: 'Read people data.',
        inputSchema: z.object({}),
        execute: vi.fn(),
      },
    },
    onStreamError,
  })
  const chunks: string[] = []
  for await (const chunk of turn.textStream) chunks.push(chunk)
  expect(chunks.join('')).toBe('Synthetic answer.')
  expect(onStreamError).toHaveBeenCalledExactlyOnceWith(
    new Error('Model generation failed'),
  )
  expect(turn.model).toBe(sonnet)
  expect(fetch).toHaveBeenCalledOnce()
  const [input, init] = fetch.mock.calls[0] ?? []
  if (!input) throw new Error('Missing streaming request')
  const request = new Request(input, init)
  expect(request.url).toBe(`${invokeUrl(sonnet)}-with-response-stream`)
  const body = z.json().parse(await request.json())
  expect(body).toMatchObject({ max_tokens: 64_000 })
  expect(JSON.stringify(body)).not.toContain('cache_control')
})

it.each(['stream', 'generate'] as const)(
  'exports one SDK generation without content for %s',
  async (mode) => {
    const exporter = new InMemorySpanExporter()
    tracerProvider = new node.NodeTracerProvider({
      spanProcessors: [
        agentRunSpanProcessor,
        new SimpleSpanProcessor(exporter),
      ],
    })
    tracerProvider.register()
    vi.stubGlobal(
      'fetch',
      vi.fn(
        mode === 'stream'
          ? async () => bedrockEventStream(streamEvents)
          : async () => ok('Synthetic answer.'),
      ),
    )
    const options = {
      model: resolveAgentModel(sonnet).model,
      prompt: 'Synthetic prompt.',
      maxRetries: 0,
    }
    if (mode === 'generate') {
      await withAgentRunSpan(
        {
          runId: 'run-1',
          agent: 'case-scout',
          shapeHash: 'shape',
          model: sonnet,
          provider: 'bedrock',
        },
        () => generateText({ ...options, experimental_telemetry: telemetry }),
      )
      expect(
        exporter
          .getFinishedSpans()
          .find((s) => s.name === 'invoke_agent case-scout')?.attributes,
      ).toMatchObject({
        'gen_ai.operation.name': 'invoke_agent',
        'gen_ai.provider.name': 'bedrock',
        'gen_ai.request.model': sonnet,
      })
    } else {
      await expect(
        streamText({
          ...options,
          experimental_telemetry: {
            ...telemetry,
            tracer: agentTraceTracer({
              conversationId: 'chat-1',
              agentName: 'chief_of_staff',
            }),
          },
        }).text,
      ).resolves.toBe('Synthetic answer.')
    }
    const generations = exporter
      .getFinishedSpans()
      .filter(
        ({ attributes }) => attributes['gen_ai.operation.name'] === 'chat',
      )
    expect(generations).toHaveLength(1)
    expect(generations[0]?.attributes).toMatchObject({
      'agento11y.record': true,
      'gen_ai.system': 'bedrock.anthropic.messages',
      'gen_ai.provider.name': 'bedrock',
      'gen_ai.request.model': 'us.anthropic.claude-sonnet-4-6',
      'gen_ai.response.model': sonnet,
      'gen_ai.usage.input_tokens': 70,
      'gen_ai.usage.output_tokens': 5,
      'ai.usage.inputTokenDetails.cacheReadTokens': 40,
      'ai.usage.inputTokenDetails.cacheWriteTokens': 10,
    })
    expect(
      JSON.stringify(exporter.getFinishedSpans().map((s) => s.attributes)),
    ).not.toMatch(/Synthetic (prompt|answer)/)
  },
)

it('calls Fireworks only with an explicit hosted model and its own key', async () => {
  const modelId = 'accounts/fireworks/models/deepseek-v4p1-flash-1017'
  const ref = 'fireworks.deepseek-v4p1-flash-1017'
  vi.stubEnv('FIREWORKS_API_KEY', undefined)
  await expect(
    generateText({
      model: resolveInferenceModel(ref),
      prompt: 'Synthetic prompt.',
      maxRetries: 0,
    }),
  ).rejects.toThrow(/Fireworks API key/i)
  vi.stubEnv('FIREWORKS_API_KEY', 'test-only')
  const fetch = vi.fn<typeof globalThis.fetch>(async () =>
    Response.json({
      id: 'synthetic',
      model: modelId,
      created: 1,
      choices: [
        {
          index: 0,
          message: { role: 'assistant', content: 'Ready.' },
          finish_reason: 'stop',
        },
      ],
      usage: { prompt_tokens: 6, completion_tokens: 2, total_tokens: 8 },
    }),
  )
  vi.stubGlobal('fetch', fetch)
  const llm = new LlmService(createMockLogger())
  const messages = [{ role: 'user' as const, content: 'Synthetic input.' }]
  await expect(
    llm.chatCompletion({ messages, models: [sonnet, ref], retries: 0 }),
  ).rejects.toThrow('Cannot mix inference providers')
  expect(fetch).not.toHaveBeenCalled()
  await expect(
    llm.chatCompletion({ messages, models: [ref], retries: 0 }),
  ).resolves.toMatchObject({ content: 'Ready.', model: ref })
  const [input, init] = fetch.mock.calls[0] ?? []
  if (!input) throw new Error('Missing Fireworks request')
  const request = new Request(input, init)
  expect(request.url).toBe(
    'https://api.fireworks.ai/inference/v1/chat/completions',
  )
  expect(request.headers.get('authorization')).toBe('Bearer test-only')
  expect(z.json().parse(await request.json())).toMatchObject({ model: modelId })
})
