import { describe, expect, it } from 'vitest'
import {
  streetName,
  tractLabelParts,
  tractLabels,
} from './censusTractName.util'
import { neighborhoodOf } from '@/vendors/geoapify/services/geoapifyReverseGeocode.service'

describe('streetName', () => {
  it('title-cases the street name and designator', () => {
    expect(streetName({ street: 'HAYWOOD', designator: 'RD' })).toBe(
      'Haywood Rd',
    )
    expect(streetName({ street: '5TH', designator: null })).toBe('5th')
    expect(streetName({ street: null, designator: 'RD' })).toBeNull()
  })

  it('keeps a state route upper case, and leaves a county road alone', () => {
    expect(streetName({ street: 'NC 54', designator: null })).toBe('NC 54')
    expect(streetName({ street: 'NC HIGHWAY 55', designator: null })).toBe(
      'NC Highway 55',
    )
    expect(streetName({ street: 'TX 71', designator: null })).toBe('TX 71')
    expect(streetName({ street: 'CO RD 12', designator: null })).toBe(
      'Co Rd 12',
    )
    expect(streetName({ street: 'LA SALLE', designator: 'ST' })).toBe(
      'La Salle St',
    )
  })
})

describe('neighborhoodOf', () => {
  it('takes the most specific neighborhood field', () => {
    expect(
      neighborhoodOf({
        neighbourhood: 'Hawthorne',
        suburb: 'West Asheville',
        city: 'Asheville',
      }),
    ).toBe('Hawthorne')
  })

  it('never takes the city, the county or the road', () => {
    expect(
      neighborhoodOf({
        suburb: 'Asheville',
        district: 'Haywood Road',
        street: 'Haywood Road',
        city: 'Asheville',
      }),
    ).toBeNull()
    expect(
      neighborhoodOf({
        district: 'Buncombe County',
        county: 'Buncombe County',
      }),
    ).toBeNull()
  })
})

const row = (
  tractGeoid: string,
  name: string | null,
  point: { lat: number; lng: number } | null = null,
  street: string | null = null,
) => ({
  tractGeoid,
  name,
  source: name === null ? ('none' as const) : ('street' as const),
  street,
  lat: point?.lat ?? null,
  lng: point?.lng ?? null,
})

describe('tractLabels', () => {
  it('leaves unnamed tracts out and keeps distinct names', () => {
    const labels = tractLabels([
      {
        tractGeoid: '37021000100',
        name: 'Hawthorne',
        source: 'neighborhood',
        street: 'Haywood Rd',
        lat: null,
        lng: null,
      },
      row('37021000200', 'around State St', null, 'State St'),
      row('37021000300', null),
    ])
    expect([...labels]).toEqual([
      ['37021000100', 'Hawthorne'],
      ['37021000200', 'around State St'],
    ])
  })

  it('tells apart two alike street names by which way each lies', () => {
    const labels = tractLabels([
      row('48157673401', 'around Fulshear Lake Trce', {
        lat: 29.7,
        lng: -95.9,
      }),
      row('48157673402', 'around Fulshear Lake Trce', {
        lat: 29.69,
        lng: -95.88,
      }),
    ])
    expect([...labels.values()]).toEqual([
      'around Fulshear Lake Trce, to the northwest',
      'around Fulshear Lake Trce, to the southeast',
    ])
  })

  it('names each of three alike tracts by direction', () => {
    const labels = tractLabels([
      row('1', 'around Haywood Rd', { lat: 35.6, lng: -82.6 }),
      row('2', 'around Haywood Rd', { lat: 35.6, lng: -82.5 }),
      row('3', 'around Haywood Rd', { lat: 35.7, lng: -82.55 }),
    ])
    expect([...labels.values()]).toEqual([
      'around Haywood Rd, to the southwest',
      'around Haywood Rd, to the southeast',
      'around Haywood Rd, to the north',
    ])
  })

  it('never falls back to a number: alike tracts with no point go unlabeled', () => {
    const labels = tractLabels([
      row('48157673401', 'around Haywood Rd', { lat: 35.6, lng: -82.5 }),
      row('48157673402', 'around Haywood Rd'),
      row('48157673403', 'Hawthorne'),
    ])
    expect([...labels]).toEqual([['48157673403', 'Hawthorne']])
    expect([...labels.values()].join(' ')).not.toMatch(/\d/)
  })

  it('leaves out alike tracts that lie the same way', () => {
    const labels = tractLabels([
      row('1', 'around Haywood Rd', { lat: 35.6, lng: -82.5 }),
      row('2', 'around Haywood Rd', { lat: 35.6, lng: -82.5 }),
    ])
    expect(labels.size).toBe(0)
  })
})

describe('tractLabelParts', () => {
  it('keeps the name, the street and the direction apart', () => {
    const parts = tractLabelParts([
      row('1', 'around Fulshear Lake Trce', { lat: 29.7, lng: -95.9 }),
      row('2', 'around Fulshear Lake Trce', { lat: 29.69, lng: -95.88 }),
      {
        tractGeoid: '3',
        name: 'West Asheville',
        source: 'neighborhood',
        street: 'Haywood Rd',
        lat: null,
        lng: null,
      },
      {
        tractGeoid: '4',
        name: 'West Asheville',
        source: 'neighborhood',
        street: 'State St',
        lat: null,
        lng: null,
      },
      row('5', 'around Redbird Ln'),
    ])
    expect([...parts]).toEqual([
      ['1', { name: 'around Fulshear Lake Trce', direction: 'northwest' }],
      ['2', { name: 'around Fulshear Lake Trce', direction: 'southeast' }],
      ['3', { name: 'West Asheville', street: 'Haywood Rd' }],
      ['4', { name: 'West Asheville', street: 'State St' }],
      ['5', { name: 'around Redbird Ln' }],
    ])
    expect(
      tractLabels([
        {
          tractGeoid: '3',
          name: 'West Asheville',
          source: 'neighborhood',
          street: 'Haywood Rd',
          lat: null,
          lng: null,
        },
        {
          tractGeoid: '4',
          name: 'West Asheville',
          source: 'neighborhood',
          street: 'State St',
          lat: null,
          lng: null,
        },
      ]).get('3'),
    ).toBe('West Asheville, around Haywood Rd')
  })
})
