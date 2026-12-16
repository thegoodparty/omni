import {
  UNDERREPRESENTED_GROUP_NAMES,
  type PriorityResultsGroup,
  type UnderrepresentedGroup,
} from '@goodparty_org/contracts'
import {
  answerReach,
  type AnswerReach,
} from 'app/dashboard/contacts/citizens-panel/components/panelCharts'
import { capitalizeFirst } from 'app/dashboard/contacts/citizens-panel/citizensPanelCopy'

// One area or group as the results page shows it: how many answered out of
// how many on its dimension, and its bucket.
export interface AnswerRow {
  key: string
  label: string
  // The name in a sentence, null for an area with no name of its own.
  name: string | null
  districtShare: number
  answers: number
  total: number
  reach: AnswerReach
}

// Results served before counts existed carry shares alone: the count is the
// share of everyone who answered.
export const answerRow = (input: {
  key: string
  label: string
  name: string | null
  districtShare: number
  answerShare: number
  answers?: number
  answersTotal?: number
  respondents: number
}): AnswerRow => {
  const total = input.answersTotal ?? input.respondents
  const answers = input.answers ?? Math.round(input.answerShare * total)
  return {
    key: input.key,
    label: input.label,
    name: input.name,
    districtShare: input.districtShare,
    answers,
    total,
    reach: answerReach({
      districtShare: input.districtShare,
      answers,
      total,
    }),
  }
}

const expectedOf = (row: AnswerRow): number => row.districtShare * row.total

// Answers over what the row's share of residents would give: 1 is even.
export const answerRatio = (row: AnswerRow): number => {
  const expected = expectedOf(row)
  return expected > 0 ? row.answers / expected : 1
}

// Within a bucket, about right or more leads with the most heard from; the
// short buckets lead with the furthest under.
export const sortInBucket = (rows: AnswerRow[]): AnswerRow[] =>
  [...rows].sort((a, b) =>
    a.reach === 'met'
      ? answerRatio(b) - answerRatio(a)
      : answerRatio(a) - answerRatio(b),
  )

export type GroupDimension = 'age' | 'gender' | 'race'

export const GROUP_DIMENSIONS: readonly GroupDimension[] = [
  'age',
  'gender',
  'race',
]

export const dimensionOf = (group: UnderrepresentedGroup): GroupDimension =>
  group.startsWith('age')
    ? 'age'
    : group === 'men' || group === 'women'
      ? 'gender'
      : 'race'

export const groupRows = (
  groups: PriorityResultsGroup[],
  labelOf: (group: UnderrepresentedGroup) => string,
  respondents: number,
): AnswerRow[] =>
  groups.map(({ group, districtShare, answerShare, answers, answersTotal }) =>
    answerRow({
      key: group,
      label: labelOf(group),
      name: UNDERREPRESENTED_GROUP_NAMES[group],
      districtShare,
      answerShare,
      answers,
      answersTotal,
      respondents,
    }),
  )

// "a", "a and b", "a, b and c", or with "or".
const listOf = (names: string[], joiner: 'and' | 'or'): string =>
  names.length <= 2
    ? names.join(` ${joiner} `)
    : `${names.slice(0, -1).join(', ')} ${joiner} ${names[names.length - 1]}`

const sentence = (words: string): string => `${capitalizeFirst(words)}.`

const HEADLINE_NAMES = 2

// An area's name opening "Most answers came from …" keeps its "around";
// as the subject of a sentence it reads as the street alone.
const fromArea = (name: string): string =>
  name.startsWith('Around ') ? `around ${name.slice(7)}` : name
const areaSubject = (name: string): string =>
  name.startsWith('Around ') ? name.slice(7) : name

const named = (rows: AnswerRow[]): string[] =>
  rows.flatMap((row) => (row.name === null ? [] : [row.name]))

// Where most answers came from, then the areas furthest under their share.
export const areaHeadline = (rows: AnswerRow[]): string | null => {
  if (rows.length === 0) return null
  if (rows.every((row) => row.reach === 'few')) {
    return 'Too few answers yet to compare areas.'
  }
  // The top areas by answers, unless one with no name is among them.
  const top = rows
    .filter((row) => row.answers > 0)
    .sort((a, b) => b.answers - a.answers)
    .slice(0, HEADLINE_NAMES)
  const most = top.every((row) => row.name !== null) ? named(top) : []
  const lowRows = rows.filter((row) => row.reach === 'low')
  const shortRows =
    lowRows.length > 0 ? lowRows : rows.filter((row) => row.reach === 'short')
  const degree = lowRows.length > 0 ? 'well' : 'a bit'
  const short = named(sortInBucket(shortRows)).slice(0, HEADLINE_NAMES)
  const their = short.length === 1 ? 'its' : 'their'
  return [
    most.length > 0
      ? `Most answers came from ${listOf(most.map(fromArea), 'and')}.`
      : null,
    shortRows.length === 0
      ? 'Every area answered about its share or more.'
      : short.length > 0
        ? `${listOf(short.map(areaSubject), 'and')} answered ${degree} under ${their} share.`
        : `Some areas answered ${degree} under their share.`,
  ]
    .filter(Boolean)
    .join(' ')
}

// Who nobody answered from yet, else who answered well under their share,
// then who answers leaned toward: each dimension's most over its share.
export const groupHeadline = (rows: AnswerRow[]): string | null => {
  if (rows.length === 0) return null
  if (rows.every((row) => row.reach === 'few')) {
    return 'Too few answers yet to compare groups.'
  }
  const unheard = named(
    rows.filter((row) => row.reach !== 'few' && row.answers === 0),
  )
  const low = named(
    sortInBucket(rows.filter((row) => row.reach === 'low' && row.answers > 0)),
  ).slice(0, HEADLINE_NAMES)
  const bit = named(
    sortInBucket(rows.filter((row) => row.reach === 'short')),
  ).slice(0, HEADLINE_NAMES)
  const leaned = named(
    GROUP_DIMENSIONS.flatMap((dimension) => {
      const top = rows
        .filter(
          (row) =>
            dimensionOf(row.key as UnderrepresentedGroup) === dimension &&
            row.reach === 'met' &&
            answerRatio(row) > 1,
        )
        .sort((a, b) => answerRatio(b) - answerRatio(a))[0]
      return top ? [top] : []
    }).sort((a, b) => answerRatio(b) - answerRatio(a)),
  ).slice(0, HEADLINE_NAMES)
  const gap =
    unheard.length > 0
      ? `No answers yet from ${listOf(unheard, 'or')}.`
      : low.length > 0
        ? sentence(`${listOf(low, 'and')} answered well under their share`)
        : bit.length > 0
          ? sentence(`${listOf(bit, 'and')} answered a bit under their share`)
          : 'Every group answered about its share or more.'
  const lean =
    leaned.length > 0 ? `Answers leaned toward ${listOf(leaned, 'and')}.` : null
  return [gap, lean].filter(Boolean).join(' ') || null
}
