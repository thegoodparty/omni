import { describe, expect, it } from 'vitest'
import type { HandledValue } from './grade'
import {
  parseResults,
  renderConsistency,
  tallyConsistency,
} from './caseConsistencyCli'

type Reading = { base: HandledValue; candidate: HandledValue } | null

// One attempt as the reporter writes it: two grading orders, each with its own
// reading of both replies against the pass rule.
const attempt = (attemptNumber: number, first: Reading, second: Reading) => ({
  attempt: attemptNumber,
  changes: [],
  disagreements: [],
  orders: [
    {
      aArm: 'base',
      reasoning: 'Both replies answer the question.',
      handledWhen: first,
      changes: [],
    },
    {
      aArm: 'candidate',
      reasoning: 'Both replies answer the question.',
      handledWhen: second,
      changes: [],
    },
  ],
})

// The reporter's whole results file, extra fields included, so the schema is
// shown to read the real shape and not a trimmed one.
const resultsFile = (
  suite: string,
  cases: Array<{ case: string; attempts: ReturnType<typeof attempt>[] }>,
  arms = { base: ['a'.repeat(40)], candidate: ['a'.repeat(40)] },
): string =>
  JSON.stringify([
    {
      suite,
      label: 'NO DIFFERENCE FOUND',
      arms,
      verdict: {
        label: 'NO DIFFERENCE FOUND',
        confirmed: [],
        possible: [],
        cases: cases.map(({ case: caseId }) => ({ caseId })),
      },
      cases,
      notJudged: [],
      notJudgedBy: { base: 0, candidate: 0, grader: 0, notRun: 0 },
    },
  ])

const both = (value: HandledValue): Reading => ({
  base: value,
  candidate: value,
})

const tally = (...files: string[]) =>
  tallyConsistency(
    files.map((text, index) => parseResults(text, `file-${index}`)),
  )

describe('a reply reads as the value both grading orders agree on', () => {
  it('counts yes, partly and no per reply, and mixed when the orders differ', () => {
    const [row] = tally(
      resultsFile('campaign_assistant', [
        {
          case: 'sources-cited',
          attempts: [
            attempt(1, both('yes'), both('yes')),
            attempt(
              2,
              { base: 'partly', candidate: 'no' },
              { base: 'partly', candidate: 'no' },
            ),
            attempt(
              3,
              { base: 'yes', candidate: 'no' },
              { base: 'partly', candidate: 'no' },
            ),
          ],
        },
      ]),
    )
    expect(row).toEqual({
      suite: 'campaign_assistant',
      caseId: 'sources-cited',
      attempts: 3,
      passRule: true,
      replies: 6,
      met: 2,
      partly: 1,
      notMet: 2,
      mixed: 1,
    })
  })

  it('reads re-check attempts too', () => {
    const [row] = tally(
      resultsFile('campaign_assistant', [
        {
          case: 'sources-cited',
          attempts: [1, 2, 3, 4, 5, 6].map((n) =>
            attempt(n, both('no'), both('no')),
          ),
        },
      ]),
    )
    expect(row?.replies).toBe(12)
    expect(row?.notMet).toBe(12)
  })
})

describe('reading many results files', () => {
  it('adds up one case across files and skips cases the run did not select', () => {
    const run = (value: HandledValue) =>
      resultsFile('campaign_assistant', [
        { case: 'unselected', attempts: [] },
        {
          case: 'sources-cited',
          attempts: [1, 2, 3].map((n) => attempt(n, both(value), both(value))),
        },
      ])
    const rows = tally(run('yes'), run('no'))
    expect(rows.map(({ caseId }) => caseId)).toEqual(['sources-cited'])
    expect(rows[0]).toMatchObject({ replies: 12, met: 6, notMet: 6 })
  })

  it('keeps the same case id in two suites apart', () => {
    const file = (suite: string) =>
      resultsFile(suite, [
        { case: 'control', attempts: [attempt(1, both('yes'), both('yes'))] },
      ])
    expect(
      tally(file('chief_of_staff'), file('campaign_assistant')).map(
        ({ suite }) => suite,
      ),
    ).toEqual(['campaign_assistant', 'chief_of_staff'])
  })

  it('names the file it cannot read', () => {
    expect(() =>
      parseResults('[{"suite": 1}]', 'run-01.verdicts.json'),
    ).toThrow('run-01.verdicts.json is not a judge results file')
  })

  it('names the file that is not JSON', () => {
    expect(() => parseResults('{"suite":', 'guard-results.json')).toThrow(
      'guard-results.json is not JSON',
    )
  })
})

