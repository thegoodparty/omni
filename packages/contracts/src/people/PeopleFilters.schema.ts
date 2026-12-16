import { z } from 'zod'

/**
 * The people-api `filters` input grammar (POST /v1/people and the
 * door-knocking evaluation), lifted here so the producer (gp-api's
 * voter-file-filter translation) and the consumer (people-api's Zod DTOs)
 * validate against one definition. people-api keeps its server-side
 * transform (`transformFilters`) — this file owns only the wire shape.
 *
 * Example JSON structure:
 * {
 *   "hasCellPhone": true,                          // Boolean filter (true = IS NOT NULL)
 *   "hasAnyPhone": true,                           // Boolean filter (cell OR landline non-null)
 *   "hasAddress": true,                            // Boolean filter (true = IS NOT NULL)
 *   "independentAffinity": { "eq": "Yes" },        // Enum filter over a BOOLEAN column
 *   "ideology": { "in": ["Conservative", "Unknown"] }, // Enum filter with 'in' operator
 *   "id": { "in": ["<uuid>"] },                    // Id filter with 'in' operator
 *   "id": { "notIn": ["<uuid>"] },                 // Id filter with 'notIn' operator
 *   "voterStatus": { "in": ["Super", "Likely"] }, // Enum filter with 'in' operator
 *   "politicalParty": { "eq": "Democratic" }, // Enum filter with 'eq' operator
 *   "maritalStatus": { "is": "not_null" },        // Enum filter with 'is' operator
 *   "gender": { "in": ["M", "F"] },               // Enum filter with multiple values
 *   "language": { "in": ["English", "Spanish"] }, // Enum filter with 'in' operator
 *   "estimatedIncomeAmountInt": { "gte": 25000, "lte": 50000 }, // Numeric filter with range
 *   "estimatedIncomeAmountInt": { "in": [25000, 50000, 75000] }, // Numeric filter with 'in' operator
 *   "estimatedIncomeAmountInt": { "_or": [{ "gte": 0, "lte": 25000 }, { "gte": 75000, "lte": 100000 }] }, // Numeric filter with OR'd ranges
 *   "estimatedIncomeAmountInt": { "gte": 25000, "_includeNull": true }, // Numeric filter including null values
 *   "ageInt": { "gte": 18, "lte": 65 },            // Numeric filter with range
 *   "ageInt": { "in": [25, 30, 35] },             // Numeric filter with 'in' operator
 *   "ageInt": { "eq": 30 }                         // Numeric filter with 'eq' operator
 * }
 *
 * Filter Types:
 * - Boolean filters: hasCellPhone, hasLandline, hasAnyPhone, hasAddress, hasEmail (true = IS NOT NULL, false = IS NULL)
 *   hasEmail reads the imported-contact overlay's Email; a read without the overlay has no emails
 * - Id filter: id — Operators: { in: string[] }, { notIn: string[] } (exactly one, each 1-200000 uuids)
 * - Enum filters: voterStatus, earlyVoteStatus, politicalParty, maritalStatus, veteranStatus, educationLevel,
 *   ethnicity, businessOwner, presenceOfChildren, homeowner, gender, language, ideology,
 *   independentAffinity, votedInElection
 *   Operators: { in: string[] }, { eq: string }, { is: "not_null" | "null" }
 * - Numeric filters: ageInt, estimatedIncomeAmountInt
 *   Operators: { in: number[] }, { eq: number }, { gte: number }, { lte: number }, { is: "not_null" | "null" }
 *   Options: { _or: [{ gte, lte }] } for OR'd ranges, { _includeNull: boolean } to include null values in results
 * - votedInElectionReportedIds: { in: string[] } (1-200000 uuids). Not a filter
 *   on its own: the people the campaign recorded as already voted, OR-ed into
 *   votedInElection's Yes and excluded by its No.
 * - source: ('voterFile' | 'imported' | 'residentSignup')[] — a plain array, no
 *   operator. voterFile is a person the voter file holds, imported a person
 *   the overlay minted an id for (the overlay's ContactIsNew, resident
 *   sign-ups included), residentSignup a person whose sign-up minted the id.
 *   Both or neither of voterFile/imported is no constraint.
 */
export type IncomeRange = { min: number; max: number | null }

