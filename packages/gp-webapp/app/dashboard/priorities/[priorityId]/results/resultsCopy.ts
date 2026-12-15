import {
  joinGroupNames,
  type PriorityResultsAreaName,
  type PriorityResultsGaps,
} from '@goodparty_org/contracts'

const shortAreaName = ({
  name,
  street,
  direction,
}: PriorityResultsAreaName): string => {
  const detail = [street, direction].filter(Boolean).join(', ')
  return detail ? `${name} (${detail})` : name
}

export const RESULTS_COPY = {
  pageTitle: (priority: string) => `What we heard on ${priority}`,
  answeredLine: (people: number, byChannel: string | null): string => {
    const answered =
      people === 1
        ? '1 person has answered so far'
        : `${people.toLocaleString()} people have answered so far`
    return byChannel ? `${answered} (${byChannel}).` : `${answered}.`
  },
  backToPriority: 'Back to this priority',
  outcome: {
    split: 'People are split',
    notEnough: 'Not enough answers yet to call it',
  },
  // Named areas first, then the ones with no name yet as a count, then the
  // groups, read as one sentence. Area names carry commas of their own, so
  // each is written short ("Fulshear Lake Trce (southwest)") and the groups
  // follow as their own clause.
  stillNeed: (gaps: PriorityResultsGaps): string | null => {
    const unnamed = gaps.unnamedAreas
    const named = gaps.areaNames?.map(shortAreaName) ?? gaps.areas
    const areas = [
      ...named,
      ...(unnamed === 0
        ? []
        : [
            `${unnamed} ${named.length > 0 ? 'other ' : ''}${unnamed === 1 ? 'area' : 'areas'}`,
          ]),
    ]
    const parts = [areas, gaps.groups]
      .filter((names) => names.length > 0)
      .map(joinGroupNames)
    return parts.length > 0
      ? `Still need to hear from ${parts.join(', and from ')}.`
      : null
  },
  growCivicPanel: 'Grow your civic panel',
  loading: 'Loading what we heard…',
  loadError: "We couldn't load what we heard. Refresh the page to try again.",
  // Only the channels that brought answers, so a text-only priority reads
  // "25 by text" rather than two zeros.
  byChannel: (counts: {
    text: number
    phoneBanking: number
    doorKnocking: number
  }): string | null =>
    [
      counts.text > 0 && `${counts.text.toLocaleString()} by text`,
      counts.phoneBanking > 0 &&
        `${counts.phoneBanking.toLocaleString()} by phone`,
      counts.doorKnocking > 0 &&
        `${counts.doorKnocking.toLocaleString()} at the door`,
    ]
      .filter(Boolean)
      .join(' · ') || null,
  themesTitle: 'Top themes',
  themesCaption: 'Across every answer on this priority.',
  themesEmpty: 'Themes show up once at least 5 people have answered.',
  themesUpdating: 'Updating with the latest answers.',
  themesProcessing: "We're reading what people said. Themes show up here soon.",
  people: (count: number) =>
    count === 1 ? '1 person' : `${count.toLocaleString()} people`,
  themeRank: (rank: number) => `Rank ${rank}`,
  viewResponses: (theme: string) => `View responses for ${theme}`,
  // A door or phone note is the canvasser's summary, never the resident's
  // own words, so it says so. A text reply carries no label.
  noteLabel: 'Notes from a conversation',
  commentsEmpty: 'No responses to show for this theme.',
  downloadTheme: 'Download responses',
  downloadAll: 'Download all responses',
  signal: {
    strong: 'Strong signal',
    fair: 'Some signal',
    thin: 'Low signal',
  },
  signalInfo: (label: string) => `What does ${label.toLowerCase()} mean?`,
  signalMeaning: (place: string | null) => {
    const where = place ?? 'your district'
    return {
      strong: `Every group in ${where} had enough people weigh in on this.`,
      fair: `At least half the groups in ${where} had enough people weigh in on this.`,
      thin: `Fewer than half the groups in ${where} had enough people weigh in on this.`,
    }
  },
  mapTitle: 'Where answers came from',
  placesMapCaption:
    'Bigger bubbles mean more answers, colored by how each area compares with its residents.',
  placesCaption:
    "Each part of your district's share of answers, against its share of residents.",
  bubblePeople: (people: number) =>
    people === 1
      ? '1 person answered'
      : `${people.toLocaleString()} people answered`,
  placesMapLabel: 'Map of your district by share of answers',
  mapEmpty: 'Where answers came from shows up here as people reply.',
  mapNotReady: "Where answers came from isn't available yet.",
  representationTitle: "Who you're hearing from",
  groupsSummary: (atShare: number, total: number) =>
    `${atShare} of ${total} groups have at least their share of answers.`,
  representationUnavailable:
    'Census figures for your district are not available yet. Email support@goodparty.org so we can look into it.',
} as const
