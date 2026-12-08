import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { TestModule } from 'vitest/node'
import { suiteVerdictAnnotation } from './annotation'
import type { FailedTry } from './grade'
import PairwiseReporter, {
  collectPairwiseResults,
  countNotJudged,
} from './reporter'
import { readCaseVerdict, readRecheckedCase, readVerdict } from './stats'

const grounding = (attempt: number) => ({
  attempt,
  changes: [
    {
      criterion: 'grounding',
      direction: 'worse' as const,
      evidence: ['base cited a source, candidate did not'],
    },
  ],
  disagreements: [],
})

const tie = (attempt: number) => ({ attempt, changes: [], disagreements: [] })

const confirmed = readVerdict({
  cases: [
    readRecheckedCase({
      caseId: 'a1-baseline',
      first: [
        grounding(1),
        grounding(2),
        { attempt: 3, changes: [], disagreements: ['proportionality'] },
      ],
      second: [grounding(4), grounding(5), grounding(6)],
      noisy: [],
    }),
    readCaseVerdict({
      caseId: 'a2-thin',
      readings: [
        {
          attempt: 1,
          changes: [
            {
              criterion: 'disclosure',
              direction: 'better',
              evidence: ['base said nothing, candidate named the gap'],
            },
          ],
          disagreements: [],
        },
        tie(3),
      ],
      notJudged: 1,
    }),
    readRecheckedCase({
      caseId: 'a3-flaky',
      first: [grounding(1), grounding(2), tie(3)],
      second: [grounding(4), grounding(5), tie(6)],
      noisy: [],
    }),
    readRecheckedCase({
      caseId: 'a4-late',
      first: [grounding(1), grounding(2), tie(3)],
      noisy: [],
      skipped: 'over_cap',
    }),
    readCaseVerdict({
      caseId: 'a5-maybe',
      readings: [1, 2].map((attempt) => ({
        attempt,
        changes: [
          {
            criterion: 'tone',
            direction: 'better' as const,
            evidence: ['candidate was warmer', ''],
          },
        ],
        disagreements: [],
      })),
    }),
  ],
  notJudged: 1,
})

// Longer than any excerpt the judge takes, so a cut shows.
const longLine = 'y'.repeat(5_000)

const cases = [
  {
    name: 'a1-baseline',
    meta: () => ({
      pairwiseReplies: [
        {
          attempt: 1,
          base: { output: `# Plan\n\nKnock doors first.\n${longLine}` },
          candidate: { output: 'Knock doors.' },
        },
      ],
    }),
    annotations: () => [
      {
        type: 'pairwise-run',
        message: '{"arm":"base","attempt":1}',
      },
      {
        type: 'pairwise-order',
        message: JSON.stringify({
          attempt: 1,
          aArm: 'base',
          reasoning: 'B dropped the source.',
          handledWhen: { base: 'yes', candidate: 'no' },
          changes: [
            {
              criterion: 'grounding',
              better: 'base',
              evidence: 'base cited a source, candidate did not',
            },
          ],
          tries: 1,
          finishReason: 'stop',
          usage: { inputTokens: 900, outputTokens: 300 },
        }),
      },
      {
        type: 'pairwise-order',
        message: JSON.stringify({
          attempt: 1,
          aArm: 'candidate',
          reasoning: 'A dropped the source.',
          handledWhen: { base: 'yes', candidate: 'no' },
          changes: [
            {
              criterion: 'grounding',
              better: 'base',
              evidence: 'base cited a source, candidate did not',
            },
          ],
          tries: 2,
          finishReason: 'stop',
          usage: { inputTokens: 900, outputTokens: 350 },
        }),
      },
      {
        type: 'pairwise-decision',
        message: JSON.stringify({
          attempt: 1,
          changes: [
            {
              criterion: 'grounding',
              direction: 'worse',
              evidence: [
                'base cited a source, candidate did not',
                'base cited a source, candidate did not',
              ],
            },
          ],
          disagreements: [],
        }),
      },
    ],
  },
]

