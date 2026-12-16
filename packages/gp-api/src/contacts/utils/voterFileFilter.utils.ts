import {
  AGE_FILTER_KEY_RANGES,
  type AgeFilterKey,
  INCOME_RANGE_MAPPING,
} from '@goodparty_org/contracts'
import { VoterFileFilter } from '../../generated/prisma'

// Both generations of age key, listed once so a segment can be read for them
// without indexing it by a computed string. The bounds are NOT here — see the
// age block below, and contracts' PackAgeBuckets.ts, which owns them.
const AGE_FILTER_KEYS = [
  'age18_25',
  'age25_35',
  'age35_50',
  'age50Plus',
  'age18_24',
  'age25_34',
  'age35_49',
  'age50_64',
  'age65Plus',
] as const satisfies readonly AgeFilterKey[]

type RangeCondition = {
  gte?: number
  lte?: number
}

type FilterValue =
  | boolean
  // `source`, the one PeopleFilters key that is a plain array.
  | string[]
  | {
      in?: string[] | number[]
      // Only the activity-condition/support-status resolution engine's `id`
      // key uses `notIn` — every other filter value collapses to `in`/`eq`.
      notIn?: string[]
      eq?: string | number
      gte?: number
      lte?: number
      is?: 'not_null' | 'null'
      _includeNull?: boolean
      _or?: RangeCondition[]
    }

export type FilterObject = Record<string, FilterValue>

type NumericRange = { min: number; max: number | null }

const processNumericRanges = (ranges: NumericRange[]): FilterValue => {
  const [firstRange] = ranges
  if (ranges.length === 1 && firstRange) {
    if (firstRange.max === null) {
      return { gte: firstRange.min }
    }
    return { gte: firstRange.min, lte: firstRange.max }
  }

  const sortedRanges = [...ranges].sort((a, b) => a.min - b.min)
  const hasUnbounded = sortedRanges.some((r) => r.max === null)
  const minValue = sortedRanges[0]?.min ?? 0

  const isContiguous = sortedRanges.every((range, index) => {
    if (index === 0) return true
    const prevRange = sortedRanges[index - 1]
    return (
      prevRange != null &&
      prevRange.max !== null &&
      (range.min === prevRange.max || range.min === prevRange.max + 1)
    )
  })

  if (isContiguous) {
    if (hasUnbounded) {
      return { gte: minValue }
    }
    const maxValue = Math.max(...sortedRanges.map((r) => r.max ?? 0))
    return { gte: minValue, lte: maxValue }
  }

  const orConditions: RangeCondition[] = sortedRanges.map((range) => {
    if (range.max === null) {
      return { gte: range.min }
    }
    return { gte: range.min, lte: range.max }
  })

  return { _or: orConditions }
}

const addIncludeNull = (filter: FilterValue): FilterValue => {
  if (typeof filter === 'boolean') return filter
  return { ...filter, _includeNull: true }
}

// Audience boolean -> people-api voterStatus value. Exported so the
// filter-dimensions catalog (filterDimensions.catalog.ts) enumerates the same
// vocabulary this conversion sends, instead of restating it.
export const AUDIENCE_VOTER_STATUS_VALUES = [
  { field: 'audienceSuperVoters', value: 'Super' },
  { field: 'audienceLikelyVoters', value: 'Likely' },
  { field: 'audienceUnreliableVoters', value: 'Unreliable' },
  { field: 'audienceUnlikelyVoters', value: 'Unlikely' },
  { field: 'audienceUnknown', value: 'Unknown' },
] as const

// Early-vote boolean -> people-api earlyVoteStatus value, exported for the
// catalog for the same reason as the audience list above.
export const EARLY_VOTE_STATUS_VALUES = [
  { field: 'earlyVoteVeryLikely', value: 'Very Likely' },
  { field: 'earlyVoteLikely', value: 'Likely' },
  { field: 'earlyVoteUnlikely', value: 'Unlikely' },
  { field: 'earlyVoteVeryUnlikely', value: 'Very Unlikely' },
  { field: 'earlyVoteUnknown', value: 'Unknown' },
] as const

