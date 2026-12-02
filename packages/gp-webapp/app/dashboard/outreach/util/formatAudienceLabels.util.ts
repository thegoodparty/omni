import { AUDIENCE_LABELS_MAPPING } from 'app/dashboard/outreach/constants'
import { AUDIENCE_FILTER_CAMEL_KEYS } from 'app/dashboard/outreach/util/audienceFilterKeyMap'
import { decodePrecinctPair } from '@goodparty_org/contracts'
import { sentenceCase } from 'app/dashboard/contacts/crm/shared/labels.util'
import { VoterFileFilters } from 'helpers/types'

// The list summary's limit: past it the precincts read as one count.
const MAX_LISTED_PRECINCTS = 5

// A saved list's precinct clause narrows its audience as much as any flag,
// so it is named with the others, in the list summary's own words.
const precinctLabels = (precincts: string[]): string[] => {
  if (precincts.length > MAX_LISTED_PRECINCTS) {
    return [`${precincts.length} precincts`]
  }
  return precincts.map((encoded) => {
    const { county, precinct } = decodePrecinctPair(encoded)
    return precinct === ''
      ? `${sentenceCase(county)} (no precinct)`
      : `${sentenceCase(county)} ${precinct}`
  })
}

export const formatAudienceLabels = (
  filters: VoterFileFilters = {},
): string[] => [
  ...AUDIENCE_FILTER_CAMEL_KEYS.filter((k) => Boolean(filters[k]))
    .map((k) => AUDIENCE_LABELS_MAPPING[k])
    .filter((label): label is string => Boolean(label)),
  ...precinctLabels(filters.precincts ?? []),
]
