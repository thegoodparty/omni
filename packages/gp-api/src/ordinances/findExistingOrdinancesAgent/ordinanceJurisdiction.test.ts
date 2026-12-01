import { describe, expect, it } from 'vitest'
import { classifyOffice } from './ordinanceJurisdiction'

// The derivation the prompt describes, computed. The judge found a state seat
// return a found code and a township settle on a guessed county; both are
// properties of the input string, so they are tested here rather than left to
// how a run reads prose.
describe('classifyOffice', () => {
  it('classifies a state legislative seat', () => {
    expect(
      classifyOffice('House of Delegates - District 12', null),
    ).toMatchObject({ kind: 'state' })

    for (const office of [
      'State Senate - District 4',
      'House of Representatives District 7',
      'General Assembly',
      'State House - District 2',
    ]) {
      expect(classifyOffice(office, null).kind).toBe('state')
    }
  })

  it('classifies a county office as the county, keeping or taking its county', () => {
    expect(
      classifyOffice('Washington County Commissioners', null),
    ).toMatchObject({
      kind: 'county',
      place: 'Washington County',
      county: 'Washington',
    })
  })

  it('reads a county from an "X County:" office prefix', () => {
    expect(
      classifyOffice('Washington County: Muskingum Township Trustee', null),
    ).toMatchObject({
      kind: 'township',
      place: 'Muskingum Township',
      county: 'Washington',
    })
  })

  // "Bethel Township" is not "Bethel": the suffix is what keeps a township
  // distinct from a city of the same name.
  it('keeps the township suffix', () => {
    expect(classifyOffice('Bethel Township Trustees', null)).toMatchObject({
      kind: 'township',
      place: 'Bethel Township',
    })
  })

  // The judge found a township resolved to one county with no evidence. The
  // classification must not supply a county the input never named.
  it('never invents a county for a township with no county in the input', () => {
    expect(classifyOffice('Jackson Township Trustee', null)).toMatchObject({
      kind: 'township',
      place: 'Jackson Township',
      county: null,
    })
  })

  it('passes an input county through and keeps it on a township', () => {
    expect(classifyOffice('Jackson Township Trustee', 'Stark')).toMatchObject({
      kind: 'township',
      county: 'Stark',
    })
  })

  it('strips the district clause and the governing body', () => {
    expect(classifyOffice('Ramsey City Council', null)).toMatchObject({
      kind: 'municipal',
      place: 'Ramsey',
      county: null,
    })
    expect(
      classifyOffice('Fayetteville City Council - Ward 2', null),
    ).toMatchObject({ kind: 'municipal', place: 'Fayetteville' })
    expect(classifyOffice('Town of Amherst Select Board', null)).toMatchObject({
      kind: 'municipal',
      place: 'Amherst',
    })
  })

  it('normalizes whitespace', () => {
    expect(classifyOffice('  Moab   City Council ', null).place).toBe('Moab')
  })
})
