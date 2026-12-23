import { describe, expect, it } from 'vitest'
import {
  ResidentPhoneSchema,
  ResidentPhoneSyncResponseSchema,
} from './ResidentPhone.schema'
import { ResidentProfileLookupResponseSchema } from './ResidentProfile.schema'

describe('ResidentPhoneSchema', () => {
  it('carries the number and the verified timestamp', () => {
    const parsed = ResidentPhoneSchema.parse({
      number: '+15551234567',
      verifiedAt: '2026-12-18T00:00:00.000Z',
    })

    expect(parsed.number).toBe('+15551234567')
    expect(parsed.verifiedAt).toBeInstanceOf(Date)
  })

  // The column is nullable because a number that was typed rather than
  // verified has no stamp; the server only returns a phone that has one.
  it('allows the verified timestamp to be null', () => {
    expect(
      ResidentPhoneSchema.parse({ number: '+15551234567', verifiedAt: null })
        .verifiedAt,
    ).toBeNull()
  })

  it('accepts a sync response with one phone', () => {
    const parsed = ResidentPhoneSyncResponseSchema.parse({
      phone: { number: '+15551234567', verifiedAt: null },
    })

    expect(parsed.phone.number).toBe('+15551234567')
  })
})

describe('ResidentProfileLookupResponseSchema phone', () => {
  it('allows the phone to be null when none is verified', () => {
    expect(
      ResidentProfileLookupResponseSchema.parse({
        profile: null,
        consentAcceptedAt: null,
        phone: null,
      }).phone,
    ).toBeNull()
  })

  it('carries the verified phone alongside the profile', () => {
    const parsed = ResidentProfileLookupResponseSchema.parse({
      profile: null,
      consentAcceptedAt: null,
      phone: {
        number: '+15551234567',
        verifiedAt: '2026-12-18T00:00:00.000Z',
      },
    })

    expect(parsed.phone?.number).toBe('+15551234567')
    expect(parsed.phone?.verifiedAt).toBeInstanceOf(Date)
  })
})