// The saved-filter incomeRanges vocabulary and the numeric bounds each key
// translates to. Cross-service: gp-api's boolean→filter translation emits
// these bounds, and people-api's pack encoder buckets incomes by them.
export const INCOME_RANGE_MAPPING: Record<string, IncomeRange> = {
  'Under $25k': { min: 0, max: 24999 },
  '$25k - $35k': { min: 25000, max: 34999 },
  '$35k - $50k': { min: 35000, max: 49999 },
  '$50k - $75k': { min: 50000, max: 74999 },
  '$75k - $100k': { min: 75000, max: 99999 },
  '$100k - $125k': { min: 100000, max: 124999 },
  '$125k - $150k': { min: 125000, max: 149999 },
  '$150k - $200k': { min: 150000, max: 199999 },
  '$200k+': { min: 200000, max: null },
}

export const PEOPLE_FILTER_VALUE_ENUMS = {
  voterStatus: [
    'Super',
    'Likely',
    'Unreliable',
    'Unlikely',
    'Unknown',
  ] as const,
  // Likelihood of voting before Election Day (early in person or by mail).
  // Like voterStatus, a selection that includes 'Unknown' also matches NULL.
  earlyVoteStatus: [
    'Very Likely',
    'Likely',
    'Unlikely',
    'Very Unlikely',
    'Unknown',
  ] as const,
  politicalParty: ['Independent', 'Democratic', 'Republican', 'Other'] as const,
  maritalStatus: [
    'Inferred Married',
    'Inferred Single',
    'Married',
    'Single',
    'Unknown',
  ] as const,
  veteranStatus: ['Yes', 'Unknown'] as const,
  educationLevel: [
    'None',
    'High School Diploma',
    'Technical School',
    'Some College',
    'College Degree',
    'Graduate Degree',
    'Unknown',
  ] as const,
  ethnicity: [
    'Asian',
    'European',
    'Hispanic',
    'African American',
    'Other',
    'Unknown',
  ] as const,
  businessOwner: ['Yes', 'Unknown'] as const,
  presenceOfChildren: ['Yes', 'No', 'Unknown'] as const,
  homeowner: ['Yes', 'Likely', 'No', 'Unknown'] as const,
  gender: ['M', 'F', 'Unknown'] as const,
  // 'Other' and 'Unknown' are separate for the same reason `ethnicity` keeps
  // them apart: `Language_Code` is nullable with no sentinel, so "speaks
  // something else" and "we were never told" are distinguishable facts about
  // a person. 'Other' used to mean both, which reported roughly 60% of a
  // district as Other-language speakers.
  language: ['English', 'Spanish', 'Other', 'Unknown'] as const,
  ideology: ['Conservative', 'Liberal', 'Moderate', 'Unknown'] as const,
  // An enum vocabulary rather than a boolean wire filter because the backing
  // column (`Voter_Independent_Affinity`) is a BOOLEAN set on every voter: a
  // presence check would match every voter, silently un-filtering the
  // request. It is NULL only on consumer-only rows of the constituents table,
  // which never see this Win-only filter.
  independentAffinity: ['Yes', 'No'] as const,
  // "Voted in election": Yes is anyone L2 reports as voting early or absentee
  // in the current general, or the campaign recorded as already voted
  // (votedInElectionReportedIds). No is neither, so it includes people whose
  // state does not report.
  votedInElection: ['Yes', 'No'] as const,
} as const

// Where a person comes from: the voter file, an import that could not be
// matched to anyone in it (a "new contact"), or a resident who signed
// themselves up for one of this org's offices.
export const PEOPLE_FILTER_SOURCES = [
  'voterFile',
  'imported',
  'residentSignup',
] as const
export const PeopleFilterSourceSchema = z.enum(PEOPLE_FILTER_SOURCES)
export type PeopleFilterSource = z.infer<typeof PeopleFilterSourceSchema>

export const createEnumFilterSchema = <T extends readonly string[]>(
  allowedValues: T,
) => {
  return z
    .object({
      in: z
        .array(z.enum(allowedValues as unknown as [string, ...string[]]))
        .min(1)
        .optional(),
      eq: z.enum(allowedValues as unknown as [string, ...string[]]).optional(),
      is: z.enum(['not_null', 'null']).optional(),
    })
    .refine((data) => {
      const operatorCount = [data.in, data.eq, data.is].filter(Boolean).length
      return operatorCount === 1
    }, 'Exactly one operator (in, eq, or is) must be specified')
}

