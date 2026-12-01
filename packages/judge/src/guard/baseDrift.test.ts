import { describe, expect, it } from 'vitest'
import type { CodeMapRow } from './codeMap'
import { classifyBaseChange, planForBaseSkew } from './baseDrift'
import { suiteDirectoriesFrom } from './reach'

const codeMap: readonly CodeMapRow[] = [
  {
    path: 'packages/gp-api/src/agents/tools/checkLink.ts',
    suites: ['trending_issues', 'campaign_tracker_tasks'],
    reach: 'some',
    note: 'tool',
  },
]

const ctx = {
  codeMap,
  suiteDirectories: suiteDirectoriesFrom([
    'packages/gp-api/src/communityIssues/trendingIssuesAgent/trending_issues.eval.ts',
    'packages/gp-api/src/campaigns/campaignTracker/campaign_tracker_tasks.eval.ts',
    'packages/gp-api/src/meetings/meeting_schedule.eval.ts',
  ]),
}

const diffs = (
  table: Record<string, readonly string[] | undefined>,
): ((from: string, to: string) => readonly string[] | undefined) => {
  return (from, to) => table[`${from}..${to}`]
}

describe('classifyBaseChange', () => {
  it('is steady when the base served one commit', () => {
    expect(
      classifyBaseChange('trending_issues', ['a'], diffs({}), ctx),
    ).toEqual({ kind: 'steady' })
  })

  it('is steady when the base only restarted on the same commit', () => {
    expect(
      classifyBaseChange(
        'trending_issues',
        ['a', 'unreadable'],
        diffs({}),
        ctx,
      ),
    ).toEqual({ kind: 'steady' })
  })

  it('keeps the verdict when the base moved somewhere else', () => {
    expect(
      classifyBaseChange(
        'trending_issues',
        ['a', 'b'],
        diffs({ 'a..b': ['packages/gp-webapp/app/page.tsx'] }),
        ctx,
      ),
    ).toEqual({ kind: 'moved_elsewhere', from: 'a', to: 'b' })
  })

  it("voids when the base moved under the suite's directory", () => {
    expect(
      classifyBaseChange(
        'trending_issues',
        ['a', 'unreadable', 'b'],
        diffs({
          'a..b': [
            'packages/gp-api/src/communityIssues/trendingIssuesAgent/prompt.ts',
          ],
        }),
        ctx,
      ),
    ).toEqual({ kind: 'moved_under_suite', from: 'a', to: 'b' })
  })

  it('voids when the base moved under a row that names the suite', () => {
    expect(
      classifyBaseChange(
        'campaign_tracker_tasks',
        ['a', 'b', 'c'],
        diffs({
          'a..b': [],
          'b..c': ['packages/gp-api/src/agents/tools/checkLink.ts'],
        }),
        ctx,
      ).kind,
    ).toBe('moved_under_suite')
  })

  it('is unknown when git could not answer', () => {
    expect(
      classifyBaseChange('trending_issues', ['a', 'b'], diffs({}), ctx),
    ).toEqual({ kind: 'unknown', from: 'a', to: 'b' })
  })
})

describe('planForBaseSkew', () => {
  const planned = [
    'trending_issues',
    'campaign_tracker_tasks',
    'meeting_schedule',
  ]

  it("skips a suite whose own code differs, and cautions a row's suites", () => {
    const plan = planForBaseSkew(
      planned,
      [
        'packages/gp-api/src/communityIssues/trendingIssuesAgent/prompt.ts',
        'packages/gp-api/src/agents/tools/checkLink.ts',
      ],
      ctx,
    )
    expect(plan.suites).toEqual(['campaign_tracker_tasks', 'meeting_schedule'])
    expect(plan.skipped).toEqual(['trending_issues'])
    expect(plan.cautioned).toEqual(['campaign_tracker_tasks'])
    expect(plan.note).toContain('`trending_issues`')
    expect(plan.note).toContain('Update the branch')
    expect(plan.note).toContain('Caution')
  })

  it('runs everything with no note when dev and the preview agree', () => {
    const plan = planForBaseSkew(planned, ['docs/agent-evals.md'], ctx)
    expect(plan.suites).toEqual(planned)
    expect(plan.note).toBe('')
  })

  it('runs everything and says so when the skew is unknown', () => {
    const plan = planForBaseSkew(planned, undefined, ctx)
    expect(plan.suites).toEqual(planned)
    expect(plan.note).toContain('Could not compare')
  })
})
