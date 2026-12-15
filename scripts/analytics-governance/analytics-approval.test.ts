import { describe, expect, it } from 'vitest'
import {
  changedProtectedMetrics,
  evaluateAnalyticsApproval,
  pushersFrom,
  type AnalyticsReview,
} from './analytics-approval'

const evaluate = (
  reviews: AnalyticsReview[],
  changedEvents = ['Activated'],
  changedMetrics: string[] = [],
) =>
  evaluateAnalyticsApproval({
    changedEvents,
    changedMetrics,
    protectedEvents: new Set(['Activated']),
    author: 'author',
    head: 'latest',
    approvers: ['analyst', 'product'],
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
      events: [],
      metrics: [],
      approved: true,
      reviewer: null,
    })
  })

  it('passes a current commit approval from a designated reviewer', () => {
    expect(
      evaluate([approved], ['Activated', 'Activated', 'Ordinary']),
    ).toEqual({
      required: ['Activated'],
      events: ['Activated'],
      metrics: [],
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
    ).toEqual({
      required: ['Activated'],
      events: ['Activated'],
      metrics: [],
      approved: false,
      reviewer: null,
    })
  })

  it('passes a change a designated reviewer authored without a second approval', () => {
    const own = (author: string, pushers = [author.toLowerCase()]) =>
      evaluateAnalyticsApproval({
        changedEvents: ['Activated'],
        changedMetrics: ['Activated'],
        protectedEvents: new Set(['Activated']),
        author,
        pushers,
        head: 'latest',
        approvers: ['analyst', 'product'],
        reviews: [],
      })
    expect(own('Product')).toEqual({
      required: ['Activated', 'Activated'],
      events: ['Activated'],
      metrics: ['Activated'],
      approved: true,
      reviewer: 'Product',
    })
    expect(own('author').approved).toBe(false)
  })

  it('needs an approval when anyone else pushed to a PR a designated reviewer opened', () => {
    const own = (pushers: (string | null)[]) =>
      evaluateAnalyticsApproval({
        changedEvents: ['Activated'],
        protectedEvents: new Set(['Activated']),
        author: 'product',
        pushers,
        head: 'latest',
        approvers: ['analyst', 'product'],
        reviews: [],
      }).approved
    expect(own(['product', 'outsider'])).toBe(false)
    expect(own(['product', null])).toBe(false)
    expect(own([])).toBe(false)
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

  it('needs a review for a governed metric definition without an event change', () => {
    expect(evaluate([], ['Ordinary'], ['Activated'])).toEqual({
      required: ['Activated'],
      events: [],
      metrics: ['Activated'],
      approved: false,
      reviewer: null,
    })
    expect(evaluate([approved], ['Ordinary'], ['Activated']).approved).toBe(
      true,
    )
  })
})

const metric = (name: string, body = 'business_rule: {counts: Anyone}') => `
metrics:
  - name: ${name}
    description: A governed metric.
    config:
      meta:
        anchored_on:
          - event: Activated
        ${body}
`

const semantic = (...files: string[]) => files

describe('governed metric definitions', () => {
  it('passes an unchanged semantic layer', () => {
    expect(
      changedProtectedMetrics(semantic(metric('win')), semantic(metric('win'))),
    ).toEqual([])
  })

  it('catches a re-anchor, a business-rule edit, and a dropped key metric', () => {
    expect(
      changedProtectedMetrics(
        semantic(metric('win')),
        semantic(metric('win').replace('event: Activated', 'event: Other')),
      ),
    ).toEqual(['win'])
    expect(
      changedProtectedMetrics(
        semantic(metric('win')),
        semantic(metric('win', 'business_rule: {counts: Candidates}')),
      ),
    ).toEqual(['win'])
    expect(
      changedProtectedMetrics(
        semantic(metric('win'), metric('extra')),
        semantic(metric('win')),
      ),
    ).toEqual(['extra'])
  })

  it('ignores a metric no watched leg anchors on', () => {
    const ordinary = (name: string, rule: string) => `
metrics:
  - name: ${name}
    config:
      meta:
        business_rule: {counts: ${rule}}
`
    expect(
      changedProtectedMetrics(
        semantic(ordinary('users', 'anyone')),
        semantic(ordinary('users', 'anyone who signed up')),
      ),
    ).toEqual([])
  })

  it('treats a reordered mapping as unchanged', () => {
    const reordered = `
metrics:
  - config:
      meta:
        anchored_on:
          - event: Activated
        business_rule: {counts: Anyone}
    description: A governed metric.
    name: win
`
    expect(
      changedProtectedMetrics(semantic(metric('win')), semantic(reordered)),
    ).toEqual([])
  })
})

describe('branch pushers', () => {
  const push = (actor: string | null, after: string, type = 'push') => ({
    type,
    actor,
    after,
  })

  it('reads every push back to the newest creation of the branch', () => {
    expect(
      pushersFrom(
        [
          push('product', 'head'),
          push(null, 'second'),
          push('product', 'first', 'branch_creation'),
          push('outsider', 'old', 'push'),
          push('outsider', 'older', 'branch_creation'),
        ],
        'head',
      ),
    ).toEqual(['product', null, 'product'])
  })

  it('returns nothing for a partial history', () => {
    expect(pushersFrom([push('product', 'head')], 'head')).toEqual([])
    expect(
      pushersFrom(
        [push('product', 'stale'), push('product', 'first', 'branch_creation')],
        'head',
      ),
    ).toEqual([])
    expect(pushersFrom([], 'head')).toEqual([])
  })
})
