import { describe, expect, it } from 'vitest'
import { behaviorState, isLive, surfaceStates } from './behavior-coverage'
import type { Behavior } from './behavior-registry'

const rec = (eventType: string, status = 'active') => ({
  event_type: eventType,
  status,
})

const behavior = (...names: (string | null)[]): Behavior => ({
  id: 'b',
  surfaces: names.map((name, i) => ({
    path: `p${i}.tsx`,
    label: `s${i}`,
    instrumented_by: name,
  })),
})

describe('coverage', () => {
  it('counts an active event as live', () => {
    expect(isLive('E', { E: rec('E') })).toBe(true)
  })

  it('does not count an event absent from the catalog', () => {
    expect(isLive('E', {})).toBe(false)
  })

  it('does not count dormant, deprecating, retired or unknown code as live', () => {
    for (const status of [
      'dormant',
      'deprecating',
      'retired',
      'code_unknown',
    ]) {
      expect(isLive('E', { E: rec('E', status) })).toBe(false)
    }
  })

  it('is covered when every surface is live', () => {
    const byType = { E: rec('E'), F: rec('F') }
    expect(behaviorState(behavior('E', 'F'), byType).coverage).toBe('covered')
  })

  it('is partial when one surface is uninstrumented', () => {
    expect(behaviorState(behavior('E', null), { E: rec('E') }).coverage).toBe(
      'partial',
    )
  })

  it('is uncovered when no surface is instrumented', () => {
    expect(behaviorState(behavior(null, null), {}).coverage).toBe('uncovered')
  })

  it('is uncovered, not covered, when the named instrument died', () => {
    expect(
      behaviorState(behavior('E'), { E: rec('E', 'retired') }).coverage,
    ).toBe('uncovered')
  })

  it('is orphaned when instruments fire with no working surface', () => {
    expect(
      behaviorState(behavior('E'), { E: rec('E', 'orphaned_firing') }).coverage,
    ).toBe('orphaned')
  })

  it('lets partial outrank orphaned', () => {
    const byType = { E: rec('E', 'orphaned_firing'), F: rec('F') }
    expect(behaviorState(behavior('E', 'F'), byType).coverage).toBe('partial')
  })

  it('distinguishes gap from dead', () => {
    const byType = { E: rec('E'), F: rec('F', 'retired') }
    expect(
      surfaceStates(behavior('E', null, 'F'), byType).map((s) => [
        s.label,
        s.state,
      ]),
    ).toEqual([
      ['s0', 'live'],
      ['s1', 'gap'],
      ['s2', 'dead'],
    ])
  })

  it('is uncovered, not covered, for a behavior with no surfaces', () => {
    expect(behaviorState({ id: 'b', surfaces: [] }, {}).coverage).toBe(
      'uncovered',
    )
  })
})

describe('page_path surfaces', () => {
  const pagePath = (path = '/dashboard'): Behavior => ({
    id: 'b',
    surfaces: [
      {
        path: 'p.tsx',
        label: 'dash',
        instrumented_by: 'Viewed',
        page_path: path,
      },
    ],
  })
  const latches = {
    'Viewed[path=/dashboard]': {
      latched: true,
      metric: 'm',
      since: '2026-08-10',
    },
  }

  it('is dead when the slice is latched even though the bare event is active', () => {
    // Site-wide Viewed stays busy while one page stops being visited, so the bare
    // event is no evidence about the slice.
    const [s] = surfaceStates(pagePath(), { Viewed: rec('Viewed') }, latches)
    expect(s.key).toBe('Viewed[path=/dashboard]')
    expect(s.state).toBe('dead')
  })

  it('falls back to the bare event status', () => {
    const [s] = surfaceStates(pagePath(), { Viewed: rec('Viewed') })
    expect(s.state).toBe('live')
  })

  it('ignores a latch on another slice', () => {
    const [s] = surfaceStates(
      pagePath(),
      { Viewed: rec('Viewed') },
      {
        'Viewed[path=/polls]': {
          latched: true,
          metric: 'm',
          since: '2026-08-10',
        },
      },
    )
    expect(s.state).toBe('live')
  })

  it('threads the latch through behavior_state', () => {
    expect(
      behaviorState(pagePath(), { Viewed: rec('Viewed') }, latches).coverage,
    ).toBe('uncovered')
  })
})
