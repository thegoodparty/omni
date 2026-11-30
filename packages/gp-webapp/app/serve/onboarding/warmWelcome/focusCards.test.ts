import { describe, expect, it } from 'vitest'
import type { FocusOption } from '@goodparty_org/contracts'
import { cardsReady, isRated, withLateFacts } from './focusCards'

const option = (overrides: Partial<FocusOption> = {}): FocusOption => ({
  key: 'c1',
  kind: 'ran_on',
  title: 'The flyering rule downtown',
  description: '',
  residentInterest: 'high',
  firstWin: 'weeks',
  recapLine: 'the flyering rule',
  ...overrides,
})

const unrated = (key: string): FocusOption =>
  option({ key, residentInterest: null, firstWin: null })

describe('isRated', () => {
  it('needs both facts: one alone is not a rating', () => {
    expect(isRated(option())).toBe(true)
    expect(isRated(option({ firstWin: null }))).toBe(false)
    expect(isRated(option({ residentInterest: null }))).toBe(false)
  })
})

describe('cardsReady', () => {
  const three = ['a', 'b', 'c'].map((key) => option({ key }))

  it('is ready with three rated cards, search running or not', () => {
    expect(cardsReady(three, false)).toBe(true)
  })

  it('waits while any card is unrated', () => {
    expect(cardsReady([...three.slice(0, 2), unrated('c')], true)).toBe(false)
  })

  it('waits on fewer than three while the search may still add some', () => {
    expect(cardsReady(three.slice(0, 1), false)).toBe(false)
    expect(cardsReady(three.slice(0, 1), true)).toBe(true)
  })

  it('is never ready with no cards', () => {
    expect(cardsReady([], true)).toBe(false)
  })
})

describe('withLateFacts', () => {
  const shown = [
    { ...option({ key: 'a' }), lateFacts: false },
    { ...unrated('b'), lateFacts: false },
  ]

  it('adds a rating to a card that was on screen without one', () => {
    const next = withLateFacts(shown, [
      option({ key: 'a' }),
      option({ key: 'b', residentInterest: 'low', firstWin: 'months' }),
    ])
    expect(next[1]).toMatchObject({
      key: 'b',
      residentInterest: 'low',
      firstWin: 'months',
      lateFacts: true,
    })
  })

  it('never changes a value that is already on screen', () => {
    const next = withLateFacts(shown, [
      option({ key: 'a', residentInterest: 'low', firstWin: 'year_or_more' }),
      unrated('b'),
    ])
    expect(next).toBe(shown)
  })

  it('keeps the cards on screen, whatever the list has become', () => {
    const next = withLateFacts(shown, [option({ key: 'z' })])
    expect(next.map((card) => card.key)).toEqual(['a', 'b'])
  })
})
