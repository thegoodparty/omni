import { describe, expect, it } from 'vitest'
import { TeamInviteMetadataSchema } from './TeamInviteMetadata.schema'

const base = {
  organizationSlug: 'campaign-1',
  role: 'volunteer' as const,
  name: 'Pending Person',
  invitedByUserId: 7,
}

// phone is read back off Clerk publicMetadata some earlier write persisted, so
// it parses as stored rather than as a fresh write. A pending invite created
// before the canonical form existed must still resolve, and still be
// acceptable — one unparseable field fails the whole object, so a strict phone
// check would make the invitation disappear instead of just dropping its phone.
describe('TeamInviteMetadataSchema phone', () => {
  it.each([
    ['an E.164 number', '+15551234567'],
    ['bare NANP digits, what the form sent', '5551234567'],
    ['a formatted number', '(555) 123-4567'],
    ['a leading-0 national number', '07700900123'],
  ])('keeps an invite whose stored phone is %s', (_label, phone) => {
    const result = TeamInviteMetadataSchema.safeParse({ ...base, phone })

    expect(result.success).toBe(true)
    expect(result.success && result.data.phone).toBe(phone)
  })

  it('still parses an invite with no phone', () => {
    const result = TeamInviteMetadataSchema.safeParse(base)

    expect(result.success).toBe(true)
    expect(result.success && result.data.phone).toBeUndefined()
  })

  it('still rejects a phone field that is not a phone number', () => {
    const result = TeamInviteMetadataSchema.safeParse({
      ...base,
      phone: 'ARBITRARY-INJECTED-VALUE',
    })

    expect(result.success).toBe(false)
  })
})
