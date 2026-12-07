import { createBedrockAnthropic } from '@ai-sdk/amazon-bedrock/anthropic'
import { anthropic, type AnthropicProvider } from '@ai-sdk/anthropic'
import { createFireworks } from '@ai-sdk/fireworks'
import {
  BedrockClient,
  BedrockServiceException,
  GetInferenceProfileCommand,
} from '@aws-sdk/client-bedrock'
import { defaultProvider } from '@aws-sdk/credential-provider-node'
import { wrapLanguageModel } from 'ai'
import {
  BEDROCK_BASELINE_MAX_OUTPUT_TOKENS,
  BEDROCK_INFERENCE_REGION,
  bedrockModelArns,
  BedrockModelIdSchema,
  BedrockProfileArnsSchema,
  bedrockProfileName,
  BedrockProductTargetSchema,
} from '../bedrockInference'
import {
  FireworksModelIdSchema,
  INFERENCE_APPLICATION,
  INFERENCE_WORKLOADS,
  type InferenceWorkload,
} from '../inferenceContext'
import { activeInferenceGeneration } from './inferenceSpans'

const bedrockCredentials = defaultProvider()
const bedrockControl = new BedrockClient({
  region: BEDROCK_INFERENCE_REGION,
  credentials: bedrockCredentials,
  maxAttempts: 1,
})

type Provider = 'anthropic' | 'bedrock' | 'fireworks'

export const bedrockMaxOutputTokens = (
  modelId: string,
  requested?: number,
): number => {
  const id = BedrockModelIdSchema.parse(modelId)
  const baseline = BEDROCK_BASELINE_MAX_OUTPUT_TOKENS[id]
  const tokens =
    id === 'claude-sonnet-5-5'
      ? (requested ?? baseline)
      : Math.min(requested ?? baseline, baseline)
  const runtimeLimit = id === 'claude-sonnet-4-6' ? 64_000 : 128_000
  if (tokens > runtimeLimit) {
    throw new InferenceConfigurationError(
      `The direct SDK output budget for ${id} exceeds the documented Bedrock limit`,
    )
  }
  return tokens
}

const instrumentModel = (
  model: Parameters<typeof wrapLanguageModel>[0]['model'],
  modelId: string,
  provider: Provider,
  workload: InferenceWorkload,
) => ({
  provider,
  modelId,
  model: wrapLanguageModel({
    model,
    modelId,
    middleware: {
      specificationVersion: 'v3',
      transformParams: async ({ params }) => {
        if (provider === 'bedrock') {
          if (params.maxOutputTokens === undefined) {
            throw new InferenceConfigurationError(
              'Bedrock validation requires explicit maxOutputTokens',
            )
          }
          if (params.responseFormat?.type === 'json') {
            const options = params.providerOptions
            const mode =
              options?.bedrock?.structuredOutputMode ??
              options?.anthropic?.structuredOutputMode
            if (
              params.responseFormat.schema === undefined ||
              mode !== 'outputFormat' ||
              (modelId === 'claude-opus-4-7' && workload !== 'case-scout')
            ) {
              throw new InferenceConfigurationError(
                'Bedrock native structured output must be supported and selected explicitly',
              )
            }
          }
        }
        const generation = activeInferenceGeneration()
        if (generation) generation.workload = workload
        if (provider !== 'bedrock') return params
        return {
          ...params,
          maxOutputTokens: bedrockMaxOutputTokens(
            modelId,
            params.maxOutputTokens,
          ),
          ...(modelId === 'claude-opus-4-7'
            ? { temperature: undefined, topP: undefined, topK: undefined }
            : params.temperature !== undefined && params.topP !== undefined
              ? { topP: undefined }
              : {}),
        }
      },
      wrapGenerate: async ({ doGenerate }) => {
        const generation = activeInferenceGeneration()
        const result = await doGenerate()
        if (
          generation &&
          (generation.name === 'ai.generateObject.doGenerate' ||
            provider === 'fireworks')
        ) {
          generation.usage = result.usage
        }
        return result
      },
      ...(provider === 'fireworks' && {
        wrapStream: async ({ doStream }) => {
          const generation = activeInferenceGeneration()
          const result = await doStream()
          if (!generation) return result
          return {
            ...result,
            stream: result.stream.pipeThrough(
              new TransformStream({
                transform: (part, controller) => {
                  if (part.type === 'finish') generation.usage = part.usage
                  controller.enqueue(part)
                },
              }),
            ),
          }
        },
      }),
    },
  }),
})

export const resolveAnthropicInference = (
  modelId: string,
  workload: InferenceWorkload,
  provider: AnthropicProvider = anthropic,
) => instrumentModel(provider(modelId), modelId, 'anthropic', workload)

export class InferenceConfigurationError extends Error {}

