import { describe, expect, it } from 'vitest'
import { duplicateName } from './duplicateOutreach'

describe('duplicateName', () => {
  it('puts Duplicate in front of the name', () => {
    expect(duplicateName('Early voting reminder')).toBe(
      'Duplicate - Early voting reminder',
    )
  })

  it('names an unnamed outreach', () => {
    expect(duplicateName(null)).toBe('Duplicate - Untitled outreach')
    expect(duplicateName('   ')).toBe('Duplicate - Untitled outreach')
  })

  it('stays within the 60-character name limit', () => {
    const longest =
      `${'Renters in 98103 and nearby precincts '.repeat(2)}`.slice(0, 60)
    const copy = duplicateName(longest)
    expect(copy.length).toBeLessThanOrEqual(60)
    expect(copy.startsWith('Duplicate - Renters in 98103')).toBe(true)
  })
})
