import { z } from 'zod'
import { WebCitationSchema } from '../shared/WebCitation.schema'

export const localNewsOutletSchema = z.object({
  name: z.string(),
  type: z.enum(['TV', 'print', 'radio']),
  description: z.string(),
  email: z.string().nullable().optional(),
  phone: z.string().nullable().optional(),
  address: z.string().nullable().optional(),
  citations: z.array(WebCitationSchema).optional(),
})

export const localNewsPendingResponseSchema = z.object({
  status: z.literal('pending'),
})

export const localNewsReadyResponseSchema = z.object({
  status: z.literal('ready'),
  outlets: z.array(localNewsOutletSchema),
})

export const localNewsResponseSchema = z.discriminatedUnion('status', [
  localNewsPendingResponseSchema,
  localNewsReadyResponseSchema,
])

export type LocalNewsOutlet = z.infer<typeof localNewsOutletSchema>
export type LocalNewsResponse = z.infer<typeof localNewsResponseSchema>
export type LocalNewsReadyResponse = z.infer<
  typeof localNewsReadyResponseSchema
>
