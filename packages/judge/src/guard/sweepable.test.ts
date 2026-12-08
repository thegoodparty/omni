import { describe, expect, it } from 'vitest'
import {
  agentNamesIn,
  parseRegistryAgents,
  splitSweepable,
  unsweepableNote,
  unsweepableReasonFor,
} from './sweepable'

describe('unsweepableReasonFor', () => {
  const reason = unsweepableReasonFor(
    (suite) =>
      suite === 'gone'
        ? undefined
        : suite === 'gate'
          ? 'defineExpectedResultEvalSuite(...)'
          : 'export default definePairwiseAgentEvalSuite(...)',
    ['trending_issues'],
  )

  it('drops a suite whose eval file is missing at the PR head', () => {
    expect(reason('gone')).toBe('missing_at_head')
  })

  it('drops a suite that is not pairwise', () => {
    expect(reason('gate')).toBe('not_pairwise')
  })

  it('keeps a pairwise suite whose agent is registered', () => {
    expect(reason('trending_issues')).toBeUndefined()
  })

  const onPreview = unsweepableReasonFor(
    (suite) =>
      suite === 'chief_of_staff'
        ? 'definePairwiseAgentEvalSuite({ run: chatTurns })'
        : `definePairwiseAgentEvalSuite({ run: (i, ctx) => ctx.runAgent('${suite}', {}) })`,
    ['trending_issues'],
  )

  it('drops a suite whose agent is not in the registry', () => {
    expect(onPreview('meeting_briefing')).toBe('not_on_preview')
    expect(onPreview('trending_issues')).toBeUndefined()
  })

  it('keeps a chat suite, which runs no agent by name', () => {
    expect(onPreview('chief_of_staff')).toBeUndefined()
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

describe('parseRegistryAgents', () => {
  it('reads the exported object keys', () => {
    expect(
      parseRegistryAgents(
        [
          'export const AGENTS: Record<string, AgentDefinition> = {',
          '  campaign_tracker_tasks: campaignTrackerTasksAgent,',
          "  meeting_briefing: meetingBriefingAgent,",
          '}',
        ].join('\n'),
      ),
    ).toEqual(['campaign_tracker_tasks', 'meeting_briefing'])
  })

  it('ignores nested keys and the imports above the object', () => {
    expect(
      parseRegistryAgents(
        [
          "import { a } from '@/a'",
          'export const AGENTS: Record<string, AgentDefinition> = {',
          '  my_agent: myAgent,',
          '}',
          '',
          'export const OTHER = {',
          '  not_an_agent: 1,',
          '}',
        ].join('\n'),
      ),
    ).toEqual(['my_agent'])
  })

  it('is undefined when the exported object is missing or empty', () => {
    expect(parseRegistryAgents('export const X = []')).toBeUndefined()
    expect(
      parseRegistryAgents(
        'export const AGENTS: Record<string, AgentDefinition> = {\n}',
      ),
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
