import { describe, expect, it } from 'vitest'
import {
  agentNamesIn,
  parsePreviewAgents,
  splitSweepable,
  unsweepableNote,
  unsweepableReasonFor,
} from './sweepable'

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
