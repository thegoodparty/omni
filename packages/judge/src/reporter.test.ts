import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { TestModule } from 'vitest/node'
import type { FailedTry } from './grade'
import type { NotJudgedAttempt } from './pairwise'
import PairwiseReporter, {
  collectPairwiseResults,
  countNotJudged,
} from './reporter'
import {
  readCaseVerdict,
  readRecheckedCase,
  readVerdict,
  type PairReading,
} from './stats'

const worse = (attempt: number): PairReading => ({
  attempt,
  preference: 'base',
  reason: 'base cited a source, candidate did not',
})

const tie = (attempt: number): PairReading => ({
  attempt,
  preference: 'same',
  reason: 'no material difference',
})

const confirmed = readVerdict({
  cases: [
    readRecheckedCase({
      caseId: 'a1-baseline',
      first: [worse(1), worse(2), tie(3)],
      second: [worse(4), worse(5), worse(6)],
      noisy: false,
    }),
    readCaseVerdict({
      caseId: 'a2-thin',
      readings: [tie(1), tie(2)],
      notJudged: 1,
    }),
  ],
  notJudged: 1,
})

const decision = (attempt: number, aArm: 'base' | 'candidate') => ({
  attempt,
  aArm,
  preference: 'base',
  reason: 'B dropped the source.',
  usage: { inputTokens: 900, outputTokens: 300 },
  finishReason: 'stop',
  tries: 1,
})

const cases = [
  {
    name: 'a1-baseline',
    meta: () => ({}),
    annotations: () => [
      { type: 'pairwise-run', message: '{"arm":"base","attempt":1}' },
      {
        type: 'pairwise-decision',
        message: JSON.stringify(decision(1, 'base')),
      },
      {
        type: 'pairwise-decision',
        message: JSON.stringify(decision(2, 'candidate')),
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
            pairwiseVerdict: confirmed,
            pairwiseNotJudged: [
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
            ] satisfies NotJudgedAttempt[],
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
        "| suite &#124; name | CAN'T JUDGE | 8 | 1 | 1 | 0 | 3 |",
      )
      expect(summary).toContain(
        '| suite &#124; name | a1-baseline | regression | 5 of 6 | base cited a source, candidate did not / base cited a source, candidate did not / base cited a source, candidate did not / base cited a source, candidate did not / base cited a source, candidate did not |',
      )
      expect(summary).toContain(
        '| suite &#124; name | a1-baseline | WORSE | 3 | 0 | 1 | confirmed | regression |',
      )
      expect(summary).toContain(
        '| suite &#124; name | a2-thin | NO DIFFERENCE FOUND | 2 | 1 | 2 | not needed | none |',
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

  it('shows VOID in the verdict column and the results file', () => {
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
      const path = join(dir, 'results.json')
      vi.stubEnv('JUDGE_RESULTS_FILE', path)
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
      expect(table).toContain('| suite &#124; name | 1 | 0 | 0 |')
      expect(JSON.parse(readFileSync(resultsPath, 'utf8'))[0].notJudgedBy).toEqual(
        {
          base: 1,
          candidate: 0,
          grader: 0,
          graderLastTry: {},
        },
      )
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('counts the pairs each side failed', () => {
    expect(
      countNotJudged([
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
      ]),
    ).toEqual({
      base: 1,
      candidate: 1,
      grader: 1,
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
      countNotJudged([
        grader(1, [cut, cut, cut]),
        grader(2, [limited, limited, cut]),
        grader(3, [cut, cut, limited]),
      ]).graderLastTry,
    ).toEqual({ length: 2, 'rate limited': 1 })
  })

  it('prints model evidence as the grader wrote it, newline and all', () => {
    const dir = mkdtempSync(join(tmpdir(), 'pairwise-reporter-'))
    const verdict = structuredClone(confirmed)
    verdict.confirmed[0]!.attempts[0]!.reason =
      'a source was missing\nfrom the district packet'
    const withEvidence = [
      {
        children: {
          allSuites: () => [
            {
              fullName: 'grounding suite',
              meta: () => ({
                pairwiseVerdict: verdict,
              }),
              children: { allTests: () => [] },
            },
          ],
        },
      },
    ] as unknown as TestModule[]
    try {
      const summaryPath = join(dir, 'summary.md')
      vi.stubEnv('GITHUB_STEP_SUMMARY', summaryPath)
      vi.spyOn(process.stdout, 'write').mockReturnValue(true)
      new PairwiseReporter().onTestRunEnd(withEvidence, [], 'failed')
      const summary = readFileSync(summaryPath, 'utf8')
      expect(summary).toContain('a source was missing from the district packet')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it("writes every attempt's decision and reasoning to JUDGE_RESULTS_FILE", () => {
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
          direction: 'worse',
          attempts: [1, 2, 4, 5, 6].map(() => ({
            attempt: expect.any(Number),
            reason: 'base cited a source, candidate did not',
          })),
        },
      ])
      expect(suite.cases).toEqual([
        {
          case: 'a1-baseline',
          attempts: [
            decision(1, 'base'),
            decision(2, 'candidate'),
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
                pairwiseNotJudged: [
                  {
                    caseId: 'a1-baseline',
                    attempt: 1,
                    side: 'base',
                    runs: [],
                    error:
                      '@octocat see https://example.test/x and #123 `code` and www.example.test',
                  },
                ],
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
    expect(collectPairwiseResults(hostile)[0]?.notJudged).toHaveLength(1)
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
