import { describe, expect, it } from 'vitest'
import { outreachPaymentDescription } from './outreachPaymentDescription.util'

describe('outreachPaymentDescription', () => {
  it.each([
    ['text', 1240, '1,240 text messages'],
    ['text', 1, '1 text message'],
    ['call', 3000, '3,000 calls'],
    ['email', 2000, '2,000 emails'],
    ['email', 1, '1 email'],
  ] as const)('describes %s x%d as %s', (unit, count, expected) => {
    expect(outreachPaymentDescription(unit, count)).toBe(expected)
  })
})
