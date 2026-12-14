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

  it('requires no person to confirm, because confirming is refused on decision alone', () => {
    expect(
      ResidentMatchRequestSchema.parse({
        officeSlug: 'eo-city',
        decision: 'confirm',
      }),
    ).toEqual({ officeSlug: 'eo-city', decision: 'confirm' })
  })

  // An id on the body has nothing to act on, so it must not survive parsing and
  // give a later change something to bind.
  it('drops a person id the caller sends', () => {
    expect(
      ResidentMatchRequestSchema.parse({
        officeSlug: 'eo-city',
        decision: 'confirm',
        personId: '0a0a0a0a-0000-4000-8000-00000000000a',
      }),
    ).toEqual({ officeSlug: 'eo-city', decision: 'confirm' })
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

    expect(parsed.candidate?.firstName).toBe('Jane')
    expect(parsed.match?.matchedOn).toBe('name_and_address')
  })

  // The candidate is a name the resident is asked to recognise, not a lookup
  // result about somebody else: no internal id, and nothing the caller did not
  // bring. A `personId` here used to let any resident read back an internal
  // voter id for a typed name.
  it('carries no internal person id on the candidate', () => {
    const parsed = ResidentMatchResponseSchema.parse({
      outcome: 'verified',
      residentPersonId: null,
      confirmable: false,
      candidate: {
        firstName: 'Jane',
        lastName: 'Doe',
        age: null,
        addressLine: '123 Oak St',
        personId: 'person-a',
      },
      match: null,
    })

    expect(parsed.candidate).toEqual({
      firstName: 'Jane',
      lastName: 'Doe',
      age: null,
      addressLine: '123 Oak St',
    })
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
