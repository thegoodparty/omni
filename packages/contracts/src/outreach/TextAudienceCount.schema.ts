import { z } from 'zod'

// A text's audience as its phone list would build it: one per cell phone,
// with the opt-out list scrubbed out. The audience step and review show this.
export const TextAudienceCountRequestSchema = z
  .object({
    voterFileFilterId: z.coerce.number().int().positive(),
  })
  .strict()

export type TextAudienceCountRequest = z.infer<
  typeof TextAudienceCountRequestSchema
>

export const TextAudienceCountResponseSchema = z.object({
  count: z.number().int().min(0),
})

export type TextAudienceCountResponse = z.infer<
  typeof TextAudienceCountResponseSchema
>
