import { z } from 'zod'
import {
  SupportStatusRollupSchema as GeneratedSupportStatusRollupSchema,
  type SupportStatusRollup as GeneratedSupportStatusRollup,
} from '../generated/enums'
import {
  CivicPanelStatusSchema,
  ContactStatusSourceSchema,
  FollowUpStatusSchema,
  VoterLikelihoodSchema,
} from './ContactStatus.schema'

// Support-status rollup vocabulary shown on the person detail response
// (ENG-10696). Sourced from the Prisma `SupportStatusRollup` enum (ENG-10700)
// via `../generated/enums` and re-exported under this historical name so
// existing importers (gp-api's contactInteraction.types.ts, this file's own
// PersonSchema.supportStatus field) don't change. Single-sourced against the
// shipped `SupportAnswer` enum (`supporter | unsure | non_supporter` storage):
// `supporter` and `non_supporter` map 1:1, `unsure` rolls up to `undecided`,
// and `unknown` means no support answer was ever captured. gp-api's
// contactInteraction.types.ts ties its SUPPORT_ANSWER_ROLLUP derivation to
// this schema's inferred type via `satisfies`, so the two can't drift.
export const SupportStatusRollupSchema = GeneratedSupportStatusRollupSchema

// Serve's civic panel history on the person record (`GET /v1/contacts/:id`):
// the latest join or leave, how and when, and when the office last reached
// them on any channel (the rest window's rule). Null when there is none.
export const CivicPanelActivitySchema = z.object({
  latestChange: z
    .object({
      value: CivicPanelStatusSchema,
      source: ContactStatusSourceSchema,
      at: z.string(),
    })
    .nullable(),
  lastReachedAt: z.string().nullable(),
})

export type CivicPanelActivity = z.infer<typeof CivicPanelActivitySchema>

export type SupportStatusRollup = GeneratedSupportStatusRollup

// Residence-address columns (Voter table) that compose a physical-household
// key for door-knocking de-duplication. Chosen as the canvassing-correct key
// (where a door-knocker physically stands), NOT Mailing_Families_FamilyID
// (which keys mailing households). people-api builds the grouping key by
// UPPER(TRIM(COALESCE(col,''))) over exactly these columns in this order;
// gp-api forwards `groupByHousehold` to opt in. Living here keeps the producer
// (people-api) and the contract in lockstep so the key definition can't drift.
export const HOUSEHOLD_KEY_RESIDENCE_COLUMNS = [
  'Residence_Addresses_AddressLine',
  'Residence_Addresses_City',
  'Residence_Addresses_State',
  'Residence_Addresses_Zip',
] as const

// Door knocking keys at UNIT granularity, not household: an apartment
// building shares one AddressLine, so the household key above would sweep
// every resident of the building into one door (and blow the serve-time
// residents cap). This is that key plus the one component that names the
// knockable unit. Same normalization recipe.
//
// The AddressLine is load-bearing rather than a convenience. The obvious
// alternative — compose the line from the file's parsed components, which is
// what DOOR_KNOCKING_LEGACY_UNIT_KEY_COLUMNS below did — loses the cardinal
// direction wherever `Residence_Addresses_PrefixDirection` or
// `Residence_Addresses_SuffixDirection` comes back empty. AddressLine holds
// the whole standardized line, directions included.
//
// That made this a de-duplication defect and not only a display one: with the
// direction components empty, `1234 S Main St` and `1234 N Main St` in one ZIP
// produced byte-identical keys and were one door. Grid-addressed
// cities are where it bites hardest — in Salt Lake City the directions carry
// most of the address, and `1234 S 5678 W` keyed as `1234 5678`.
export const DOOR_KNOCKING_UNIT_KEY_COLUMNS = [
  'Residence_Addresses_AddressLine',
  'Residence_Addresses_ApartmentNum',
  'Residence_Addresses_Zip',
] as const

// The component-composed key routes frozen before that fix still hold. Kept
// buildable so `residents()` can look those routes' stored keys back up — a
// canvasser mid-list must not lose live phone numbers and household context
// because the key definition moved under them. Nothing new is ever keyed this
// way, and it is not a fallback for the current key: a request carries one
// format or the other, never a mixture, because a route freezes all of its
// keys at once.
export const DOOR_KNOCKING_LEGACY_UNIT_KEY_COLUMNS = [
  'Residence_Addresses_HouseNumber',
  'Residence_Addresses_PrefixDirection',
  'Residence_Addresses_StreetName',
  'Residence_Addresses_Designator',
  'Residence_Addresses_SuffixDirection',
  'Residence_Addresses_ApartmentNum',
  'Residence_Addresses_Zip',
] as const

