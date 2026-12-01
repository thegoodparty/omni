import { describe, expect, it, vi } from 'vitest'
import { CODE_MAP, type CodeMapRow } from './codeMap'
import { suiteDirectoriesFrom } from './reach'
import { runPicker, type CallPicker } from './runPicker'

const sweepsAll = () => undefined

const codeMap: readonly CodeMapRow[] = [
  {
    path: 'packages/gp-api/src/llm/',
    suites: ['chief_of_staff', 'campaign_assistant'],
    reach: 'every',
    note: 'x',
  },
]
const registryIds = ['chief_of_staff', 'campaign_assistant']

const suiteDirectories = [
  {
    path: 'packages/gp-api/src/chats/general/campaign-manager/',
    suites: ['campaign_assistant'],
  },
]

const fileDiff = (file: string, body = '+changed'): string =>
  [
    `diff --git a/${file} b/${file}`,
    `--- a/${file}`,
    `+++ b/${file}`,
    '@@ -1 +1 @@',
    body,
  ].join('\n')

const LLM_FILE = 'packages/gp-api/src/llm/service.ts'

const baseInput = {
  changedPaths: [LLM_FILE],
  diff: fileDiff(LLM_FILE),
  floor: [] as string[],
  codeMap,
  suiteDirectories,
  registryIds,
}

const answer =
  (...add: { suite: string; path: string; reason?: string }[]): CallPicker =>
  async () => ({
    raw: JSON.stringify({
      add: add.map((a) => ({ reason: 'r', ...a })),
    }),
  })

describe('runPicker — happy path', () => {
  it('adds a validated agent on top of the floor', async () => {
    const result = await runPicker(
      { ...baseInput, floor: ['campaign_assistant'] },
      {
        callPicker: answer({ suite: 'chief_of_staff', path: LLM_FILE }),
        unsweepableReason: sweepsAll,
      },
    )
    expect(result.pickerStatus).toBe('ok')
    expect(result.modelCalled).toBe(true)
    expect(result.finalSuites).toEqual(['campaign_assistant', 'chief_of_staff'])
    expect(result.summary).toContain(`chief_of_staff (${LLM_FILE}: r)`)
  })

  it('passes quietly with no agent reached when the picker adds nothing', async () => {
    const result = await runPicker(baseInput, {
      callPicker: answer(),
      unsweepableReason: sweepsAll,
    })
    expect(result.finalSuites).toEqual([])
    expect(result.title).toBe('No suite reached')
  })

  it('drops an addition outside the bound and names it, keeping the rest', async () => {
    const result = await runPicker(baseInput, {
      callPicker: answer(
        { suite: 'chief_of_staff', path: LLM_FILE },
        { suite: 'ghost_agent', path: LLM_FILE },
      ),
      unsweepableReason: sweepsAll,
    })
    expect(result.finalSuites).toEqual(['chief_of_staff'])
    expect(result.dropped).toEqual([
      { suite: 'ghost_agent', why: 'unregistered' },
    ])
    expect(result.summary).toContain(
      'Dropped: ghost_agent (not a registered suite).',
    )
  })
})

describe('runPicker — paths that cannot reach a suite', () => {
  it.each([
    ['webapp', 'packages/gp-webapp/app/page.tsx'],
    ['judge', 'packages/judge/src/suite.ts'],
    ['workflow', '.github/workflows/judge-guard.yml'],
    ['gp-api test', 'packages/gp-api/src/llm/llm.service.test.ts'],
  ])('never asks the model about a %s-only diff', async (_label, file) => {
    const callPicker = vi.fn(answer({ suite: 'chief_of_staff', path: file }))
    const result = await runPicker(
      { ...baseInput, changedPaths: [file], diff: fileDiff(file) },
      { callPicker, unsweepableReason: sweepsAll },
    )
    expect(callPicker).not.toHaveBeenCalled()
    expect(result.pickerStatus).toBe('ok')
    expect(result.modelCalled).toBe(false)
    expect(result.finalSuites).toEqual([])
    expect(result.summary).toContain('the picker was not asked')
  })

  it('runs the floor alone when only the floor is reachable', async () => {
    const file = 'packages/gp-api/src/chats/general/campaign-manager/x.ts'
    const callPicker = vi.fn(answer())
    const result = await runPicker(
      {
        ...baseInput,
        changedPaths: [file],
        diff: fileDiff(file),
        floor: ['campaign_assistant'],
      },
      { callPicker, unsweepableReason: sweepsAll },
    )
    expect(callPicker).not.toHaveBeenCalled()
    expect(result.finalSuites).toEqual(['campaign_assistant'])
  })
})

