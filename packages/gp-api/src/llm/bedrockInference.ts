import { z } from 'zod'

export const BEDROCK_INFERENCE_REGION = 'us-west-2'
export const BedrockModelIdSchema = z.enum([
  'claude-sonnet-4-6',
  'claude-sonnet-5-5',
  'claude-opus-4-7',
])
type BedrockModelId = z.infer<typeof BedrockModelIdSchema>

export const BEDROCK_MAX_OUTPUT_TOKENS = {
  'claude-sonnet-4-6': 64_000,
  'claude-sonnet-5-5': 128_000,
  'claude-opus-4-7': 128_000,
} satisfies Record<BedrockModelId, number>

export const bedrockSystemProfileId = (modelId: BedrockModelId) =>
  `us.anthropic.${modelId}`

export const bedrockSystemProfileArn = (
  accountId: string,
  modelId: BedrockModelId,
) =>
  `arn:aws:bedrock:${BEDROCK_INFERENCE_REGION}:${accountId}:inference-profile/${bedrockSystemProfileId(modelId)}`

export const bedrockModelArns = (modelId: BedrockModelId) =>
  ['us-east-1', 'us-east-2', BEDROCK_INFERENCE_REGION].map(
    (region) =>
      `arn:aws:bedrock:${region}::foundation-model/anthropic.${modelId}`,
  )
