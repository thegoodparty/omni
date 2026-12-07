import { z } from 'zod'

export const INFERENCE_APPLICATION = 'gp-api'
export const INFERENCE_WORKLOADS = [
  'background',
  'chat',
  'one-off',
  'case-scout',
] as const

export type InferenceWorkload = (typeof INFERENCE_WORKLOADS)[number]

export const FireworksModelIdSchema = z
  .string()
  .regex(/^accounts\/fireworks\/models\/(?!claude|auto$)[a-z0-9][a-z0-9-]*$/)