describe('runPicker — a diff shaped like #4110', () => {
  const evalFiles = [
    'packages/gp-api/src/campaignStrategy/opportunities_and_challenges.eval.ts',
    'packages/gp-api/src/campaignStrategy/opposition_research.eval.ts',
    'packages/gp-api/src/campaigns/campaignTracker/campaign_tracker_tasks.eval.ts',
    'packages/gp-api/src/chats/briefing-chats/briefing_annotation.eval.ts',
    'packages/gp-api/src/chats/general/campaign-manager/campaign_assistant.eval.ts',
    'packages/gp-api/src/chats/general/chief-of-staff/chief_of_staff.eval.ts',
    'packages/gp-api/src/chats/general/ordinance-flow/ordinance_flow.eval.ts',
    'packages/gp-api/src/chats/general/priority-flow/priority_flow.eval.ts',
    'packages/gp-api/src/communityIssues/topCommunityIssuesAgent/top_community_issues.eval.ts',
    'packages/gp-api/src/communityIssues/trendingIssuesAgent/trending_issues.eval.ts',
    'packages/gp-api/src/meetings/meeting_briefing.eval.ts',
    'packages/gp-api/src/meetings/meeting_schedule.eval.ts',
    'packages/gp-api/src/ordinances/find_existing_ordinances.eval.ts',
    'packages/gp-api/src/raceOpponent/opponent_research.eval.ts',
    'packages/gp-api/src/raceOpponent/race_opponent_actions.eval.ts',
    'packages/gp-api/src/raceOpponent/race_opponent_collection.eval.ts',
    'packages/gp-api/src/raceOpponent/race_opponent_summary.eval.ts',
    'packages/gp-api/src/raceOpponent/self_research.eval.ts',
  ]
  const suites = evalFiles.map((f) =>
    f.split('/').pop()!.replace('.eval.ts', ''),
  )
  const registry = 'packages/gp-api/src/agents/agents.registry.ts'
  const trackerEval = evalFiles[2]!
  const unrunnable = new Set([
    'meeting_briefing',
    'find_existing_ordinances',
    'opponent_research',
    'self_research',
  ])

  it('runs the floor alone when the model answers with every suite', async () => {
    const changedPaths = [registry, 'packages/judge/src/suite.ts', trackerEval]
    const diff = [
      fileDiff(
        registry,
        '+  campaign_tracker_tasks: campaignTrackerTasksAgent,',
      ),
      fileDiff('packages/judge/src/suite.ts', '+export const x = 1'),
      fileDiff(trackerEval, `+${'noise '.repeat((130 * 1024) / 6)}`),
    ].join('\n')
    const callPicker = vi.fn(
      answer(...suites.map((suite) => ({ suite, path: registry }))),
    )
    const result = await runPicker(
      {
        changedPaths,
        diff,
        floor: ['campaign_tracker_tasks'],
        codeMap: CODE_MAP,
        suiteDirectories: suiteDirectoriesFrom(evalFiles),
        registryIds: suites,
      },
      {
        callPicker,
        unsweepableReason: (suite) =>
          unrunnable.has(suite) ? 'not_on_preview' : undefined,
      },
    )
    expect(callPicker).toHaveBeenCalledTimes(1)
    expect(result.finalSuites).toEqual(['campaign_tracker_tasks'])
    expect(result.added).toEqual([])
    expect(result.overCap).toEqual([])
    const prompt = callPicker.mock.calls[0]?.[0].user ?? ''
    expect(prompt).not.toContain('packages/judge/src/suite.ts')
    expect(prompt).not.toContain('noise')
  })
})

describe('runPicker — the bound', () => {
  const wideRow: CodeMapRow = {
    path: 'packages/gp-api/src/llm/',
    suites: Array.from({ length: 8 }, (_, i) => `suite_${i}`),
    reach: 'every',
    note: 'x',
  }
  const wide = {
    ...baseInput,
    codeMap: [wideRow],
    registryIds: wideRow.suites,
    suiteDirectories: [],
  }

  it('runs five of eight valid additions and names the other three', async () => {
    const result = await runPicker(wide, {
      callPicker: answer(
        ...wideRow.suites.map((suite) => ({ suite, path: LLM_FILE })),
      ),
      unsweepableReason: sweepsAll,
    })
    expect(result.finalSuites).toEqual(wideRow.suites.slice(0, 5))
    expect(result.overCap.map((a) => a.suite)).toEqual(wideRow.suites.slice(5))
    expect(result.skippedNote).toContain('over the cap of 5')
    expect(result.skippedNote).toContain('`suite_7`')
  })

  it('drops an addition citing a file the model was not shown', async () => {
    const files = Array.from(
      { length: 10 },
      (_, i) => `packages/gp-api/src/llm/file${i}.ts`,
    )
    const result = await runPicker(
      {
        ...wide,
        changedPaths: files,
        diff: files
          .map((file) => fileDiff(file, `+${'y'.repeat(8 * 1024)}`))
          .join('\n'),
      },
      {
        callPicker: answer({ suite: 'suite_0', path: files[9]! }),
        unsweepableReason: sweepsAll,
      },
    )
    expect(result.notShown).toContain(files[9])
    expect(result.dropped).toEqual([
      { suite: 'suite_0', why: 'path_not_shown' },
    ])
    expect(result.finalSuites).toEqual([])
    expect(result.summary).toContain('Not shown to the picker')
  })
})

