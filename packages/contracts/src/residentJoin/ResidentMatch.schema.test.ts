import { describe, expect, it } from 'vitest'
import {
  ResidentMatchRequestSchema,
  ResidentMatchResponseSchema,
} from './ResidentMatch.schema'

describe('ResidentMatchRequestSchema', () => {
  it('runs a match with no decision', () => {
    expect(ResidentMatchRequestSchema.parse({ officeSlug: 'eo-city' })).toEqual(
      {
        officeSlug: 'eo-city',
      },
    )
  })

  it('takes a reject with no person to confirm', () => {
    expect(
      ResidentMatchRequestSchema.parse({
        officeSlug: 'eo-city',
        decision: 'reject',
      }),
    ).toEqual({ officeSlug: 'eo-city', decision: 'reject' })
  })

  it('requires the person a confirm is confirming', () => {
    expect(() =>
      ResidentMatchRequestSchema.parse({
        officeSlug: 'eo-city',
        decision: 'confirm',
      }),
    ).toThrow(/confirm needs the person/)
  })

  it('rejects a decision it does not know', () => {
    expect(() =>
      ResidentMatchRequestSchema.parse({
        officeSlug: 'eo-city',
        decision: 'maybe',
      }),
    ).toThrow()
  })
})

describe('ResidentMatchResponseSchema', () => {
  it('carries a candidate with its reason', () => {
    const parsed = ResidentMatchResponseSchema.parse({
      outcome: 'verified',
      residentPersonId: null,
      confirmable: true,
      candidate: {
        personId: 'person-a',
        firstName: 'Jane',
        lastName: 'Doe',
        age: 41,
        addressLine: '123 Oak St',
      },
      match: {
        nameAgrees: true,
        phoneAgrees: false,
        addressAgrees: true,
        matchedOn: 'name_and_address',
      },
    })

    expect(parsed.candidate?.personId).toBe('person-a')
    expect(parsed.match?.matchedOn).toBe('name_and_address')
  })

  it('carries a recorded person with no candidate', () => {
    expect(
      ResidentMatchResponseSchema.parse({
        outcome: 'new',
        residentPersonId: 'person-b',
        candidate: null,
        match: null,
        confirmable: false,
      }),
    ).toEqual({
      outcome: 'new',
      residentPersonId: 'person-b',
      candidate: null,
      match: null,
      confirmable: false,
    })
  })

  it('rejects an outcome it does not know', () => {
    expect(() =>
      ResidentMatchResponseSchema.parse({
        outcome: 'maybe',
        residentPersonId: null,
        candidate: null,
        match: null,
        confirmable: false,
      }),
    ).toThrow()
  })
})
