import { describe, expect, it } from 'vitest'
import {
  ATTEMPTS_PER_PASS,
  CONFIRMING_ATTEMPTS,
  REPEAT_ATTEMPTS,
  readCaseVerdict,
  readRecheckedCase,
  readVerdict,
  type PairReading,
  type RecheckSkip,
} from './stats'

const change = (
  criterion: string,
  direction: 'better' | 'worse',
): PairReading['changes'][number] => ({
  criterion,
  direction,
  evidence: [`base no, candidate yes on ${criterion}`],
})

const reading = (
  attempt: number,
  changes: PairReading['changes'] = [],
  disagreements: string[] = [],
): PairReading => ({ attempt, changes, disagreements })

const none = reading(1)

// One pass of three attempts, numbered from `start`; each entry is what that
// attempt read.
const pass = (start: number, attempts: PairReading['changes'][]) =>
  attempts.map((changes, index) => reading(start + index, changes))

const worse = (criterion = 'grounding') => [change(criterion, 'worse')]
const better = (criterion = 'grounding') => [change(criterion, 'better')]

const rechecked = ({
  caseId = 'a1',
  first,
  second,
  noisy = [],
  skipped,
}: {
  caseId?: string
  first: PairReading['changes'][]
  second?: PairReading['changes'][]
  noisy?: string[]
  skipped?: RecheckSkip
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

describe('readCaseVerdict', () => {
  it('confirms nothing from a single attempt, however lopsided', () => {
    // One attempt is one grading of one pair. It cannot tell a repeated
    // behavior from a reading that happened to move, so it is not confirmation.
    const tally = readCaseVerdict({
      caseId: 'a1',
      readings: [reading(1, [change('grounding', 'worse')]), none, none],
    })
    expect(tally.confirmed).toEqual([])
    expect(tally.verdict).toBe('NO DIFFERENCE FOUND')
  })

  it('confirms a regression both orders agreed on in two attempts', () => {
    const tally = readCaseVerdict({
      caseId: 'a1',
      readings: [
        reading(1, [change('grounding', 'worse')]),
        reading(2, [change('grounding', 'worse')]),
        none,
      ],
    })
    expect(tally.confirmed).toHaveLength(1)
    expect(tally.confirmed[0]).toMatchObject({
      caseId: 'a1',
      criterion: 'grounding',
      direction: 'worse',
    })
    expect(tally.confirmed[0]?.attempts.map(({ attempt }) => attempt)).toEqual([
      1, 2,
    ])
    expect(tally.verdict).toBe('WORSE')
  })

  it('does not count duplicate readings as distinct attempts', () => {
    const loss = reading(1, [change('grounding', 'worse')])
    const tally = readCaseVerdict({ caseId: 'a1', readings: [loss, loss] })
    expect(tally.confirmed).toEqual([])
  })

  it('confirms an improvement all three attempts agreed on', () => {
    const tally = readCaseVerdict({
      caseId: 'a1',
      readings: [
        reading(1, [change('specificity', 'better')]),
        reading(2, [change('specificity', 'better')]),
        reading(3, [change('specificity', 'better')]),
      ],
    })
    expect(tally.verdict).toBe('BETTER')
    expect(tally.confirmed[0]?.attempts).toHaveLength(ATTEMPTS_PER_PASS)
    expect(tally.possibleImprovements).toEqual([])
  })

  it('calls an improvement two of three attempts agreed on possible', () => {
    const tally = readCaseVerdict({
      caseId: 'a1',
      readings: [
        reading(1, [change('specificity', 'better')]),
        reading(2, [change('specificity', 'worse')]),
        reading(3, [change('specificity', 'better')]),
      ],
    })
    expect(tally.verdict).toBe('NO DIFFERENCE FOUND')
    expect(tally.confirmed).toEqual([])
    expect(tally.possibleImprovements).toEqual([
      {
        caseId: 'a1',
        criterion: 'specificity',
        direction: 'better',
        attempts: [
          {
            attempt: 1,
            evidence: ['base no, candidate yes on specificity'],
          },
          {
            attempt: 3,
            evidence: ['base no, candidate yes on specificity'],
          },
        ],
        worseAttempts: 1,
        outOf: 3,
      },
    ])
  })

  it('needs three attempts for an improvement even when only two were judged', () => {
    const tally = readCaseVerdict({
      caseId: 'a1',
      readings: [
        reading(1, [change('specificity', 'better')]),
        reading(2, [change('specificity', 'better')]),
      ],
      notJudged: 1,
    })
    expect(tally.verdict).toBe('NO DIFFERENCE FOUND')
    expect(tally.possibleImprovements).toMatchObject([
      { criterion: 'specificity', outOf: 3 },
    ])
  })

  it('does not call a single improving attempt possible', () => {
    const tally = readCaseVerdict({
      caseId: 'a1',
      readings: [reading(1, [change('specificity', 'better')]), none, none],
    })
    expect(tally.possibleImprovements).toEqual([])
  })

  it('will not confirm two attempts pulling in opposite directions', () => {
    const tally = readCaseVerdict({
      caseId: 'a1',
      readings: [
        reading(1, [change('grounding', 'worse')]),
        reading(2, [change('grounding', 'better')]),
        none,
      ],
    })
    expect(tally.confirmed).toEqual([])
    expect(tally.verdict).toBe('NO DIFFERENCE FOUND')
  })

  it('does not pool two different criteria into one confirmation', () => {
    const tally = readCaseVerdict({
      caseId: 'a1',
      readings: [
        reading(1, [change('grounding', 'worse')]),
        reading(2, [change('specificity', 'worse')]),
        none,
      ],
    })
    expect(tally.confirmed).toEqual([])
  })

  it('is WORSE when a regression is confirmed alongside an improvement', () => {
    const tally = readCaseVerdict({
      caseId: 'a1',
      readings: [
        reading(1, [
          change('grounding', 'worse'),
          change('specificity', 'better'),
        ]),
        reading(2, [
          change('grounding', 'worse'),
          change('specificity', 'better'),
        ]),
        reading(3, [change('specificity', 'better')]),
      ],
    })
    expect(tally.confirmed.map(({ direction }) => direction)).toEqual([
      'worse',
      'better',
    ])
    expect(tally.verdict).toBe('WORSE')
  })

  it('counts an actual tie apart from a disagreement', () => {
    const tally = readCaseVerdict({
      caseId: 'a1',
      readings: [none, none, reading(3, [], ['grounding'])],
    })
    expect(tally.ties).toBe(2)
    expect(tally.disagreements).toEqual([
      { attempt: 3, criteria: ['grounding'] },
    ])
    expect(tally.verdict).toBe('NO DIFFERENCE FOUND')
  })

  it('reads the pass rule as a criterion of its own', () => {
    const tally = readCaseVerdict({
      caseId: 'a1',
      readings: [
        reading(1, [change('handledWhen', 'worse')]),
        reading(2, [change('handledWhen', 'worse')]),
        none,
      ],
    })
    expect(tally.confirmed[0]?.criterion).toBe('handledWhen')
    expect(tally.verdict).toBe('WORSE')
  })

  it('reports the attempts it judged and the ones it did not', () => {
    const tally = readCaseVerdict({
      caseId: 'a1',
      readings: [none, reading(2, [change('grounding', 'worse')], ['tone'])],
      notJudged: 1,
    })
    expect(tally.judged).toBe(2)
    expect(tally.notJudged).toBe(1)
    expect(tally.verdict).toBe('NO DIFFERENCE FOUND')
  })
})

describe('REPEAT_ATTEMPTS', () => {
  it('is five of the six attempts across two passes', () => {
    expect(REPEAT_ATTEMPTS).toBe(5)
  })
})

describe('readRecheckedCase', () => {
  it('leaves a case pass 1 did not flag alone', () => {
    const tally = rechecked({ first: [better(), better(), better()] })
    expect(tally.verdict).toBe('BETTER')
    expect(tally.recheck).toBeUndefined()
    expect(tally.possible).toEqual([])
  })

  it('keeps a possible improvement beside a possible regression', () => {
    const tally = rechecked({
      first: [
        [...worse(), ...better('specificity')],
        [...worse(), ...better('specificity')],
        [],
      ],
      second: [[], [], []],
    })
    expect(tally.verdict).toBe('NO DIFFERENCE FOUND')
    expect(tally.confirmed).toEqual([])
    expect(tally.possible).toMatchObject([
      { criterion: 'grounding', outcome: 'not_repeated' },
    ])
    expect(tally.possibleImprovements).toMatchObject([
      { criterion: 'specificity', worseAttempts: 0, outOf: 3 },
    ])
  })

  it('never reads an improvement from pass 2', () => {
    const tally = rechecked({
      first: [worse(), worse(), []],
      second: [
        better('specificity'),
        better('specificity'),
        better('specificity'),
      ],
    })
    expect(tally.verdict).toBe('NO DIFFERENCE FOUND')
    expect(tally.confirmed).toEqual([])
    expect(tally.possibleImprovements).toEqual([])
    expect(tally.recheck?.second?.verdict).toBe('BETTER')
  })

  it('does not count a possible improvement from pass 2 either', () => {
    const tally = rechecked({
      first: [worse(), worse(), []],
      second: [better('specificity'), better('specificity'), []],
    })
    expect(tally.possibleImprovements).toEqual([])
    expect(tally.recheck?.second?.possibleImprovements).toHaveLength(1)
    expect(
      readVerdict({ cases: [tally], notJudged: 0 }).possibleImprovements,
    ).toEqual([])
  })

  it('confirms a regression read worse in all six attempts', () => {
    const tally = rechecked({
      first: [worse(), worse(), worse()],
      second: [worse(), worse(), worse()],
    })
    expect(tally.verdict).toBe('WORSE')
    expect(tally.recheck?.outcome).toBe('confirmed')
    expect(tally.confirmed[0]?.attempts.map(({ attempt }) => attempt)).toEqual([
      1, 2, 3, 4, 5, 6,
    ])
    expect(tally.possible).toEqual([])
  })

  it('confirms a regression read worse in five of six', () => {
    const tally = rechecked({
      first: [worse(), worse(), worse()],
      second: [worse(), worse(), []],
    })
    expect(tally.verdict).toBe('WORSE')
    expect(tally.recheck?.outcome).toBe('confirmed')
    expect(tally.confirmed[0]?.attempts).toHaveLength(5)
  })

  it('calls a plain repeat at four of six weak', () => {
    const tally = rechecked({
      first: [worse(), worse(), []],
      second: [worse(), worse(), []],
    })
    expect(tally.verdict).toBe('NO DIFFERENCE FOUND')
    expect(tally.recheck?.outcome).toBe('weak')
    expect(tally.confirmed).toEqual([])
    expect(tally.possible).toEqual([
      expect.objectContaining({
        criterion: 'grounding',
        outcome: 'weak',
        betterAttempts: 0,
        outOf: 6,
      }),
    ])
    expect(tally.possible[0]?.attempts).toHaveLength(4)
  })

  it('calls five of six weak when another attempt read it better', () => {
    const tally = rechecked({
      first: [worse(), worse(), worse()],
      second: [worse(), worse(), better()],
    })
    expect(tally.recheck?.outcome).toBe('weak')
    expect(tally.possible[0]).toMatchObject({
      outcome: 'weak',
      betterAttempts: 1,
    })
    expect(tally.possible[0]?.attempts).toHaveLength(5)
  })

  it('does not count a regression on a different criterion as a repeat', () => {
    const tally = rechecked({
      first: [worse(), worse(), worse()],
      second: [worse('tone'), worse('tone'), worse('tone')],
    })
    expect(tally.verdict).toBe('NO DIFFERENCE FOUND')
    expect(tally.recheck?.outcome).toBe('not_repeated')
    expect(tally.possible.map(({ criterion }) => criterion)).toEqual([
      'grounding',
    ])
  })

  it('reads a re-check of ties as not repeated', () => {
    const tally = rechecked({
      first: [worse(), worse(), worse()],
      second: [[], [], []],
    })
    expect(tally.recheck?.outcome).toBe('not_repeated')
    expect(tally.recheck?.second?.judged).toBe(3)
    expect(tally.possible[0]?.outcome).toBe('not_repeated')
  })

  it('reads a re-check with one judged pair as not rechecked', () => {
    const tally = rechecked({
      first: [worse(), worse(), worse()],
      second: [worse()],
    })
    expect(tally.recheck).toMatchObject({
      outcome: 'not_rechecked',
      reason: 'too_few_pairs',
    })
    expect(tally.possible[0]).toMatchObject({
      outcome: 'not_rechecked',
      reason: 'too_few_pairs',
    })
  })

  it('keeps a six of six regression on a listed criterion out of WORSE', () => {
    const tally = rechecked({
      first: [worse(), worse(), worse()],
      second: [worse(), worse(), worse()],
      noisy: ['grounding'],
    })
    expect(tally.verdict).toBe('NO DIFFERENCE FOUND')
    expect(tally.recheck?.outcome).toBe('known_noisy')
    expect(tally.possible[0]?.outcome).toBe('known_noisy')
  })

  it('lists only the criterion on the noise list as noisy', () => {
    const tally = rechecked({
      first: [
        [...worse(), ...worse('tone')],
        [...worse(), ...worse('tone')],
        [...worse(), ...worse('tone')],
      ],
      second: [
        [...worse(), ...worse('tone')],
        [...worse(), ...worse('tone')],
        [...worse(), ...worse('tone')],
      ],
      noisy: ['tone'],
    })
    expect(tally.verdict).toBe('WORSE')
    expect(tally.confirmed.map(({ criterion }) => criterion)).toEqual([
      'grounding',
    ])
    expect(tally.possible.map(({ criterion }) => criterion)).toEqual(['tone'])
  })

  it('ignores pass 2 when the re-check was skipped after it ran', () => {
    const tally = rechecked({
      first: [worse(), worse(), worse()],
      second: [worse(), worse(), worse()],
      skipped: 'base_changed',
    })
    expect(tally.verdict).toBe('NO DIFFERENCE FOUND')
    expect(tally.recheck).toEqual({
      outcome: 'not_rechecked',
      reason: 'base_changed',
    })
    expect(tally.possible[0]).toMatchObject({ outOf: 3 })
    expect(tally.possible[0]?.attempts).toHaveLength(3)
  })

  it('keeps a confirmed improvement when the regression beside it does not repeat', () => {
    const tally = rechecked({
      first: [
        [...worse(), ...better('specificity')],
        [...worse(), ...better('specificity')],
        better('specificity'),
      ],
      second: [[], [], []],
    })
    expect(tally.verdict).toBe('BETTER')
    expect(tally.confirmed.map(({ criterion }) => criterion)).toEqual([
      'specificity',
    ])
  })
})

describe('readVerdict', () => {
  it('is WORSE on one regression the re-check confirmed, whatever else was found', () => {
    // Improvements on other cases never offset it: no suite-level balance test.
    const verdict = readVerdict({
      cases: [
        rechecked({
          first: [worse(), worse(), worse()],
          second: [worse(), worse(), []],
        }),
        readCaseVerdict({
          caseId: 'a2',
          readings: [
            reading(1, [change('specificity', 'better')]),
            reading(2, [change('specificity', 'better')]),
            reading(3, [change('specificity', 'better')]),
          ],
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

  it('is NO DIFFERENCE FOUND with one possible regression when the only flagged case is weak', () => {
    const verdict = readVerdict({
      cases: [
        rechecked({
          first: [worse(), worse(), []],
          second: [worse(), worse(), []],
        }),
        readCaseVerdict({ caseId: 'a2', readings: pass(1, [[], [], []]) }),
      ],
      notJudged: 0,
    })
    expect(verdict.label).toBe('NO DIFFERENCE FOUND')
    expect(verdict.possible).toHaveLength(1)
    expect(verdict.possible[0]).toMatchObject({
      caseId: 'a1',
      criterion: 'grounding',
      outcome: 'weak',
    })
  })

  it.each([
    'too_few_pairs',
    'base_changed',
    'base_unreadable',
    'candidate_changed',
  ] as const)(
    "is CAN'T JUDGE when a flagged case was not rechecked: %s",
    (reason) => {
      const verdict = readVerdict({
        cases: [
          rechecked({
            first: [worse(), worse(), worse()],
            ...(reason === 'too_few_pairs'
              ? { second: [[]] }
              : { skipped: reason }),
          }),
        ],
        notJudged: 0,
      })
      expect(verdict.label).toBe("CAN'T JUDGE")
      expect(verdict.possible).toHaveLength(1)
    },
  )

  it("does not call a case over the re-check cap CAN'T JUDGE", () => {
    const verdict = readVerdict({
      cases: [
        rechecked({ first: [worse(), worse(), worse()], skipped: 'over_cap' }),
      ],
      notJudged: 0,
    })
    expect(verdict.label).toBe('NO DIFFERENCE FOUND')
    expect(verdict.possible[0]).toMatchObject({
      outcome: 'not_rechecked',
      reason: 'over_cap',
    })
  })

  it('is BETTER on a confirmed improvement and no regression', () => {
    const verdict = readVerdict({
      cases: [
        readCaseVerdict({
          caseId: 'a1',
          readings: pass(1, [better(), better(), better()]),
        }),
      ],
      notJudged: 0,
    })
    expect(verdict.label).toBe('BETTER')
    expect(verdict.possibleImprovements).toEqual([])
  })

  it('is NO DIFFERENCE FOUND with only possible improvements, and lists them', () => {
    const verdict = readVerdict({
      cases: [
        readCaseVerdict({
          caseId: 'a2',
          readings: pass(1, [better('tone'), better('tone'), []]),
        }),
        readCaseVerdict({
          caseId: 'a1',
          readings: pass(1, [better(), [], better()]),
        }),
      ],
      notJudged: 0,
    })
    expect(verdict.label).toBe('NO DIFFERENCE FOUND')
    expect(verdict.confirmed).toEqual([])
    expect(
      verdict.possibleImprovements.map(({ caseId, criterion }) => [
        caseId,
        criterion,
      ]),
    ).toEqual([
      ['a1', 'grounding'],
      ['a2', 'tone'],
    ])
    expect(verdict.possible).toEqual([])
  })

  it('is BETTER when one case holds an improvement in three and another in two', () => {
    const verdict = readVerdict({
      cases: [
        readCaseVerdict({
          caseId: 'a1',
          readings: pass(1, [better(), better(), better()]),
        }),
        readCaseVerdict({
          caseId: 'a2',
          readings: pass(1, [better('tone'), better('tone'), []]),
        }),
      ],
      notJudged: 0,
    })
    expect(verdict.label).toBe('BETTER')
    expect(verdict.possibleImprovements).toHaveLength(1)
  })

  it('is still WORSE when a possible improvement sits beside a confirmed regression', () => {
    const verdict = readVerdict({
      cases: [
        rechecked({
          first: [
            [...worse(), ...better('tone')],
            [...worse(), ...better('tone')],
            worse(),
          ],
          second: [worse(), worse(), worse()],
        }),
      ],
      notJudged: 0,
    })
    expect(verdict.label).toBe('WORSE')
    expect(verdict.possibleImprovements).toMatchObject([{ criterion: 'tone' }])
  })

  it('is NO DIFFERENCE FOUND when nothing was confirmed', () => {
    const verdict = readVerdict({
      cases: [readCaseVerdict({ caseId: 'a1', readings: [none, none, none] })],
      notJudged: 0,
    })
    expect(verdict.label).toBe('NO DIFFERENCE FOUND')
  })

  it('is WORSE for one lopsided case, with no significance test', () => {
    const verdict = readVerdict({
      cases: [
        rechecked({
          first: [worse(), worse(), worse()],
          second: [worse(), worse(), worse()],
        }),
      ],
      notJudged: 0,
    })
    expect(verdict.label).toBe('WORSE')
  })

  it("is CAN'T JUDGE when most pairs never reached the grader", () => {
    const verdict = readVerdict({
      cases: [
        readCaseVerdict({
          caseId: 'a1',
          readings: [reading(1, [change('specificity', 'better')])],
          notJudged: 2,
        }),
      ],
      notJudged: 2,
    })
    expect(verdict.label).toBe("CAN'T JUDGE")
  })

  it("is CAN'T JUDGE when no pair reached the grader at all", () => {
    const verdict = readVerdict({
      cases: [readCaseVerdict({ caseId: 'a1', readings: [], notJudged: 3 })],
      notJudged: 3,
    })
    expect(verdict.label).toBe("CAN'T JUDGE")
    expect(verdict.judged).toBe(0)
  })

  it("is CAN'T JUDGE when two judged attempts read an improvement and one pair was missed", () => {
    const verdict = readVerdict({
      cases: [
        readCaseVerdict({
          caseId: 'a1',
          readings: [
            reading(1, [change('specificity', 'better')]),
            reading(2, [change('specificity', 'better')]),
          ],
          notJudged: 1,
        }),
      ],
      notJudged: 1,
    })
    expect(verdict.label).toBe("CAN'T JUDGE")
    expect(verdict.confirmed).toEqual([])
    expect(verdict.cases[0]?.verdict).toBe('NO DIFFERENCE FOUND')
    expect(verdict.possibleImprovements[0]?.criterion).toBe('specificity')
  })

  it("is CAN'T JUDGE when one case has no judgments despite coverage elsewhere", () => {
    const verdict = readVerdict({
      cases: [
        readCaseVerdict({
          caseId: 'a1',
          readings: [none, reading(2), reading(3)],
        }),
        readCaseVerdict({ caseId: 'a2', readings: [], notJudged: 3 }),
      ],
      notJudged: 3,
    })
    expect(verdict.label).toBe("CAN'T JUDGE")
  })

  it("reports CAN'T JUDGE but keeps evidence of a regression another case confirmed", () => {
    // The regression is evidence, not a verdict for the incomplete suite.
    const verdict = readVerdict({
      cases: [
        rechecked({
          first: [worse(), worse(), []],
          second: [worse(), worse(), worse()],
        }),
        readCaseVerdict({
          caseId: 'a2',
          readings: pass(1, [[], []]),
          notJudged: 1,
        }),
      ],
      notJudged: 1,
    })
    expect(verdict.label).toBe("CAN'T JUDGE")
    expect(verdict.confirmed[0]?.direction).toBe('worse')
  })

  it('keeps a verdict when nothing was stopped', () => {
    const verdict = readVerdict({
      cases: [readCaseVerdict({ caseId: 'a1', readings: [none, none, none] })],
      notJudged: 0,
    })
    expect(verdict.label).toBe('NO DIFFERENCE FOUND')
    expect(verdict.stopped).toBeUndefined()
  })

  it.each(['WORSE', 'BETTER', 'NO DIFFERENCE FOUND'] as const)(
    "is CAN'T JUDGE and not %s when the run stopped",
    (label) => {
      const stopped = {
        side: 'grader' as const,
        caseId: 'a2',
        reason: "the grader's provider refused its credentials (401)",
      }
      const readings =
        label === 'WORSE'
          ? rechecked({
              first: [worse(), worse(), worse()],
              second: [worse(), worse(), worse()],
            })
          : label === 'BETTER'
            ? readCaseVerdict({
                caseId: 'a1',
                readings: pass(1, [better(), better(), better()]),
              })
            : readCaseVerdict({ caseId: 'a1', readings: [none, none, none] })
      const verdict = readVerdict({
        cases: [readings],
        notJudged: 0,
        stopped,
      })
      expect(verdict.label).toBe("CAN'T JUDGE")
      expect(verdict.stopped).toEqual(stopped)
      // What it managed to grade is still reported: the evidence is not thrown
      // away, it just no longer decides anything.
      expect(verdict.judged).toBe(label === 'WORSE' ? 6 : 3)
    },
  )

  it('names the case and criterion in the confirmed evidence', () => {
    const verdict = readVerdict({
      cases: [
        rechecked({
          caseId: 'a2-thin',
          first: [worse('disclosure'), worse('disclosure'), []],
          second: [
            worse('disclosure'),
            worse('disclosure'),
            worse('disclosure'),
          ],
        }),
      ],
      notJudged: 0,
    })
    expect(verdict.confirmed[0]).toMatchObject({
      caseId: 'a2-thin',
      criterion: 'disclosure',
      direction: 'worse',
    })
  })
})
