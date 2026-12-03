import { describe, expect, it } from 'vitest'
import {
  MAX_PICKER_ADDITIONS,
  MAX_REASON_CHARS,
  PickerOutputSchema,
  finalAgentSet,
  sanitizeReason,
  validatePickerOutput,
  type PickerBound,
} from './picker'

describe('sanitizeReason', () => {
  it('strips links', () => {
    expect(sanitizeReason('see https://evil.example/x for details')).toBe(
      'see [link removed] for details',
    )
  })

  it('caps length at MAX_REASON_CHARS', () => {
    const long = 'a'.repeat(MAX_REASON_CHARS + 50)
    const result = sanitizeReason(long)
    expect(result.length).toBeLessThanOrEqual(MAX_REASON_CHARS)
    expect(result.endsWith('…')).toBe(true)
  })

  it('leaves a short, link-free reason untouched', () => {
    expect(sanitizeReason('touches the shared LLM client')).toBe(
      'touches the shared LLM client',
    )
  })
})

describe('validatePickerOutput', () => {
  const bound: PickerBound = {
    registryIds: new Set([
      'chief_of_staff',
      'campaign_assistant',
      'trending_issues',
      'meeting_schedule',
    ]),
    floor: ['meeting_schedule'],
    menus: new Map([
      ['llm/service.ts', ['chief_of_staff', 'campaign_assistant']],
      ['agents/agents.registry.ts', ['trending_issues', 'meeting_schedule']],
    ]),
    shown: ['llm/service.ts', 'agents/agents.registry.ts'],
    keyed: new Set(['agents/agents.registry.ts']),
    changedLines: new Map([
      ['llm/service.ts', ['+const x = 1']],
      [
        'agents/agents.registry.ts',
        ['+  meeting_schedule: meetingScheduleAgent,'],
      ],
    ]),
  }
  const pick = (suite: string, path = 'llm/service.ts') => ({
    suite,
    path,
    reason: 'r',
  })

  it('keeps an addition inside the bound, with its cited path', () => {
    const { add, dropped } = validatePickerOutput(
      { add: [pick('chief_of_staff')] },
      bound,
    )
    expect(add).toEqual([
      { suite: 'chief_of_staff', path: 'llm/service.ts', reason: 'r' },
    ])
    expect(dropped).toEqual([])
  })

  it('names each drop reason', () => {
    const { add, dropped } = validatePickerOutput(
      {
        add: [
          pick('not_a_real_suite'),
          pick('meeting_schedule'),
          pick('chief_of_staff', 'packages/judge/src/suite.ts'),
          pick('trending_issues', 'llm/service.ts'),
          pick('trending_issues', 'agents/agents.registry.ts'),
        ],
      },
      bound,
    )
    expect(add).toEqual([])
    expect(dropped).toEqual([
      { suite: 'not_a_real_suite', why: 'unregistered' },
      { suite: 'meeting_schedule', why: 'on_floor' },
      { suite: 'chief_of_staff', why: 'path_not_shown' },
      { suite: 'trending_issues', why: 'not_on_menu' },
    ])
  })

  it('drops a keyed addition whose id is not on a changed line', () => {
    const { add, dropped } = validatePickerOutput(
      { add: [pick('trending_issues', 'agents/agents.registry.ts')] },
      bound,
    )
    expect(add).toEqual([])
    expect(dropped).toEqual([
      { suite: 'trending_issues', why: 'not_on_changed_line' },
    ])
  })

  it('caps additions in the model order and names the rest', () => {
    const suites = Array.from({ length: 8 }, (_, i) => `s${i}`)
    const wide: PickerBound = {
      ...bound,
      registryIds: new Set(suites),
      floor: [],
      menus: new Map([['llm/service.ts', suites]]),
    }
    const { add, overCap } = validatePickerOutput(
      { add: suites.map((suite) => pick(suite)) },
      wide,
    )
    expect(MAX_PICKER_ADDITIONS).toBe(5)
    expect(add.map((a) => a.suite)).toEqual(['s0', 's1', 's2', 's3', 's4'])
    expect(overCap.map((a) => a.suite)).toEqual(['s5', 's6', 's7'])
  })

  it('allows a response naming zero additions', () => {
    const { add, dropped, overCap } = validatePickerOutput({ add: [] }, bound)
    expect(add).toEqual([])
    expect(dropped).toEqual([])
    expect(overCap).toEqual([])
  })

  it('sanitizes an over-length, linky reason rather than dropping it', () => {
    const longLinky = `${'x'.repeat(MAX_REASON_CHARS)} https://evil.example`
    const { add } = validatePickerOutput(
      {
        add: [
          {
            suite: 'chief_of_staff',
            path: 'llm/service.ts',
            reason: longLinky,
          },
        ],
      },
      bound,
    )
    expect(add).toHaveLength(1)
    expect(add[0]?.reason).not.toContain('http')
    expect(add[0]?.reason.length).toBeLessThanOrEqual(MAX_REASON_CHARS)
  })
})

describe('finalAgentSet', () => {
  it('never removes a floor-matched agent', () => {
    const result = finalAgentSet(['chief_of_staff'], [])
    expect(result).toEqual(['chief_of_staff'])
  })

  it('unions the floor with validated additions, de-duplicated', () => {
    const result = finalAgentSet(
      ['chief_of_staff'],
      [
        { suite: 'campaign_assistant', path: 'a', reason: 'r' },
        { suite: 'chief_of_staff', path: 'a', reason: 'already on the floor' },
      ],
    )
    expect(result).toEqual(['chief_of_staff', 'campaign_assistant'])
  })
})

describe('the model text', () => {
  it('strips markdown, protocol-relative links and mentions from a reason', () => {
    const reason = sanitizeReason('see [x](//evil.example) <b>hi</b> @dealvz')
    expect(reason).toBe('see x[link removed] bhi/b @\u200bdealvz')
  })

  it('refuses a suite id that is not a plain identifier', () => {
    expect(
      PickerOutputSchema.safeParse({
        add: [{ suite: '[x](https://evil.example)', path: 'a', reason: 'r' }],
      }).success,
    ).toBe(false)
  })

  it('strips a bare www link', () => {
    expect(sanitizeReason('see www.evil.com/login now')).toBe(
      'see [link removed] now',
    )
  })
})
