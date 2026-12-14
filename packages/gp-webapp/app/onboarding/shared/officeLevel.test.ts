import { describe, expect, it } from 'vitest'
import { toBallotReadyPositionLevel } from './officeLevel'

describe('toBallotReadyPositionLevel', () => {
  it('maps a lean list row display level onto the BallotReady enum', () => {
    expect(toBallotReadyPositionLevel('City')).toBe('CITY')
    expect(toBallotReadyPositionLevel('Township')).toBe('TOWNSHIP')
  })

  it('leaves an already-enum level alone', () => {
    expect(toBallotReadyPositionLevel('COUNTY')).toBe('COUNTY')
  })

  it('drops a display level the enum has no member for', () => {
    // `details.ballotLevel` is validated server-side; persisting 'JUDICIAL'
    // would reject the whole campaign update.
    expect(toBallotReadyPositionLevel('Judicial')).toBeUndefined()
  })

  it('drops a missing level', () => {
    expect(toBallotReadyPositionLevel(undefined)).toBeUndefined()
  })
})