export const useBedrockForProduct = (
  workload: InferenceWorkload,
  modelIds: readonly string[],
  env = process.env,
): boolean => {
  if (
    env.OTEL_SERVICE_ENVIRONMENT !== 'dev' ||
    env.AI_INFERENCE_VALIDATION_ENABLED !== 'true'
  ) {
    return false
  }
  try {
    const targets = BedrockProductTargetSchema.array().parse(
      JSON.parse(env.BEDROCK_PRODUCT_VALIDATION_TARGETS ?? '[]'),
    )
    return (
      modelIds.length > 0 &&
      modelIds.every((modelId) =>
        targets.some((target) => target === `${workload}:${modelId}`),
      )
    )
  } catch {
    throw new InferenceConfigurationError(
      'Invalid Bedrock product validation targets',
    )
  }
}

export const resolveInferenceModel = async (
  ref: string,
  {
    workload,
    env = process.env,
    abortSignal,
  }: {
    workload: InferenceWorkload
    env?: NodeJS.ProcessEnv
    abortSignal?: AbortSignal
  },
) => {
  const deployment = env.OTEL_SERVICE_ENVIRONMENT
  const isLocal = !deployment && env.NODE_ENV !== 'production'
  if (
    env.AI_INFERENCE_VALIDATION_ENABLED !== 'true' ||
    (!isLocal && deployment !== 'dev')
  ) {
    throw new InferenceConfigurationError('Inference validation is disabled')
  }
  if (!INFERENCE_WORKLOADS.includes(workload)) {
    throw new InferenceConfigurationError('Unsupported inference workload')
  }

  if (ref.startsWith('bedrock:')) {
    const modelId = BedrockModelIdSchema.safeParse(ref.slice('bedrock:'.length))
    if (!modelId.success) {
      throw new InferenceConfigurationError(
        'Unsupported Bedrock model reference',
      )
    }
    if (
      (env.AWS_REGION ?? BEDROCK_INFERENCE_REGION) !== BEDROCK_INFERENCE_REGION
    ) {
      throw new InferenceConfigurationError('Bedrock requires us-west-2')
    }
    const key = `${workload}:${modelId.data}` as const
    let profileArn: string | undefined
    try {
      profileArn = BedrockProfileArnsSchema.parse(
        JSON.parse(env.BEDROCK_INFERENCE_PROFILE_ARNS ?? '{}'),
      )[key]
    } catch {
      throw new InferenceConfigurationError(
        'Invalid Bedrock application profiles',
      )
    }
    if (!profileArn) {
      throw new InferenceConfigurationError(
        `Missing Bedrock application profile for ${key}`,
      )
    }
    abortSignal?.throwIfAborted()
    const profile = await bedrockControl
      .send(
        new GetInferenceProfileCommand({
          inferenceProfileIdentifier: profileArn,
        }),
        { abortSignal },
      )
      .catch((err) => {
        if (err instanceof BedrockServiceException) {
          const status = err.$metadata.httpStatusCode
          if (status !== undefined && status >= 400 && status < 500) {
            throw new InferenceConfigurationError(
              `Bedrock refused application profile lookup for ${key}`,
            )
          }
        }
        throw err
      })
    abortSignal?.throwIfAborted()
    const modelArns = bedrockModelArns(modelId.data)
    if (
      profile.inferenceProfileArn !== profileArn ||
      profile.inferenceProfileName !==
        bedrockProfileName(workload, modelId.data) ||
      profile.type !== 'APPLICATION' ||
      profile.status !== 'ACTIVE' ||
      profile.models?.length !== modelArns.length ||
      !modelArns.every((arn) =>
        profile.models?.some(({ modelArn }) => modelArn === arn),
      )
    ) {
      throw new InferenceConfigurationError(
        `Bedrock application profile does not match ${key}`,
      )
    }
    const bedrock = createBedrockAnthropic({
      region: BEDROCK_INFERENCE_REGION,
      // An ambient Bedrock bearer token would bypass the task role.
      apiKey: '',
      credentialProvider: bedrockCredentials,
    })
    return instrumentModel(
      bedrock(profileArn),
      modelId.data,
      'bedrock',
      workload,
    )
  }

  if (ref.startsWith('fireworks:')) {
    const modelId = ref.slice('fireworks:'.length)
    if (
      !FireworksModelIdSchema.safeParse(modelId).success ||
      modelId !== env.FIREWORKS_VALIDATION_MODEL
    ) {
      throw new InferenceConfigurationError(
        'Fireworks model is not approved for validation',
      )
    }
    const apiKey = env.FIREWORKS_API_KEY?.trim()
    if (!apiKey) {
      throw new InferenceConfigurationError('Missing Fireworks validation key')
    }
    const fireworks = createFireworks({
      apiKey,
      headers: {
        'Fireworks-Annotations': `team=platform,project=${INFERENCE_APPLICATION}-${workload},environment=${deployment ?? 'local'}`,
      },
    })
    return instrumentModel(fireworks(modelId), modelId, 'fireworks', workload)
  }
  throw new InferenceConfigurationError('Unsupported inference model reference')
}