describe('runPicker — failure handling', () => {
  it('retries once on a thrown error, then falls back to the floor', async () => {
    let calls = 0
    const callPicker: CallPicker = async () => {
      calls++
      throw new Error('timeout')
    }
    const result = await runPicker(
      { ...baseInput, floor: ['campaign_assistant'] },
      { callPicker, unsweepableReason: sweepsAll },
    )
    expect(calls).toBe(2)
    expect(result.pickerStatus).toBe('failed')
    expect(result.failureReason).toBe('timeout_or_error')
    expect(result.rawOutput).toBeUndefined()
    expect(result.finalSuites).toEqual(['campaign_assistant'])
    expect(result.summary).toContain(
      'Picker unavailable, ran path-matched agents only',
    )
  })

  it('retries once on an invalid shape, then falls back and keeps the raw text', async () => {
    const callPicker: CallPicker = async () => ({ raw: 'not json' })
    const result = await runPicker(
      { ...baseInput, floor: ['campaign_assistant'] },
      { callPicker, unsweepableReason: sweepsAll },
    )
    expect(result.pickerStatus).toBe('failed')
    expect(result.failureReason).toBe('invalid_shape')
    expect(result.rawOutput).toBe('not json')
    expect(result.summary).toContain('Picker unavailable')
  })

  it('passes without a sweep when there is no floor and the picker failed', async () => {
    const callPicker: CallPicker = async () => {
      throw new Error('down')
    }
    const result = await runPicker(baseInput, {
      callPicker,
      unsweepableReason: sweepsAll,
    })
    expect(result.finalSuites).toEqual([])
    expect(result.failureReason).toBe('timeout_or_error')
    expect(result.summary).toContain("Couldn't check shared code")
    expect(result.summary).toContain('/judge')
  })

  it('never blocks the PR: a failure always resolves, never throws', async () => {
    const callPicker: CallPicker = async () => {
      throw new Error('down')
    }
    await expect(
      runPicker(baseInput, { callPicker, unsweepableReason: sweepsAll }),
    ).resolves.toBeDefined()
  })
})

describe('runPicker — the prompt', () => {
  it('lists each shown file with the only suites it can reach', async () => {
    let user = ''
    const callPicker: CallPicker = async (prompt) => {
      user = prompt.user
      return { raw: JSON.stringify({ add: [] }) }
    }
    await runPicker(
      { ...baseInput, floor: ['campaign_assistant'] },
      { callPicker, unsweepableReason: sweepsAll },
    )
    expect(user).toContain(`- ${LLM_FILE}`)
    expect(user).toContain('  kind: every (row packages/gp-api/src/llm/)')
    expect(user).toContain('  may reach: chief_of_staff')
    expect(user).not.toContain('may reach: chief_of_staff, campaign_assistant')
  })
})

describe('runPicker — suites the guard cannot run', () => {
  const reason = (suite: string) =>
    suite === 'caseScoutGate'
      ? ('not_pairwise' as const)
      : suite === 'meeting_briefing'
        ? ('not_on_preview' as const)
        : undefined
  const withGate = {
    ...baseInput,
    codeMap: [
      {
        ...codeMap[0]!,
        suites: ['chief_of_staff', 'campaign_assistant', 'caseScoutGate'],
      },
    ],
    registryIds: [...registryIds, 'caseScoutGate', 'meeting_briefing'],
  }

  it('never offers an unrunnable suite on a menu', async () => {
    const result = await runPicker(
      { ...withGate, floor: ['campaign_assistant'] },
      {
        callPicker: answer(
          { suite: 'chief_of_staff', path: LLM_FILE },
          { suite: 'caseScoutGate', path: LLM_FILE },
        ),
        unsweepableReason: reason,
      },
    )
    expect(result.finalSuites).toEqual(['campaign_assistant', 'chief_of_staff'])
    expect(result.dropped).toEqual([
      { suite: 'caseScoutGate', why: 'not_on_menu' },
    ])
  })

  it('leaves out a floor suite the preview cannot run, and names it', async () => {
    const result = await runPicker(
      { ...withGate, floor: ['meeting_briefing'] },
      { callPicker: answer(), unsweepableReason: reason },
    )
    expect(result.finalSuites).toEqual([])
    expect(result.title).toBe('No suite reached')
    expect(result.unsweepable).toEqual([
      { suite: 'meeting_briefing', reason: 'not_on_preview' },
    ])
    expect(result.skippedNote).toContain(
      "`meeting_briefing` (its agent is not in gp-api's registry",
    )
  })

  it('filters the floor fallback too when the picker fails', async () => {
    const callPicker: CallPicker = async () => {
      throw new Error('down')
    }
    const result = await runPicker(
      { ...withGate, floor: ['caseScoutGate'] },
      { callPicker, unsweepableReason: reason },
    )
    expect(result.finalSuites).toEqual([])
    expect(result.title).toBe('No sweep')
    expect(result.summary).toContain('caseScoutGate')
  })
})
