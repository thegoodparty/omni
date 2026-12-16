import { z } from 'zod'
import { CivicPanelStatusSchema } from '../people/ContactStatus.schema'

// The three ways a resident's first onboarding match can end, plus the two
// states that are not an answer: the voter file could not be read, or the
// resident already answered on an earlier visit.
export const RESIDENT_MATCH_OUTCOMES = [
  // A single strong candidate: a name we hold and one hard identifier agrees.
  'verified',
  // One candidate worth showing, weaker than a verified match (a name alone,
  // a nickname, or a prefix). The resident still answers.
  'needs_confirmation',
  // Nobody to show, or the resident said the candidate is not them. Both mint
  // the resident their own `residentPersonId` and end the step: a reject is an
  // answer to a question we asked, and a nobody is a resident who gave their
  // name and address with nobody in the file worth offering — leaving the
  // column null would leave them with no person at all.
  'new',
  // The voter file could not be read in time. Nothing was written; the
  // resident continues and the step is retryable.
  'unavailable',
  // Answered on an earlier visit; `residentPersonId` is what was recorded.
  'settled',
] as const
export const ResidentMatchOutcomeSchema = z.enum(RESIDENT_MATCH_OUTCOMES)
export type ResidentMatchOutcome = z.infer<typeof ResidentMatchOutcomeSchema>

// What the resident is asked to recognise: a name and nothing that would make
// this route a lookup for somebody else. It deliberately carries NO internal
// person id — the id is the caller's to receive only as `residentPersonId`,
// once they have been matched to themselves — and no age, because age is a fact
// about a voter the caller did not supply. `addressLine` is always null: the
// voter file's own line is not returned, and the resident already has their own
// street in their profile.
export const ResidentMatchCandidateSchema = z.object({
  firstName: z.string().nullable(),
  lastName: z.string().nullable(),
  // Null on every response today. Kept on the shape so the card renders a
  // candidate rather than a name, and so a later PR that can corroborate the
  // answer (a verified channel, not typed fields) can fill it in.
  age: z.number().nullable(),
  // Always null today: withheld so the card never echoes the voter file's own
  // address line back to the resident.
  addressLine: z.string().nullable(),
})
export type ResidentMatchCandidate = z.infer<
  typeof ResidentMatchCandidateSchema
>

// Why the candidate was offered. Withheld from every response today (`match` is
// null): the fact flags would tell the caller precisely which of their typed
// fields agreed with the voter file. Kept on the shape for a later PR that can
// corroborate the answer.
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

// `confirm` hands back the person the previous answer showed. `reject` says the
// candidate is somebody else: the resident was shown a candidate and answered,
// so it mints `residentPersonId` and settles them. Nobody to show mints too
// (ADR `2026-12-17-a-nobody-match-mints-the-residents-own-id`).
export const RESIDENT_MATCH_DECISIONS = ['confirm', 'reject'] as const
export const ResidentMatchDecisionSchema = z.enum(RESIDENT_MATCH_DECISIONS)
export type ResidentMatchDecision = z.infer<typeof ResidentMatchDecisionSchema>

// One route serves both halves: with no decision it runs the match; with a
// decision it answers the candidate shown. Confirming is refused until a second
// channel can corroborate the answer (ADR
// `2026-12-13-confirm-needs-a-second-channel`); a reject is recorded and mints
// the resident's own id.
//
// The request carries no person id. `confirm` names nothing because confirming
// is refused on `decision` alone — it needs a second channel the resident
// cannot type here, so there is no id for the client to hand back. See ADR
// `2026-12-13-confirm-needs-a-second-channel`.
export const ResidentMatchRequestSchema = z.object({
  officeSlug: z.string().min(1).max(100),
  decision: ResidentMatchDecisionSchema.optional(),
})
export type ResidentMatchRequest = z.infer<typeof ResidentMatchRequestSchema>

export const ResidentMatchResponseSchema = z.object({
  outcome: ResidentMatchOutcomeSchema,
  // The civics Person this account is as a resident, once one is recorded.
  // Minted and written on an explicit reject, and when there was nobody to
  // show; null on every other ending (`unavailable`, an open question).
  residentPersonId: z.string().nullable(),
  candidate: ResidentMatchCandidateSchema.nullable(),
  // Always null today: the fact flags are withheld so the response does not say
  // which of the typed fields agreed.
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

// Marking the resident as a member of the office's civic panel. Called by the
// resident's own client once the match has recorded `residentPersonId`: the
// person id only exists from that answer on, and the contact record's
// civic_panel status (what the official's CRM and the panel readers show)
// reads the layered contact status, which the sign-up path does not write.
//
// The request carries no person id — the server reads it from the session's
// own `residentPersonId`.
export const ResidentPanelJoinRequestSchema = z.object({
  officeSlug: z.string().min(1).max(100),
})
export type ResidentPanelJoinRequest = z.infer<
  typeof ResidentPanelJoinRequestSchema
>

export const ResidentPanelJoinResponseSchema = z.object({
  // The resident's status after the call: `member` when this seeded it, and
  // whatever the contact status already says otherwise (a resident who has
  // since left the panel is not put back on it).
  civicPanel: CivicPanelStatusSchema,
})
export type ResidentPanelJoinResponse = z.infer<
  typeof ResidentPanelJoinResponseSchema
>
