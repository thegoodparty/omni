import { execFileSync } from 'node:child_process'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { NOISE_LIST, isNoisyCase } from './noiseList'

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
    for (const entry of NOISE_LIST) {
      const [suite, caseId] = entry.split('/')
      expect(suite, entry).toBeDefined()
      expect(caseId, entry).toBeDefined()
      const [file] = git([
        'grep',
        '-l',
        'definePairwiseAgentEvalSuite',
        '--',
        `packages/gp-api/src/*/${suite}.eval.ts`,
      ])
      expect(file, entry).toBeDefined()
      expect(
        git(['grep', '-l', '-F', `id: '${caseId}'`, '--', String(file)]),
        entry,
      ).toHaveLength(1)
    }
  })

  it('matches only the listed suite and case', () => {
    expect(isNoisyCase('priority_flow', 'not-a-case')).toBe(false)
    expect(isNoisyCase('not_a_suite', 'a1-baseline')).toBe(false)
    expect(isNoisyCase('top_community_issues', 'a1-baseline')).toBe(true)
  })
})