const rangeConditionSchema = z
  .object({
    gte: z.coerce.number().optional(),
    lte: z.coerce.number().optional(),
  })
  .refine(
    (data) => data.gte !== undefined || data.lte !== undefined,
    'At least one of gte or lte must be specified in each _or range',
  )

// The id filter takes an id set (in/notIn), not eq/is, and caps the array —
// id sets can arrive from arbitrarily large upstream resolutions. 200k is
// safe only because people-api's buildIdFilter binds the set as a single
// array parameter; per-value binding would hit PostgreSQL's 65,535
// bind-parameter limit.
const MAX_ID_FILTER_VALUES = 200_000

export const createIdFilterSchema = () => {
  return z
    .object({
      in: z.array(z.guid()).min(1).max(MAX_ID_FILTER_VALUES).optional(),
      notIn: z.array(z.guid()).min(1).max(MAX_ID_FILTER_VALUES).optional(),
    })
    .refine((data) => {
      const operatorCount = [data.in, data.notIn].filter(Boolean).length
      return operatorCount === 1
    }, 'Exactly one operator (in or notIn) must be specified')
}

// Override-aware Voter Likelihood filtering (ENG-10838): a top-level sibling
// of `filters` (not a `PeopleFilters` field) on the list/download/aggregates/
// overlap-count request shapes. gp-api resolves `include`/`exclude` person-id
// sets from ContactStatusService overrides; people-api composes them as an OR
// scoped to ONLY the voterStatus clause — never the whole filter conjunction,
// so an override-included person still respects every other selected filter.
// Reuses the id-filter's 200k cap and single-array-param bind rationale.
export const IdOverridesSchema = z.object({
  include: z.array(z.guid()).min(1).max(MAX_ID_FILTER_VALUES).optional(),
  exclude: z.array(z.guid()).min(1).max(MAX_ID_FILTER_VALUES).optional(),
})
export type IdOverrides = z.infer<typeof IdOverridesSchema>

// Precinct is the one filter whose vocabulary is not fixed: it is enumerated
// per district (GET /v1/contacts/precincts) rather than declared here. A
// precinct number is only unique within its county — a bare "045" exists in
// 52 different Colorado counties, and one Texas precinct string appears in 72
// — so the pair is the identity, and it travels as one encoded scalar.
//
// A scalar rather than a {county, precinct} object because the server-side
// `transformFilters` maps every `in` array through String(); an object would
// arrive as "[object Object]". Encoding it once here keeps the producer, the
// two SQL builders, and the saved `VoterFileFilter.precincts` column on one
// representation.
//
// `|` is safe as the delimiter: verified 2026-08-25 that no County or
// Precinct value in the voter file contains one.
export const PRECINCT_PAIR_DELIMITER = '|'

export const encodePrecinctPair = (county: string, precinct: string): string =>
  `${county}${PRECINCT_PAIR_DELIMITER}${precinct}`

// Splits on the FIRST delimiter only. Precinct values are the longer, more
// varied side (up to 83 chars, and full of punctuation); should one ever gain
// a `|`, the county still resolves correctly and the precinct keeps its
// remainder rather than being silently truncated.
export const decodePrecinctPair = (
  encoded: string,
): { county: string; precinct: string } => {
  const at = encoded.indexOf(PRECINCT_PAIR_DELIMITER)
  if (at === -1) return { county: encoded, precinct: '' }
  return {
    county: encoded.slice(0, at),
    precinct: encoded.slice(at + PRECINCT_PAIR_DELIMITER.length),
  }
}

// An empty precinct side is meaningful, not a bug: it is the "Unknown" bucket
// the UI offers whenever a district contains voters with no precinct on file
// (0.7% nationally, and all 1,086,506 New Hampshire voters). Selecting it must
// resolve to `Precinct IS NULL`, never be dropped.
export const MAX_PRECINCT_FILTER_VALUES = 5_000

