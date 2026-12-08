import { describe, expect, it } from 'vitest'
import { UNREADABLE } from '../armVersion'
import {
  caseReport,
  caseVerdict,
  EXTRA_RUNS,
  renderMarkdown,
  REQUIRED_RUNS,
  shouldRunAgain,
  stabilityReport,
  StabilityReportSchema,
  tallyOf,
  whyNotCounted,
  type StabilityRun,
  type VerdictRow,
} from './stability'

const row = (overrides: Partial<VerdictRow> = {}): VerdictRow => ({
  suite: 'chief_of_staff',
  label: 'NO DIFFERENCE FOUND',
  arms: { base: ['aaaaaaa1'], candidate: ['bbbbbbb1'] },
  possible: 0,
  ...overrides,
})

const run = (
  n: number,
  label: string | null = 'NO DIFFERENCE FOUND',
  overrides: Partial<StabilityRun> = {},
): StabilityRun => ({
  run: n,
  label,
  possible: 0,
  counted: true,
  base: ['aaaaaaa1'],
  candidate: ['bbbbbbb1'],
  reasons: [],
  improvements: [],
  ...overrides,
})

const better = (n: number, pairs: number[]): StabilityRun =>
  run(n, 'BETTER', {
    improvements: pairs.map((count, index) => ({
      criterion: `criterion ${index + 1}`,
      pairs: count,
    })),
    reasons: ['Improvement on criterion 1, attempts 1, 3: clearer next step'],
  })

const ties = (count: number, from = 1): StabilityRun[] =>
  Array.from({ length: count }, (_, index) => run(from + index))

const notCounted = (n: number, note = "CAN'T JUDGE"): StabilityRun =>
  run(n, "CAN'T JUDGE", { counted: false, note })

describe('whyNotCounted', () => {
  it('counts a tie, a regression and an improvement on steady arms', () => {
    for (const label of ['NO DIFFERENCE FOUND', 'WORSE', 'BETTER'])
      expect(
        whyNotCounted({
          row: row({ label }),
          caseRan: true,
          armsAgree: 'same',
        }),
      ).toBeUndefined()
  })

  it("does not count CAN'T JUDGE or VOID", () => {
    expect(
      whyNotCounted({
        row: row({ label: "CAN'T JUDGE" }),
        caseRan: true,
        armsAgree: 'same',
      }),
    ).toBe("CAN'T JUDGE")
    expect(
      whyNotCounted({
        row: row({ label: 'VOID' }),
        caseRan: true,
        armsAgree: 'same',
      }),
    ).toBe('VOID')
  })

  it('does not count a run with no verdict or whose case never ran', () => {
    expect(
      whyNotCounted({ row: undefined, caseRan: false, armsAgree: 'same' }),
    ).toBe('the run wrote no verdict')
    expect(
      whyNotCounted({ row: row(), caseRan: false, armsAgree: 'same' }),
    ).toBe('the case did not run on its own')
  })

  it('does not count a run where either arm served two commits', () => {
    expect(
      whyNotCounted({
        row: row({
          arms: { base: ['aaaaaaa1', 'ccccccc1'], candidate: ['b'] },
        }),
        caseRan: true,
        armsAgree: 'same',
      }),
    ).toBe('the base changed mid-run: aaaaaaa → ccccccc')
    expect(
      whyNotCounted({
        row: row({
          arms: { base: ['a'], candidate: ['bbbbbbb1', 'ddddddd1'] },
        }),
        caseRan: true,
        armsAgree: 'same',
      }),
    ).toBe('the candidate changed mid-run: bbbbbbb → ddddddd')
  })

  it('reads an unreadable reading as a restart, not a second commit', () => {
    expect(
      whyNotCounted({
        row: row({
          arms: { base: ['aaaaaaa1', UNREADABLE], candidate: ['b'] },
        }),
        caseRan: true,
        armsAgree: 'same',
      }),
    ).toBeUndefined()
    expect(
      whyNotCounted({
        row: row({ arms: { base: [UNREADABLE], candidate: ['b'] } }),
        caseRan: true,
        armsAgree: 'same',
      }),
    ).toBe('the base commit was never read')
  })

  it('does not count arms that differ, or that could not be compared', () => {
    expect(
      whyNotCounted({ row: row(), caseRan: true, armsAgree: 'differs' }),
    ).toBe('the base and candidate served different code for this suite')
    expect(
      whyNotCounted({ row: row(), caseRan: true, armsAgree: 'unknown' }),
    ).toBe('could not compare the base and candidate commits')
  })
})

