import { type AttributeValue, type Span, trace } from '@opentelemetry/api'
import type { ReadableSpan, SpanProcessor } from '@opentelemetry/sdk-trace-base'
import {
  ATTR_GEN_AI_AGENT_NAME,
  ATTR_GEN_AI_OPERATION_NAME,
  ATTR_GEN_AI_PROVIDER_NAME,
  ATTR_GEN_AI_REQUEST_MODEL,
  ATTR_GEN_AI_RESPONSE_MODEL,
  ATTR_GEN_AI_SYSTEM,
  ATTR_GEN_AI_USAGE_CACHE_CREATION_INPUT_TOKENS,
  ATTR_GEN_AI_USAGE_CACHE_READ_INPUT_TOKENS,
  ATTR_GEN_AI_USAGE_INPUT_TOKENS,
  ATTR_GEN_AI_USAGE_OUTPUT_TOKENS,
  GEN_AI_OPERATION_NAME_VALUE_CHAT,
  GEN_AI_OPERATION_NAME_VALUE_INVOKE_AGENT,
  GEN_AI_PROVIDER_NAME_VALUE_ANTHROPIC,
  GEN_AI_PROVIDER_NAME_VALUE_AWS_BEDROCK,
} from '@opentelemetry/semantic-conventions/incubating'
import type { wrapLanguageModel } from 'ai'
import { bedrockFoundationModelId } from '../bedrockInference'
import type { InferenceWorkload } from '../inferenceContext'

const providers = new Map<string, string>([
  ['anthropic.messages', GEN_AI_PROVIDER_NAME_VALUE_ANTHROPIC],
  ['bedrock.anthropic.messages', GEN_AI_PROVIDER_NAME_VALUE_AWS_BEDROCK],
  ['fireworks.chat', 'fireworks'],
])

type Model = Parameters<typeof wrapLanguageModel>[0]['model']
type Usage = Awaited<ReturnType<Model['doGenerate']>>['usage']
const generations = new WeakMap<
  Span | ReadableSpan,
  {
    name: string
    provider: string
    workload?: InferenceWorkload
    usage?: Usage
  }
>()

export const activeInferenceGeneration = () => {
  const span = trace.getActiveSpan()
  return span && generations.get(span)
}

const tokens = (value: AttributeValue | object | null | undefined) =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
    ? value
    : undefined

export const inferenceSpanProcessor: SpanProcessor = {
  onStart: (span) => {
    if (span.instrumentationScope.name !== 'ai') return
    const system = span.attributes[ATTR_GEN_AI_SYSTEM]
    const provider =
      typeof system === 'string' ? providers.get(system) : undefined
    if (provider) generations.set(span, { name: span.name, provider })
  },
  onEnd: (span) => {
    if (span.instrumentationScope.name !== 'ai') return
    const attrs = span.attributes

    // The SDK records headers, provider metadata and exception text even
    // with recordInputs/recordOutputs off.
    for (const key of Object.keys(attrs)) {
      if (key.startsWith('ai.request.headers.')) delete attrs[key]
    }
    delete attrs['ai.response.providerMetadata']
    delete span.status.message
    for (const event of span.events) {
      if (event.name !== 'exception') continue
      delete event.attributes?.['exception.message']
      delete event.attributes?.['exception.stacktrace']
    }

    const requestModel = attrs[ATTR_GEN_AI_REQUEST_MODEL]
    const generation = generations.get(span)
    if (!generation || typeof requestModel !== 'string') {
      if (
        attrs[ATTR_GEN_AI_OPERATION_NAME] ===
        GEN_AI_OPERATION_NAME_VALUE_INVOKE_AGENT
      ) {
        attrs['agento11y.record'] = false
      }
      return
    }
    generations.delete(span)

    if (attrs['agento11y.record'] !== true) {
      if (!generation.workload || generation.workload === 'chat') return
      attrs['agento11y.record'] = true
      attrs[ATTR_GEN_AI_AGENT_NAME] = generation.workload
    }
    const { provider, usage } = generation
    attrs[ATTR_GEN_AI_OPERATION_NAME] = GEN_AI_OPERATION_NAME_VALUE_CHAT
    attrs[ATTR_GEN_AI_PROVIDER_NAME] = provider

    if (provider === GEN_AI_PROVIDER_NAME_VALUE_AWS_BEDROCK) {
      const nativeModel = bedrockFoundationModelId(requestModel)
      const responseModel = attrs[ATTR_GEN_AI_RESPONSE_MODEL]
      attrs[ATTR_GEN_AI_REQUEST_MODEL] = nativeModel
      if (
        responseModel === requestModel ||
        responseModel === `us.${nativeModel}`
      ) {
        attrs[ATTR_GEN_AI_RESPONSE_MODEL] = nativeModel
      } else if (
        typeof responseModel === 'string' &&
        responseModel.startsWith('arn:')
      ) {
        delete attrs[ATTR_GEN_AI_RESPONSE_MODEL]
        delete attrs['ai.response.model']
      }
    }

    const raw = usage?.raw
    const promptDetails = raw?.prompt_tokens_details
    const isFireworks = provider === 'fireworks'
    const input = tokens(
      isFireworks ? raw?.prompt_tokens : attrs[ATTR_GEN_AI_USAGE_INPUT_TOKENS],
    )
    const output = tokens(
      isFireworks
        ? raw?.completion_tokens
        : attrs[ATTR_GEN_AI_USAGE_OUTPUT_TOKENS],
    )
    const cacheRead = tokens(
      isFireworks
        ? promptDetails &&
          typeof promptDetails === 'object' &&
          'cached_tokens' in promptDetails
          ? promptDetails.cached_tokens
          : undefined
        : (usage?.inputTokens.cacheRead ??
            attrs['ai.usage.inputTokenDetails.cacheReadTokens']),
    )
    const cacheWrite = tokens(
      usage?.inputTokens.cacheWrite ??
        attrs['ai.usage.inputTokenDetails.cacheWriteTokens'],
    )
    if (isFireworks) {
      // The adapter substitutes zero for absent fields. Export only what
      // Fireworks reported, with no SDK aliases for missing values.
      for (const key of Object.keys(attrs)) {
        if (key.startsWith('ai.usage.')) delete attrs[key]
      }
    }
    for (const [key, count] of Object.entries({
      [ATTR_GEN_AI_USAGE_INPUT_TOKENS]: input,
      [ATTR_GEN_AI_USAGE_OUTPUT_TOKENS]: output,
      [ATTR_GEN_AI_USAGE_CACHE_READ_INPUT_TOKENS]: cacheRead,
      [ATTR_GEN_AI_USAGE_CACHE_CREATION_INPUT_TOKENS]: cacheWrite,
    })) {
      if (count === undefined) delete attrs[key]
      else attrs[key] = count
    }
  },
  forceFlush: () => Promise.resolve(),
  shutdown: () => Promise.resolve(),
}
