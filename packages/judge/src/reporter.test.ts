import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { TestModule } from 'vitest/node'
import PairwiseReporter, { collectPairwiseResults } from './reporter'
import { readCaseVerdict, readVerdict } from './pairwise'

const verdict = readVerdict({
  cases: [
    readCaseVerdict({
      caseId: 'a1-baseline',
      reading: {
        preference: 'base',
        reason: 'base cited a source, candidate did not',
      },
    }),
    readCaseVerdict({
      caseId: 'a2-thin',
      reading: { preference: 'same', reason: 'both groups cited no source' },
    }),
  ],
})

const decision = (aArm: 'base' | 'candidate') => ({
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
      { type: 'pairwise-run', message: '{"arm":"base","run":1}' },
      {
        type: 'pairwise-decision',
        message: JSON.stringify(decision('base')),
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
            pairwiseVerdict: verdict,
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
      expect(summary).toContain('| suite &#124; name | WORSE | 2 | 1 | 0 |')
      expect(summary).toContain(
        '| suite &#124; name | a1-baseline | regression | base cited a source, candidate did not |',
      )
      expect(summary).toContain(
        '| suite &#124; name | a1-baseline | WORSE | base cited a source, candidate did not |',
      )
      expect(summary).toContain(
        '| suite &#124; name | a2-thin | NO DIFFERENCE FOUND | both groups cited no source |',
      )
      expect(summary).not.toContain('Not judged')
      expect(summary).not.toContain("CAN'T JUDGE")
      expect(write).toHaveBeenCalledWith(summary)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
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

  it('prints model evidence as the grader wrote it, newline and all', () => {
    const dir = mkdtempSync(join(tmpdir(), 'pairwise-reporter-'))
    const withNewline = readVerdict({
      cases: [
        readCaseVerdict({
          caseId: 'a1-baseline',
          reading: {
            preference: 'base',
            reason: 'a source was missing\nfrom the district packet',
          },
        }),
      ],
    })
    const withEvidence = [
      {
        children: {
          allSuites: () => [
            {
              fullName: 'grounding suite',
              meta: () => ({
                pairwiseVerdict: withNewline,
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

  it("writes each case's judgment and reasoning to JUDGE_RESULTS_FILE", () => {
    const dir = mkdtempSync(join(tmpdir(), 'pairwise-reporter-'))
    try {
      const path = join(dir, 'results.json')
      vi.stubEnv('JUDGE_RESULTS_FILE', path)
      vi.stubEnv('GITHUB_STEP_SUMMARY', join(dir, 'summary.md'))
      vi.spyOn(process.stdout, 'write').mockReturnValue(true)
      new PairwiseReporter().onTestRunEnd(modules, [], 'failed')
      const [suite] = JSON.parse(readFileSync(path, 'utf8'))
      expect(suite.verdict.label).toBe('WORSE')
      expect(suite.label).toBe('WORSE')
      expect(suite.arms.candidate).toEqual(['3333333cccc'])
      expect(suite.verdict.confirmed).toEqual([
        {
          caseId: 'a1-baseline',
          direction: 'worse',
          reason: 'base cited a source, candidate did not',
        },
      ])
      expect(suite.cases).toEqual([
        {
          case: 'a1-baseline',
          grading: decision('base'),
        },
      ])
      expect(JSON.stringify(suite)).not.toContain('notJudged')
      expect(JSON.stringify(suite)).not.toMatch(/pBetter|pWorse|sign|alpha/)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('neutralises mentions, links and references in a reason', () => {
    vi.stubEnv('GITHUB_STEP_SUMMARY', undefined)
    const write = vi.spyOn(process.stdout, 'write').mockReturnValue(true)
    const hostileVerdict = readVerdict({
      cases: [
        readCaseVerdict({
          caseId: 'a1-baseline',
          reading: {
            preference: 'base',
            reason:
              '@octocat see https://example.test/x and #123 `code` and www.example.test',
          },
        }),
      ],
    })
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
                pairwiseVerdict: hostileVerdict,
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
    expect(
      collectPairwiseResults(hostile)[0]?.verdict.cases[0]?.reason,
    ).toContain('@octocat')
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