describe('caseVerdict', () => {
  it('is stable after ten counted ties', () => {
    expect(caseVerdict(ties(REQUIRED_RUNS))).toBe('stable')
  })

  it('ignores runs that were not counted', () => {
    expect(
      caseVerdict([notCounted(1), ...ties(REQUIRED_RUNS, 2), notCounted(12)]),
    ).toBe('stable')
  })

  it('is flaky on one counted WORSE or BETTER', () => {
    expect(caseVerdict([...ties(9), run(10, 'WORSE')])).toBe('flaky')
    expect(caseVerdict([better(1, [3])])).toBe('flaky')
  })

  it('is flaky on a BETTER that held in all 3 first-pass pairs', () => {
    expect(caseVerdict([...ties(9), better(10, [3])])).toBe('flaky')
    expect(caseVerdict([better(1, [2, 3])])).toBe('flaky')
  })

  it('does not hold a BETTER seen in only 2 of 3 pairs against the case', () => {
    expect(caseVerdict([...ties(9), better(10, [2])])).toBe('stable')
    expect(caseVerdict([better(1, [2, 2]), ...ties(9, 2)])).toBe('stable')
    expect(caseVerdict([...ties(8), better(9, [2])])).toBe('unchecked')
  })

  it('reads a BETTER with no improvement recorded as held', () => {
    expect(caseVerdict([run(1, 'BETTER')])).toBe('flaky')
  })

  it('is flaky on a WORSE whatever its improvements', () => {
    expect(
      caseVerdict([
        run(1, 'WORSE', {
          improvements: [{ criterion: 'tone', pairs: 2 }],
        }),
      ]),
    ).toBe('flaky')
    expect(
      caseVerdict([
        ...ties(9),
        run(10, 'WORSE', { improvements: [], possible: 1 }),
      ]),
    ).toBe('flaky')
  })

  it('is stable on ten ties even when some carried a possible regression', () => {
    expect(
      caseVerdict([
        ...ties(9),
        run(10, 'NO DIFFERENCE FOUND', { possible: 2 }),
      ]),
    ).toBe('stable')
    expect(
      caseVerdict([...ties(8), run(9, 'NO DIFFERENCE FOUND', { possible: 1 })]),
    ).toBe('unchecked')
  })

  it('never reads a run that was not counted, whatever its label', () => {
    expect(
      caseVerdict([
        ...ties(REQUIRED_RUNS),
        run(11, 'WORSE', { counted: false, note: 'the base changed mid-run' }),
      ]),
    ).toBe('stable')
  })

  it('is unchecked short of ten counted runs', () => {
    expect(caseVerdict(ties(9))).toBe('unchecked')
    expect(caseVerdict([])).toBe('unchecked')
  })

  it('honours a smaller required count', () => {
    expect(caseVerdict(ties(2), 2)).toBe('stable')
  })
})

describe('shouldRunAgain', () => {
  it('runs until ten counted runs, then stops', () => {
    expect(shouldRunAgain([])).toBe(true)
    expect(shouldRunAgain(ties(9))).toBe(true)
    expect(shouldRunAgain(ties(10))).toBe(false)
  })

  it('stops a case as soon as it is flaky', () => {
    expect(shouldRunAgain([run(1, 'WORSE')])).toBe(false)
    expect(shouldRunAgain([better(1, [3])])).toBe(false)
  })

  it('keeps going past a BETTER seen in only 2 of 3 pairs', () => {
    expect(shouldRunAgain([better(1, [2])])).toBe(true)
    expect(shouldRunAgain([better(1, [2]), ...ties(9, 2)])).toBe(false)
  })

  it('allows five runs that were not counted, and no more', () => {
    const missed = Array.from({ length: EXTRA_RUNS }, (_, i) =>
      notCounted(i + 1),
    )
    expect(shouldRunAgain([...missed, ...ties(9, EXTRA_RUNS + 1)])).toBe(true)
    expect(shouldRunAgain([...missed, notCounted(6)])).toBe(false)
  })

  it('stops once the count can no longer be reached', () => {
    expect(
      shouldRunAgain([
        ...ties(3),
        ...Array.from({ length: 6 }, (_, i) => notCounted(4 + i)),
      ]),
    ).toBe(false)
  })
})

describe('tallyOf', () => {
  it('counts labels of counted runs and says what was left out', () => {
    expect(
      tallyOf([
        ...ties(8),
        run(9, 'WORSE'),
        run(10, 'BETTER'),
        run(11, 'NO DIFFERENCE FOUND', { possible: 2 }),
        notCounted(12),
      ]),
    ).toBe(
      '9 NO DIFFERENCE FOUND, 1 WORSE, 1 BETTER; 1 with a possible regression; 1 not counted',
    )
    expect(tallyOf([])).toBe('no counted runs')
  })

  it('reports a BETTER seen in only 2 of 3 pairs', () => {
    expect(tallyOf([...ties(9), better(10, [2])])).toBe(
      '9 NO DIFFERENCE FOUND, 1 BETTER; 1 with an improvement seen in 2 of 3 pairs, not counted against the case',
    )
  })
})

