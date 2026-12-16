import type {
  PriorityResultsGaps,
  PrioritySignal,
} from '@goodparty_org/contracts'
import type { ShareChartCopy } from 'app/dashboard/contacts/citizens-panel/citizensPanelCopy'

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
  summaryTitle: 'Summary',
  // What the signal lets the official do with the result, under the bars.
  signalLine: (input: {
    signal: PrioritySignal | null
    responded: number
    place: string | null
    gaps: PriorityResultsGaps
  }): string => {
    const { signal, responded, place, gaps } = input
    if (signal === 'strong') {
      return "You've heard from your whole community. Act on it with confidence."
    }
    if (signal === 'some') {
      const who = hearFrom(gaps)
      return who
        ? `This is enough to act on. To be more sure, hear from ${who}.`
        : 'This is enough to act on.'
    }
    const people =
      responded === 1 ? '1 resident' : `${responded.toLocaleString()} residents`
    return `Real feedback from ${people}, worth weighing. To hear from all of ${place ?? 'your district'}, grow your civic panel.`
  },
  growFooter: (signal: PrioritySignal | null): string =>
    signal === 'strong'
      ? 'Keep your civic panel growing to hear from everyone next time.'
      : 'A bigger civic panel means a stronger signal next time.',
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
    fair: 'Solid signal',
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
  bubblePeople: (people: number) =>
    people === 1
      ? '1 person answered'
      : `${people.toLocaleString()} people answered`,
  placesMapLabel: 'Map of where answers came from, compared with residents',
  mapEmpty: 'Where answers came from shows up here as people reply.',
  mapNotReady: "Where answers came from isn't available yet.",
  representationTitle: "Who you're hearing from",
  representationUnavailable:
    'Census figures for your district are not available yet. Email support@goodparty.org so we can look into it.',
} as const

const AREAS_CAPTION =
  "Your answers should look like your district. Here's how each area compares."

const WHO_ANSWERED_REACH = {
  met: 'About right or more',
  short: 'Heard from a bit less',
  low: 'Heard from much less',
  few: 'Too few answers to tell',
} as const

export const ANSWER_SHARE_COPY: ShareChartCopy = {
  groupsCaption:
    "Your answers should look like your district. Here's how each group compares.",
  areasCaption: { tract: AREAS_CAPTION, precinct: AREAS_CAPTION },
  groupsSummary: (answers, groups) =>
    `Petal chart of ${answers.toLocaleString()} answers compared with residents, across ${groups} groups by age, gender and race`,
  centerLabel: 'answers',
  shares: (residents, answers) =>
    `${residents} of residents, ${answers} of answers`,
  bloomLegend: WHO_ANSWERED_REACH,
  legendRing: "Your district's share",
  mapLegend: {
    under: 'Heard from less',
    even: 'About right',
    over: 'Heard from more',
  },
  everyGroup: 'Every group is about right or more.',
}

// "a", "a and b", "a, b, and c".
const listOf = (items: readonly string[]): string =>
  items.length <= 2
    ? items.join(' and ')
    : `${items.slice(0, -1).join(', ')}, and ${items[items.length - 1]}`

// Areas of one street read once, their directions together: "Fulshear
// Lake Trce (southwest and northeast)".
const areaList = (gaps: PriorityResultsGaps): string[] => {
  if (!gaps.areaNames) return [...gaps.areas]
  const byStreet = new Map<
    string,
    { name: string; street?: string; directions: string[] }
  >()
  for (const { name, street, direction } of gaps.areaNames) {
    const key = `${name}|${street ?? ''}`
    const area = byStreet.get(key) ?? { name, street, directions: [] }
    if (direction) area.directions.push(direction)
    byStreet.set(key, area)
  }
  return [...byStreet.values()].map(({ name, street, directions }) => {
    const detail = [street, directions.length ? listOf(directions) : null]
      .filter(Boolean)
      .join(', ')
    return detail ? `${name} (${detail})` : name
  })
}

// Groups before places, each its own list: "people 18 to 24 and Asian
// residents, and from Redbird Ln and Egret View Ln".
const hearFrom = (gaps: PriorityResultsGaps): string | null => {
  const named = areaList(gaps)
  const unnamed = gaps.unnamedAreas
  const areas = [
    ...named,
    ...(unnamed === 0
      ? []
      : [
          `${unnamed} ${named.length > 0 ? 'other ' : ''}${unnamed === 1 ? 'area' : 'areas'}`,
        ]),
  ]
  const parts = [gaps.groups, areas]
    .filter((names) => names.length > 0)
    .map(listOf)
  return parts.length > 0 ? parts.join(', and from ') : null
}

// The two "Who answered" cards: by area, and by age, gender and race. The
// baseline is registered voters (L2) though the labels say residents; the
// source lines say which.
export const WHO_ANSWERED_COPY = {
  areaTitle: 'Who answered, by area',
  groupTitle: 'Who answered, by age, gender and race',
  aboutNumbers: 'About these numbers',
  areaCaveat: (answers: number) =>
    `With ${answers.toLocaleString()} ${answers === 1 ? 'answer' : 'answers'}, a few people can swing an area's share, so read these as a direction. A gap of one answer either way counts as about right, and areas too small to expect two answers are marked too few to tell.`,
  groupCaveat: (answers: number) =>
    `With ${answers.toLocaleString()} ${answers === 1 ? 'answer' : 'answers'}, a few people can swing a group's share, so read these as a direction. Age, gender and race are separate views of the same people, so each section adds up on its own.`,
  reach: WHO_ANSWERED_REACH,
  count: (answers: number, total: number) =>
    answers === 0
      ? 'No answers'
      : `${answers.toLocaleString()} of ${total.toLocaleString()}`,
  residents: (share: string) => `${share} of residents`,
  barLabel: (residents: string, answers: string) =>
    `${residents} of residents, ${answers} of answers`,
  areas: (count: number) => (count === 1 ? '1 area' : `${count} areas`),
  showMore: (count: number) => `Show ${count} more`,
  showLess: 'Show less',
  keyResidents: 'Share of residents',
  keyAnswers: 'Share of answers',
  districtOutline: 'Your district',
  dimension: {
    age: 'Age',
    gender: 'Gender',
    race: 'Race and ethnicity',
  },
  areaSource: (place: string | null) =>
    // serve-vocabulary-allow: names the data source, L2's registered voters
    `Residents: registered voters in ${place ?? 'your district'} by area (L2). Answers: everyone who answered on this priority.`,
  groupSource: (place: string | null) =>
    // serve-vocabulary-allow: names the data source, L2's registered voters
    `Residents: registered voters in ${place ?? 'your district'} (L2), with age, gender and race as L2 models them. Answers: everyone who answered on this priority.`,
} as const
