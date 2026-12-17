import { describe, expect, it } from 'vitest'
import {
  ATTEMPTS_PER_PASS,
  CONFIRMING_ATTEMPTS,
  REPEAT_ATTEMPTS,
  readCaseVerdict,
  readRecheckedCase,
  readVerdict,
  type PairPreference,
  type PairReading,
} from './stats'

const reading = (
  attempt: number,
  preference: PairPreference = 'same',
): PairReading => ({
  attempt,
  preference,
  reason: preference === 'same' ? 'no material difference' : `${preference} better`,
})

const none = reading(1)

// One pass of three attempts, numbered from `start`; each entry is that
// attempt's preference.
const pass = (start: number, preferences: PairPreference[]) =>
  preferences.map((preference, index) => reading(start + index, preference))

const worse = 'base' as const
const better = 'candidate' as const

const rechecked = ({
  caseId = 'a1',
  first,
  second,
  noisy = false,
  skipped,
}: {
  caseId?: string
  first: PairPreference[]
  second?: PairPreference[]
  noisy?: boolean
  skipped?: 'over_cap'
}) =>
  readRecheckedCase({
    caseId,
    first: pass(1, first),
    second: second === undefined ? undefined : pass(4, second),
    noisy,
    skipped,
  })

describe('CONFIRMING_ATTEMPTS', () => {
  it('is two of one case three attempts', () => {
    expect(CONFIRMING_ATTEMPTS).toBe(2)
  })
})

describe('ATTEMPTS_PER_PASS', () => {
  it('is three', () => {
    expect(ATTEMPTS_PER_PASS).toBe(3)
  })
})

describe('readCaseVerdict', () => {
  it('confirms nothing from a single attempt, however lopsided', () => {
    const tally = readCaseVerdict({
      caseId: 'a1',
      readings: [reading(1, worse), none, none],
    })
    expect(tally.confirmed).toEqual([])
    expect(tally.verdict).toBe('NO DIFFERENCE FOUND')
  })

  it('confirms a regression in two attempts', () => {
    const tally = readCaseVerdict({
      caseId: 'a1',
      readings: [reading(1, worse), reading(2, worse), none],
    })
    expect(tally.confirmed).toHaveLength(1)
    expect(tally.confirmed[0]).toMatchObject({ caseId: 'a1', direction: 'worse' })
    expect(tally.confirmed[0]?.attempts.map(({ attempt }) => attempt)).toEqual([
      1, 2,
    ])
    expect(tally.verdict).toBe('WORSE')
  })

  it('confirms an improvement only when all three attempts agree', () => {
    const confirmed = readCaseVerdict({
      caseId: 'a1',
      readings: pass(1, [better, better, better]),
    })
    expect(confirmed.verdict).toBe('BETTER')
    expect(confirmed.confirmed[0]?.attempts).toHaveLength(ATTEMPTS_PER_PASS)
    const partial = readCaseVerdict({
      caseId: 'a1',
      readings: pass(1, [better, better, 'same']),
    })
    expect(partial.verdict).toBe('NO DIFFERENCE FOUND')
    expect(partial.confirmed).toEqual([])
  })

  it('does not confirm an improvement when one attempt read it worse', () => {
    const tally = readCaseVerdict({
      caseId: 'a1',
      readings: pass(1, [better, worse, better]),
    })
    expect(tally.confirmed).toEqual([])
    expect(tally.verdict).toBe('NO DIFFERENCE FOUND')
  })

  it('needs three attempts for an improvement even when only two were judged', () => {
    const tally = readCaseVerdict({
      caseId: 'a1',
      readings: [reading(1, better), reading(2, better)],
      notJudged: 1,
    })
    expect(tally.verdict).toBe('NO DIFFERENCE FOUND')
  })

  it('is WORSE when a regression is confirmed alongside an improvement', () => {
    const tally = readCaseVerdict({
      caseId: 'a1',
      readings: pass(1, [worse, worse, better]),
    })
    expect(tally.confirmed.map(({ direction }) => direction)).toEqual(['worse'])
    expect(tally.verdict).toBe('WORSE')
  })

  it('counts ties and unjudged attempts', () => {
    const tally = readCaseVerdict({
      caseId: 'a1',
      readings: [none, none, reading(3, better)],
      notJudged: 1,
    })
    expect(tally.ties).toBe(2)
    expect(tally.judged).toBe(3)
    expect(tally.notJudged).toBe(1)
  })
})

