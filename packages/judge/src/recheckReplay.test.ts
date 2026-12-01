import { describe, expect, it } from 'vitest'
import replay from './fixtures/noiseReplay.json'
import { noisyCriteria } from './noiseList'
import {
  ATTEMPTS_PER_PASS,
  readRecheckedCase,
  type ChangeDirection,
  type PairReading,
} from './stats'

type Appearance = {
  run: string
  suite: string
  case: string
  judged: number
  changes: { criterion: string; direction: string; attempts: number }[]
}

// The audit kept, per confirmed change, how many attempts read it, not which.
// The first `attempts` of the judged attempts read it, which is all the rule
// looks at.
const readingsOf = (appearance: Appearance, offset: number): PairReading[] =>
  Array.from({ length: appearance.judged }, (_, index) => ({
    attempt: offset + index + 1,
    changes: appearance.changes
      .filter(({ attempts }) => index < attempts)
      .map(({ criterion, direction }) => ({
        criterion,
        direction: direction as ChangeDirection,
        evidence: [],
      })),
    disagreements: [],
  }))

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

const confirmedPairs = (withNoiseList: boolean) =>
  runPairs(replay.appearances).filter(
    ({ first, second }) =>
      readRecheckedCase({
        caseId: first.case,
        first: readingsOf(first, 0),
        second: readingsOf(second, ATTEMPTS_PER_PASS),
        noisy: withNoiseList ? noisyCriteria(first.suite, first.case) : [],
      }).recheck?.outcome === 'confirmed',
  )

describe('the re-check rule on the noise audit', () => {
  it('replays 158 same-case run pairs', () => {
    expect(runPairs(replay.appearances)).toHaveLength(158)
  })

  it('confirms 1 of them without the noise list', () => {
    const confirmed = confirmedPairs(false)
    expect(confirmed).toHaveLength(1)
    expect(confirmed[0]?.first).toMatchObject({
      suite: 'priority_flow',
      case: 'scenario-complaint-to-problem',
    })
  })

  it('confirms none of them with it', () => {
    expect(confirmedPairs(true)).toHaveLength(0)
  })
})
