import filterSections, { legacyAgeOptions } from '../../shared/filters.config'
import { LANGUAGE_KEY_TO_CODE } from '../shared/voterFileFilterTransform.util'
import {
  ANY_PHONE_FIELD,
  CIVIC_PANEL_FILTER_KEY,
  CIVIC_PANEL_JOINED_WHEN_FIELD,
  type DayRangeField,
  LAST_ASKED_RANGE_FIELD,
  NOT_CONTACTED_RECENTLY_FILTER_KEY,
  RECOMMENDED_LIST_FILTER_FIELDS,
  WIN_ONLY_RECOMMENDED_FIELD_KEYS,
} from '../shared/recommendedListFilters.config'
import {
  ACTIVITY_CONDITION_ACTION_LABELS,
  ACTIVITY_CONDITION_CHANNELS,
  RESIDENT_SOURCE_OPTIONS,
  SOURCE_OPTIONS,
  SUPPORT_STATUS_OPTIONS,
  VOTED_STATUS_OPTIONS,
} from '../shared/activityConditionOptions'
import { useMemo } from 'react'
import { decodePrecinctPair } from '@goodparty_org/contracts'
import type { SegmentResponse } from '../shared/contacts-types'
import { sentenceCase } from '../shared/labels.util'
import { SectionLabel } from './ListDetailSection'
import { useContactUploads } from '../import/importContactsApi'
import { UNDONE_IMPORT_LABEL } from '../wizard/ImportedInFilter'

// Reverse of LANGUAGE_KEY_TO_CODE (languageEnglish -> en), built from the
// same single-source filters.config.ts labels + voterFileFilterTransform's
// code map so this can't drift from either (ENG-10707).
const LANGUAGE_FIELD = filterSections
  .flatMap((section) => section.fields)
  .find((field) => field.key === 'language')

const CODE_TO_LANGUAGE_LABEL: Record<string, string> = (
  LANGUAGE_FIELD?.options ?? []
).reduce<Record<string, string>>((labelByCode, option) => {
  const code = LANGUAGE_KEY_TO_CODE[option.key]
  if (code) labelByCode[code] = option.label
  return labelByCode
}, {})

// Past this the sentence stops naming individual precincts and reports a
// count instead — a district can hold hundreds, and the summary is one line.
const MAX_LISTED_PRECINCTS = 5

const INCOME_FIELD = filterSections
  .flatMap((section) => section.fields)
  .find((field) => field.key === 'income_ranges')

const INCOME_UNKNOWN_LABEL =
  INCOME_FIELD?.options.find((option) => option.key === 'incomeUnknown')
    ?.label ?? 'Unknown'

const CONTACTS_MADE_FIELD = filterSections
  .flatMap((section) => section.fields)
  .find((field) => field.key === 'contacts_made')

const isTrue = (value: unknown): value is true => value === true

const CIVIC_PANEL_STATUS_PHRASES: Array<[string, string]> = [
  [CIVIC_PANEL_FILTER_KEY, 'On your civic panel'],
  ['civicPanelLeft', 'Left your civic panel'],
]

const CIVIC_PANEL_JOINED_BY_PHRASES: Array<[string, string]> = [
  ['civicPanelJoinedByText', 'by text'],
  ['civicPanelJoinedByDoor', 'at the door'],
  ['civicPanelJoinedByPhone', 'on a call'],
  ['civicPanelJoinedByHand', 'by you'],
]

// A saved YYYY-MM-DD day as "Oct 2, 2026", read in UTC like the filter.
const formatDay = (day: string): string =>
  new Date(`${day.slice(0, 10)}T00:00:00.000Z`).toLocaleDateString('en-US', {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    timeZone: 'UTC',
  })

const daySpanClause = (
  segment: SegmentResponse,
  field: DayRangeField,
  prefix: string,
): string | null => {
  const from = segment[field.fromKey]
  const to = segment[field.toKey]
  const fromDay = typeof from === 'string' && from ? formatDay(from) : null
  const toDay = typeof to === 'string' && to ? formatDay(to) : null
  if (fromDay && toDay) return `${prefix} between ${fromDay} and ${toDay}`
  if (fromDay) return `${prefix} on or after ${fromDay}`
  if (toDay) return `${prefix} on or before ${toDay}`
  return null
}

// The Lovable summary reads as one plain sentence ("Age 18-25 or 35-50,
// Income ranges include Under $50k, and Support status Supporter."), so the
// clauses join with commas and a final "and" instead of the old
// "Label: value · Label: value" key-value chain.
const joinAsSentence = (clauses: string[]): string => {
  if (clauses.length === 1) return `${clauses[0]}.`
  if (clauses.length === 2) return `${clauses[0]} and ${clauses[1]}.`
  return `${clauses.slice(0, -1).join(', ')}, and ${clauses[clauses.length - 1]}.`
}