// Contacts-made boolean -> bucket (ENG-10839). 5 means "5+" (>= 5 logged
// interactions). Resolved by ContactsMadeResolutionService, never sent to
// people-api as a raw filter key (see fieldsHandledSeparately below) — kept
// here so the filter-dimensions catalog and the resolution service share one
// vocabulary, mirroring AUDIENCE_VOTER_STATUS_VALUES above.
export const CONTACTS_MADE_BUCKET_FIELDS = [
  { field: 'contactsMade0', bucket: 0 },
  { field: 'contactsMade1', bucket: 1 },
  { field: 'contactsMade2', bucket: 2 },
  { field: 'contactsMade3', bucket: 3 },
  { field: 'contactsMade4', bucket: 4 },
  { field: 'contactsMade5Plus', bucket: 5 },
] as const

// languageCodes entry -> the people-api language filter value (also the
// human-readable label the catalog shows for that code).
export const LANGUAGE_CODE_TO_LABEL: Record<string, string> = {
  en: 'English',
  es: 'Spanish',
  other: 'Other',
  // Language_Code IS NULL. Split out of 'other', which carried both and so
  // matched most of a district.
  unknown: 'Unknown',
}

// The only incomeRanges strings the conversion below understands; anything
// else is silently dropped, so the catalog advertises exactly these keys.
// Single-sourced from contracts so people-api's pack encoder buckets by the
// same bounds.
export { INCOME_RANGE_MAPPING }

// The names of a drawn boundary's parts: the one array column that is not
// filter criteria. The generic array branch below would otherwise turn it
// into an `in` filter on a voter column that does not exist.
const isShapeLabels = (
  value: readonly (string | PrismaJson.GeoShapeLabels[number])[],
): value is PrismaJson.GeoShapeLabels => typeof value[0] === 'object'

