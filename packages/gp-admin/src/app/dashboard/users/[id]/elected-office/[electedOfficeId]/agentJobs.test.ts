import { describe, it, expect } from 'vitest'
import type {
  BackgroundAgentRunListItem,
  BriefingDispatchPreview,
} from '@/shared/gpApi'
import { describeBriefingPreview, hasActiveRun, isActiveRun } from './agentJobs'

const basePreview: BriefingDispatchPreview = {
  contextOk: true,
  isServeIcp: true,
  scheduleKnown: true,
  nextMeetingDate: null,
  imminentMeetingDate: null,
  coveredByBriefingDate: null,
  gateWouldDispatch: false,
  overrideWouldDispatch: true,
}

const run = (
  status: BackgroundAgentRunListItem['status']
): BackgroundAgentRunListItem =>
  ({ runId: 'run_1', status }) as BackgroundAgentRunListItem

describe('isActiveRun / hasActiveRun', () => {
  it('treats queued and running as active', () => {
    expect(isActiveRun(run('queued'))).toBe(true)
    expect(isActiveRun(run('running'))).toBe(true)
  })

  it('treats terminal statuses and null as inactive', () => {
    expect(isActiveRun(run('completed'))).toBe(false)
    expect(isActiveRun(run('failed'))).toBe(false)
    expect(isActiveRun(run('superseded'))).toBe(false)
    expect(isActiveRun(null)).toBe(false)
  })

  it('hasActiveRun is true when any run in the map is active', () => {
    expect(
      hasActiveRun({
        meeting_schedule: run('completed'),
        meeting_briefing: run('running'),
        top_community_issues: null,
        trending_issues: run('failed'),
      })
    ).toBe(true)
    expect(
      hasActiveRun({
        meeting_schedule: run('completed'),
        meeting_briefing: null,
        top_community_issues: null,
        trending_issues: run('failed'),
      })
    ).toBe(false)
    expect(hasActiveRun(null)).toBe(false)
  })
})

describe('describeBriefingPreview', () => {
  it('reports a gate dispatch with the imminent meeting date', () => {
    const view = describeBriefingPreview({
      ...basePreview,
      gateWouldDispatch: true,
      imminentMeetingDate: '2026-07-05',
    })
    expect(view.gateWouldDispatch).toBe(true)
    expect(view.message).toContain('Gate will dispatch')
    expect(view.message).toContain('Jul 5, 2026')
    expect(view.overrideDisabledReason).toBeNull()
  })

  it('explains a skip when the serve context is unavailable', () => {
    const view = describeBriefingPreview({ ...basePreview, contextOk: false })
    expect(view.gateWouldDispatch).toBe(false)
    expect(view.message).toContain('serve context is unavailable')
  })

  it('explains a skip when already covered by a briefing', () => {
    const view = describeBriefingPreview({
      ...basePreview,
      coveredByBriefingDate: '2026-06-30',
    })
    expect(view.message).toContain('already covered by a briefing')
    expect(view.message).toContain('Jun 30, 2026')
  })

  it('explains a skip when no schedule is known', () => {
    const view = describeBriefingPreview({
      ...basePreview,
      scheduleKnown: false,
    })
    expect(view.message).toContain('no meeting schedule known')
  })

  it('explains a skip when no meeting is within 3 days', () => {
    const view = describeBriefingPreview({
      ...basePreview,
      nextMeetingDate: '2026-08-01',
    })
    expect(view.message).toContain('no meeting within 3 days')
    expect(view.message).toContain('Aug 1, 2026')
  })

  it('disables override when it would find no meeting within 60 days', () => {
    const view = describeBriefingPreview({
      ...basePreview,
      overrideWouldDispatch: false,
    })
    expect(view.overrideDisabledReason).toContain('60 days')
  })

  it('disables override when context is not ok', () => {
    const view = describeBriefingPreview({ ...basePreview, contextOk: false })
    expect(view.overrideDisabledReason).toContain('Context is unavailable')
  })
})
