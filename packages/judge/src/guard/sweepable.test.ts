import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  agentNamesIn,
  parsePreviewAgents,
  splitSweepable,
  unsweepableNote,
  unsweepableReasonFor,
} from './sweepable'

const REPO_ROOT = path.resolve(__dirname, '../../../..')

const read = (file: string): string =>
  readFileSync(path.resolve(REPO_ROOT, file), 'utf8')

describe('unsweepableReasonFor', () => {
  const reason = unsweepableReasonFor((suite) =>
    suite === 'gone'
      ? undefined
      : suite === 'gate'
        ? 'defineExpectedResultEvalSuite(...)'
        : 'export default definePairwiseAgentEvalSuite(...)',
  )

  it('drops a suite whose eval file is missing at the PR head', () => {
    expect(reason('gone')).toBe('missing_at_head')
  })

  it('drops a suite that is not pairwise', () => {
    expect(reason('gate')).toBe('not_pairwise')
  })

  it('keeps a pairwise suite', () => {
    expect(reason('trending_issues')).toBeUndefined()
  })

  const onPreview = unsweepableReasonFor(
    (suite) =>
      suite === 'chief_of_staff'
        ? 'definePairwiseAgentEvalSuite({ run: chatTurns })'
        : `definePairwiseAgentEvalSuite({ run: (i, ctx) => ctx.runAgent('${suite}', {}) })`,
    ['trending_issues'],
  )

  it('drops a suite whose agent the preview does not run', () => {
    expect(onPreview('meeting_briefing')).toBe('not_on_preview')
    expect(onPreview('trending_issues')).toBeUndefined()
  })

  it('keeps a chat suite, which runs no agent by name', () => {
    expect(onPreview('chief_of_staff')).toBeUndefined()
  })

  it('keeps everything when the preview list could not be read', () => {
    const open = unsweepableReasonFor(
      () => "definePairwiseAgentEvalSuite(ctx.runAgent('meeting_briefing'))",
      undefined,
    )
    expect(open('meeting_briefing')).toBeUndefined()
  })
})

describe('agentNamesIn', () => {
  it('reads every quoted runAgent name', () => {
    expect(
      agentNamesIn(
        "ctx.runAgent('a', {}); ctx.runAgent(\"b\"); ctx.runAgent(`c`); ctx.runAgent('a')",
      ),
    ).toEqual(['a', 'b', 'c'])
  })
})

describe('parsePreviewAgents', () => {
  it('reads the list literal', () => {
    expect(
      parsePreviewAgents(
        'export const PREVIEW_AGENTS_ON_GP_API = [\n  \'a\',\n  "b",\n]',
      ),
    ).toEqual(['a', 'b'])
  })

  it('is undefined when the list is missing or empty', () => {
    expect(parsePreviewAgents('export const X = []')).toBeUndefined()
    expect(
      parsePreviewAgents('export const PREVIEW_AGENTS_ON_GP_API = []'),
    ).toBeUndefined()
  })

  it('reads the real deploy file', () => {
    const agents = parsePreviewAgents(
      read('packages/gp-api/deploy/agentsOnGpApi.ts'),
    )
    expect(agents?.length ?? 0).toBeGreaterThan(0)
  })

  it('finds a literal agent name in every pairwise eval file that runs one', () => {
    const files = execFileSync(
      'git',
      [
        'grep',
        '-l',
        'definePairwiseAgentEvalSuite',
        '--',
        'packages/gp-api/src/*.eval.ts',
      ],
      { cwd: REPO_ROOT, encoding: 'utf8' },
    )
      .split('\n')
      .filter((file) => file.length > 0)
    const running = files.filter((file) => read(file).includes('runAgent('))
    expect(running.length).toBeGreaterThan(0)
    for (const file of running) {
      expect(agentNamesIn(read(file)).length, file).toBeGreaterThan(0)
    }
  })
})

describe('splitSweepable', () => {
  it('keeps order and names each suite left out', () => {
    const split = splitSweepable(['a', 'gate', 'b'], (s) =>
      s === 'gate' ? 'not_pairwise' : undefined,
    )
    expect(split.sweepable).toEqual(['a', 'b'])
    expect(split.unsweepable).toEqual([
      { suite: 'gate', reason: 'not_pairwise' },
    ])
  })
})

describe('unsweepableNote', () => {
  it('is empty when nothing was left out', () => {
    expect(unsweepableNote([])).toBe('')
  })

  it('names each suite with its reason', () => {
    expect(
      unsweepableNote([
        { suite: 'gate', reason: 'not_pairwise' },
        { suite: 'gone', reason: 'missing_at_head' },
      ]),
    ).toBe(
      ' Not run, because the guard cannot run them: ' +
        '`gate` (not a pairwise suite), `gone` (no eval file at the PR head).',
    )
  })
})
