import { createBedrockAnthropic } from '@ai-sdk/amazon-bedrock/anthropic'
import { createAnthropic } from '@ai-sdk/anthropic'
import { createFireworks } from '@ai-sdk/fireworks'
import { defaultProvider } from '@aws-sdk/credential-provider-node'
import { wrapLanguageModel } from 'ai'
import {
  BEDROCK_INFERENCE_REGION,
  BEDROCK_MAX_OUTPUT_TOKENS,
  BedrockModelIdSchema,
  bedrockSystemProfileId,
} from '../bedrockInference'
import {
  FireworksModelIdSchema,
  INFERENCE_APPLICATION,
  type InferenceWorkload,
} from '../inferenceContext'

const bedrock = createBedrockAnthropic({
  region: BEDROCK_INFERENCE_REGION,
  // An ambient Bedrock bearer token would bypass the task role.
  apiKey: '',
  credentialProvider: defaultProvider(),
})

export class InferenceConfigurationError extends Error {}

export const resolveClaudeInference = (modelId: string, env = process.env) => {
  const deployment = env.OTEL_SERVICE_ENVIRONMENT
  if (env.NODE_ENV !== 'production') {
    const local = createAnthropic({ apiKey: env.ANTHROPIC_API_KEY })
    return { provider: 'anthropic' as const, modelId, model: local(modelId) }
  }
  if (
    deployment !== 'dev' &&
    deployment !== 'prod' &&
    deployment !== 'preview'
  ) {
    throw new InferenceConfigurationError('Invalid inference deployment')
  }
  const parsed = BedrockModelIdSchema.safeParse(modelId)
  if (!parsed.success) {
    throw new InferenceConfigurationError(`No Bedrock profile for ${modelId}`)
  }
  const id = parsed.data
  const max = BEDROCK_MAX_OUTPUT_TOKENS[id]
  return {
    provider: 'bedrock' as const,
    modelId: id,
    model: wrapLanguageModel({
      model: bedrock(bedrockSystemProfileId(id)),
      middleware: {
        specificationVersion: 'v3',
        transformParams: async ({ params }) => {
          const { providerOptions } = params
          return {
            ...params,
            maxOutputTokens: Math.min(params.maxOutputTokens ?? max, max),
            ...(params.responseFormat?.type === 'json' && {
              providerOptions: {
                ...providerOptions,
                bedrock: {
                  ...providerOptions?.bedrock,
                  structuredOutputMode: 'outputFormat',
                },
              },
            }),
            ...(id === 'claude-opus-4-7'
              ? { temperature: undefined, topP: undefined, topK: undefined }
              : params.temperature !== undefined && params.topP !== undefined
                ? { topP: undefined }
                : {}),
          }
        },
      },
    }),
  }
}

export const isFireworksModelRef = (model: string): boolean =>
  model.startsWith('fireworks:')

export const resolveInferenceModel = (
  ref: string,
  workload: InferenceWorkload,
  env = process.env,
) => {
  if (!isFireworksModelRef(ref)) return resolveClaudeInference(ref, env).model

  const modelId = ref.slice('fireworks:'.length)
  if (!FireworksModelIdSchema.safeParse(modelId).success) {
    throw new InferenceConfigurationError(
      'Expected a hosted Fireworks model ID',
    )
  }
  const apiKey = env.FIREWORKS_API_KEY?.trim()
  if (!apiKey)
    throw new InferenceConfigurationError('Missing Fireworks API key')
  return createFireworks({
    apiKey,
    headers: {
      'Fireworks-Annotations': `team=platform,project=${INFERENCE_APPLICATION}-${workload},environment=${env.OTEL_SERVICE_ENVIRONMENT ?? 'local'}`,
    },
  })(modelId)
}
