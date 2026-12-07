import {
  AccessDeniedException,
  BedrockClient,
  GetInferenceProfileCommand,
} from '@aws-sdk/client-bedrock'
import { context, SpanStatusCode, trace } from '@opentelemetry/api'
import { resourceFromAttributes } from '@opentelemetry/resources'
import { node } from '@opentelemetry/sdk-node'
import {
  InMemorySpanExporter,
  SimpleSpanProcessor,
} from '@opentelemetry/sdk-trace-base'
import { generateObject, generateText, streamText, tool } from 'ai'
import { mockClient } from 'aws-sdk-client-mock'
import {
  afterAll,
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest'
import { z } from 'zod'
import { AgentModels } from '@/agents/agentModels'
import { agentRunSpanProcessor, withAgentRunSpan } from '@/agents/agentRunSpans'
import { otelResourceAttributes } from '@/observability/otel/resource'
import { createMockLogger } from '@/shared/test-utils/mockLogger.util'
import {
  resolveAnthropicInference,
  resolveInferenceModel,
  useBedrockForProduct,
} from './inferenceModels'
import { ChatScope } from '@/generated/prisma'
import { inferenceSpanProcessor } from './inferenceSpans'
import {
  bedrockEventStream,
  scannedPdfFixture,
} from './inferenceWire.test-utils'
import { LlmService } from './llm.service'

const profileArn =
  'arn:aws:bedrock:us-west-2:000000000000:application-inference-profile/abcdef123456'
const validationEnv = { AI_INFERENCE_VALIDATION_ENABLED: 'true' }
const devValidation = {
  ...validationEnv,
  OTEL_SERVICE_ENVIRONMENT: 'dev',
  NODE_ENV: 'production',
}
const sonnet = 'claude-sonnet-4-6'
const bedrockRef = `bedrock:${sonnet}`
const modelArns = (modelId: string) =>
  ['us-east-1', 'us-east-2', 'us-west-2'].map((region) => ({
    modelArn: `arn:aws:bedrock:${region}::foundation-model/anthropic.${modelId}`,
  }))
const profile = {
  inferenceProfileName: `gp-api-dev-background-${sonnet}`,
  inferenceProfileArn: profileArn,
  type: 'APPLICATION',
  status: 'ACTIVE',
  models: modelArns(sonnet),
} as const
const bedrockEnv = {
  ...validationEnv,
  BEDROCK_INFERENCE_PROFILE_ARNS: JSON.stringify({
    [`background:${sonnet}`]: profileArn,
  }),
}
const fireworksModel = 'accounts/fireworks/models/test-open-model'
const fireworksRef = `fireworks:${fireworksModel}`
const fireworksEnv = {
  ...validationEnv,
  FIREWORKS_VALIDATION_MODEL: fireworksModel,
}
const tools = {
  submitOutput: tool({
    inputSchema: z.object({ ready: z.boolean() }),
    execute: ({ ready }) => ready,
  }),
}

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

const bedrockControl = mockClient(BedrockClient)
const telemetry = { isEnabled: true, recordInputs: false, recordOutputs: false }
let exporter: InMemorySpanExporter
let provider: node.NodeTracerProvider

const generations = () =>
  exporter.getFinishedSpans().filter(({ attributes }) => {
    const op = attributes['gen_ai.operation.name']
    return (
      attributes['agento11y.record'] === true &&
      (op === 'chat' || op === 'invoke_agent') &&
      attributes['gen_ai.provider.name'] &&
      attributes['gen_ai.request.model']
    )
  })

beforeEach(() => {
  bedrockControl.reset()
  bedrockControl.rejects(new Error('Unexpected profile request'))
  vi.stubEnv('AWS_PROFILE', undefined)
  vi.stubEnv('AWS_ACCESS_KEY_ID', 'test-access-key')
  vi.stubEnv('AWS_SECRET_ACCESS_KEY', 'test-secret-key')
  vi.stubEnv('AWS_SESSION_TOKEN', 'test-task-session')
  vi.stubEnv('AWS_BEARER_TOKEN_BEDROCK', 'must-not-use')
  vi.stubEnv('OTEL_SERVICE_ENVIRONMENT', 'dev')
  exporter = new InMemorySpanExporter()
  provider = new node.NodeTracerProvider({
    resource: resourceFromAttributes(
      otelResourceAttributes({ includeInstanceId: true }),
    ),
    spanProcessors: [
      agentRunSpanProcessor,
      inferenceSpanProcessor,
      new SimpleSpanProcessor(exporter),
    ],
  })
  provider.register()
})

afterEach(async () => {
  await provider.shutdown()
  context.disable()
  trace.disable()
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

afterAll(() => bedrockControl.restore())

it('keeps the Anthropic entry point independent of the validation switch', () => {
  vi.stubEnv('AI_INFERENCE_VALIDATION_ENABLED', 'true')
  expect(
    resolveAnthropicInference('claude-opus-4-7', 'case-scout'),
  ).toMatchObject({
    provider: 'anthropic',
    modelId: 'claude-opus-4-7',
    model: { modelId: 'claude-opus-4-7', provider: 'anthropic.messages' },
  })
  expect(bedrockControl.calls()).toHaveLength(0)
})

it('selects product Bedrock only for full dev workload/model opt-ins', () => {
  const env = {
    ...devValidation,
    BEDROCK_PRODUCT_VALIDATION_TARGETS: JSON.stringify([
      `background:${sonnet}`,
      `one-off:${sonnet}`,
    ]),
  }
  expect(useBedrockForProduct('background', [sonnet], env)).toBe(true)
  expect(
    useBedrockForProduct('one-off', [sonnet, 'claude-opus-4-7'], env),
  ).toBe(false)
  expect(useBedrockForProduct('background', [sonnet], devValidation)).toBe(
    false,
  )
  expect(
    useBedrockForProduct('background', [sonnet], {
      ...env,
      OTEL_SERVICE_ENVIRONMENT: 'prod',
    }),
  ).toBe(false)
})

it('refuses Bedrock validation for a background agent with private people tools', () => {
  vi.stubEnv('OTEL_SERVICE_ENVIRONMENT', 'dev')
  vi.stubEnv('AI_INFERENCE_VALIDATION_ENABLED', 'true')
  vi.stubEnv(
    'BEDROCK_PRODUCT_VALIDATION_TARGETS',
    JSON.stringify([`background:${sonnet}`]),
  )
  expect(() =>
    new AgentModels().resolve(sonnet, ['query_people_data']),
  ).toThrow('not approved for agents with private people tools')
  expect(bedrockControl.calls()).toHaveLength(0)
})

describe('Bedrock profile validation', () => {
  it.each([
    {},
    { ...validationEnv, NODE_ENV: 'production' },
    { ...validationEnv, OTEL_SERVICE_ENVIRONMENT: 'prod' },
    { ...validationEnv, OTEL_SERVICE_ENVIRONMENT: 'preview' },
  ])('blocks Bedrock for %j', async (env) => {
    await expect(
      resolveInferenceModel(bedrockRef, { workload: 'background', env }),
    ).rejects.toThrow('Inference validation is disabled')
    expect(bedrockControl.calls()).toHaveLength(0)
  })

  it.each([
    [
      bedrockRef,
      { ...bedrockEnv, AWS_REGION: 'eu-west-1' },
      'requires us-west-2',
    ],
    [
      'bedrock:claude-unknown',
      bedrockEnv,
      'Unsupported Bedrock model reference',
    ],
    [
      'bedrock:claude-sonnet-5-5',
      bedrockEnv,
      'Missing Bedrock application profile for background:claude-sonnet-5-5',
    ],
    [
      bedrockRef,
      {
        ...bedrockEnv,
        BEDROCK_INFERENCE_PROFILE_ARNS: JSON.stringify({
          [`background:${sonnet}`]: profileArn.replace('application-', ''),
        }),
      },
      'Invalid Bedrock application profiles',
    ],
    [
      bedrockRef,
      {
        ...bedrockEnv,
        BEDROCK_INFERENCE_PROFILE_ARNS: JSON.stringify({
          [`background:${sonnet}`]: profileArn,
          [`chat:${sonnet}`]: profileArn,
        }),
      },
      'Invalid Bedrock application profiles',
    ],
  ] as const)(
    'rejects invalid configuration for %s: %s',
    async (ref, env, reason) => {
      await expect(
        resolveInferenceModel(ref, { workload: 'background', env }),
      ).rejects.toThrow(reason)
      expect(bedrockControl.calls()).toHaveLength(0)
    },
  )

  it.each([
    { models: modelArns('claude-sonnet-5-5') },
    { models: modelArns(sonnet).slice(1) },
    { inferenceProfileName: `gp-api-dev-chat-${sonnet}` },
    { inferenceProfileArn: `${profileArn}1` },
    { type: 'SYSTEM_DEFINED' },
  ] as const)(
    'rejects an opaque ARN whose AWS metadata differs: %j',
    async (mismatch) => {
      bedrockControl.on(GetInferenceProfileCommand).resolves({
        ...profile,
        ...mismatch,
      })
      await expect(
        resolveInferenceModel(bedrockRef, {
          workload: 'background',
          env: bedrockEnv,
        }),
      ).rejects.toThrow(
        `Bedrock application profile does not match background:${sonnet}`,
      )
    },
  )

  it.each([
    ['background', 'claude-sonnet-4-6'],
    ['background', 'claude-sonnet-5-5'],
    ['case-scout', 'claude-opus-4-7'],
  ] as const)(
    'resolves the exact model for %s: %s',
    async (workload, modelId) => {
      bedrockControl.on(GetInferenceProfileCommand).resolves({
        ...profile,
        inferenceProfileName: `gp-api-dev-${workload}-${modelId}`,
        models: modelArns(modelId),
      })
      const resolved = await resolveInferenceModel(`bedrock:${modelId}`, {
        workload,
        env: {
          ...validationEnv,
          OTEL_SERVICE_ENVIRONMENT: 'dev',
          NODE_ENV: 'production',
          BEDROCK_INFERENCE_PROFILE_ARNS: JSON.stringify({
            [`${workload}:${modelId}`]: profileArn,
          }),
        },
      })
      expect(resolved).toMatchObject({
        modelId,
        provider: 'bedrock',
        model: { modelId, provider: 'bedrock.anthropic.messages' },
      })
      expect(bedrockControl.calls()).toHaveLength(1)
      expect(
        bedrockControl.commandCalls(GetInferenceProfileCommand)[0]?.args[0]
          .input,
      ).toEqual({ inferenceProfileIdentifier: profileArn })
    },
  )
})

it('uses signed InvokeModel with Claude tools, cache controls and canonical span attribution', async () => {
  bedrockControl.on(GetInferenceProfileCommand).resolves(profile)
  const fetch = vi.fn<typeof globalThis.fetch>(async () =>
    Response.json({
      ...message,
      content: [
        {
          type: 'tool_use',
          id: 'tool-1',
          name: 'submitOutput',
          input: { ready: true },
        },
      ],
      stop_reason: 'tool_use',
    }),
  )
  vi.stubGlobal('fetch', fetch)
  const resolved = await resolveInferenceModel(bedrockRef, {
    workload: 'background',
    env: bedrockEnv,
  })
  const result = await withAgentRunSpan(
    { runId: 'run-1', agent: 'meeting_briefing', shapeHash: 'shape' },
    () =>
      generateText({
        model: resolved.model,
        messages: [
          {
            role: 'user',
            content: 'Submit the result.',
            providerOptions: {
              anthropic: { cacheControl: { type: 'ephemeral' } },
            },
          },
        ],
        tools,
        maxOutputTokens: 8192,
        temperature: 0,
        topP: 1,
        maxRetries: 0,
        experimental_telemetry: telemetry,
      }),
  )
  expect(result.toolResults[0]?.output).toBe(true)
  expect(result.usage.inputTokenDetails).toMatchObject({
    noCacheTokens: 20,
    cacheReadTokens: 40,
    cacheWriteTokens: 10,
  })
  const [input, init] = fetch.mock.calls[0] ?? []
  if (!input) throw new Error('Missing InvokeModel request')
  const request = new Request(input, init)
  expect(request.url).toBe(
    `https://bedrock-runtime.us-west-2.amazonaws.com/model/${encodeURIComponent(profileArn)}/invoke`,
  )
  expect(request.headers.get('authorization')).toMatch(/^AWS4-HMAC-SHA256 /)
  expect(request.headers.get('x-amz-security-token')).toBe('test-task-session')
  const body = z.json().parse(await request.json())
  expect(body).toMatchObject({
    anthropic_version: 'bedrock-2023-05-31',
    max_tokens: 8192,
    temperature: 0,
    tools: [{ name: 'submitOutput', input_schema: { type: 'object' } }],
    messages: [
      { content: [{ type: 'text', cache_control: { type: 'ephemeral' } }] },
    ],
  })
  expect(body).not.toHaveProperty('model')
  expect(body).not.toHaveProperty('top_p')
  expect(generations()).toHaveLength(1)
  const [generation] = generations()
  expect(generation?.attributes).toMatchObject({
    'gen_ai.operation.name': 'chat',
    'gen_ai.provider.name': 'aws.bedrock',
    'gen_ai.request.model': `anthropic.${sonnet}`,
    'gen_ai.response.model': `anthropic.${sonnet}`,
    'ai.model.id': sonnet,
    'gen_ai.agent.name': 'meeting_briefing',
    'gen_ai.conversation.id': 'run-1',
    'gen_ai.usage.input_tokens': 70,
    'gen_ai.usage.output_tokens': 5,
    'gen_ai.usage.cache_read.input_tokens': 40,
    'gen_ai.usage.cache_creation.input_tokens': 10,
  })
  expect(generation?.resource.attributes).toMatchObject({
    'service.name': 'gp-api',
    'deployment.environment.name': 'dev',
  })
  expect(JSON.stringify(generation?.attributes)).not.toContain(profileArn)
})

it('decodes Bedrock AWS event-stream frames via InvokeModelWithResponseStream', async () => {
  bedrockControl.on(GetInferenceProfileCommand).resolves(profile)
  const events = [
    { type: 'message_start', message: { ...message, content: [] } },
    {
      type: 'content_block_start',
      index: 0,
      content_block: { type: 'text', text: '' },
    },
    {
      type: 'content_block_delta',
      index: 0,
      delta: { type: 'text_delta', text: 'Hello.' },
    },
    { type: 'content_block_stop', index: 0 },
    {
      type: 'message_delta',
      delta: { stop_reason: 'end_turn', stop_sequence: null },
      usage: { output_tokens: 5 },
    },
    { type: 'message_stop' },
  ]
  const fetch = vi.fn<typeof globalThis.fetch>(async () =>
    bedrockEventStream(events),
  )
  vi.stubGlobal('fetch', fetch)
  const { model } = await resolveInferenceModel(bedrockRef, {
    workload: 'background',
    env: bedrockEnv,
  })
  const result = streamText({
    model,
    prompt: 'Say hello.',
    maxOutputTokens: 8192,
    maxRetries: 0,
    experimental_telemetry: telemetry,
  })
  await expect(result.text).resolves.toBe('Hello.')
  await expect(result.usage).resolves.toMatchObject({ outputTokens: 5 })
  expect(generations()).toHaveLength(1)
  expect(generations()[0]?.attributes).toMatchObject({
    'gen_ai.agent.name': 'background',
    'gen_ai.provider.name': 'aws.bedrock',
    'gen_ai.usage.input_tokens': 70,
    'gen_ai.usage.output_tokens': 5,
    'gen_ai.usage.cache_read.input_tokens': 40,
    'gen_ai.usage.cache_creation.input_tokens': 10,
  })
  expect(fetch.mock.calls[0]?.[0]).toBe(
    `https://bedrock-runtime.us-west-2.amazonaws.com/model/${encodeURIComponent(profileArn)}/invoke-with-response-stream`,
  )
})

it('rejects reliance on the opaque ARN token default and rejects implicit JSON tooling', async () => {
  bedrockControl.on(GetInferenceProfileCommand).resolves(profile)
  const { model } = await resolveInferenceModel(bedrockRef, {
    workload: 'background',
    env: bedrockEnv,
  })
  const fetch = vi
    .fn<typeof globalThis.fetch>()
    .mockRejectedValue(new Error('unexpected invocation'))
  vi.stubGlobal('fetch', fetch)
  await expect(
    generateText({ model, prompt: 'Return text.', maxRetries: 0 }),
  ).rejects.toThrow('requires explicit maxOutputTokens')
  await expect(
    generateObject({
      model,
      prompt: 'Return JSON.',
      schema: z.object({ ready: z.boolean() }),
      maxOutputTokens: 8192,
      maxRetries: 0,
    }),
  ).rejects.toThrow(
    'native structured output must be supported and selected explicitly',
  )
  expect(fetch).not.toHaveBeenCalled()
})

it('routes an opted-in one-off on the same Claude model with native JSON and no user-ID header', async () => {
  vi.stubEnv('OTEL_SERVICE_ENVIRONMENT', 'dev')
  vi.stubEnv('AI_INFERENCE_VALIDATION_ENABLED', 'true')
  vi.stubEnv(
    'BEDROCK_PRODUCT_VALIDATION_TARGETS',
    JSON.stringify([`one-off:${sonnet}`]),
  )
  vi.stubEnv(
    'BEDROCK_INFERENCE_PROFILE_ARNS',
    JSON.stringify({ [`one-off:${sonnet}`]: profileArn }),
  )
  vi.stubEnv('AI_MODELS', sonnet)
  vi.stubEnv('ANTHROPIC_API_KEY', 'test-only')
  bedrockControl.on(GetInferenceProfileCommand).resolves({
    ...profile,
    inferenceProfileName: `gp-api-dev-one-off-${sonnet}`,
  })
  const fetch = vi.fn<typeof globalThis.fetch>(async () =>
    Response.json({
      ...message,
      content: [{ type: 'text', text: '{"ready":true}' }],
      stop_reason: 'end_turn',
    }),
  )
  vi.stubGlobal('fetch', fetch)
  const llm = new LlmService(
    createMockLogger(),
    streamText,
    generateText,
    generateObject,
  )
  await expect(
    llm.jsonCompletion({
      messages: [{ role: 'user', content: 'Return JSON.' }],
      userId: 'synthetic-user',
      maxTokens: 8_192,
      retries: 0,
      schema: z.object({ ready: z.boolean() }),
    }),
  ).resolves.toMatchObject({ model: sonnet, object: { ready: true } })
  const [input, init] = fetch.mock.calls[0] ?? []
  if (!input) throw new Error('Missing one-off model request')
  const request = new Request(input, init)
  expect(request.url).toContain(
    `/model/${encodeURIComponent(profileArn)}/invoke`,
  )
  expect(request.headers.has('x-user-id')).toBe(false)
  const body = z.json().parse(await request.json())
  expect(body).toMatchObject({
    max_tokens: 8_192,
    output_config: { format: { type: 'json_schema' } },
  })
  expect(body).not.toHaveProperty('tools')
  expect(generations()).toHaveLength(1)
  expect(generations()[0]?.attributes).toMatchObject({
    'gen_ai.agent.name': 'one-off',
    'gen_ai.provider.name': 'aws.bedrock',
    'gen_ai.usage.input_tokens': 70,
    'gen_ai.usage.output_tokens': 5,
    'gen_ai.usage.cache_read.input_tokens': 40,
    'gen_ai.usage.cache_creation.input_tokens': 10,
  })
})

it('round-trips a forced one-off tool choice without changing its schema', async () => {
  vi.stubEnv('AI_MODELS', sonnet)
  vi.stubEnv('ANTHROPIC_API_KEY', 'test-only')
  vi.stubEnv('AI_INFERENCE_VALIDATION_ENABLED', 'true')
  vi.stubEnv(
    'BEDROCK_PRODUCT_VALIDATION_TARGETS',
    '["one-off:claude-sonnet-4-6"]',
  )
  vi.stubEnv(
    'BEDROCK_INFERENCE_PROFILE_ARNS',
    JSON.stringify({
      'one-off:claude-sonnet-4-6': profileArn,
    }),
  )
  bedrockControl.on(GetInferenceProfileCommand).resolves({
    ...profile,
    inferenceProfileName: 'gp-api-dev-one-off-claude-sonnet-4-6',
  })
  const fetch = vi.fn<typeof globalThis.fetch>(async () =>
    Response.json({
      ...message,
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
  vi.stubGlobal('fetch', fetch)
  const schema = {
    type: 'object' as const,
    properties: { ready: { type: 'boolean' as const } },
    required: ['ready'],
    additionalProperties: false,
  }
  await expect(
    new LlmService(createMockLogger()).toolCompletion({
      messages: [{ role: 'user', content: 'Submit this synthetic result.' }],
      maxTokens: 512,
      retries: 0,
      tools: [
        { type: 'function', function: { name: 'submit', parameters: schema } },
      ],
      toolChoice: { type: 'function', function: { name: 'submit' } },
    }),
  ).resolves.toMatchObject({
    model: sonnet,
    toolCalls: [
      {
        id: 'tool-1',
        function: { name: 'submit', arguments: '{"ready":true}' },
      },
    ],
  })
  expect(fetch).toHaveBeenCalledOnce()
  const [input, init] = fetch.mock.calls[0] ?? []
  if (!input) throw new Error('Missing forced tool request')
  const body = z.json().parse(await new Request(input, init).json())
  expect(body).toMatchObject({
    max_tokens: 512,
    tools: [{ name: 'submit', input_schema: schema }],
    tool_choice: { type: 'tool', name: 'submit' },
  })
  expect(body).not.toHaveProperty('output_config')
})

it('keeps scanned one-off PDFs on the original Anthropic schema path', async () => {
  vi.stubEnv('AI_MODELS', sonnet)
  vi.stubEnv('ANTHROPIC_API_KEY', 'test-only')
  vi.stubEnv('ANTHROPIC_BASE_URL', 'https://api.anthropic.com/v1')
  vi.stubEnv('AI_INFERENCE_VALIDATION_ENABLED', 'true')
  vi.stubEnv(
    'BEDROCK_PRODUCT_VALIDATION_TARGETS',
    JSON.stringify([`one-off:${sonnet}`]),
  )
  const fetch = vi.fn<typeof globalThis.fetch>(async () =>
    Response.json({
      ...message,
      content: [{ type: 'text', text: '{"ready":true}' }],
      stop_reason: 'end_turn',
    }),
  )
  vi.stubGlobal('fetch', fetch)
  await expect(
    new LlmService(createMockLogger()).jsonCompletion({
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
      userId: 'synthetic-user',
      retries: 0,
      schema: z.object({ ready: z.boolean() }),
    }),
  ).resolves.toMatchObject({ model: sonnet, object: { ready: true } })
  expect(bedrockControl.calls()).toHaveLength(0)
  expect(fetch).toHaveBeenCalledOnce()
  const [input, init] = fetch.mock.calls[0] ?? []
  if (!input) throw new Error('Missing scanned PDF request')
  const request = new Request(input, init)
  expect(request.url).toBe('https://api.anthropic.com/v1/messages')
  expect(request.headers.get('x-user-id')).toBe('synthetic-user')
  expect(z.json().parse(await request.json())).toMatchObject({
    model: sonnet,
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
})

const opus = 'claude-opus-4-7'
const opusProfileArn = profileArn.replace('abcdef123456', 'fedcba654321')
const streamingChat = {
  chatScope: ChatScope.ordinance_flow,
  messages: [{ role: 'user' as const, content: 'Synthetic turn.' }],
  models: [sonnet, opus],
  maxOutputTokens: 8_192,
  retries: 0,
  userId: 'synthetic-user',
}

const enableBedrockChat = () => {
  vi.stubEnv('AI_MODELS', sonnet)
  vi.stubEnv('ANTHROPIC_API_KEY', 'test-only')
  vi.stubEnv('ANTHROPIC_BASE_URL', 'https://api.anthropic.com/v1')
  vi.stubEnv('AI_INFERENCE_VALIDATION_ENABLED', 'true')
  vi.stubEnv(
    'BEDROCK_PRODUCT_VALIDATION_TARGETS',
    JSON.stringify([`chat:${sonnet}`, `chat:${opus}`]),
  )
  vi.stubEnv(
    'BEDROCK_INFERENCE_PROFILE_ARNS',
    JSON.stringify({
      [`chat:${sonnet}`]: profileArn,
      [`chat:${opus}`]: opusProfileArn,
    }),
  )
}

const chatWireEvents = (model: string) => [
  { type: 'message_start', message: { ...message, model, content: [] } },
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

it.each(['partial-chain', 'unscoped', 'private-tools', 'preview'] as const)(
  'leaves %s chats on the original transport before provider resolution',
  async (ineligible) => {
    enableBedrockChat()
    if (ineligible === 'partial-chain') {
      vi.stubEnv(
        'BEDROCK_PRODUCT_VALIDATION_TARGETS',
        '["chat:claude-sonnet-4-6"]',
      )
    }
    if (ineligible === 'preview')
      vi.stubEnv('OTEL_SERVICE_ENVIRONMENT', 'preview')
    const fetch = vi.fn<typeof globalThis.fetch>(
      async () =>
        new Response(
          chatWireEvents(sonnet)
            .map((event) => `data: ${JSON.stringify(event)}\n\n`)
            .join(''),
          { headers: { 'content-type': 'text/event-stream' } },
        ),
    )
    vi.stubGlobal('fetch', fetch)
    const turn = await new LlmService(createMockLogger()).streamChatCompletion({
      ...streamingChat,
      ...(ineligible === 'unscoped' && { chatScope: undefined }),
      ...(ineligible === 'private-tools' && {
        tools: {
          query_people_data: {
            description: 'Read synthetic people data.',
            inputSchema: z.object({}),
            execute: vi.fn(),
          },
        },
      }),
    })
    await expect(turn.finalText).resolves.toBe('Synthetic answer.')
    expect(turn.model).toBe(sonnet)
    expect(bedrockControl.calls()).toHaveLength(0)
    const [input, init] = fetch.mock.calls[0] ?? []
    if (!input) throw new Error('Missing direct Anthropic request')
    const request = new Request(input, init)
    expect(request.url).toBe('https://api.anthropic.com/v1/messages')
    expect(request.headers.get('x-user-id')).toBe('synthetic-user')
    const body = z.json().parse(await request.json())
    if (ineligible === 'private-tools') {
      expect(JSON.stringify(body)).not.toContain('cache_control')
    }
  },
)

it('keeps ordered fallback inside Bedrock before the stream is created', async () => {
  enableBedrockChat()
  bedrockControl
    .on(GetInferenceProfileCommand, { inferenceProfileIdentifier: profileArn })
    .rejects(new Error('Synthetic transient lookup failure'))
  bedrockControl
    .on(GetInferenceProfileCommand, {
      inferenceProfileIdentifier: opusProfileArn,
    })
    .resolves({
      ...profile,
      inferenceProfileArn: opusProfileArn,
      inferenceProfileName: `gp-api-dev-chat-${opus}`,
      models: modelArns(opus),
    })
  const fetch = vi.fn<typeof globalThis.fetch>(async () =>
    bedrockEventStream(chatWireEvents(opus)),
  )
  vi.stubGlobal('fetch', fetch)
  const turn = await new LlmService(createMockLogger()).streamChatCompletion({
    ...streamingChat,
    temperature: 0.4,
    topP: 0.8,
  })
  await expect(turn.finalText).resolves.toBe('Synthetic answer.')
  expect(turn.model).toBe(opus)
  expect(
    bedrockControl
      .commandCalls(GetInferenceProfileCommand)
      .map(({ args }) => args[0].input.inferenceProfileIdentifier),
  ).toEqual([profileArn, opusProfileArn])
  expect(fetch).toHaveBeenCalledOnce()
  const [input, init] = fetch.mock.calls[0] ?? []
  if (!input) throw new Error('Missing Bedrock request')
  const request = new Request(input, init)
  expect(request.url).toContain(
    `/model/${encodeURIComponent(opusProfileArn)}/invoke-with-response-stream`,
  )
  expect(request.headers.has('x-user-id')).toBe(false)
  expect(request.headers.get('authorization')).toMatch(/^AWS4-HMAC-SHA256 /)
  const body = z.json().parse(await request.json())
  expect(body).toMatchObject({ max_tokens: 8_192 })
  expect(body).not.toHaveProperty('temperature')
  expect(body).not.toHaveProperty('top_p')
})

it('blocks the uncapped Sonnet 4.6 chat budget before resolving any profiles', async () => {
  enableBedrockChat()
  const fetch = vi
    .fn<typeof globalThis.fetch>()
    .mockRejectedValue(new Error('Unexpected inference'))
  vi.stubGlobal('fetch', fetch)
  await expect(
    new LlmService(createMockLogger()).streamChatCompletion({
      ...streamingChat,
      maxOutputTokens: undefined,
      retries: 2,
    }),
  ).rejects.toThrow('exceeds the documented Bedrock limit')
  expect(bedrockControl.calls()).toHaveLength(0)
  expect(fetch).not.toHaveBeenCalled()
})

it('bails on Bedrock profile 4xx and a cancelled turn before inference', async () => {
  enableBedrockChat()
  bedrockControl.on(GetInferenceProfileCommand).rejects(
    new AccessDeniedException({
      message: 'Synthetic forbidden profile',
      $metadata: { httpStatusCode: 403 },
    }),
  )
  const fetch = vi
    .fn<typeof globalThis.fetch>()
    .mockRejectedValue(new Error('Unexpected inference'))
  vi.stubGlobal('fetch', fetch)
  const llm = new LlmService(createMockLogger())
  await expect(
    llm.streamChatCompletion({ ...streamingChat, retries: 2 }),
  ).rejects.toThrow('Bedrock refused application profile lookup')
  await expect(
    llm.streamChatCompletion({
      ...streamingChat,
      abortSignal: AbortSignal.abort(),
      retries: 2,
    }),
  ).rejects.toMatchObject({ name: 'AbortError' })
  expect(bedrockControl.calls()).toHaveLength(1)
  expect(fetch).not.toHaveBeenCalled()
})

it.each(['http', 'partial-stream'] as const)(
  'does not restart a chat after the SDK owns a %s failure',
  async (failure) => {
    enableBedrockChat()
    bedrockControl.on(GetInferenceProfileCommand).resolves({
      ...profile,
      inferenceProfileName: `gp-api-dev-chat-${sonnet}`,
    })
    const privateError = 'synthetic echoed attachment content'
    const fetch = vi.fn<typeof globalThis.fetch>(async () =>
      failure === 'http'
        ? Response.json({ message: privateError }, { status: 400 })
        : bedrockEventStream([
            ...chatWireEvents(sonnet).slice(0, 4),
            {
              type: 'error',
              error: { type: 'overloaded_error', message: privateError },
            },
          ]),
    )
    vi.stubGlobal('fetch', fetch)
    const onStreamError = vi.fn()
    const turn = await new LlmService(createMockLogger()).streamChatCompletion({
      ...streamingChat,
      retries: 2,
      onStreamError,
    })
    const chunks: string[] = []
    for await (const chunk of turn.textStream) chunks.push(chunk)
    expect(chunks.join('')).toBe(failure === 'http' ? '' : 'Synthetic answer.')
    expect(onStreamError).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        message: 'Model generation failed',
        ...(failure === 'http' && { status: 400 }),
      }),
    )
    expect(bedrockControl.calls()).toHaveLength(1)
    expect(fetch).toHaveBeenCalledOnce()
  },
)

it('preserves a direct Anthropic model ID and scrubs private headers and provider errors', async () => {
  vi.stubEnv('ANTHROPIC_API_KEY', 'test-key')
  vi.stubEnv('ANTHROPIC_BASE_URL', 'https://api.anthropic.com/v1')
  const fetch = vi.fn<typeof globalThis.fetch>(async () =>
    Response.json(
      {
        type: 'error',
        error: {
          type: 'invalid_request_error',
          message: 'private echoed prompt',
        },
      },
      { status: 400 },
    ),
  )
  vi.stubGlobal('fetch', fetch)
  const { model } = resolveAnthropicInference(sonnet, 'one-off')
  await expect(
    generateText({
      model,
      prompt: 'private echoed prompt',
      headers: { 'X-User-Id': 'private-user' },
      maxRetries: 0,
      experimental_telemetry: telemetry,
    }),
  ).rejects.toThrow('private echoed prompt')

  expect(generations()).toHaveLength(1)
  expect(generations()[0]).toMatchObject({
    attributes: {
      'gen_ai.agent.name': 'one-off',
      'gen_ai.provider.name': 'anthropic',
      'gen_ai.request.model': sonnet,
    },
    status: { code: SpanStatusCode.ERROR },
  })
  expect(generations()[0]?.attributes).not.toHaveProperty(
    'gen_ai.usage.input_tokens',
  )
  for (const { attributes, events, status } of exporter.getFinishedSpans()) {
    const exported = JSON.stringify({ attributes, events, status })
    expect(exported).not.toContain('private echoed prompt')
    expect(exported).not.toContain('private-user')
  }
})

it('requires one approved Fireworks model and a validation key', async () => {
  await expect(
    resolveInferenceModel(fireworksRef, {
      workload: 'one-off',
      env: validationEnv,
    }),
  ).rejects.toThrow('Fireworks model is not approved')
  await expect(
    resolveInferenceModel(fireworksRef, {
      workload: 'one-off',
      env: fireworksEnv,
    }),
  ).rejects.toThrow('Missing Fireworks validation key')
  await expect(
    resolveInferenceModel(fireworksRef, {
      workload: 'one-off',
      env: { ...fireworksEnv, OTEL_SERVICE_ENVIRONMENT: 'prod' },
    }),
  ).rejects.toThrow('Inference validation is disabled')
  for (const selection of ['auto', sonnet]) {
    const model = `accounts/fireworks/models/${selection}`
    await expect(
      resolveInferenceModel(`fireworks:${model}`, {
        workload: 'one-off',
        env: { ...validationEnv, FIREWORKS_VALIDATION_MODEL: model },
      }),
    ).rejects.toThrow('Fireworks model is not approved')
  }
})

it('round-trips a synthetic tool call on the native Fireworks endpoint', async () => {
  const fetch = vi.fn<typeof globalThis.fetch>(async () =>
    Response.json({
      model: fireworksModel,
      choices: [
        {
          index: 0,
          message: {
            role: 'assistant',
            tool_calls: [
              {
                id: 'tool-1',
                type: 'function',
                function: {
                  name: 'submitOutput',
                  arguments: JSON.stringify({ ready: true }),
                },
              },
            ],
          },
          finish_reason: 'tool_calls',
        },
      ],
      usage: {
        prompt_tokens: 20,
        completion_tokens: 5,
        total_tokens: 25,
        prompt_tokens_details: { cached_tokens: 8 },
      },
    }),
  )
  vi.stubGlobal('fetch', fetch)
  const { model } = await resolveInferenceModel(fireworksRef, {
    workload: 'one-off',
    env: { ...fireworksEnv, ...devValidation, FIREWORKS_API_KEY: 'test-key' },
  })
  const result = await generateText({
    model,
    prompt: 'Submit the result.',
    tools,
    maxRetries: 0,
    experimental_telemetry: telemetry,
  })
  expect(result.toolResults[0]?.output).toBe(true)
  expect(result.usage.outputTokens).toBe(5)
  expect(generations()).toHaveLength(1)
  expect(generations()[0]?.attributes).toMatchObject({
    'gen_ai.agent.name': 'one-off',
    'gen_ai.provider.name': 'fireworks',
    'gen_ai.request.model': fireworksModel,
    'gen_ai.response.model': fireworksModel,
    'gen_ai.usage.input_tokens': 20,
    'gen_ai.usage.cache_read.input_tokens': 8,
    'gen_ai.usage.output_tokens': 5,
  })
  expect(generations()[0]?.attributes).not.toHaveProperty(
    'gen_ai.usage.cache_creation.input_tokens',
  )
  const [url, init] = fetch.mock.calls[0] ?? []
  expect(url).toBe('https://api.fireworks.ai/inference/v1/chat/completions')
  if (!url) throw new Error('Missing Fireworks request')
  const request = new Request(url, init)
  expect(request.headers.get('Fireworks-Annotations')).toBe(
    'team=platform,project=gp-api-one-off,environment=dev',
  )
  expect(z.json().parse(await request.json())).toMatchObject({
    model: fireworksModel,
  })
})

it('does not export zero tokens for missing Fireworks stream usage fields', async () => {
  const chunks = [
    {
      model: fireworksModel,
      choices: [
        { index: 0, delta: { content: 'Hello.' }, finish_reason: 'stop' },
      ],
    },
    { choices: [], usage: { completion_tokens: 5 } },
  ]
  vi.stubGlobal(
    'fetch',
    vi.fn<typeof globalThis.fetch>(
      async () =>
        new Response(
          chunks.map((chunk) => `data: ${JSON.stringify(chunk)}\n\n`).join('') +
            'data: [DONE]\n\n',
          { headers: { 'content-type': 'text/event-stream' } },
        ),
    ),
  )
  const { model } = await resolveInferenceModel(fireworksRef, {
    workload: 'one-off',
    env: { ...fireworksEnv, ...devValidation, FIREWORKS_API_KEY: 'test-key' },
  })
  const result = streamText({
    model,
    prompt: 'Say hello.',
    maxRetries: 0,
    experimental_telemetry: telemetry,
  })
  await expect(result.text).resolves.toBe('Hello.')
  expect(generations()).toHaveLength(1)
  expect(generations()[0]?.attributes).toMatchObject({
    'gen_ai.provider.name': 'fireworks',
    'gen_ai.usage.output_tokens': 5,
  })
  expect(generations()[0]?.attributes).not.toHaveProperty(
    'gen_ai.usage.input_tokens',
  )
  expect(generations()[0]?.attributes).not.toHaveProperty(
    'gen_ai.usage.cache_read.input_tokens',
  )
  expect(generations()[0]?.attributes).not.toHaveProperty(
    'ai.usage.inputTokens',
  )
})
