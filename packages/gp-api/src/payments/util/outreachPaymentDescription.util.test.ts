import { describe, expect, it } from 'vitest'
import { outreachPaymentDescription } from './outreachPaymentDescription.util'

describe('outreachPaymentDescription', () => {
  it.each([
    ['text', 1240, 'Text outreach: 1,240 texts'],
    ['text', 1, 'Text outreach: 1 text'],
    ['poll', 500, 'Poll: 500 texts'],
    ['robocall', 3000, 'Robocall outreach: 3,000 calls'],
    ['email', 25, 'Email outreach: 25 emails'],
  ] as const)('describes %s x%d as %s', (kind, count, expected) => {
    expect(outreachPaymentDescription(kind, count)).toBe(expected)
  })
})