// Accepts a full persisted VoterFileFilter (saved-segment path) or the
// unsaved, partial filter set the live count sends (ENG-10517). Only the filter
// fields are read; missing ones are treated as unset, exactly like false/empty.
export const convertVoterFileFilterToFilters = (
  segment: Partial<VoterFileFilter>,
): FilterObject => {
  const filters: FilterObject = {}
  const excludeFields = new Set([
    'id',
    'createdAt',
    'updatedAt',
    'name',
    'search',
    'campaignId',
    'campaign',
    'outreaches',
    // Resolved by the activity-condition/support-status resolution engine
    // (CRM feature 4 task 05), not this generic key->filter loop — an
    // activityConditions array of objects or a supportStatus string array
    // would otherwise fall into the generic `else` branch below and produce
    // a meaningless FilterObject entry.
    'activityConditions',
    'supportStatus',
    // Same reason: ContactsService.resolveBaseFilters turns it into
    // votedInElection, since its campaign half is a person-id set.
    'votedStatus',
    // ContactsService resolves it to the uploads' person ids.
    'contactUploadIds',
    // Provenance metadata (Task 7, recommended lists), not filter criteria.
    // recommendedModified is a plain boolean and would otherwise fall into
    // the generic boolean branch below and pollute the query payload for
    // every list ever created from a recommendation.
    'recommendedVariant',
    'recommendedChannel',
    'recommendedIntent',
    'recommendedModified',
  ])

  const fieldsHandledSeparately = new Set([
    'hasCellPhone',
    'hasLandline',
    'audienceSuperVoters',
    'audienceLikelyVoters',
    'audienceUnreliableVoters',
    'audienceUnlikelyVoters',
    'audienceUnknown',
    ...EARLY_VOTE_STATUS_VALUES.map(({ field }) => field),
    'partyIndependent',
    'partyDemocrat',
    'partyRepublican',
    'partyOther',
    'genderMale',
    'genderFemale',
    'genderUnknown',
    ...AGE_FILTER_KEYS,
    'ageUnknown',
    'likelyMarried',
    'likelySingle',
    'married',
    'single',
    'maritalUnknown',
    'veteranYes',
    'veteranUnknown',
    'educationNone',
    'educationHighSchoolDiploma',
    'educationTechnicalSchool',
    'educationSomeCollege',
    'educationCollegeDegree',
    'educationGraduateDegree',
    'educationUnknown',
    'ethnicityAsian',
    'ethnicityEuropean',
    'ethnicityHispanic',
    'ethnicityAfricanAmerican',
    'ethnicityOther',
    'ethnicityUnknown',
    'businessOwnerYes',
    'businessOwnerUnknown',
    'hasChildrenYes',
    'hasChildrenNo',
    'hasChildrenUnknown',
    'homeownerYes',
    'homeownerLikely',
    'homeownerNo',
    'homeownerUnknown',
    'incomeUnknown',
    'contactsMade0',
    'contactsMade1',
    'contactsMade2',
    'contactsMade3',
    'contactsMade4',
    'contactsMade5Plus',
    // Resolves against contact_current_status, not a voter-file column.
    'followUpRequested',
    'civicPanelMember',
    'civicPanelLeft',
    'civicPanelNeverInvited',
    'civicPanelJoinedByText',
    'civicPanelJoinedByDoor',
    'civicPanelJoinedByPhone',
    'civicPanelJoinedByHand',
    'notContactedRecently',
    'independentAffinity',
    'ideologyConservative',
    'ideologyLiberal',
    'ideologyModerate',
    'ideologyUnknown',
  ])

  for (const [key, value] of Object.entries(segment)) {
    if (excludeFields.has(key)) continue

    if (typeof value === 'boolean' && value) {
      if (fieldsHandledSeparately.has(key)) {
        continue
      }
      filters[key] = true
    } else if (
      Array.isArray(value) &&
      value.length > 0 &&
      !isShapeLabels(value)
    ) {
      if (key === 'languageCodes') {
        const filterMap = LANGUAGE_CODE_TO_LABEL
        const normalizedLanguages: string[] = value
          .map((lang: string) => filterMap[lang])
          .filter((lang): lang is string => Boolean(lang))

        filters['language'] =
          normalizedLanguages.length === 1
            ? { eq: normalizedLanguages[0] }
            : { in: normalizedLanguages }
      } else if (key === 'voterStatus') {
        const values = value.map(String)
        filters['voterStatus'] =
          values.length === 1 ? { eq: values[0] } : { in: values }
      } else if (key === 'precincts') {
        // Explicit rather than falling through to the generic array branch:
        // the persisted column is `precincts` but the filter key is
        // `precinct`, and the filter accepts only `in` — the generic branch
        // would emit `{ eq }` for a single selection, which
        // PeopleFiltersSchema strips, silently widening the audience to the
        // whole district.
        filters['precinct'] = { in: value.map(String) }
      } else if (key === 'source') {
        // PeopleFilters takes source as a plain array, not an operator, so
        // the generic `{ eq }`/`{ in }` branch below would be stripped.
        filters['source'] = value.map(String)
      } else if (key === 'incomeRanges') {
        // Income ranges are handled separately after the loop
        // to allow combining with incomeUnknown using _includeNull
      } else {
        filters[key] = value.length === 1 ? { eq: value[0] } : { in: value }
      }
    }
  }

  if (!filters['voterStatus']) {
    const voterStatusValues: string[] = AUDIENCE_VOTER_STATUS_VALUES.filter(
      ({ field }) => segment[field],
    ).map(({ value }) => value)
    if (voterStatusValues.length > 0) {
      filters['voterStatus'] =
        voterStatusValues.length === 1
          ? { eq: voterStatusValues[0] }
          : { in: voterStatusValues }
    }
  }

  const earlyVoteStatusValues: string[] = EARLY_VOTE_STATUS_VALUES.filter(
    ({ field }) => segment[field],
  ).map(({ value }) => value)
  if (earlyVoteStatusValues.length > 0) {
    filters['earlyVoteStatus'] =
      earlyVoteStatusValues.length === 1
        ? { eq: earlyVoteStatusValues[0] }
        : { in: earlyVoteStatusValues }
  }

  const politicalPartyValues: string[] = []
  if (segment.partyIndependent) politicalPartyValues.push('Independent')
  if (segment.partyDemocrat) politicalPartyValues.push('Democratic')
  if (segment.partyRepublican) politicalPartyValues.push('Republican')
  if (segment.partyOther) politicalPartyValues.push('Other')
  if (politicalPartyValues.length > 0) {
    filters['politicalParty'] =
      politicalPartyValues.length === 1
        ? { eq: politicalPartyValues[0] }
        : { in: politicalPartyValues }
  }

  const genderValues: string[] = []
  if (segment.genderMale) genderValues.push('M')
  if (segment.genderFemale) genderValues.push('F')
  if (segment.genderUnknown) genderValues.push('Unknown')
  if (genderValues.length > 0) {
    filters['gender'] =
      genderValues.length === 1 ? { eq: genderValues[0] } : { in: genderValues }
  }

  // Retired keys keep the exact bounds they were saved with (ENG-10752) —
  // reinterpreting them would silently change existing lists' membership.
  // The bounds themselves live in contracts because the door-knocking pack
  // cuts its age buckets from these same numbers (PackAgeBuckets.ts): the map
  // shades what the buckets say and knock time serves what this builds, so a
  // second copy of them is a second answer waiting to happen.
  // Order is irrelevant — processNumericRanges sorts.
  const ageRanges: NumericRange[] = AGE_FILTER_KEYS.filter(
    (key) => segment[key],
  ).map((key) => ({ ...AGE_FILTER_KEY_RANGES[key] }))

  if (ageRanges.length > 0) {
    const ageFilter = processNumericRanges(ageRanges)
    filters['ageInt'] = segment.ageUnknown
      ? addIncludeNull(ageFilter)
      : ageFilter
  } else if (segment.ageUnknown) {
    filters['ageInt'] = { is: 'null' }
  }

  const maritalValues: string[] = []
  if (segment.likelyMarried) maritalValues.push('Inferred Married')
  if (segment.likelySingle) maritalValues.push('Inferred Single')
  if (segment.married) maritalValues.push('Married')
  if (segment.single) maritalValues.push('Single')
  if (segment.maritalUnknown) maritalValues.push('Unknown')
  if (maritalValues.length > 0) {
    filters['maritalStatus'] =
      maritalValues.length === 1
        ? { eq: maritalValues[0] }
        : { in: maritalValues }
  }

  const veteranValues: string[] = []
  if (segment.veteranYes) veteranValues.push('Yes')
  if (segment.veteranUnknown) veteranValues.push('Unknown')
  if (veteranValues.length > 0) {
    filters['veteranStatus'] =
      veteranValues.length === 1
        ? { eq: veteranValues[0] }
        : { in: veteranValues }
  }

  const educationValues: string[] = []
  if (segment.educationNone) educationValues.push('None')
  if (segment.educationHighSchoolDiploma)
    educationValues.push('High School Diploma')
  if (segment.educationTechnicalSchool) educationValues.push('Technical School')
  if (segment.educationSomeCollege) educationValues.push('Some College')
  if (segment.educationCollegeDegree) educationValues.push('College Degree')
  if (segment.educationGraduateDegree) educationValues.push('Graduate Degree')
  if (segment.educationUnknown) educationValues.push('Unknown')
  if (educationValues.length > 0) {
    filters['educationLevel'] =
      educationValues.length === 1
        ? { eq: educationValues[0] }
        : { in: educationValues }
  }

  const ethnicityValues: string[] = []
  if (segment.ethnicityAsian) ethnicityValues.push('Asian')
  if (segment.ethnicityEuropean) ethnicityValues.push('European')
  if (segment.ethnicityHispanic) ethnicityValues.push('Hispanic')
  if (segment.ethnicityAfricanAmerican) ethnicityValues.push('African American')
  if (segment.ethnicityOther) ethnicityValues.push('Other')
  if (segment.ethnicityUnknown) ethnicityValues.push('Unknown')
  if (ethnicityValues.length > 0) {
    filters['ethnicity'] =
      ethnicityValues.length === 1
        ? { eq: ethnicityValues[0] }
        : { in: ethnicityValues }
  }

  const businessOwnerValues: string[] = []
  if (segment.businessOwnerYes) businessOwnerValues.push('Yes')
  if (segment.businessOwnerUnknown) businessOwnerValues.push('Unknown')
  if (businessOwnerValues.length > 0) {
    filters['businessOwner'] =
      businessOwnerValues.length === 1
        ? { eq: businessOwnerValues[0] }
        : { in: businessOwnerValues }
  }

  const presenceOfChildrenValues: string[] = []
  if (segment.hasChildrenYes) presenceOfChildrenValues.push('Yes')
  if (segment.hasChildrenNo) presenceOfChildrenValues.push('No')
  if (segment.hasChildrenUnknown) presenceOfChildrenValues.push('Unknown')
  if (presenceOfChildrenValues.length > 0) {
    filters['presenceOfChildren'] =
      presenceOfChildrenValues.length === 1
        ? { eq: presenceOfChildrenValues[0] }
        : { in: presenceOfChildrenValues }
  }

  const homeownerValues: string[] = []
  if (segment.homeownerYes) homeownerValues.push('Yes')
  if (segment.homeownerLikely) homeownerValues.push('Likely')
  if (segment.homeownerNo) homeownerValues.push('No')
  if (segment.homeownerUnknown) homeownerValues.push('Unknown')
  if (homeownerValues.length > 0) {
    filters['homeowner'] =
      homeownerValues.length === 1
        ? { eq: homeownerValues[0] }
        : { in: homeownerValues }
  }

  const incomeRanges: NumericRange[] = []
  if (segment.incomeRanges && Array.isArray(segment.incomeRanges)) {
    for (const rangeStr of segment.incomeRanges) {
      const range = INCOME_RANGE_MAPPING[rangeStr]
      if (range) {
        incomeRanges.push(range)
      }
    }
  }

  if (incomeRanges.length > 0) {
    const incomeFilter = processNumericRanges(incomeRanges)
    filters['estimatedIncomeAmountInt'] = segment.incomeUnknown
      ? addIncludeNull(incomeFilter)
      : incomeFilter
  } else if (segment.incomeUnknown) {
    filters['estimatedIncomeAmountInt'] = { is: 'null' }
  }

  if (segment.hasCellPhone) {
    filters['hasCellPhone'] = true
  }

  if (segment.hasLandline) {
    filters['hasLandline'] = true
  }

  const ideologyValues: string[] = []
  if (segment.ideologyConservative) ideologyValues.push('Conservative')
  // The wire vocabulary follows the mart column, which says Liberal; the
  // product labels it "Progressive" and only the label differs.
  if (segment.ideologyLiberal) ideologyValues.push('Liberal')
  if (segment.ideologyModerate) ideologyValues.push('Moderate')
  if (segment.ideologyUnknown) ideologyValues.push('Unknown')
  if (ideologyValues.length > 0) {
    filters['ideology'] =
      ideologyValues.length === 1
        ? { eq: ideologyValues[0] }
        : { in: ideologyValues }
  }

  // Voter_Independent_Affinity is a non-nullable BOOLEAN, so this travels as
  // an enum value rather than the presence check every other has-* boolean
  // uses — `IS NOT NULL` on that column matches the whole file.
  if (segment.independentAffinity) {
    filters['independentAffinity'] = { eq: 'Yes' }
  }
  return filters
}