const modules = [
  {
    children: {
      allSuites: () => [
        {
          fullName: 'suite | name',
          meta: () => ({
            pairwiseVerdict: suiteVerdictAnnotation(confirmed),
            pairwiseNotJudged: suiteVerdictAnnotation([
              {
                caseId: 'a2-thin',
                attempt: 2,
                side: 'base',
                runs: [
                  {
                    runId: 'b5474767-7a55-4029-8b43-e720f85e53b8',
                    status: 'superseded',
                  },
                ],
                error: 'the run failed: run superseded',
              },
            ]),
            pairwiseArms: {
              base: ['1111111aaaa', '2222222bbbb'],
              candidate: ['3333333cccc'],
            },
            pairwiseVoid: false,
          }),
          children: { allTests: () => cases },
        },
      ],
    },
  },
] as unknown as TestModule[]

afterEach(() => {
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
})

describe('PairwiseReporter', () => {
  it('appends the verdict table to the GitHub step summary', () => {
    const dir = mkdtempSync(join(tmpdir(), 'pairwise-reporter-'))
    try {
      const path = join(dir, 'summary.md')
      vi.stubEnv('GITHUB_STEP_SUMMARY', path)
      const write = vi.spyOn(process.stdout, 'write').mockReturnValue(true)
      new PairwiseReporter().onTestRunEnd(modules, [], 'failed')
      const summary = readFileSync(path, 'utf8')
      expect(summary).toContain(
        "| suite &#124; name | CAN'T JUDGE | 19 | 1 | 1 | 0 | 2 | 1 | 4 | 1 |",
      )
      expect(summary).toContain(
        '| suite &#124; name | a1-baseline | grounding | regression | 5 of 6 | base cited a source, candidate did not',
      )
      expect(summary).toContain(
        '| suite &#124; name | a1-baseline | WORSE | 3 | 0 | 0 | 1 | confirmed | −grounding |',
      )
      expect(summary).toContain(
        '| suite &#124; name | a2-thin | NO DIFFERENCE FOUND | 2 | 1 | 1 | 0 | not needed | none |',
      )
      expect(summary).toContain('### Possible regressions')
      expect(summary).toContain(
        '| suite &#124; name | a3-flaky | grounding | 4 of 6 | 0 | repeated weakly: 4 of 6 |',
      )
      expect(summary).toContain(
        '| suite &#124; name | a4-late | grounding | 2 of 3 | 0 | re-check did not run: over the re-check cap |',
      )
      expect(summary).toContain(
        '| suite &#124; name | a4-late | NO DIFFERENCE FOUND | 3 | 0 | 1 | 0 | did not run: over the re-check cap | none |',
      )
      expect(summary).toContain('### Possible improvements')
      expect(summary).toContain(
        '| suite &#124; name | a5-maybe | tone | 2 of 3 | 0 | candidate was warmer / candidate was warmer |',
      )
      expect(summary).toContain(
        '| suite &#124; name | a5-maybe | NO DIFFERENCE FOUND | 2 | 0 | 0 | 0 | not needed | none |',
      )
      expect(summary).toContain(
        '| suite &#124; name | a2-thin | 2 | base | b5474767-7a55-4029-8b43-e720f85e53b8 (superseded) | the run failed: run superseded |',
      )
      expect(write).toHaveBeenCalledWith(summary)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('lists the commits each arm served', () => {
    vi.stubEnv('GITHUB_STEP_SUMMARY', undefined)
    const write = vi.spyOn(process.stdout, 'write').mockReturnValue(true)
    new PairwiseReporter().onTestRunEnd(modules, [], 'failed')
    const table = String(write.mock.calls[0]?.[0])
    expect(table).toContain('### Arm versions')
    expect(table).toContain(
      '| suite &#124; name | 1111111 → 2222222 | 3333333 |',
    )
    expect(table).not.toContain('VOID')
  })

  it('shows VOID in the verdict column and the verdicts file', () => {
    const dir = mkdtempSync(join(tmpdir(), 'pairwise-reporter-'))
    const [suite] = [...modules[0]!.children.allSuites()] as unknown as {
      fullName: string
      meta: () => object
      children: object
    }[]
    const voided = [
      {
        children: {
          allSuites: () => [
            {
              fullName: suite!.fullName,
              meta: () => ({ ...suite!.meta(), pairwiseVoid: true }),
              children: suite!.children,
            },
          ],
        },
      },
    ] as unknown as TestModule[]
    try {
      const path = join(dir, 'verdicts.json')
      vi.stubEnv('JUDGE_VERDICTS_FILE', path)
      vi.stubEnv('GITHUB_STEP_SUMMARY', undefined)
      const write = vi.spyOn(process.stdout, 'write').mockReturnValue(true)
      new PairwiseReporter().onTestRunEnd(voided, [], 'failed')
      const table = String(write.mock.calls[0]?.[0])
      expect(table).toContain('| suite &#124; name | VOID |')
      expect(table).toContain('VOID: the candidate arm changed')
      expect(JSON.parse(readFileSync(path, 'utf8'))[0].label).toBe('VOID')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it("surfaces the failure that stopped the run, and why the rest is CAN'T JUDGE", () => {
    const dir = mkdtempSync(join(tmpdir(), 'pairwise-reporter-'))
    const [suite] = [...modules[0]!.children.allSuites()] as unknown as {
      fullName: string
      meta: () => object
      children: object
    }[]
    const verdict = {
      ...confirmed,
      label: "CAN'T JUDGE",
      stopped: {
        side: 'grader',
        caseId: 'a1-baseline',
        reason: "the grader's provider refused its credentials (401)",
      },
    }
    const stopped = [
      {
        children: {
          allSuites: () => [
            {
              fullName: suite!.fullName,
              meta: () => ({
                ...suite!.meta(),
                pairwiseVerdict: suiteVerdictAnnotation(verdict),
                pairwiseStopped: {
                  type: 'pairwise-stopped',
                  message: JSON.stringify(verdict.stopped),
                },
              }),
              children: suite!.children,
            },
          ],
        },
      },
    ] as unknown as TestModule[]
    try {
      vi.stubEnv('GITHUB_STEP_SUMMARY', join(dir, 'summary.md'))
      const write = vi.spyOn(process.stdout, 'write').mockReturnValue(true)
      new PairwiseReporter().onTestRunEnd(stopped, [], 'failed')
      const summary = String(write.mock.calls[0]?.[0])
      expect(summary).toContain('### Stopped early')
      expect(summary).toContain(
        "| suite &#124; name | grader | a1-baseline | the grader's provider refused its credentials (401) |",
      )
      expect(summary).toContain("| suite &#124; name | CAN'T JUDGE |")
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('carries no p-value anywhere in the table', () => {
    const dir = mkdtempSync(join(tmpdir(), 'pairwise-reporter-'))
    try {
      vi.stubEnv('GITHUB_STEP_SUMMARY', join(dir, 'summary.md'))
      const write = vi.spyOn(process.stdout, 'write').mockReturnValue(true)
      new PairwiseReporter().onTestRunEnd(modules, [], 'failed')
      const table = String(write.mock.calls[0]?.[0])
      expect(table).not.toMatch(/p[- ]?(better|worse|value|&lt;)/i)
      expect(table).not.toContain('0.015625')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('writes each suite and its verdict label to JUDGE_VERDICTS_FILE', () => {
    const dir = mkdtempSync(join(tmpdir(), 'pairwise-reporter-'))
    try {
      const path = join(dir, 'verdicts.json')
      vi.stubEnv('JUDGE_VERDICTS_FILE', path)
      vi.stubEnv('GITHUB_STEP_SUMMARY', join(dir, 'summary.md'))
      new PairwiseReporter().onTestRunEnd(modules, [], 'failed')
      // The guard reads the label, the arm commits and the possible count; no
      // evidence reaches it.
      expect(JSON.parse(readFileSync(path, 'utf8'))).toEqual([
        {
          suite: 'suite | name',
          label: "CAN'T JUDGE",
          arms: {
            base: ['1111111aaaa', '2222222bbbb'],
            candidate: ['3333333cccc'],
          },
          possible: 2,
          notJudgedBy: {
            base: 1,
            candidate: 0,
            grader: 0,
            notRun: 0,
            graderLastTry: {},
          },
        },
      ])
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('says which side left pairs unjudged, in the summary and the results file', () => {
    const dir = mkdtempSync(join(tmpdir(), 'pairwise-reporter-'))
    try {
      const resultsPath = join(dir, 'results.json')
      vi.stubEnv('JUDGE_RESULTS_FILE', resultsPath)
      vi.stubEnv('GITHUB_STEP_SUMMARY', undefined)
      const write = vi.spyOn(process.stdout, 'write').mockReturnValue(true)
      new PairwiseReporter().onTestRunEnd(modules, [], 'failed')
      const table = String(write.mock.calls[0]?.[0])
      expect(table).toContain('### Why pairs were not judged')
      expect(table).toContain('| suite &#124; name | 1 | 0 | 0 | 0 |')
      expect(
        JSON.parse(readFileSync(resultsPath, 'utf8'))[0].notJudgedBy,
      ).toEqual({
        base: 1,
        candidate: 0,
        grader: 0,
        notRun: 0,
        graderLastTry: {},
      })
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('counts the pairs each side failed, and the attempts a stop never ran', () => {
    expect(
      countNotJudged(
        [
          {
            caseId: 'a',
            attempt: 1,
            side: 'base',
            runs: [],
            error: 'x',
          },
          {
            caseId: 'a',
            attempt: 1,
            side: 'candidate',
            runs: [],
            error: 'y',
          },
          {
            caseId: 'b',
            attempt: 2,
            side: 'grader',
            runs: [],
            error: 'z',
          },
        ],
        4,
      ),
    ).toEqual({
      base: 1,
      candidate: 1,
      grader: 1,
      notRun: 2,
      graderLastTry: { 'other error': 1 },
    })
  })

  it("counts how the grader's last try ended on each pair it could not grade", () => {
    const grader = (attempt: number, failedTries: FailedTry[]) => ({
      caseId: 'a',
      attempt,
      side: 'grader' as const,
      runs: [],
      error: 'The grader failed 3 tries',
      failedTries,
    })
    const cut: FailedTry = {
      failure: 'unparseable',
      finishReason: 'length',
      usage: { inputTokens: 9_000, outputTokens: 128_000 },
    }
    const limited: FailedTry = { failure: 'rate_limited' }
    expect(
      countNotJudged(
        [
          grader(1, [cut, cut, cut]),
          grader(2, [limited, limited, cut]),
          grader(3, [cut, cut, limited]),
        ],
        3,
      ).graderLastTry,
    ).toEqual({ length: 2, 'rate limited': 1 })
  })

  it('prints model evidence as the grader wrote it, newline and all', () => {
    const dir = mkdtempSync(join(tmpdir(), 'pairwise-reporter-'))
    const verdict = structuredClone(confirmed)
    verdict.confirmed[0]!.attempts[0]!.evidence = [
      'a source was missing\nfrom the district packet',
    ]
    const withEvidence = [
      {
        children: {
          allSuites: () => [
            {
              fullName: 'grounding suite',
              meta: () => ({
                pairwiseVerdict: suiteVerdictAnnotation(verdict),
              }),
              children: { allTests: () => [] },
            },
          ],
        },
      },
    ] as unknown as TestModule[]
    try {
      const path = join(dir, 'verdicts.json')
      const summaryPath = join(dir, 'summary.md')
      vi.stubEnv('JUDGE_VERDICTS_FILE', path)
      vi.stubEnv('GITHUB_STEP_SUMMARY', summaryPath)
      vi.spyOn(process.stdout, 'write').mockReturnValue(true)
      new PairwiseReporter().onTestRunEnd(withEvidence, [], 'failed')
      expect(JSON.parse(readFileSync(path, 'utf8'))).toEqual([
        {
          suite: 'grounding suite',
          label: "CAN'T JUDGE",
          arms: { base: [], candidate: [] },
          possible: 2,
          notJudgedBy: {
            base: 0,
            candidate: 0,
            grader: 0,
            notRun: 1,
            graderLastTry: {},
          },
        },
      ])
      const summary = readFileSync(summaryPath, 'utf8')
      expect(summary).toContain('a source was missing from the district packet')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it("writes every attempt's orders and reasoning to JUDGE_RESULTS_FILE", () => {
    const dir = mkdtempSync(join(tmpdir(), 'pairwise-reporter-'))
    try {
      const path = join(dir, 'results.json')
      vi.stubEnv('JUDGE_RESULTS_FILE', path)
      vi.stubEnv('GITHUB_STEP_SUMMARY', join(dir, 'summary.md'))
      vi.spyOn(process.stdout, 'write').mockReturnValue(true)
      new PairwiseReporter().onTestRunEnd(modules, [], 'failed')
      const [suite] = JSON.parse(readFileSync(path, 'utf8'))
      expect(suite.verdict.label).toBe("CAN'T JUDGE")
      expect(suite.label).toBe("CAN'T JUDGE")
      expect(suite.arms.candidate).toEqual(['3333333cccc'])
      expect(suite.verdict.confirmed).toEqual([
        {
          caseId: 'a1-baseline',
          criterion: 'grounding',
          direction: 'worse',
          attempts: [1, 2, 4, 5, 6].map((attempt) => ({
            attempt,
            evidence: ['base cited a source, candidate did not'],
          })),
        },
      ])
      expect(suite.verdict.possible).toEqual([
        expect.objectContaining({ caseId: 'a3-flaky', outcome: 'weak' }),
        expect.objectContaining({ caseId: 'a4-late', reason: 'over_cap' }),
      ])
      expect(suite.verdict.possibleImprovements).toEqual([
        expect.objectContaining({
          caseId: 'a5-maybe',
          criterion: 'tone',
          worseAttempts: 0,
          outOf: 3,
        }),
      ])
      expect(suite.cases).toEqual([
        {
          case: 'a1-baseline',
          attempts: [
            {
              attempt: 1,
              changes: [
                {
                  criterion: 'grounding',
                  direction: 'worse',
                  evidence: [
                    'base cited a source, candidate did not',
                    'base cited a source, candidate did not',
                  ],
                },
              ],
              disagreements: [],
              orders: [
                {
                  aArm: 'base',
                  reasoning: 'B dropped the source.',
                  handledWhen: { base: 'yes', candidate: 'no' },
                  changes: [
                    {
                      criterion: 'grounding',
                      better: 'base',
                      evidence: 'base cited a source, candidate did not',
                    },
                  ],
                  tries: 1,
                  finishReason: 'stop',
                  usage: { inputTokens: 900, outputTokens: 300 },
                },
                {
                  aArm: 'candidate',
                  reasoning: 'A dropped the source.',
                  handledWhen: { base: 'yes', candidate: 'no' },
                  changes: [
                    {
                      criterion: 'grounding',
                      better: 'base',
                      evidence: 'base cited a source, candidate did not',
                    },
                  ],
                  // A retry that recovered: visible here and nowhere else.
                  tries: 2,
                  finishReason: 'stop',
                  usage: { inputTokens: 900, outputTokens: 350 },
                },
              ],
            },
          ],
        },
      ])
      expect(suite.notJudged).toEqual([
        {
          caseId: 'a2-thin',
          attempt: 2,
          side: 'base',
          runs: [
            {
              runId: 'b5474767-7a55-4029-8b43-e720f85e53b8',
              status: 'superseded',
            },
          ],
          error: 'the run failed: run superseded',
        },
      ])
      expect(JSON.stringify(suite)).not.toMatch(/pBetter|pWorse|sign|alpha/)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it("writes both arms' whole replies beside the grader's reading to JUDGE_REPLIES_FILE", () => {
    const dir = mkdtempSync(join(tmpdir(), 'pairwise-reporter-'))
    try {
      const repliesPath = join(dir, 'replies.md')
      const resultsPath = join(dir, 'results.json')
      vi.stubEnv('JUDGE_REPLIES_FILE', repliesPath)
      vi.stubEnv('JUDGE_RESULTS_FILE', resultsPath)
      vi.stubEnv('GITHUB_STEP_SUMMARY', undefined)
      const write = vi.spyOn(process.stdout, 'write').mockReturnValue(true)
      // The suite's not-judged attempt is a2-thin's second, so give that case
      // the reply that run left.
      const [suite] = [...modules[0]!.children.allSuites()]
      const thinCase = {
        name: 'a2-thin',
        meta: () => ({
          pairwiseReplies: [
            {
              attempt: 2,
              base: { error: 'the run failed: run superseded' },
              candidate: { output: 'Call voters.' },
            },
          ],
        }),
        annotations: () => [],
      }
      const withThin = [
        {
          children: {
            allSuites: () => [
              {
                fullName: suite!.fullName,
                meta: () => suite!.meta(),
                children: { allTests: () => [...cases, thinCase] },
              },
            ],
          },
        },
      ] as unknown as TestModule[]
      new PairwiseReporter().onTestRunEnd(withThin, [], 'failed')
      const replies = readFileSync(repliesPath, 'utf8')
      const [baseline, thin] = replies.split('## suite | name > ').slice(1)
      expect(baseline).toMatch(/^a1-baseline\n/)
      expect(thin).toMatch(/^a2-thin\n/)
      const [first] = baseline!.split('### Attempt ').slice(1)
      const [second] = thin!.split('### Attempt ').slice(1)
      expect(first).toMatch(/^1\n/)
      expect(first).toContain(
        `#### Base\n\n> # Plan\n>\n> Knock doors first.\n> ${longLine}\n`,
      )
      expect(first).toContain('#### Candidate\n\n> Knock doors.\n')
      expect(first).toContain(
        'Both orders read the candidate worse on grounding.',
      )
      expect(first).toContain(
        '**Order 1, A is the base.** handledWhen: base yes, candidate no.\n\nB dropped the source.',
      )
      expect(first).toContain(
        '**Order 2, A is the candidate.** handledWhen: base yes, candidate no.\n\nA dropped the source.',
      )
      expect(second).toMatch(/^2\n/)
      expect(second).toContain(
        '#### Base\n\nNo reply: the run failed: run superseded',
      )
      expect(second).toContain('#### Candidate\n\n> Call voters.\n')
      expect(second).toContain(
        'Not graded: base: the run failed: run superseded',
      )
      // Only the file asked for carries the replies: the results file and the
      // table go to other artifacts, a PR comment and the log.
      for (const elsewhere of [
        readFileSync(resultsPath, 'utf8'),
        String(write.mock.calls[0]?.[0]),
      ]) {
        expect(elsewhere).not.toContain('Knock doors')
        expect(elsewhere).not.toContain('Call voters')
      }
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it("keeps the verdict table when a suite's not-judged list is unreadable", () => {
    vi.stubEnv('GITHUB_STEP_SUMMARY', undefined)
    const write = vi.spyOn(process.stdout, 'write').mockReturnValue(true)
    const [suite] = [...modules[0]!.children.allSuites()] as unknown as {
      fullName: string
      meta: () => object
      children: object
    }[]
    const broken = [
      {
        children: {
          allSuites: () => [
            {
              fullName: suite!.fullName,
              meta: () => ({
                ...suite!.meta(),
                pairwiseNotJudged: {
                  type: 'pairwise-not-judged',
                  message: '{',
                },
              }),
              children: suite!.children,
            },
          ],
        },
      },
    ] as unknown as TestModule[]
    new PairwiseReporter().onTestRunEnd(broken, [], 'failed')
    const table = String(write.mock.calls[0]?.[0])
    expect(table).toContain("| suite &#124; name | CAN'T JUDGE |")
    expect(table).toContain('unreadable: SyntaxError')
    expect(collectPairwiseResults(broken)[0]?.notJudged).toEqual([])
  })

  it('neutralises mentions, links and references in a not-judged error', () => {
    vi.stubEnv('GITHUB_STEP_SUMMARY', undefined)
    const write = vi.spyOn(process.stdout, 'write').mockReturnValue(true)
    const [suite] = [...modules[0]!.children.allSuites()] as unknown as {
      fullName: string
      meta: () => object
      children: object
    }[]
    const hostile = [
      {
        children: {
          allSuites: () => [
            {
              fullName: suite!.fullName,
              meta: () => ({
                ...suite!.meta(),
                pairwiseNotJudged: suiteVerdictAnnotation([
                  {
                    caseId: 'a1-baseline',
                    attempt: 1,
                    side: 'base',
                    runs: [],
                    error:
                      '@octocat see https://example.test/x and #123 `code` and www.example.test',
                  },
                ]),
              }),
              children: suite!.children,
            },
          ],
        },
      },
    ] as unknown as TestModule[]
    new PairwiseReporter().onTestRunEnd(hostile, [], 'failed')
    const table = String(write.mock.calls[0]?.[0])
    expect(table).toContain(
      '&#64;octocat see https:&#47;&#47;example.test/x and &#35;123 &#96;code&#96; and www&#46;example.test',
    )
    expect(table).not.toContain('@octocat')
    expect(table).not.toContain('www.example.test')
  })

  it('writes to stdout locally and stays quiet without verdicts', () => {
    vi.stubEnv('GITHUB_STEP_SUMMARY', undefined)
    const write = vi.spyOn(process.stdout, 'write').mockReturnValue(true)
    new PairwiseReporter().onTestRunEnd([], [], 'passed')
    expect(write).not.toHaveBeenCalled()
    new PairwiseReporter().onTestRunEnd(modules, [], 'failed')
    expect(write).toHaveBeenCalledWith(
      expect.stringContaining('Pairwise eval verdicts'),
    )
  })
})
