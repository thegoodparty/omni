import { describe, expect, it } from 'vitest'
import {
  splitSweepable,
  unsweepableNote,
  unsweepableReasonFor,
} from './sweepable'

describe('available eval suites', () => {
  it('accepts any selected suite present at HEAD', () => {
    const reason = unsweepableReasonFor(
      new Set(['caseScoutGate', 'meeting_briefing', 'sms_review']),
    )
    const result = splitSweepable(
      ['caseScoutGate', 'missing', 'meeting_briefing', 'sms_review'],
      reason,
    )
    expect(result.sweepable).toEqual([
      'caseScoutGate',
      'meeting_briefing',
      'sms_review',
    ])
    expect(result.unsweepable).toEqual([
      { suite: 'missing', reason: 'missing_at_head' },
    ])
    expect(unsweepableNote(result.unsweepable)).toContain(
      'no eval file at the PR head',
    )
  })
})