describe('arms on different code', () => {
  // A guard run: dev on base, the PR preview on candidate. Pooled, a clean
  // regression would read as an assistant that meets the rule half the time.
  const regression = [1, 2, 3, 4, 5, 6].map((n) =>
    attempt(
      n,
      { base: 'yes', candidate: 'no' },
      { base: 'yes', candidate: 'no' },
    ),
  )

  it('counts only the base replies', () => {
    const [row] = tally(
      resultsFile(
        'ordinance_flow',
        [{ case: 'off-topic', attempts: regression }],
        {
          base: ['a'.repeat(40)],
          candidate: ['b'.repeat(40)],
        },
      ),
    )
    expect(row).toMatchObject({ replies: 6, met: 6, notMet: 0, mixed: 0 })
  })

  it('counts only the base replies when a commit was not read', () => {
    const [row] = tally(
      resultsFile(
        'ordinance_flow',
        [{ case: 'off-topic', attempts: regression }],
        {
          base: [],
          candidate: [],
        },
      ),
    )
    expect(row).toMatchObject({ replies: 6, met: 6 })
  })

  it('counts only the base replies when neither arm could be read', () => {
    const [row] = tally(
      resultsFile(
        'ordinance_flow',
        [{ case: 'off-topic', attempts: regression }],
        {
          base: ['unreadable'],
          candidate: ['unreadable'],
        },
      ),
    )
    expect(row).toMatchObject({ replies: 6, met: 6 })
  })

  it('pools both arms when they served the same commits', () => {
    const [row] = tally(
      resultsFile('ordinance_flow', [
        { case: 'off-topic', attempts: regression },
      ]),
    )
    expect(row).toMatchObject({ replies: 12, met: 6, notMet: 6 })
  })
})

describe('the order surfaces the cases the assistant fails', () => {
  const rows = tally(
    resultsFile('campaign_assistant', [
      {
        case: 'always-met',
        attempts: [1, 2, 3].map((n) => attempt(n, both('yes'), both('yes'))),
      },
      {
        case: 'half-met',
        attempts: [1, 2, 3].map((n) =>
          attempt(
            n,
            { base: 'yes', candidate: 'no' },
            { base: 'yes', candidate: 'no' },
          ),
        ),
      },
      {
        case: 'never-met-partly',
        attempts: [1, 2, 3].map((n) =>
          attempt(n, both('partly'), both('partly')),
        ),
      },
      {
        case: 'never-met',
        attempts: [1, 2, 3].map((n) => attempt(n, both('no'), both('no'))),
      },
      {
        case: 'mostly-met',
        attempts: [
          attempt(1, both('yes'), both('yes')),
          attempt(2, both('yes'), both('yes')),
          attempt(
            3,
            { base: 'yes', candidate: 'partly' },
            { base: 'yes', candidate: 'yes' },
          ),
        ],
      },
      {
        case: 'control',
        attempts: [1, 2, 3].map((n) => attempt(n, null, null)),
      },
    ]),
  )

  it('puts never met first, then met some of the time, then always met', () => {
    expect(
      rows.filter(({ passRule }) => passRule).map(({ caseId }) => caseId),
    ).toEqual([
      'never-met',
      'never-met-partly',
      'half-met',
      'mostly-met',
      'always-met',
    ])
  })

  it('lists a case with no pass rule on its own, not as never met', () => {
    const markdown = renderConsistency(rows, 3)
    const [table, noRule] = markdown.split('### No pass rule')
    expect(table).not.toContain('control')
    expect(noRule).toContain('| campaign_assistant | control | 3 |')
    expect(table).toContain(
      '| campaign_assistant | never-met | 6 | 0 | 0 | 6 | 0 |',
    )
    expect(table).toContain(
      '| campaign_assistant | mostly-met | 6 | 5 | 0 | 0 | 1 |',
    )
    expect(markdown).toContain('Read from 3 results files.')
    expect(markdown).toContain('lowest first')
  })
})
