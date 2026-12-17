import { describe, expect, it } from 'vitest'
import replay from './fixtures/noiseReplay.json'
import {
  ATTEMPTS_PER_PASS,
  readRecheckedCase,
  type PairPreference,
  type PairReading,
} from './pairwise'

type Appearance = {
  run: string
  suite: string
  case: string
  judged: number
  changes: { criterion: string; direction: string; attempts: number }[]
}

// The audit kept, per confirmed change, how many attempts read it, not which.
// The first `attempts` of the judged attempts read it, which is all the rule
// looks at. Under the holistic grader a case reads one preference per attempt,
// so a change on any criterion orients that attempt: worse wins when both.
const readingsOf = (appearance: Appearance, offset: number): PairReading[] =>
  Array.from({ length: appearance.judged }, (_, index) => {
    const worse = appearance.changes.some(
      ({ direction, attempts }) => direction === 'worse' && index < attempts,
    )
    const better = appearance.changes.some(
      ({ direction, attempts }) => direction === 'better' && index < attempts,
    )
    const preference: PairPreference = worse
      ? 'base'
      : better
        ? 'candidate'
        : 'same'
    return { attempt: offset + index + 1, preference }
  })

// Every unordered pair of one case's appearances on two no-change runs: the
// stand-in for a re-check the design's published false rate was replayed on.
const runPairs = (appearances: readonly Appearance[]) => {
  const byCase = new Map<string, Appearance[]>()
  for (const appearance of appearances) {
    const key = `${appearance.suite}\u0000${appearance.case}`
    byCase.set(key, [...(byCase.get(key) ?? []), appearance])
  }
  return [...byCase.values()].flatMap((runs) =>
    runs.flatMap((first, index) =>
      runs.slice(index + 1).map((second) => ({ first, second })),
    ),
  )
}

const confirmedPairs = () =>
  runPairs(replay.appearances).filter(
    ({ first, second }) =>
      readRecheckedCase({
        caseId: first.case,
        first: readingsOf(first, 0),
        second: readingsOf(second, ATTEMPTS_PER_PASS),
      }).recheck?.outcome === 'confirmed',
  )

describe('the re-check rule on the noise audit', () => {
  it('replays 151 same-case run pairs', () => {
    expect(runPairs(replay.appearances)).toHaveLength(151)
  })

  it('confirms none of them', () => {
    expect(confirmedPairs()).toHaveLength(0)
  })
})