export const createPrecinctFilterSchema = () =>
  z.object({
    in: z
      .array(z.string().min(1).max(200))
      .min(1)
      .max(MAX_PRECINCT_FILTER_VALUES),
  })

export const createNumericFilterSchema = () => {
  return z
    .object({
      in: z.array(z.coerce.number()).min(1).optional(),
      eq: z.coerce.number().optional(),
      gte: z.coerce.number().optional(),
      lte: z.coerce.number().optional(),
      is: z.enum(['not_null', 'null']).optional(),
      // min(1): an empty _or would pass the operator-count refine below,
      // then be silently dropped by the SQL builder — the field would go
      // unfiltered instead of erroring.
      _or: z.array(rangeConditionSchema).min(1).optional(),
      _includeNull: z.boolean().optional(),
    })
    .refine((data) => {
      const operatorCount = [
        data.in,
        data.eq,
        data.gte,
        data.lte,
        data.is,
        data._or,
      ].filter((value) => value !== undefined).length
      return operatorCount >= 1
    }, 'At least one operator must be specified')
}

// Deliberately NOT .strict(): gp-api's boolean→filter translation can emit
// keys outside this vocabulary (its generic fall-through loop), and
// people-api's contract has always been to strip unknown keys, not 400.
export const PeopleFiltersSchema = z.object({
  hasCellPhone: z.boolean().optional(),
  hasLandline: z.boolean().optional(),
  hasAnyPhone: z.boolean().optional(),
  hasAddress: z.boolean().optional(),
  hasEmail: z.boolean().optional(),
  id: createIdFilterSchema().optional(),
  maritalStatus: createEnumFilterSchema(
    PEOPLE_FILTER_VALUE_ENUMS.maritalStatus,
  ).optional(),
  veteranStatus: createEnumFilterSchema(
    PEOPLE_FILTER_VALUE_ENUMS.veteranStatus,
  ).optional(),
  educationLevel: createEnumFilterSchema(
    PEOPLE_FILTER_VALUE_ENUMS.educationLevel,
  ).optional(),
  ethnicity: createEnumFilterSchema(
    PEOPLE_FILTER_VALUE_ENUMS.ethnicity,
  ).optional(),
  businessOwner: createEnumFilterSchema(
    PEOPLE_FILTER_VALUE_ENUMS.businessOwner,
  ).optional(),
  presenceOfChildren: createEnumFilterSchema(
    PEOPLE_FILTER_VALUE_ENUMS.presenceOfChildren,
  ).optional(),
  homeowner: createEnumFilterSchema(
    PEOPLE_FILTER_VALUE_ENUMS.homeowner,
  ).optional(),
  gender: createEnumFilterSchema(PEOPLE_FILTER_VALUE_ENUMS.gender).optional(),
  voterStatus: createEnumFilterSchema(
    PEOPLE_FILTER_VALUE_ENUMS.voterStatus,
  ).optional(),
  earlyVoteStatus: createEnumFilterSchema(
    PEOPLE_FILTER_VALUE_ENUMS.earlyVoteStatus,
  ).optional(),
  politicalParty: createEnumFilterSchema(
    PEOPLE_FILTER_VALUE_ENUMS.politicalParty,
  ).optional(),
  language: createEnumFilterSchema(
    PEOPLE_FILTER_VALUE_ENUMS.language,
  ).optional(),
  ideology: createEnumFilterSchema(
    PEOPLE_FILTER_VALUE_ENUMS.ideology,
  ).optional(),
  independentAffinity: createEnumFilterSchema(
    PEOPLE_FILTER_VALUE_ENUMS.independentAffinity,
  ).optional(),
  votedInElection: createEnumFilterSchema(
    PEOPLE_FILTER_VALUE_ENUMS.votedInElection,
  ).optional(),
  votedInElectionReportedIds: z
    .object({
      in: z.array(z.guid()).min(1).max(MAX_ID_FILTER_VALUES),
    })
    .optional(),
  estimatedIncomeAmountInt: createNumericFilterSchema().optional(),
  ageInt: createNumericFilterSchema().optional(),
  precinct: createPrecinctFilterSchema().optional(),
  source: z.array(PeopleFilterSourceSchema).optional(),
})

export type PeopleFilters = z.infer<typeof PeopleFiltersSchema>