describe('REPEAT_ATTEMPTS', () => {
  it('is five of the six attempts across two passes', () => {
    expect(REPEAT_ATTEMPTS).toBe(5)
  })
})

describe('readRecheckedCase', () => {
  it('leaves a case pass 1 did not flag alone', () => {
    const tally = rechecked({ first: [better, better, better] })
    expect(tally.verdict).toBe('BETTER')
    expect(tally.recheck).toBeUndefined()
  })

  it('confirms a regression read worse in all six attempts', () => {
    const tally = rechecked({
      first: [worse, worse, worse],
      second: [worse, worse, worse],
    })
    expect(tally.verdict).toBe('WORSE')
    expect(tally.recheck?.outcome).toBe('confirmed')
    expect(tally.confirmed[0]?.attempts.map(({ attempt }) => attempt)).toEqual([
      1, 2, 3, 4, 5, 6,
    ])
  })

  it('confirms a regression read worse in five of six', () => {
    const tally = rechecked({
      first: [worse, worse, worse],
      second: [worse, worse, 'same'],
    })
    expect(tally.verdict).toBe('WORSE')
    expect(tally.recheck?.outcome).toBe('confirmed')
    expect(tally.confirmed[0]?.attempts).toHaveLength(5)
  })

  it('calls a plain repeat at four of six not repeated', () => {
    const tally = rechecked({
      first: [worse, worse, 'same'],
      second: [worse, worse, 'same'],
    })
    expect(tally.verdict).toBe('NO DIFFERENCE FOUND')
    expect(tally.recheck?.outcome).toBe('not_repeated')
  })

  it('calls five of six not repeated when another attempt read it better', () => {
    const tally = rechecked({
      first: [worse, worse, worse],
      second: [worse, worse, better],
    })
    expect(tally.verdict).toBe('NO DIFFERENCE FOUND')
    expect(tally.recheck?.outcome).toBe('not_repeated')
  })

  it('reads a re-check of ties as not repeated', () => {
    const tally = rechecked({
      first: [worse, worse, worse],
      second: ['same', 'same', 'same'],
    })
    expect(tally.verdict).toBe('NO DIFFERENCE FOUND')
    expect(tally.recheck?.outcome).toBe('not_repeated')
    expect(tally.recheck?.second?.judged).toBe(3)
  })

  it('keeps a six of six regression on a noisy case out of WORSE', () => {
    const tally = rechecked({
      first: [worse, worse, worse],
      second: [worse, worse, worse],
      noisy: true,
    })
    expect(tally.verdict).toBe('NO DIFFERENCE FOUND')
    expect(tally.recheck?.outcome).toBe('not_repeated')
    expect(tally.confirmed).toEqual([])
  })

  it('never reads an improvement from pass 2', () => {
    const tally = rechecked({
      first: [worse, worse, 'same'],
      second: [better, better, better],
    })
    expect(tally.verdict).toBe('NO DIFFERENCE FOUND')
    expect(tally.recheck?.second?.verdict).toBe('BETTER')
  })

  it('marks a case skipped for the cap as not rechecked', () => {
    const tally = rechecked({
      first: [worse, worse, worse],
      skipped: 'over_cap',
    })
    expect(tally.verdict).toBe('NO DIFFERENCE FOUND')
    expect(tally.recheck).toEqual({ outcome: 'not_rechecked', reason: 'over_cap' })
  })
})

