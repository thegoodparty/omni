import { describe, expect, it } from 'vitest'
import { cityFromDistrictName, cityNameCase } from './DistrictCity'

describe('cityFromDistrictName', () => {
  it.each([
    ['Fayetteville Ward 4', 'Fayetteville'],
    ['City of Kyle', 'Kyle'],
    ['Pocatello City (Est.)', 'Pocatello'],
    ['Dubuque City Ward 3', 'Dubuque'],
    ['Flint City Ward 3 (Est.)', 'Flint'],
    ['Alvin City Cncl D', 'Alvin'],
    ['Phoenix City Cncl 8', 'Phoenix'],
    ['New York City Cncl Dist 25 (Est.)', 'New York'],
    ['Council Bluffs City', 'Council Bluffs'],
    ['Council Bluffs City Council District 2', 'Council Bluffs'],
    ['Ward Town', 'Ward'],
    ['Council City (Est.)', 'Council'],
  ])('names the place in %s', (district, place) => {
    expect(cityFromDistrictName(district)).toBe(place)
  })

  it.each([
    ['MONA SHORES PUBLIC SCHLS', 'MONA SHORES PUBLIC SCHOOLS'],
    ['LEE CNTY SCHL BD DIST 1', 'LEE CNTY SCHOOL BD DIST 1'],
    ['Laker Schls', 'Laker Schools'],
    ['Schlater City', 'Schlater'],
  ])('spells out school in %s', (district, place) => {
    expect(cityFromDistrictName(district)).toBe(place)
  })

  it('reads a school district as Schools once cased', () => {
    const place = cityFromDistrictName('TRAVERSE CITY AREA PUBLIC SCHLS')
    expect(place && cityNameCase(place)).toBe(
      'Traverse City Area Public Schools',
    )
  })

  it.each(['05', ''])('names no place for %s', (district) => {
    expect(cityFromDistrictName(district)).toBeNull()
  })
})

describe('cityNameCase', () => {
  it.each([
    ['FAYETTEVILLE', 'Fayetteville'],
    ['WINSTON-SALEM', 'Winston-Salem'],
    ['MCALLEN', 'McAllen'],
    ["O'FALLON", "O'Fallon"],
    ["D'IBERVILLE", "D'Iberville"],
    ["PRINCE GEORGE'S", "Prince George's"],
    ['ISLE OF PALMS', 'Isle of Palms'],
    ['THE VILLAGES', 'The Villages'],
    ['CHAPEL HILL', 'Chapel Hill'],
  ])('title-cases %s', (name, cased) => {
    expect(cityNameCase(name)).toBe(cased)
  })

  it.each([
    ['RALEIGH, NC', 'Raleigh, NC'],
    ['Austin, Tx', 'Austin, TX'],
    ['nc', 'NC'],
    ['PORTLAND OR', 'Portland Or'],
  ])('keeps the state code in %s upper case', (name, cased) => {
    expect(cityNameCase(name)).toBe(cased)
  })

  it.each(['Fayetteville', 'McAllen', 'Isle Of Palms', 'DeKalb', '05'])(
    'leaves %s as it arrived',
    (name) => {
      expect(cityNameCase(name)).toBe(name)
    },
  )
})
