import { describe, expect, it } from 'vitest'
import replay from '../fixtures/stabilityReplay.json'
import { noisyCriteria } from '../noiseList'
import {
  ATTEMPTS_PER_PASS,
  readRecheckedCase,
  readVerdict,
  type ChangeDirection,
  type PairReading,
} from '../stats'
import { countsAgainst, type StabilityRun } from './stability'

const SUITE = 'campaign_assistant'

type ReplayRun = (typeof replay.runs)[number]

const readingsOf = (attempts: ReplayRun['attempts']): PairReading[] =>
  attempts.map(([attempt, changes]) => ({
    attempt: Number(attempt),
    changes: (changes as string[][]).map(([criterion, direction]) => ({
      criterion: String(criterion),
      direction: direction as ChangeDirection,
      evidence: [],
    })),
    disagreements: [],
  }))

const replayed = (recorded: ReplayRun) => {
  const readings = readingsOf(recorded.attempts)
  const second = readings.filter(({ attempt }) => attempt > ATTEMPTS_PER_PASS)
  const verdict = readVerdict({
    cases: [
      readRecheckedCase({
        caseId: recorded.case,
        first: readings.filter(({ attempt }) => attempt <= ATTEMPTS_PER_PASS),
        second: second.length > 0 ? second : undefined,
        noisy: noisyCriteria(SUITE, recorded.case),
      }),
    ],
    notJudged: 0,
  })
  const run: StabilityRun = {
    run: recorded.run,
    label: verdict.label,
    possible: verdict.possible.length,
    possibleImprovements: verdict.possibleImprovements.length,
    counted: true,
    base: [],
    candidate: [],
    reasons: [],
    improvements: [],
  }
  return { recorded, verdict, run }
}

const runs = replay.runs.map(replayed)

describe('the stability check on the 2026-12-03 Campaign Assistant rounds', () => {
  it('replays 151 counted runs', () => {
    expect(runs).toHaveLength(151)
  })

  it('counts each run against its case exactly as before', () => {
    expect(
      runs.filter(
        ({ recorded, run }) => countsAgainst(run) !== recorded.countedAgainst,
      ),
    ).toEqual([])
    expect(runs.filter(({ run }) => countsAgainst(run))).toHaveLength(2)
  })

  it('reads 10 of the 11 BETTER runs as possible improvements', () => {
    const relabelled = runs.filter(
      ({ recorded, verdict }) => verdict.label !== recorded.label,
    )
    expect(relabelled).toHaveLength(10)
    for (const { recorded, verdict } of relabelled) {
      expect(recorded.label).toBe('BETTER')
      expect(verdict.label).toBe('NO DIFFERENCE FOUND')
      expect(verdict.possibleImprovements.length).toBeGreaterThan(0)
    }
    expect(
      runs.filter(({ verdict }) => verdict.label === 'BETTER'),
    ).toHaveLength(1)
  })
})
