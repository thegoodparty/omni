import { describe, it, expect, beforeEach } from 'vitest'
import { consumePendingJoin, markPendingJoin } from './pendingJoin'

// The marker is what lets the landing page resume its own join after Clerk's
// Google redirect without putting "join" in a URL somebody could share.
describe('pending join marker', () => {
  beforeEach(() => window.sessionStorage.clear())

  it('resumes the office this tab marked, once', () => {
    markPendingJoin('eo-city-council')

    expect(consumePendingJoin('eo-city-council')).toBe(true)
    // Cleared on read: a reload must not submit the join a second time.
    expect(consumePendingJoin('eo-city-council')).toBe(false)
  })

  it('never resumes an office this tab did not mark', () => {
    markPendingJoin('eo-city-council')

    expect(consumePendingJoin('eo-other-office')).toBe(false)
    // The mismatched read leaves the real marker alone.
    expect(consumePendingJoin('eo-city-council')).toBe(true)
  })

  it('resumes nothing when no Join was pressed', () => {
    expect(consumePendingJoin('eo-city-council')).toBe(false)
  })
})
