import { z } from 'zod'
import { PrioritySourceSchema } from '../generated/enums'

export const PrioritySchema = z.object({
  id: z.string(),
  electedOfficeId: z.string(),
  title: z.string(),
  description: z.string(),
  source: PrioritySourceSchema,
  sourceCampaignPositionId: z.number().int().nullable(),
  currentStep: z.string().nullable(),
  nextAction: z.string().nullable(),
  // People who have answered the outreach sent on it, on the list only and
  // only where results are on. Absent elsewhere.
  answers: z.number().int().nonnegative().optional(),
  createdAt: z.string(),
  updatedAt: z.string(),
})

export type Priority = z.infer<typeof PrioritySchema>

export const CreatePriorityInputSchema = z.object({
  title: z.string().min(1),
  description: z.string().min(1),
})

export type CreatePriorityInput = z.infer<typeof CreatePriorityInputSchema>

export const UpdatePriorityInputSchema = z.object({
  title: z.string().min(1).optional(),
  description: z.string().min(1).optional(),
})

export type UpdatePriorityInput = z.infer<typeof UpdatePriorityInputSchema>
