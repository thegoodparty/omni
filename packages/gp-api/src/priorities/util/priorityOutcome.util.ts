import type {
  PriorityAnswerShare,
  PriorityOutcome,
  PriorityReadStatus,
  PrioritySignal,
} from '@goodparty_org/contracts'

// A choice question reads clear when its top option holds at least 60% of
// the answers that gave one (60/40 or better), as numerator and denominator.
const CLEAR_CHOICE = { part: 3, of: 5 }

// An open-ended question reads clear when one theme was raised by at least a
// third of everyone who answered.
const CLEAR_THEME = { part: 1, of: 3 }

const atLeast = (
  count: number,
  total: number,
  bar: { part: number; of: number },
): boolean => total > 0 && count * bar.of >= total * bar.part

// A choice question's options, from the themes the pipeline grouped by
// answer. Two sends asking the same question in other words can file one
// option under two groups, so options are pooled by label.
export const answerSplit = (
  themes: ReadonlyArray<{ answer: string | null; personIds: string[] }>,
): PriorityAnswerShare[] => {
  const byLabel = new Map<string, { label: string; people: Set<string> }>()
  for (const { answer, personIds } of themes) {
    const label = answer?.trim()
    if (!label) continue
    const key = label.toLowerCase()
    const option = byLabel.get(key) ?? { label, people: new Set<string>() }
    for (const id of personIds) option.people.add(id)
    byLabel.set(key, option)
  }
  const options = [...byLabel.values()]
  const total = options.reduce((sum, { people }) => sum + people.size, 0)
  return options
    .map(({ label, people }) => ({
      label,
      people: people.size,
      share: total > 0 ? people.size / total : 0,
    }))
    .sort((a, b) => b.people - a.people)
}

// What the answers came to. Only the answers decide it: the groups still
// short never change it. Null while there are enough answers and nothing
// grouped to judge them by.
export const outcomeOf = (input: {
  answered: number
  floor: number
  split: PriorityAnswerShare[]
  themes: ReadonlyArray<{ title: string; people: number }>
}): PriorityOutcome | null => {
  const { answered, floor, split, themes } = input
  if (answered < floor) return { kind: 'not_enough' }
  if (split.length > 0) {
    const [top] = split
    const total = split.reduce((sum, option) => sum + option.people, 0)
    return top && atLeast(top.people, total, CLEAR_CHOICE)
      ? { kind: 'clear', headline: top.label }
      : { kind: 'split' }
  }
  const top = [...themes].sort((a, b) => b.people - a.people)[0]
  if (top === undefined) return null
  return atLeast(top.people, answered, CLEAR_THEME)
    ? { kind: 'clear', headline: top.title }
    : { kind: 'split' }
}

// How far the read can be leaned on, over the read's major groups: every
// one with its three answers is strong, at least half some, fewer low.
export const signalOf = (
  outcome: PriorityOutcome | null,
  status: Pick<PriorityReadStatus, 'groupsHeard' | 'groupsTotal'>,
): PrioritySignal | null => {
  if (outcome?.kind === 'not_enough' || status.groupsTotal === 0) return null
  if (status.groupsHeard >= status.groupsTotal) return 'strong'
  return status.groupsHeard * 2 >= status.groupsTotal ? 'some' : 'low'
}
