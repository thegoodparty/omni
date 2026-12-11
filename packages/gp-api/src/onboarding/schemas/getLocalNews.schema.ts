import { createZodDto } from 'nestjs-zod'
import { z } from 'zod'

const getLocalNewsQuerySchema = z.object({
  city: z.string().min(1).optional(),
  state: z.string().min(2).max(2),
  office: z.string().min(1),
})

export class GetLocalNewsQueryDTO extends createZodDto(
  getLocalNewsQuerySchema,
) {}

export {
  localNewsResponseSchema,
  type LocalNewsOutlet,
  type LocalNewsResponse,
} from '@goodparty_org/contracts'

// The model's shape, not the product's: every outlet and every contact value
// carries the URL of the page the model says states it, so the service can
// check the claim against the pages it actually read. Evidence is a required
// nullable field, not an optional one: the model has to name a page or say
// there is none, and an omitted page is treated as none either way. These
// fields are internal and projected away before anything is returned or
// cached.
export const aiLocalNewsOutletSchema = z.object({
  name: z.string(),
  type: z.enum(['TV', 'print', 'radio']),
  description: z.string(),
  email: z.string().nullable().optional(),
  emailEvidenceUrl: z.string().nullable(),
  phone: z.string().nullable().optional(),
  phoneEvidenceUrl: z.string().nullable(),
  address: z.string().nullable().optional(),
  addressEvidenceUrl: z.string().nullable(),
  outletEvidenceUrl: z.string().nullable(),
})

// `.min(1)` enforces an outlet floor at validation time. If the model returns
// zero outlets for an obscure jurisdiction the structured stage throws, the
// catch in `runFetch` records a failure, and a request after the cooldown
// retries instead of permanently caching `{ status: 'ready', outlets: [] }`.
export const aiOutletsToolResultSchema = z.object({
  outlets: z.array(aiLocalNewsOutletSchema).min(1),
})

export type AiLocalNewsOutlet = z.infer<typeof aiLocalNewsOutletSchema>
