import { z } from 'zod'
import {
  INFERENCE_APPLICATION,
  INFERENCE_WORKLOADS,
  type InferenceWorkload,
} from './inferenceContext'

export const BEDROCK_INFERENCE_REGION = 'us-west-2'
export const BedrockModelIdSchema = z.enum([
  'claude-sonnet-4-6',
  'claude-sonnet-5-5',
  'claude-opus-4-7',
])
export type BedrockModelId = z.infer<typeof BedrockModelIdSchema>

export const BEDROCK_BASELINE_MAX_OUTPUT_TOKENS = {
  'claude-sonnet-4-6': 128_000,
  'claude-sonnet-5-5': 4_096,
  'claude-opus-4-7': 128_000,
} satisfies Record<BedrockModelId, number>

export const BedrockProfileKeySchema = z.templateLiteral([
  z.enum(INFERENCE_WORKLOADS),
  ':',
  BedrockModelIdSchema,
])
export const BedrockProductTargetSchema = z.union([
  z.templateLiteral([
    z.enum(['background', 'chat', 'one-off']),
    ':',
    BedrockModelIdSchema,
  ]),
  z.literal('case-scout:claude-opus-4-7'),
])

export const BedrockProfileArnsSchema = z
  .partialRecord(
    BedrockProfileKeySchema,
    z
      .string()
      .regex(
        /^arn:aws:bedrock:us-west-2:\d{12}:application-inference-profile\/[a-zA-Z0-9:.-]+$/,
      ),
  )
  .refine((profiles) => {
    const arns = Object.values(profiles)
    return new Set(arns).size === arns.length
  })

export const bedrockProfileName = (
  workload: InferenceWorkload,
  modelId: BedrockModelId,
) => `${INFERENCE_APPLICATION}-dev-${workload}-${modelId}`

export const bedrockFoundationModelId = (modelId: string) =>
  `anthropic.${modelId}`

export const bedrockModelArns = (modelId: BedrockModelId) =>
  ['us-east-1', 'us-east-2', BEDROCK_INFERENCE_REGION].map(
    (region) =>
      `arn:aws:bedrock:${region}::foundation-model/${bedrockFoundationModelId(modelId)}`,
  )
