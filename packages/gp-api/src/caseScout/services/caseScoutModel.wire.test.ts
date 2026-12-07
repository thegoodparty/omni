import {
  BedrockClient,
  GetInferenceProfileCommand,
} from '@aws-sdk/client-bedrock'
import { context, trace } from '@opentelemetry/api'
import { node } from '@opentelemetry/sdk-node'
import {
  InMemorySpanExporter,
  SimpleSpanProcessor,
} from '@opentelemetry/sdk-trace-base'
import { mockClient } from 'aws-sdk-client-mock'
import { afterEach, expect, it, vi } from 'vitest'
import { z } from 'zod'
import { bedrockModelArns, bedrockProfileName } from '@/llm/bedrockInference'
import { inferenceSpanProcessor } from '@/llm/services/inferenceSpans'
import { SecondReadCallError } from '../util/gate.util'
import {
  CaseScoutModelService,
  ScoreParseError,
} from './caseScoutModel.service'

let tracerProvider: node.NodeTracerProvider | undefined

afterEach(async () => {
  await tracerProvider?.shutdown()
  context.disable()
  trace.disable()
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
})

const opus = 'claude-opus-4-7'
const profileArn =
  'arn:aws:bedrock:us-west-2:000000000000:application-inference-profile/scout'
const bedrockUrl = `https://bedrock-runtime.us-west-2.amazonaws.com/model/${encodeURIComponent(profileArn)}/invoke`

const okReply = (text: string = '{"session_id":"synthetic","requests":[]}') =>
  Response.json({
    id: 'test-response',
    type: 'message',
    role: 'assistant',
    model: opus,
    content: [{ type: 'text', text }],
    stop_reason: 'end_turn',
    stop_sequence: null,
    usage: {
      input_tokens: 20,
      output_tokens: 5,
      cache_read_input_tokens: 40,
      cache_creation_input_tokens: 10,
    },
  })

const enableBedrock = () => {
  vi.stubEnv('OTEL_SERVICE_ENVIRONMENT', 'dev')
  vi.stubEnv('AI_INFERENCE_VALIDATION_ENABLED', 'true')
  vi.stubEnv(
    'BEDROCK_PRODUCT_VALIDATION_TARGETS',
    JSON.stringify([`case-scout:${opus}`]),
  )
  vi.stubEnv(
    'BEDROCK_INFERENCE_PROFILE_ARNS',
    JSON.stringify({
      [`case-scout:${opus}`]: profileArn,
    }),
  )
  vi.stubEnv('AWS_PROFILE', undefined)
  vi.stubEnv('AWS_ACCESS_KEY_ID', 'test-access-key')
  vi.stubEnv('AWS_SECRET_ACCESS_KEY', 'test-secret-key')
  vi.stubEnv('AWS_SESSION_TOKEN', 'test-task-session')
  vi.stubEnv('AWS_BEARER_TOKEN_BEDROCK', 'must-not-use')
  const bedrock = mockClient(BedrockClient)
  bedrock.on(GetInferenceProfileCommand).resolves({
    inferenceProfileName: bedrockProfileName('case-scout', opus),
    inferenceProfileArn: profileArn,
    models: bedrockModelArns(opus).map((modelArn) => ({ modelArn })),
    type: 'APPLICATION',
    status: 'ACTIVE',
  })
  return bedrock
}

it('keeps Case Scout scoring on native structured output and cached system blocks', async () => {
  vi.stubEnv('AI_INFERENCE_VALIDATION_ENABLED', 'true')
  vi.stubEnv('ANTHROPIC_API_KEY', 'test-key')
  vi.stubEnv('ANTHROPIC_BASE_URL', 'https://api.anthropic.com/v1')
  const exporter = new InMemorySpanExporter()
  tracerProvider = new node.NodeTracerProvider({
    spanProcessors: [inferenceSpanProcessor, new SimpleSpanProcessor(exporter)],
  })
  tracerProvider.register()
  const score = { session_id: 'synthetic', requests: [] }
  const fetch = vi.fn<typeof globalThis.fetch>(async () => okReply())
  vi.stubGlobal('fetch', fetch)
  const meter = vi.fn()
  await expect(
    new CaseScoutModelService().scoreTranscript(
      'chief_of_staff',
      'Synthetic transcript.',
      new AbortController().signal,
      meter,
    ),
  ).resolves.toEqual(score)
  const [url, init] = fetch.mock.calls[0] ?? []
  expect(url).toBe('https://api.anthropic.com/v1/messages')
  if (!url) throw new Error('Missing scoring request')
  const body = z.json().parse(await new Request(url, init).json())
  expect(body).toMatchObject({
    model: 'claude-opus-4-7',
    output_config: { format: { type: 'json_schema' } },
    system: [
      { cache_control: { type: 'ephemeral' } },
      { cache_control: { type: 'ephemeral' } },
    ],
  })
  expect(body).not.toHaveProperty('tools')
  expect(meter).toHaveBeenCalledExactlyOnceWith(0.0003075)
  const generations = exporter
    .getFinishedSpans()
    .filter((span) => span.attributes['agento11y.record'] === true)
  expect(generations).toHaveLength(1)
  expect(generations[0]?.attributes).toMatchObject({
    'gen_ai.agent.name': 'case-scout',
    'gen_ai.provider.name': 'anthropic',
    'gen_ai.request.model': 'claude-opus-4-7',
    'gen_ai.response.model': 'claude-opus-4-7',
    'gen_ai.usage.input_tokens': 70,
    'gen_ai.usage.output_tokens': 5,
    'gen_ai.usage.cache_read.input_tokens': 40,
    'gen_ai.usage.cache_creation.input_tokens': 10,
  })
  const spans = JSON.stringify(
    exporter.getFinishedSpans().map((s) => s.attributes),
  )
  expect(spans).not.toContain('Synthetic transcript.')
  expect(spans).not.toContain(JSON.stringify(score))
})