describe('caseReport and renderMarkdown', () => {
  it('says why a case is flaky and prints the grader reason in a fence', () => {
    const report = caseReport({
      suite: 'chief_of_staff',
      caseId: 'new-case',
      runs: [
        ...ties(2),
        run(3, 'WORSE', { reasons: ['worse on accuracy: `quoted` @someone'] }),
      ],
    })
    expect(report.verdict).toBe('flaky')
    expect(report.why).toBe('Run 3 read WORSE on identical code.')
    const markdown = renderMarkdown(stabilityReport([report]))
    expect(markdown).toContain(
      '| `chief_of_staff` | `new-case` | flaky | 2 NO DIFFERENCE FOUND, 1 WORSE |',
    )
    expect(markdown).toContain(
      "```text\nworse on accuracy: 'quoted' @someone\n```",
    )
  })

  it('shows a BETTER seen in only 2 of 3 pairs on a stable case', () => {
    const report = caseReport({
      suite: 'campaign_assistant',
      caseId: 'door-knocking',
      runs: [...ties(3), better(4, [2]), ...ties(6, 5)],
    })
    expect(report.verdict).toBe('stable')
    expect(report.why).toBe(
      '9 of 10 counted runs read NO DIFFERENCE FOUND. 1 read BETTER on an improvement seen in 2 of 3 pairs, not counted against the case.',
    )
    const summary = stabilityReport([report])
    expect(summary.passed).toBe(true)
    expect(
      StabilityReportSchema.parse(JSON.parse(JSON.stringify(summary))),
    ).toEqual(summary)
    expect(summary.cases[0]?.runs[3]?.improvements).toEqual([
      { criterion: 'criterion 1', pairs: 2 },
    ])
    expect(renderMarkdown(summary)).toBe(
      [
        '## Case stability',
        '',
        'A new case joins its suite once it reads NO DIFFERENCE FOUND on identical code 10 times.',
        '',
        '| Suite | Case | Verdict | Runs |',
        '| --- | --- | --- | --- |',
        '| `campaign_assistant` | `door-knocking` | stable | 9 NO DIFFERENCE FOUND, 1 BETTER; 1 with an improvement seen in 2 of 3 pairs, not counted against the case |',
        '',
        '### `campaign_assistant` > `door-knocking`: stable',
        '',
        '9 of 10 counted runs read NO DIFFERENCE FOUND. 1 read BETTER on an improvement seen in 2 of 3 pairs, not counted against the case.',
        '',
        'Run 4: BETTER, improvement seen in 2 of 3 pairs, not counted against the case',
        '',
        '```text',
        'Improvement on criterion 1, attempts 1, 3: clearer next step',
        '```',
        '',
      ].join('\n'),
    )
  })

  it('says a BETTER that held in all 3 pairs made the case flaky', () => {
    const report = caseReport({
      suite: 'campaign_assistant',
      caseId: 'door-knocking',
      runs: [...ties(3), better(4, [3])],
    })
    expect(report.verdict).toBe('flaky')
    expect(report.why).toBe('Run 4 read BETTER on identical code.')
    expect(renderMarkdown(stabilityReport([report]))).toContain(
      'Run 4: BETTER\n',
    )
  })

  it('names the stop reason for a case that was given up on', () => {
    const report = caseReport({
      suite: 'campaign_assistant',
      caseId: 'other',
      runs: [],
      stopped: 'dev and the preview differ under the suite',
    })
    expect(report.verdict).toBe('unchecked')
    expect(report.why).toBe(
      'Stopped: dev and the preview differ under the suite.',
    )
  })

  it('passes only when every case is stable, and parses back', () => {
    const stable = caseReport({
      suite: 'chief_of_staff',
      caseId: 'a',
      runs: ties(REQUIRED_RUNS),
    })
    const unchecked = caseReport({
      suite: 'chief_of_staff',
      caseId: 'b',
      runs: ties(4),
    })
    expect(stabilityReport([stable]).passed).toBe(true)
    const report = stabilityReport([stable, unchecked])
    expect(report.passed).toBe(false)
    expect(unchecked.why).toBe('4 counted runs of the 10 needed after 4 runs.')
    expect(
      StabilityReportSchema.parse(JSON.parse(JSON.stringify(report))),
    ).toEqual(report)
  })

  it('passes an empty change with a note', () => {
    const report = stabilityReport([])
    expect(report.passed).toBe(true)
    expect(renderMarkdown(report)).toContain('No new cases in this change')
  })
})
