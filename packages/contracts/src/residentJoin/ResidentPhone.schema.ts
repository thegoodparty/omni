import { z } from 'zod'
import { zCoerceDate } from '../shared/Date.schema'

// One resident's verified phone. The number is Clerk's own E.164, verified by
// Clerk before this ever reaches gp-api; `verifiedAt` is the server's stamp
// from the moment it was read back and recorded. A number that was typed into
// a form (the sign-up step) never appears here: it has no verified stamp.
export const ResidentPhoneSchema = z.object({
  number: z.string(),
  verifiedAt: zCoerceDate().nullable(),
})
export type ResidentPhone = z.infer<typeof ResidentPhoneSchema>

export const ResidentPhoneSyncResponseSchema = z.object({
  phone: ResidentPhoneSchema,
})
export type ResidentPhoneSyncResponse = z.infer<
  typeof ResidentPhoneSyncResponseSchema
>