it('keeps the native Opus schema, prompt, token limits and cache on Bedrock', async ({
  onTestFinished,
}) => {
  vi.stubEnv('ANTHROPIC_API_KEY', 'test-key')
  vi.stubEnv('ANTHROPIC_BASE_URL', 'https://api.anthropic.com/v1')
  vi.stubEnv('BEDROCK_PRODUCT_VALIDATION_TARGETS', undefined)
  const fetch = vi
    .fn<typeof globalThis.fetch>()
    .mockImplementationOnce(async () => okReply())
    .mockImplementationOnce(async () => okReply())
    .mockImplementationOnce(async () => okReply('{}'))
    .mockImplementationOnce(async () => okReply('[]'))
  vi.stubGlobal('fetch', fetch)
  const scout = new CaseScoutModelService()
  const signal = new AbortController().signal
  const meter = vi.fn()
  const scope = 'chief_of_staff'
  const prompt = 'Synthetic transcript.'
  const score = await scout.scoreTranscript(scope, prompt, signal, meter)
  const bedrock = enableBedrock()
  onTestFinished(() => bedrock.restore())
  await expect(
    scout.scoreTranscript(scope, prompt, signal, meter),
  ).resolves.toEqual(score)
  await expect(
    scout.draftCase('Synthetic draft instructions.', prompt, signal, meter),
  ).resolves.toBe('{}')
  await expect(scout.secondRead('{}', prompt, signal, meter)).resolves.toBe(
    '[]',
  )
  const [direct, scoreRequest, draftRequest, gateRequest] =
    fetch.mock.calls.map(([input, init]) => new Request(input, init))
  if (!direct || !scoreRequest || !draftRequest || !gateRequest) {
    throw new Error('Missing Case Scout requests')
  }
  const directBody = z.record(z.string(), z.json()).parse(await direct.json())
  const scoreBody = z.json().parse(await scoreRequest.json())
  expect(scoreBody).toMatchObject({
    anthropic_version: 'bedrock-2023-05-31',
    output_config: directBody.output_config,
    system: directBody.system,
    messages: directBody.messages,
    max_tokens: 4096,
  })
  expect(scoreBody).not.toHaveProperty('model')
  expect(scoreBody).not.toHaveProperty('tools')
  expect(scoreBody).not.toHaveProperty('tool_choice')
  expect(scoreBody).toMatchObject({
    output_config: {
      format: { type: 'json_schema', schema: { additionalProperties: false } },
    },
    system: [
      { cache_control: { type: 'ephemeral' } },
      { cache_control: { type: 'ephemeral' } },
    ],
  })
  for (const request of [scoreRequest, draftRequest, gateRequest]) {
    expect(request.url).toBe(bedrockUrl)
    expect(request.headers.get('authorization')).toMatch(/^AWS4-HMAC-SHA256 /)
    expect(request.headers.get('x-amz-security-token')).toBe(
      'test-task-session',
    )
  }
  for (const [request, cap] of [
    [draftRequest, 2048],
    [gateRequest, 512],
  ] as const) {
    const body = z.json().parse(await request.json())
    expect(body).toMatchObject({ max_tokens: cap })
    expect(body).not.toHaveProperty('output_config')
    expect(body).not.toHaveProperty('tools')
  }
  expect(bedrock.calls()).toHaveLength(3)
  expect(fetch).toHaveBeenCalledTimes(4)
  expect(meter.mock.calls.map(([cost]) => cost)).toEqual([
    expect.closeTo(0.0003075, 12),
    expect.closeTo(0.00033825, 12),
    expect.closeTo(0.00033825, 12),
    expect.closeTo(0.00033825, 12),
  ])
})

it('meters malformed Opus output and does not retry or fall back on provider rejection', async ({
  onTestFinished,
}) => {
  const bedrock = enableBedrock()
  onTestFinished(() => bedrock.restore())
  const fetch = vi
    .fn<typeof globalThis.fetch>()
    .mockImplementationOnce(async () =>
      okReply('{"session_id":5,"requests":[]}'),
    )
    .mockImplementationOnce(async () =>
      Response.json({ message: 'Synthetic schema rejection' }, { status: 400 }),
    )
    .mockImplementationOnce(async () =>
      Response.json({ message: 'Synthetic upstream outage' }, { status: 503 }),
    )
    .mockRejectedValue(new Error('Unexpected model retry'))
  vi.stubGlobal('fetch', fetch)
  const meter = vi.fn()
  const scout = new CaseScoutModelService()
  const signal = new AbortController().signal
  await expect(
    scout.scoreTranscript('chief_of_staff', 'Synthetic source.', signal, meter),
  ).rejects.toBeInstanceOf(ScoreParseError)
  await expect(
    scout.scoreTranscript('chief_of_staff', 'Synthetic source.', signal, meter),
  ).rejects.toMatchObject({ statusCode: 400 })
  await expect(
    scout.secondRead('{}', 'Synthetic source.', signal, meter),
  ).rejects.toBeInstanceOf(SecondReadCallError)
  expect(bedrock.calls()).toHaveLength(3)
  expect(fetch.mock.calls.map(([url]) => url)).toEqual(
    Array<string>(3).fill(bedrockUrl),
  )
  expect(meter).toHaveBeenCalledExactlyOnceWith(expect.closeTo(0.00033825, 12))
})
