import { describe, expect, it } from 'vitest'
import { ContactUploadMatchMethod } from '@/generated/prisma'
import type { FirstNameMatch } from '@/peopleDb/databricks/contactUploadMatchSql.util'
import {
  addressParts,
  decideFromCandidates,
  firstNameAliases,
  nameKey,
} from './contactUploadMatching.util'

const candidate = (
  personId: string,
  phoneAgrees: boolean,
  addressAgrees: boolean,
  candidateCount: number,
  firstNameMatch: FirstNameMatch = 'exact',
) => ({
  rowIndex: 0,
  personId,
  firstNameMatch,
  phoneAgrees,
  addressAgrees,
  candidateCount,
})

describe('nameKey', () => {
  it('keeps lowercase letters only', () => {
    expect(nameKey("O'Brien-Smith ")).toBe('obriensmith')
    expect(nameKey(null)).toBe('')
  })
})

describe('firstNameAliases', () => {
  it('reaches the full name from a nickname', () => {
    expect(firstNameAliases('bob')).toEqual(
      expect.arrayContaining(['bob', 'robert']),
    )
  })

  it.each([
    ['bob', 'bill'],
    ['ron', 'erin'],
    ['pat', 'peter'],
    ['tony', 'shelly'],
  ])('does not link %s to %s through a shared full name', (a, b) => {
    expect(firstNameAliases(a)).not.toContain(b)
  })

  it('reaches the nicknames from the full name', () => {
    expect(firstNameAliases('robert')).toEqual(
      expect.arrayContaining(['robert', 'bob', 'rob']),
    )
  })

  it('reaches a listed variant spelling', () => {
    expect(firstNameAliases('jonathon')).toContain('jonathan')
  })

  it('is the name alone when the list does not have it', () => {
    expect(firstNameAliases('zzyzx')).toEqual(['zzyzx'])
  })

  it('does not alias unrelated names', () => {
    expect(firstNameAliases('john')).not.toContain('joan')
  })
})