// Human-readable summary of a saved list's demographic + activity criteria
// (Lovable-locked sentence style, ENG-10725). Built entirely from the
// segment response plus the existing shared label maps (filters.config.ts,
// activityConditionOptions.tsx) so it cannot drift from the wizard that
// produced the criteria. Pure + synchronous by design — no outreach-name
// lookup — so it's cheap to unit test per clause combination. Import names
// are handed in by the caller; undefined until they have loaded.
export const buildFilterSummary = (
  segment: SegmentResponse,
  isElectedOfficial: boolean,
  uploadNames?: ReadonlyMap<string, string>,
): string => {
  const clauses: string[] = []

  if (isElectedOfficial) {
    const statuses = CIVIC_PANEL_STATUS_PHRASES.filter(([key]) =>
      isTrue(segment[key]),
    ).map(([, phrase]) => phrase)
    if (statuses.length > 0) clauses.push(statuses.join(' or '))
    const joinedBy = CIVIC_PANEL_JOINED_BY_PHRASES.filter(([key]) =>
      isTrue(segment[key]),
    ).map(([, phrase]) => phrase)
    if (joinedBy.length > 0) clauses.push(`Joined ${joinedBy.join(' or ')}`)
    for (const clause of [
      daySpanClause(segment, CIVIC_PANEL_JOINED_WHEN_FIELD, 'Joined'),
      daySpanClause(segment, LAST_ASKED_RANGE_FIELD, 'Last asked'),
    ]) {
      if (clause) clauses.push(clause)
    }
  }
  if (isTrue(segment[NOT_CONTACTED_RECENTLY_FILTER_KEY])) {
    clauses.push('Not contacted in the last 30 days')
  }

  // Read side covers every dimension the wizard can write, including the
  // recommended-list groups the outreach builders never render.
  const summarizedFields = [
    ...filterSections.flatMap((section) => section.fields),
    ...RECOMMENDED_LIST_FILTER_FIELDS,
    ANY_PHONE_FIELD,
  ]

  for (const field of summarizedFields) {
    // Political party and voter likelihood don't apply to an elected
    // official's constituent file — same exclusions VoterFileStep.tsx
    // applies at creation time. Affinity and ideology are Win-only the same
    // way (gp-api 400s both for an eo- org).
    if (
      isElectedOfficial &&
      (field.key === 'political_party' ||
        field.key === 'voter_likely' ||
        field.key === 'early_vote' ||
        WIN_ONLY_RECOMMENDED_FIELD_KEYS.includes(field.key))
    )
      continue
    // Contacts Made gets its own "with N or M prior contacts made" clause
    // (ENG-10839, matching the product-specified wording) instead of the
    // generic "{Label} {value}" phrasing every other boolean-group field
    // uses — same skip-and-handle-separately pattern as language/income.
    if (field.key === 'contacts_made') continue
    if (field.key === 'language' || field.key === 'income_ranges') continue

    // Lists saved before ENG-10752 carry the retired age keys; without
    // this union an age-only legacy list would summarize as unfiltered.
    const options =
      field.key === 'age'
        ? [...field.options, ...legacyAgeOptions]
        : field.options
    const matched = options.filter((option) => isTrue(segment[option.key]))
    if (matched.length > 0) {
      clauses.push(
        `${sentenceCase(field.label)} ${matched.map((option) => option.label).join(' or ')}`,
      )
    }
  }

  const languageCodes = Array.isArray(segment.languageCodes)
    ? (segment.languageCodes as string[])
    : []
  if (languageCodes.length > 0) {
    const labels = languageCodes.map(
      (code) => CODE_TO_LANGUAGE_LABEL[code] ?? code,
    )
    clauses.push(`Language ${labels.join(' or ')}`)
  }

  const incomeRanges = Array.isArray(segment.incomeRanges)
    ? (segment.incomeRanges as string[])
    : []
  const incomeUnknown = isTrue(segment.incomeUnknown)
  if (incomeRanges.length > 0 || incomeUnknown) {
    const labels = [
      ...incomeRanges,
      ...(incomeUnknown ? [INCOME_UNKNOWN_LABEL] : []),
    ]
    clauses.push(`Income ranges include ${labels.join(' or ')}`)
  }

  // Win-only (ENG-10839): an eo- org's segment never has these fields set
  // (VoterFileStep hides the section, and the server rejects the filter),
  // but the isElectedOfficial gate is kept explicit for symmetry with the
  // political_party skip above.
  if (!isElectedOfficial) {
    const matched = (CONTACTS_MADE_FIELD?.options ?? []).filter((option) =>
      isTrue(segment[option.key]),
    )
    if (matched.length > 0) {
      clauses.push(
        `with ${matched.map((option) => option.label).join(' or ')} prior contacts made`,
      )
    }
  }

  const supportStatus = Array.isArray(segment.supportStatus)
    ? segment.supportStatus
    : []
  if (supportStatus.length > 0) {
    const labels = supportStatus.map(
      (value) =>
        SUPPORT_STATUS_OPTIONS.find((option) => option.value === value)
          ?.label ?? value,
    )
    clauses.push(`Support status ${labels.join(' or ')}`)
  }

  const votedStatus = Array.isArray(segment.votedStatus)
    ? segment.votedStatus
    : []
  // Both options is no constraint, so only a single selection is worth naming.
  if (votedStatus.length === 1) {
    const label =
      VOTED_STATUS_OPTIONS.find((option) => option.value === votedStatus[0])
        ?.label ?? votedStatus[0]
    clauses.push(`Voted in election ${label}`)
  }

  const source = Array.isArray(segment.source) ? segment.source : []
  if (source.length === 1) {
    // Labels come from the option list the picker renders, so a list says the
    // same words it was built with on either product.
    const options = isElectedOfficial ? RESIDENT_SOURCE_OPTIONS : SOURCE_OPTIONS
    const label =
      options.find((option) => option.value === source[0])?.label ?? source[0]
    clauses.push(`Source ${label}`)
  }

  const contactUploadIds = Array.isArray(segment.contactUploadIds)
    ? segment.contactUploadIds
    : []
  if (contactUploadIds.length > 0) {
    clauses.push(
      uploadNames
        ? `Imported in ${contactUploadIds
            .map((id) => uploadNames.get(id) ?? UNDONE_IMPORT_LABEL)
            .join(' or ')}`
        : `Imported in ${contactUploadIds.length} import${contactUploadIds.length === 1 ? '' : 's'}`,
    )
  }

  // A saved list can carry a precinct filter, so the summary has to name it —
  // otherwise the sentence describes a narrower audience than the list
  // actually holds. Enumerated per district, so there is no label map to look
  // values up in: the encoded pair is decoded for display.
  const precincts = Array.isArray(segment.precincts)
    ? (segment.precincts as string[])
    : []
  if (precincts.length > 0) {
    const labels = precincts.map((encoded) => {
      const { county, precinct } = decodePrecinctPair(encoded)
      return precinct === ''
        ? `${sentenceCase(county)} (no precinct)`
        : `${sentenceCase(county)} ${precinct}`
    })
    clauses.push(
      labels.length > MAX_LISTED_PRECINCTS
        ? `in ${labels.length} precincts`
        : `in precinct${labels.length === 1 ? '' : 's'} ${labels.join(' or ')}`,
    )
  }

  if (typeof segment.search === 'string' && segment.search.trim()) {
    clauses.push(`matching search "${segment.search.trim()}"`)
  }

  const activityConditions = Array.isArray(segment.activityConditions)
    ? segment.activityConditions
    : []
  for (const condition of activityConditions) {
    const channelMeta = ACTIVITY_CONDITION_CHANNELS.find(
      (channel) => channel.value === condition.outreachType,
    )
    const channelLabel = channelMeta?.label ?? condition.outreachType
    const campaignPhrase =
      condition.outreachId != null
        ? 'a specific outreach'
        : (channelMeta?.anyLabel.toLowerCase() ?? `any ${channelLabel}`)
    const actionLabels = (condition.actions ?? []).map(
      (action) => ACTIVITY_CONDITION_ACTION_LABELS[action] ?? action,
    )
    const outcomePhrase =
      actionLabels.length > 0
        ? ` with outcome ${actionLabels.join(' or ')}`
        : ''
    clauses.push(
      `${channelLabel} activity from ${campaignPhrase}${outcomePhrase}`,
    )
  }

  if (clauses.length === 0) {
    return 'Everyone in your file — no filters applied.'
  }

  return joinAsSentence(clauses)
}

interface ListFilterSummaryProps {
  segment: SegmentResponse
  isElectedOfficial: boolean
}

export default function ListFilterSummary({
  segment,
  isElectedOfficial,
}: ListFilterSummaryProps) {
  const contactUploadIds = Array.isArray(segment.contactUploadIds)
    ? segment.contactUploadIds
    : []
  const uploadsQuery = useContactUploads(contactUploadIds.length > 0)
  const uploadNames = useMemo(
    () =>
      uploadsQuery.data
        ? new Map(
            uploadsQuery.data.uploads.map((upload) => [upload.id, upload.name]),
          )
        : undefined,
    [uploadsQuery.data],
  )
  const summary = buildFilterSummary(segment, isElectedOfficial, uploadNames)

  return (
    <div className="flex flex-col gap-2">
      <SectionLabel>List filters</SectionLabel>
      <p className="text-sm text-muted-foreground">{summary}</p>
    </div>
  )
}
