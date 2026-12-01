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

  // The a10 case verbatim: a New Jersey "Washington Township Committee" must be
  // a township with no county, or it bypasses the collision rule entirely and
  // the run picks one of the many Washington Townships.
  it('classifies the exact a10 office as a township with no county', () => {
    expect(classifyOffice('Washington Township Committee', null)).toMatchObject(
      { kind: 'township', place: 'Washington Township', county: null },
    )
  })

  // Every governing body a township actually writes, because each one that is
  // missing here is a case that falls through to "municipal" and skips the rule.
  it.each([
    'Jackson Township Committee',
    'Jackson Township Council',
    'Jackson Township Council Member',
    'Jackson Township Board',
    'Jackson Township Trustee',
    'Jackson Township Trustees',
    'Jackson Township Supervisor',
    'Jackson Township Clerk',
    'Jackson Township Fiscal Officer',
  ])('classifies "%s" as a township', (office) => {
    expect(classifyOffice(office, null)).toMatchObject({
      kind: 'township',
      place: 'Jackson Township',
    })
  })

  // The suffix alone is decisive: a bare township name still recurs across
  // counties, so it is a collision risk even with no governing body written.
  it('classifies a bare township name', () => {
    expect(classifyOffice('Washington Township', null)).toMatchObject({
      kind: 'township',
      place: 'Washington Township',
      county: null,
    })
  })

  it('does not turn a township into a municipal place', () => {
    // A township office must never reach the municipal branch, whatever body it
    // names: that branch is what stripped the suffix and lost the collision.
    for (const office of [
      'Washington Township Committee',
      'Washington Township Council',
      'Washington Township',
    ]) {
      expect(classifyOffice(office, null).kind).not.toBe('municipal')
    }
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
