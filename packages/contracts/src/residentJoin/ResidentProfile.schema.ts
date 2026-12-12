import { z } from 'zod'
import { zCoerceDate } from '../shared/Date.schema'
import { ZipSchema } from '../shared/Zip.schema'

// A resident's address, captured through Google Places but stored as the
// components rather than the formatted string: the formatted line is a display
// artifact, and every later reader (matching, district resolution) needs the
// parts. `googlePlaceId` rides along as provenance for the picker's answer, and
// is absent when the resident typed the address in by hand.
export const ResidentProfileAddressSchema = z.object({
  addressLine1: z.string().trim().min(1).max(200),
  // An empty unit line and a missing one mean the same thing, so both store as
  // null rather than leaving an empty string to interpret on every later read.
  addressLine2: z
    .string()
    .trim()
    .max(200)
    .nullish()
    .transform((line) => line || null),
  city: z.string().trim().min(1).max(100),
  state: z
    .string()
    .trim()
    .length(2)
    .transform((state) => state.toUpperCase()),
  zip: z.string().trim().pipe(ZipSchema),
  googlePlaceId: z
    .string()
    .trim()
    .max(300)
    .nullish()
    .transform((placeId) => placeId || null),
})
export type ResidentProfileAddress = z.infer<typeof ResidentProfileAddressSchema>

// What the resident's onboarding step writes, and what it reads back. Only the
// address and the consent come from the client: `consentAcceptedAt` is stamped
// server-side, because a client-supplied timestamp is not evidence of consent.
export const ResidentProfileWriteRequestSchema =
  ResidentProfileAddressSchema.extend({
    officeSlug: z.string().min(1).max(100),
    consentVersion: z.string().trim().min(1).max(100),
  })
export type ResidentProfileWriteRequest = z.infer<
  typeof ResidentProfileWriteRequestSchema
>

export const ResidentProfileSchema = z.object({
  addressLine1: z.string(),
  addressLine2: z.string().nullable(),
  city: z.string(),
  state: z.string(),
  zip: z.string(),
  googlePlaceId: z.string().nullable(),
  consentVersion: z.string(),
  consentAcceptedAt: zCoerceDate(),
})
export type ResidentProfile = z.infer<typeof ResidentProfileSchema>

// `profile` is null until the onboarding step is saved, which is what tells the
// webapp whether a freshly joined resident still has the address step to do.
export const ResidentProfileLookupResponseSchema = z.object({
  profile: ResidentProfileSchema.nullable(),
})
export type ResidentProfileLookupResponse = z.infer<
  typeof ResidentProfileLookupResponseSchema
>

export const ResidentProfileUpsertResponseSchema = z.object({
  profile: ResidentProfileSchema,
})
export type ResidentProfileUpsertResponse = z.infer<
  typeof ResidentProfileUpsertResponseSchema
>