describe('readVerdict', () => {
  it('is WORSE on one confirmed regression, whatever else was found', () => {
    const verdict = readVerdict({
      cases: [
        rechecked({
          first: [worse, worse, worse],
          second: [worse, worse, 'same'],
        }),
        readCaseVerdict({
          caseId: 'a2',
          readings: pass(1, [better, better, better]),
        }),
      ],
      notJudged: 0,
    })
    expect(verdict.label).toBe('WORSE')
    expect(verdict.confirmed.map(({ direction }) => direction)).toEqual([
      'worse',
      'better',
    ])
  })

  it('is NO DIFFERENCE FOUND when a flagged case did not repeat', () => {
    const verdict = readVerdict({
      cases: [
        rechecked({
          first: [worse, worse, worse],
          second: ['same', 'same', 'same'],
        }),
      ],
      notJudged: 0,
    })
    expect(verdict.label).toBe('NO DIFFERENCE FOUND')
  })

  it("is CAN'T JUDGE when a flagged case was never re-checked", () => {
    const verdict = readVerdict({
      cases: [rechecked({ first: [worse, worse, worse] })],
      notJudged: 0,
    })
    expect(verdict.label).toBe("CAN'T JUDGE")
  })

  it("does not call a case over the re-check cap CAN'T JUDGE", () => {
    const verdict = readVerdict({
      cases: [rechecked({ first: [worse, worse, worse], skipped: 'over_cap' })],
      notJudged: 0,
    })
    expect(verdict.label).toBe('NO DIFFERENCE FOUND')
  })

  it('is BETTER on a confirmed improvement and no regression', () => {
    const verdict = readVerdict({
      cases: [
        readCaseVerdict({
          caseId: 'a1',
          readings: pass(1, [better, better, better]),
        }),
      ],
      notJudged: 0,
    })
    expect(verdict.label).toBe('BETTER')
  })

  it('is NO DIFFERENCE FOUND when only two of three attempts improved', () => {
    const verdict = readVerdict({
      cases: [
        readCaseVerdict({ caseId: 'a1', readings: pass(1, [better, better, 'same']) }),
      ],
      notJudged: 0,
    })
    expect(verdict.label).toBe('NO DIFFERENCE FOUND')
  })

  it('is NO DIFFERENCE FOUND when nothing was confirmed', () => {
    const verdict = readVerdict({
      cases: [readCaseVerdict({ caseId: 'a1', readings: [none, none, none] })],
      notJudged: 0,
    })
    expect(verdict.label).toBe('NO DIFFERENCE FOUND')
  })

  it("is CAN'T JUDGE when any pair went unjudged", () => {
    const verdict = readVerdict({
      cases: [
        rechecked({
          first: [worse, worse, worse],
          second: [worse, worse, worse],
        }),
      ],
      notJudged: 1,
    })
    expect(verdict.label).toBe("CAN'T JUDGE")
  })

  it("is CAN'T JUDGE when no pair was judged", () => {
    const verdict = readVerdict({
      cases: [readCaseVerdict({ caseId: 'a1', readings: [], notJudged: 3 })],
      notJudged: 3,
    })
    expect(verdict.label).toBe("CAN'T JUDGE")
    expect(verdict.judged).toBe(0)
  })

  it('keeps a confirmed regression as evidence even when CAN\'T JUDGE', () => {
    const verdict = readVerdict({
      cases: [
        rechecked({
          first: [worse, worse, 'same'],
          second: [worse, worse, worse],
        }),
        readCaseVerdict({ caseId: 'a2', readings: pass(1, ['same', 'same', 'same']), notJudged: 1 }),
      ],
      notJudged: 1,
    })
    expect(verdict.label).toBe("CAN'T JUDGE")
    expect(verdict.confirmed[0]?.direction).toBe('worse')
  })
})
