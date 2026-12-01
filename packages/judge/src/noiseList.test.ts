import { execFileSync } from 'node:child_process'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { NOISE_LIST, noisyCriteria } from './noiseList'

const REPO_ROOT = path.resolve(__dirname, '../../..')

const git = (args: string[]): string[] => {
  try {
    return execFileSync('git', args, { cwd: REPO_ROOT, encoding: 'utf8' })
      .split('\n')
      .filter((line) => line.length > 0)
  } catch {
    return []
  }
}

// A renamed suite or case would otherwise leave its entry silently matching
// nothing.
describe('the noise list', () => {
  it('names only pairwise suites and cases that exist', () => {
    for (const [suite, cases] of Object.entries(NOISE_LIST)) {
      const [file] = git([
        'grep',
        '-l',
        'definePairwiseAgentEvalSuite',
        '--',
        `packages/gp-api/src/*/${suite}.eval.ts`,
      ])
      expect(file, suite).toBeDefined()
      for (const caseId of Object.keys(cases))
        expect(
          git(['grep', '-l', '-F', `id: '${caseId}'`, '--', String(file)]),
          `${suite} / ${caseId}`,
        ).toHaveLength(1)
    }
  })

  it('names two runs for every entry', () => {
    for (const cases of Object.values(NOISE_LIST))
      for (const entries of Object.values(cases))
        for (const { runs } of entries) {
          expect(runs[0]).toMatch(/^\d+$/)
          expect(runs[1]).toMatch(/^\d+$/)
          expect(runs[0]).not.toBe(runs[1])
        }
  })

  it('returns no criteria for a case it does not list', () => {
    expect(noisyCriteria('priority_flow', 'not-a-case')).toEqual([])
    expect(noisyCriteria('not_a_suite', 'a1-baseline')).toEqual([])
    expect(noisyCriteria('top_community_issues', 'a1-baseline')).toEqual([
      'task_success',
      'user_utility',
    ])
  })
})
