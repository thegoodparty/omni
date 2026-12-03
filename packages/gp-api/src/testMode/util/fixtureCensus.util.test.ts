import { describe, expect, it } from 'vitest'
import { fixtureCells, fixturePoints, marginalsOf } from './fixtureCensus.util'

const totals = (
  cells: Array<{ values: Record<string, string>; count: number }>,
  dimension: string,
) => {
  const out: Record<string, number> = {}
  for (const { values, count } of cells) {
    const value = values[dimension]
    if (value) out[value] = (out[value] ?? 0) + count
  }
  return out
}

describe('fixtureCells', () => {
  it('holds each dimension to its share exactly', () => {
    const cells = fixtureCells(
      {
        age: { '18to24': 0.1, '35to44': 0.5, '65plus': 0.4 },
        gender: { female: 0.52, male: 0.48 },
      },
      100,
    )

    expect(totals(cells, 'age')).toEqual({
      '18to24': 10,
      '35to44': 50,
      '65plus': 40,
    })
    expect(totals(cells, 'gender')).toEqual({ female: 52, male: 48 })
  })

  it('gives the remainders to the largest fractions', () => {
    const cells = fixtureCells({ tract: { a: 1, b: 1, c: 1 } }, 10)

    expect(totals(cells, 'tract')).toEqual({ a: 4, b: 3, c: 3 })
  })

  it('writes no one when there is no one', () => {
    expect(fixtureCells({ age: { '65plus': 1 } }, 0)).toEqual([])
  })
})

describe('marginalsOf', () => {
  it('sums each value of each dimension, leaving unknowns out', () => {
    expect(
      marginalsOf([
        { count: 3, values: { age: '65plus', gender: null } },
        { count: 2, values: { age: '65plus', gender: 'male' } },
      ]),
    ).toEqual({ age: { '65plus': 5 }, gender: { male: 2 } })
  })
})

describe('fixturePoints', () => {
  it('draws points from the centroids by their counts', () => {
    const points = fixturePoints(
      [
        { lat: 1, lng: 1, count: 30 },
        { lat: 2, lng: 2, count: 10 },
      ],
      4,
    )

    expect(points.filter(({ lat }) => lat === 1)).toHaveLength(3)
    expect(points.filter(({ lat }) => lat === 2)).toHaveLength(1)
  })
})