// The recommended-list dimensions a Serve org may not filter on. Kept in step
// with the `modes: 'win'` marks in filterDimensions.catalog.ts, and shared so
// the route asserts and the saved-list exclusion below reject the same set.
export const WIN_ONLY_RECOMMENDED_FILTER_KEYS = [
  'independentAffinity',
  'ideology',
] as const

// A saved filter an elected-office org cannot resolve: the list/detail/count
// paths 400 on these Win-only dimensions (party, ethnicity, source's Win
// values, recommended affinity/ideology, contacts-made — see
// ContactsService.resolveBaseFilters), so a Serve surface must not offer
// such a saved list back to the holder. A list whose only source is the
// resident sign-up is Serve's own and stays.
const RESIDENT_SOURCE_ONLY = new Set(['residentSignup'])

export const savedFilterBlockedForElectedOffice = (
  filterInput: Partial<VoterFileFilter>,
): boolean => {
  const filters = convertVoterFileFilterToFilters(filterInput)
  const source = filters['source']
  const sourceIsServeOnly =
    Array.isArray(source) &&
    source.length > 0 &&
    source.every((value) => RESIDENT_SOURCE_ONLY.has(String(value)))
  return (
    'politicalParty' in filters ||
    'ethnicity' in filters ||
    ('source' in filters && !sourceIsServeOnly) ||
    WIN_ONLY_RECOMMENDED_FILTER_KEYS.some((key) => key in filters) ||
    CONTACTS_MADE_BUCKET_FIELDS.some(({ field }) => filterInput[field])
  )
}
