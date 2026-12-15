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
export type ResidentProfileAddress = z.infer<
  typeof ResidentProfileAddressSchema
>

// What the resident's onboarding step writes. Only the address and the consent
// version come from the client: `consentAcceptedAt` is stamped server-side,
// because a client-supplied timestamp is not evidence of consent. It is not a
// field here at all, so a body that carries one has it stripped before the
// service ever sees it.
export const ResidentProfileWriteRequestSchema =
  ResidentProfileAddressSchema.extend({
    officeSlug: z.string().min(1).max(100),
    consentVersion: z.string().trim().min(1).max(100),
  })
export type ResidentProfileWriteRequest = z.infer<
  typeof ResidentProfileWriteRequestSchema
>

// What the step reads back: the address, which is one fact about the resident
// and shared by every office they join, plus the consent THIS office holds.
// The consent fields are null until this office has its own, which is what
// tells the webapp a second office still owes the step even though the address
// is already saved.
export const ResidentProfileSchema = z.object({
  addressLine1: z.string(),
  addressLine2: z.string().nullable(),
  city: z.string(),
  state: z.string(),
  zip: z.string(),
  googlePlaceId: z.string().nullable(),
  consentVersion: z.string().nullable(),
  consentAcceptedAt: zCoerceDate().nullable(),
})
export type ResidentProfile = z.infer<typeof ResidentProfileSchema>

// `profile` is null until the address step is saved for the resident at all,
// which is a different thing from this office holding consent: a resident who
// joins a second office reads back their address with null consent and is sent
// through the step again, without being asked for the address twice.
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
