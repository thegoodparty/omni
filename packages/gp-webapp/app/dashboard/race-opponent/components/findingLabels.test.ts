import { describe, it, expect } from 'vitest'
import { findingCategoryLabel, plainLabel } from './findingLabels'

describe('findingCategoryLabel', () => {
  it.each([
    ['residency', 'Residency'],
    ['record', 'Record in office'],
    ['statements', 'Public statements'],
    ['funding', 'Campaign money'],
    ['conflicts', 'Conflicts of interest'],
    ['narrative', 'Campaign message'],
  ])('names %s as %s', (category, label) => {
    expect(findingCategoryLabel(category)).toBe(label)
  })

  it('turns an unknown category into plain words', () => {
    expect(findingCategoryLabel('voting_record')).toBe('Voting record')
  })
})

describe('plainLabel', () => {
  it.each([
    ['opponent_name', 'Opponent name'],
    ['campaignWebsite', 'Campaign website'],
    ['bio', 'Bio'],
    ['Already plain', 'Already plain'],
  ])('turns %s into %s', (key, label) => {
    expect(plainLabel(key)).toBe(label)
  })
})
