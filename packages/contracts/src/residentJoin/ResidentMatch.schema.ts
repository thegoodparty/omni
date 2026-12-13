import { z } from 'zod'

// The three ways a resident's first onboarding match can end, plus the two
// states that are not an answer: the voter file could not be read, or the
// resident already answered on an earlier visit.
export const RESIDENT_MATCH_OUTCOMES = [
  // A single strong candidate: a name we hold and one hard identifier agrees.
  'verified',
  // One candidate worth showing, weaker than a verified match (a name alone,
  // a nickname, or a prefix). The resident still answers.
  'needs_confirmation',
  // Nobody to show. A new person id was minted and written.
  'new',
  // The voter file could not be read in time. Nothing was written; the
  // resident continues and the step is retryable.
  'unavailable',
  // Answered on an earlier visit; `residentPersonId` is what was recorded.
  'settled',
] as const
export const ResidentMatchOutcomeSchema = z.enum(RESIDENT_MATCH_OUTCOMES)
export type ResidentMatchOutcome = z.infer<typeof ResidentMatchOutcomeSchema>

// What the resident is asked to recognise. Enough to tell themselves apart
// from a namesake: name, age and the street they live on.
export const ResidentMatchCandidateSchema = z.object({
  personId: z.string(),
  firstName: z.string().nullable(),
  lastName: z.string().nullable(),
  age: z.number().nullable(),
  addressLine: z.string().nullable(),
})
export type ResidentMatchCandidate = z.infer<
  typeof ResidentMatchCandidateSchema
>

// Why the candidate was offered, so the UI can say it in plain language.
// `matchedOn` is the strongest identifier that agreed.
export const RESIDENT_MATCH_BASES = [
  'name_and_address',
  'name_and_phone',
  'name_only',
] as const
export const ResidentMatchBasisSchema = z.enum(RESIDENT_MATCH_BASES)
export type ResidentMatchBasis = z.infer<typeof ResidentMatchBasisSchema>

export const ResidentMatchFactsSchema = z.object({
  nameAgrees: z.boolean(),
  phoneAgrees: z.boolean(),
  addressAgrees: z.boolean(),
  matchedOn: ResidentMatchBasisSchema.nullable(),
})
export type ResidentMatchFacts = z.infer<typeof ResidentMatchFactsSchema>

// `confirm` hands back the person the previous answer showed. `reject` says
// the candidate is somebody else, which mints a new person like no candidate
// does.
export const RESIDENT_MATCH_DECISIONS = ['confirm', 'reject'] as const
export const ResidentMatchDecisionSchema = z.enum(RESIDENT_MATCH_DECISIONS)
export type ResidentMatchDecision = z.infer<typeof ResidentMatchDecisionSchema>

// One route serves both halves: with no decision it runs the match and, when
// nobody is a candidate, mints and records a new person; with a decision it
// records the resident's answer.
export const ResidentMatchRequestSchema = z
  .object({
    officeSlug: z.string().min(1).max(100),
    decision: ResidentMatchDecisionSchema.optional(),
    personId: z.guid().nullish(),
  })
  .refine((request) => request.decision !== 'confirm' || !!request.personId, {
    message: 'A confirm needs the person it confirms',
    path: ['personId'],
  })
export type ResidentMatchRequest = z.infer<typeof ResidentMatchRequestSchema>

export const ResidentMatchResponseSchema = z.object({
  outcome: ResidentMatchOutcomeSchema,
  // The civics Person this account is as a resident, once one is recorded.
  // Null while a candidate is still waiting for the resident's answer.
  residentPersonId: z.string().nullable(),
  candidate: ResidentMatchCandidateSchema.nullable(),
  match: ResidentMatchFactsSchema.nullable(),
  // Whether the resident may say "yes" to the candidate we just showed. Always
  // false today: confirming is off until a second channel can corroborate the
  // answer, because every field the gate could check is typed by the resident.
  // The route still takes `decision: 'confirm'` and refuses it with a 400, so
  // the later PR that adds the channel is additive. See ADR
  // `2026-12-13-confirm-needs-a-second-channel`.
  confirmable: z.boolean(),
})
export type ResidentMatchResponse = z.infer<typeof ResidentMatchResponseSchema>