// Which of the two a stored key was built by. Segment count is the whole test,
// and it is sound because CONCAT_WS's delimiter was chosen to be a character no
// address column contains: a current key has three segments and a legacy one
// seven. Keys older than both (the four-segment household key, from before
// door knocking keyed by unit at all) answer false and are handled by
// `splitUnitAddress`'s own fallback — they never matched a component-composed
// key either, so nothing regresses by leaving them out.
export const isLegacyDoorKnockingUnitKey = (addressKey: string): boolean =>
  addressKey.split('|').length === DOOR_KNOCKING_LEGACY_UNIT_KEY_COLUMNS.length

// How this person came to be in the org's people read. `l2` is the voter or
// constituent file itself; `imported` a person an import added (the overlay's
// ContactIsNew); `residentSignup` a person who signed themselves up for one of
// the org's offices and was matched to a civics person. Not a subclass of
// isNewContact: a resident who is also an L2 voter is l2 in the file and
// residentSignup here, and the two say different things.
export const ContactSourceSchema = z.enum(['l2', 'imported', 'residentSignup'])
export type ContactSource = z.infer<typeof ContactSourceSchema>

// Shared person/voter shape sourced from people-api, surfaced through gp-api's
// /v1/contacts and consumed by gp-webapp. Field names and nullability mirror
// people-api's PersonOutput exactly — keep them in lockstep to avoid drift.
export const PersonSchema = z.object({
  id: z.string(),
  // Null on consumer-only rows (Serve constituents with no voter record).
  lalVoterId: z.string().nullable(),
  firstName: z.string().nullable(),
  middleName: z.string().nullable(),
  lastName: z.string().nullable(),
  nameSuffix: z.string().nullable(),
  age: z.number().nullable(),
  state: z.string(),
  address: z.object({
    line1: z.string().nullable(),
    line2: z.string().nullable(),
    city: z.string().nullable(),
    state: z.string().nullable(),
    zip: z.string().nullable(),
    zipPlus4: z.string().nullable(),
    latitude: z.string().nullable(),
    longitude: z.string().nullable(),
  }),
  cellPhone: z.string().nullable(),
  landline: z.string().nullable(),
  // From the org's imported contacts (Import contacts); null without one.
  email: z.string().nullable(),
  // A person an import added who is not in the voter or constituent file.
  isNewContact: z.boolean(),
  // Where this row came from. Deliberately its own field rather than a third
  // state of isNewContact: a resident who signed up is often an L2 voter, and
  // isNewContact drives "not in your voter file" labels and new-contact
  // counts that would then be wrong about them. Defaults to 'l2' so every
  // read without a resident layer is unchanged.
  source: ContactSourceSchema.default('l2'),
  gender: z.enum(['Male', 'Female']).nullable(),
  // Absent (not null) for `eo-` (Serve) organizations: gp-api strips this key
  // before serializing list, detail, and typeahead responses to an elected-
  // office org, per the server-enforced Serve party-visibility rule
  // (ENG-10696). Win responses always carry it. Null for a person only an
  // import added, whom no voter file holds.
  politicalParty: z
    .enum(['Independent', 'Democratic', 'Republican', 'Other'])
    .nullable()
    .optional(),
  // Null for a person only an import added, whom no voter file holds.
  registeredVoter: z.enum(['Yes', 'No']).nullable(),
  estimatedIncomeAmount: z.number().nullable(),
  voterStatus: z.enum(['Super', 'Likely', 'Unreliable', 'Unlikely']).nullable(),
  // Likelihood of voting before Election Day, early in person or by mail,
  // from Haystaq's within-state percentile scores, so it is relative to the
  // person's state rather than a probability.
  earlyVoteStatus: z
    .enum(['Very Likely', 'Likely', 'Unlikely', 'Very Unlikely'])
    .nullable(),
  maritalStatus: z
    .enum(['Likely Married', 'Likely Single', 'Married', 'Single'])
    .nullable(),
  hasChildrenUnder18: z.enum(['Yes', 'No']).nullable(),
  veteranStatus: z.enum(['Yes']).nullable(),
  // Probable homeowner folds into 'Homeowner' — see the homeowner entry in
  // peopleDb's VALUE_MAPPERS (ENG-10947).
  homeowner: z.enum(['Homeowner', 'Renter']).nullable(),
  businessOwner: z.enum(['Yes']).nullable(),
  levelOfEducation: z
    .enum([
      'None',
      'High School Diploma',
      'Technical School',
      'Some College',
      'College Degree',
      'Graduate Degree',
    ])
    .nullable(),
  ethnicityGroup: z
    .enum(['Asian', 'European', 'Hispanic', 'African American', 'Other'])
    .nullable(),
  // Nullable like every other mapped attribute here: `Language_Code` is
  // nullable with no sentinel, and this field used to report 'Other' for an
  // absent one — the display half of the `OR ... IS NULL` the filter carried,
  // so a person the filter now calls Unknown read as an Other-language
  // speaker in the person detail.
  language: z.enum(['English', 'Spanish', 'Other']).nullable(),
  // Populated only when people-api runs in household-grouped mode (door
  // knocking). `householdId` is a normalized residence-address composite (see
  // HOUSEHOLD_KEY_RESIDENCE_COLUMNS) shared by every voter at the same physical
  // address; `householdSize` is how many of the voters MATCHING the current
  // segment/filters share that address (filter-scoped, not raw occupancy — a
  // hasCellPhone segment counts only the matching contacts at the address).
  // null on the ungrouped (one-row-per-voter) path.
  householdId: z.string().nullable().optional(),
  householdSize: z.number().int().nullable().optional(),
  // Derived, never stored (SupportStatusService). Only gp-api's person-detail
  // response (`GET /v1/contacts/:id`) attaches this — list/typeahead rows
  // don't carry it in the locked design (ENG-10696).
  supportStatus: SupportStatusRollupSchema.optional(),
  // Derived, never stored (ContactInteractionTextService). Only gp-api's
  // person-detail response (`GET /v1/contacts/:id`) attaches this — same
  // detail-only scope as supportStatus above. ISO timestamp of the most
  // recent `optedOutAt` across the org's ContactInteractionText rows for
  // this person, or null if they've never opted out. A timestamp (not a
  // boolean) so the UI can show recency later without a contract change
  // (ENG-10732).
  optedOutAt: z.string().nullable().optional(),
  // Effective value (manual override ?? seed mapping from `voterStatus`
  // above) — override ownership lives in gp-api's ContactStatusService
  // (ENG-10833). Detail-only, like supportStatus/optedOutAt; omitted for
  // `eo-` (Serve) orgs, which don't get this status at all.
  voterLikelihood: VoterLikelihoodSchema.optional(),
  // Derived, never stored: true when L2 reports the person voting early or
  // absentee this general, or their latest will-vote answer this election
  // is "Already voted" (gp-api's VotedStatusService). Detail-only and
  // Win-only, like voterLikelihood above.
  voted: z.boolean().optional(),
  // The mirror image of the two lines above: Serve's standing "asked to be
  // followed up with", omitted for a Win org, which has no such flag. Its
  // absence on a Serve person means nothing is owed — nothing derives this
  // field, so there is no seed to distinguish "no override" from "answered
  // no".
  followUp: FollowUpStatusSchema.optional(),
  // Serve's civic panel membership, omitted for a Win org like followUp.
  civicPanel: CivicPanelStatusSchema.optional(),
  // Its history, beside it and on the same terms.
  civicPanelActivity: CivicPanelActivitySchema.optional(),
})

export type Person = z.infer<typeof PersonSchema>

// Response-side pagination metadata returned alongside a people list. Distinct
// from the request-side PaginationSchema in shared/Pagination.schema.ts (which
// carries offset/limit/sortOrder), so it lives here rather than reusing that.
export const PeopleListPaginationSchema = z.object({
  totalResults: z.number(),
  currentPage: z.number(),
  pageSize: z.number(),
  totalPages: z.number(),
  hasNextPage: z.boolean(),
  hasPreviousPage: z.boolean(),
})

export type PeopleListPagination = z.infer<typeof PeopleListPaginationSchema>

export const PeopleListResponseSchema = z.object({
  pagination: PeopleListPaginationSchema,
  people: z.array(PersonSchema),
})

export type PeopleListResponse = z.infer<typeof PeopleListResponseSchema>
