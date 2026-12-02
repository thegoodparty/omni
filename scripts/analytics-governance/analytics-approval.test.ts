import { describe, expect, it } from 'vitest'
import {
  evaluateAnalyticsApproval,
  type AnalyticsReview,
} from './analytics-approval'

const evaluate = (reviews: AnalyticsReview[], changedEvents = ['Activated']) =>
  evaluateAnalyticsApproval({
    changedEvents,
    protectedEvents: new Set(['Activated']),
    author: 'author',
    head: 'latest',
    approvers: ['analyst', 'product', 'author'],
    reviews,
  })

const approved = {
  reviewer: 'Analyst',
  state: 'APPROVED',
  commit: 'latest',
  id: 1,
  submittedAt: '2026-12-02T19:20:00Z',
}

describe('analytics approval', () => {
  it('passes changes outside the protected metrics without a review', () => {
    expect(evaluate([], ['Ordinary'])).toEqual({
      required: [],
      approved: true,
      reviewer: null,
    })
  })

  it('passes a current commit approval from a designated reviewer', () => {
    expect(
      evaluate([approved], ['Activated', 'Activated', 'Ordinary']),
    ).toEqual({
      required: ['Activated'],
      approved: true,
      reviewer: 'Analyst',
    })
  })

  it('does not count stale approvals, the author, or another reviewer', () => {
    expect(
      evaluate([
        { ...approved, commit: 'previous' },
        { ...approved, reviewer: 'author' },
        { ...approved, reviewer: 'other' },
      ]),
    ).toEqual({ required: ['Activated'], approved: false, reviewer: null })
  })

  it.each(['DISMISSED', 'CHANGES_REQUESTED'])(
    'revokes an approval after %s',
    (state) => {
      expect(evaluate([{ ...approved, state, id: 2 }, approved]).approved).toBe(
        false,
      )
    },
  )

  it('keeps an approval after the reviewer leaves an ordinary comment', () => {
    expect(
      evaluate([approved, { ...approved, state: 'COMMENTED', id: 2 }]).approved,
    ).toBe(true)
  })

  it('allows a second designated reviewer to approve after a dismissal', () => {
    expect(
      evaluate([
        approved,
        { ...approved, state: 'DISMISSED', id: 2 },
        { ...approved, reviewer: 'product', id: 3 },
      ]).reviewer,
    ).toBe('product')
  })
})
