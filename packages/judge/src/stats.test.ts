import { describe, expect, it } from 'vitest'
import {
  readCaseVerdict,
  readVerdict,
  RUNS_PER_ARM,
  type PairPreference,
  type PairReading,
} from './pairwise'

const reading = (
  preference: PairPreference = 'same',
  reason = 'no material difference',
): PairReading => ({ preference, reason })

describe('RUNS_PER_ARM', () => {
  it('is three', () => {
    expect(RUNS_PER_ARM).toBe(3)
  })
})

describe('readCaseVerdict', () => {
  it('reads a base preference as a regression', () => {
    const tally = readCaseVerdict({
      caseId: 'a1',
      reading: reading('base', 'base cited a source'),
    })
    expect(tally).toEqual({
      caseId: 'a1',
      verdict: 'WORSE',
      reason: 'base cited a source',
    })
  })

  it('reads a candidate preference as an improvement', () => {
    const tally = readCaseVerdict({
      caseId: 'a1',
      reading: reading('candidate'),
    })
    expect(tally.verdict).toBe('BETTER')
  })

  it('reads a tie as no difference found', () => {
    const tally = readCaseVerdict({
      caseId: 'a1',
      reading: reading('same'),
    })
    expect(tally.verdict).toBe('NO DIFFERENCE FOUND')
  })
})

describe('readVerdict', () => {
  it('is WORSE on one regression, whatever else was found', () => {
    const verdict = readVerdict({
      cases: [
        readCaseVerdict({ caseId: 'a1', reading: reading('base') }),
        readCaseVerdict({ caseId: 'a2', reading: reading('candidate') }),
      ],
    })
    expect(verdict.label).toBe('WORSE')
    expect(verdict.confirmed.map(({ direction }) => direction)).toEqual([
      'worse',
      'better',
    ])
  })

  it('is BETTER on an improvement and no regression', () => {
    const verdict = readVerdict({
      cases: [
        readCaseVerdict({ caseId: 'a1', reading: reading('candidate') }),
        readCaseVerdict({ caseId: 'a2', reading: reading('same') }),
      ],
    })
    expect(verdict.label).toBe('BETTER')
  })

  it('is NO DIFFERENCE FOUND when nothing was confirmed', () => {
    const verdict = readVerdict({
      cases: [readCaseVerdict({ caseId: 'a1', reading: reading('same') })],
    })
    expect(verdict.label).toBe('NO DIFFERENCE FOUND')
    expect(verdict.judged).toBe(1)
  })

  it('judges every case it was given', () => {
    const verdict = readVerdict({
      cases: [
        readCaseVerdict({ caseId: 'a1', reading: reading('base') }),
        readCaseVerdict({ caseId: 'a2', reading: reading('same') }),
      ],
    })
    expect(verdict.judged).toBe(2)
  })

  it('is NO DIFFERENCE FOUND when there are no cases', () => {
    const verdict = readVerdict({ cases: [] })
    expect(verdict.label).toBe('NO DIFFERENCE FOUND')
    expect(verdict.judged).toBe(0)
  })
})