describe('addressParts', () => {
  it.each([
    [
      '123 Oak St',
      { house: '123', houseKey: '123', streetKey: 'oak', streetNameKey: 'oak' },
    ],
    [
      '123 N Oak Street Apt 4',
      {
        house: '123',
        houseKey: '123',
        streetKey: 'oak',
        streetNameKey: 'oak',
      },
    ],
    [
      '123A Main',
      {
        house: '123',
        houseKey: '123a',
        streetKey: 'main',
        streetNameKey: 'main',
      },
    ],
    [
      '123 N Oak Hill St',
      {
        house: '123',
        houseKey: '123',
        streetKey: 'oak',
        streetNameKey: 'oakhill',
      },
    ],
    [
      'PO Box 5',
      { house: null, houseKey: null, streetKey: null, streetNameKey: null },
    ],
    [
      null,
      { house: null, houseKey: null, streetKey: null, streetNameKey: null },
    ],
  ])('%s', (input, expected) => {
    expect(addressParts(input)).toEqual(expected)
  })

  // The import path compares a first token by prefix, so 'Oak St' and
  // 'Oakwood Ave' agree there: 'oakwood' LIKE 'oak%'. The resident path
  // compares streetNameKey exactly, which is what tells them apart.
  it('separates Oak St from Oakwood Ave in the whole-name key', () => {
    expect(addressParts('123 Oak St').streetNameKey).not.toBe(
      addressParts('123 Oakwood Ave').streetNameKey,
    )
    expect(
      addressParts('123 Oakwood Ave').streetKey?.startsWith(
        addressParts('123 Oak St').streetKey ?? '',
      ),
    ).toBe(true)
  })

  it('keeps a house number letter so 123A agrees with 123A', () => {
    expect(addressParts('123A Oak St').houseKey).not.toBe(
      addressParts('123 Oak St').houseKey,
    )
  })

  it('ignores a designator difference and a leading direction', () => {
    expect(addressParts('123 North Oak Street').streetNameKey).toBe(
      addressParts('123 Oak St').streetNameKey,
    )
  })

  // A street named after a direction is a street, and L2 keys it as its own
  // name: `123 North Street` is 'north' there. Dropping the token leaves the
  // bare designator, which never equals the warehouse's value.
  it.each([
    ['123 North Street', 'north'],
    ['123 South Ave', 'south'],
    ['123 East St', 'east'],
    ['123 West Street', 'west'],
    ['123 N North St', 'north'],
  ])('keeps the name of a street called %s as %s', (line, expected) => {
    expect(addressParts(line).streetNameKey).toBe(expected)
  })

  // The import path's `house` is the leading digit run, which is what it has
  // always compared. Joining a hyphenated range would change an existing
  // import's address agreement, and this change promises imports are untouched.
  it.each([
    ['123-125 Main', '123'],
    ['12-34 Oak', '12'],
    ['123.5 Oak', '123'],
    ['12B3 Oak', '12'],
  ])('keeps the import house key for %s as %s', (line, expected) => {
    expect(addressParts(line).house).toBe(expected)
  })

  // A street actually named Court, Way or Place is a real street. Stripping
  // its only token to nothing would key it as null and silently never agree
  // with the same street in the voter file.
  it.each(['123 Court St', '123 Court Street', '99 Court'])(
    'keeps the name of a street called %s',
    (line) => {
      expect(addressParts(line).streetNameKey).toBe('court')
    },
  )

  it('keeps a post-direction out of the key, one of them', () => {
    expect(addressParts('123 Main St N').streetNameKey).toBe('main')
    expect(addressParts('123 Main St NW').streetNameKey).toBe('main')
  })

  it('cuts a hash unit line off the name', () => {
    expect(addressParts('123 Main St #4').streetNameKey).toBe('main')
    expect(addressParts('123 Oak Ave #12').streetNameKey).toBe('oak')
  })

  // `streetKey` is the import's key and an import compares it by prefix
  // (`street_key LIKE concat(i.street_key, '%')`), so a `#` must not change its
  // reach. These are the values it keyed before the strict name key existed:
  // cutting the hash for streetKey too would turn '4' into null (never agrees)
  // and 'oak2' into 'oak' (newly agrees with every Oak street at house 123).
  it.each([
    ['123 Main St #4', 'main'],
    ['123 #4 Main', '4'],
    ['123 Oak#2', 'oak2'],
    ['123 Oak Ave #12', 'oak'],
  ])('keeps the import street key for %s as %s', (line, expected) => {
    expect(addressParts(line).streetKey).toBe(expected)
  })

  // A bare number at the end is a highway, not a unit.
  it('keeps a highway number in the name', () => {
    expect(addressParts('123 Highway 9').streetNameKey).toBe('highway9')
  })

  it('still drops a trailing designator when a name precedes it', () => {
    expect(addressParts('123 Washington Ave').streetNameKey).toBe('washington')
  })

  // Run, Pass, Way and Loop are real street-name words as well as designators.
  // Popping a run of trailing designators would key 'Fox Run Rd' as 'fox', which
  // never equals the warehouse's 'foxrun' and silently drops the address match.
  it.each([
    ['123 Fox Run Rd', 'foxrun'],
    ['123 Cedar Pass Rd', 'cedarpass'],
    ['123 Country Club Loop Rd', 'countryclubloop'],
    ['123 Mill Run Dr', 'millrun'],
  ])('keeps the name words of %s as %s', (line, expected) => {
    expect(addressParts(line).streetNameKey).toBe(expected)
  })
})

describe('decideFromCandidates', () => {
  it('is new when nobody is a candidate', () => {
    expect(decideFromCandidates([])).toBeNull()
  })

  it('matches the one candidate agreeing on phone', () => {
    expect(
      decideFromCandidates([
        candidate('a', true, false, 2),
        candidate('b', false, false, 2),
      ]),
    ).toMatchObject({
      outcome: 'matched',
      method: ContactUploadMatchMethod.name_and_phone,
      firstNameMatch: 'exact',
      personId: 'a',
    })
  })

  it('matches the one candidate agreeing on address', () => {
    expect(
      decideFromCandidates([candidate('a', false, true, 1)]),
    ).toMatchObject({
      outcome: 'matched',
      method: ContactUploadMatchMethod.name_and_address,
      personId: 'a',
    })
  })

  it.each<[string, FirstNameMatch]>([
    ['john against johnathan (prefix)', 'prefix'],
    ['bob against robert (alias)', 'alias'],
    ['jonathon against jonathan (alias)', 'alias'],
  ])('matches %s with the same phone', (_, firstNameMatch) => {
    expect(
      decideFromCandidates([candidate('a', true, false, 1, firstNameMatch)]),
    ).toMatchObject({
      outcome: 'matched',
      method: ContactUploadMatchMethod.name_and_phone,
      firstNameMatch,
      personId: 'a',
    })
  })

  it('never matches a typo, even agreeing on phone and address (john against joan)', () => {
    expect(
      decideFromCandidates([candidate('a', true, true, 1, 'typo')]),
    ).toEqual({
      outcome: 'needs_input',
      method: null,
      firstNameMatch: null,
      personId: null,
      isNewPerson: false,
      candidatePersonIds: ['a'],
      suggestedPersonId: null,
    })
  })

  it('does not match a nickname on the name alone', () => {
    expect(
      decideFromCandidates([candidate('a', false, false, 1, 'alias')]),
    ).toMatchObject({
      outcome: 'needs_input',
      candidatePersonIds: ['a'],
      suggestedPersonId: null,
    })
  })

  it('matches the candidate agreeing on both phone and address over one agreeing on phone', () => {
    expect(
      decideFromCandidates([
        candidate('a', true, false, 2),
        candidate('b', true, true, 2),
      ]),
    ).toMatchObject({
      outcome: 'matched',
      method: ContactUploadMatchMethod.name_and_phone,
      personId: 'b',
    })
  })

  it('matches the exact name over a nickname agreeing on the same phone', () => {
    expect(
      decideFromCandidates([
        candidate('a', true, false, 2, 'alias'),
        candidate('b', true, false, 2, 'exact'),
      ]),
    ).toMatchObject({
      outcome: 'matched',
      firstNameMatch: 'exact',
      personId: 'b',
    })
  })

  it('matches a nickname agreeing on phone over an exact name agreeing on nothing', () => {
    expect(
      decideFromCandidates([
        candidate('a', false, false, 2, 'exact'),
        candidate('b', true, false, 2, 'alias'),
      ]),
    ).toMatchObject({
      outcome: 'matched',
      firstNameMatch: 'alias',
      personId: 'b',
    })
  })

  it('asks when a typo outscores the strongest candidate that could match', () => {
    expect(
      decideFromCandidates([
        candidate('a', true, false, 2, 'alias'),
        candidate('b', true, true, 2, 'typo'),
      ]),
    ).toMatchObject({
      outcome: 'needs_input',
      candidatePersonIds: ['b', 'a'],
    })
  })

  it('asks on a tie, listing every candidate by score', () => {
    expect(
      decideFromCandidates([
        candidate('c', false, false, 3),
        candidate('b', false, true, 3),
        candidate('a', true, false, 3),
      ]),
    ).toMatchObject({
      outcome: 'needs_input',
      personId: null,
      candidatePersonIds: ['a', 'b', 'c'],
      suggestedPersonId: null,
    })
  })

  it('suggests the lone candidate sharing the exact name when nothing else agrees', () => {
    expect(decideFromCandidates([candidate('a', false, false, 1)])).toEqual({
      outcome: 'needs_input',
      method: null,
      firstNameMatch: null,
      personId: null,
      isNewPerson: false,
      candidatePersonIds: ['a'],
      suggestedPersonId: 'a',
    })
  })

  it('lists everyone when several share the name and none agree', () => {
    expect(
      decideFromCandidates([
        candidate('b', false, false, 12),
        candidate('a', false, false, 12),
      ]),
    ).toMatchObject({
      outcome: 'needs_input',
      candidatePersonIds: ['a', 'b'],
      suggestedPersonId: null,
    })
  })
})
