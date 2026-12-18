import { randomUUID } from 'crypto'
import { useTestService } from '@/test-service'
import { describe, expect, it, onTestFinished, vi } from 'vitest'
import { ManagedCivicPanelStatus } from '../../generated/prisma'
import { FeaturesService } from '@/features/services/features.service'
import { ClerkClient } from '@clerk/backend'
import { CLERK_CLIENT_PROVIDER_TOKEN } from '@/vendors/clerk/providers/clerk-client.provider'

const service = useTestService()

const pinFlag = (enabled: boolean) => {
  const spy = vi
    .spyOn(service.app.get(FeaturesService), 'isFeatureEnabled')
    .mockResolvedValue(enabled)
  onTestFinished(() => spy.mockRestore())
  return spy
}

let seq = 0
const nextSlug = (label: string) => `${label}-${++seq}-${Date.now()}`

// A Serve office with an approved panel, and the caller holding a seat on it:
// the same gate the profile and match routes answer to.
const asResident = async (withSeat = true) => {
  pinFlag(true)
  const slug = `eo-${nextSlug('resident-phone')}`
  const owner = await service.prisma.user.create({
    data: {
      clerkId: `user_${randomUUID()}`,
      email: `${slug}@example.com`,
      firstName: 'Dana',
      lastName: 'Okafor',
    },
  })
  await service.prisma.organization.create({
    data: {
      slug,
      ownerId: owner.id,
      customPositionName: 'City Council',
    },
  })
  await service.prisma.electedOffice.create({
    data: { userId: owner.id, organizationSlug: slug },
  })
  const panel = await service.prisma.managedCivicPanel.create({
    data: {
      organizationSlug: slug,
      status: ManagedCivicPanelStatus.building,
      inviteMessage: 'Reply JOIN to hear from me.',
      consentVersion: 'v1',
      approvedAt: new Date(),
      goalMembers: 100,
    },
  })
  if (withSeat) {
    await service.prisma.civicPanelMembership.create({
      data: { civicPanelId: panel.id, userId: service.user.id },
    })
  }
  return slug
}

// Clerk's SDK is mocked at the raw call, the same way the other Clerk-reading
// suites do: there is no live Clerk user behind the test session, and the
// server-side read is the whole point of this route.
const mockClerkUser = (clerkUser: Record<string, unknown>) => {
  const clerkClient = service.app.get<ClerkClient>(CLERK_CLIENT_PROVIDER_TOKEN)
  const spy = vi
    .spyOn(clerkClient.users, 'getUser')
    .mockResolvedValue(clerkUser as never)
  onTestFinished(() => spy.mockRestore())
  return spy
}

const verifiedPrimary = (phoneNumber: string) => ({
  primaryPhoneNumber: {
    phoneNumber,
    verification: { status: 'verified' },
  },
})

const syncPhone = (officeSlug: string, patch = {}) =>
  service.client.post('/v1/resident-join/phone', {
    officeSlug,
    ...patch,
  })

const storedUser = () =>
  service.prisma.user.findUniqueOrThrow({ where: { id: service.user.id } })

describe('POST /v1/resident-join/phone', () => {
  it('404s a resident with no panel seat and writes nothing', async () => {
    const slug = await asResident(false)
    mockClerkUser(verifiedPrimary('+15551234567'))

    const res = await syncPhone(slug)

    expect(res.status).toBe(404)
    expect((await storedUser()).phone).toBeNull()
    expect((await storedUser()).phoneVerifiedAt).toBeNull()
  })

  it('400s a Clerk user with no primary phone', async () => {
    const slug = await asResident()
    mockClerkUser({ primaryPhoneNumber: null })

    const res = await syncPhone(slug)

    expect(res.status).toBe(400)
    expect((await storedUser()).phone).toBeNull()
    expect((await storedUser()).phoneVerifiedAt).toBeNull()
  })

  // A number Clerk has not verified is the same as a typed one: it proves
  // nothing, so it must not be accepted or written.
  it('400s an unverified primary phone and leaves User.phone unchanged', async () => {
    const slug = await asResident()
    await service.prisma.user.update({
      where: { id: service.user.id },
      data: { phone: '+15559999999' },
    })
    mockClerkUser({
      primaryPhoneNumber: {
        phoneNumber: '+15551234567',
        verification: { status: 'unverified' },
      },
    })

    const res = await syncPhone(slug)

    expect(res.status).toBe(400)
    const user = await storedUser()
    expect(user.phone).toBe('+15559999999')
    expect(user.phoneVerifiedAt).toBeNull()
  })

  it('writes a verified primary phone and stamps phoneVerifiedAt', async () => {
    const slug = await asResident()
    mockClerkUser(verifiedPrimary('+15551234567'))

    const res = await syncPhone(slug)

    expect(res.status).toBe(200)
    expect(res.data.phone.number).toBe('+15551234567')
    expect(res.data.phone.verifiedAt).toEqual(expect.any(String))
    const user = await storedUser()
    expect(user.phone).toBe('+15551234567')
    expect(user.phoneVerifiedAt).toBeInstanceOf(Date)
  })

  it('is idempotent for a number already recorded', async () => {
    const slug = await asResident()
    mockClerkUser(verifiedPrimary('+15551234567'))

    const first = await syncPhone(slug)
    const second = await syncPhone(slug)

    expect(second.status).toBe(200)
    expect(second.data.phone.number).toBe(first.data.phone.number)
    expect((await storedUser()).phone).toBe('+15551234567')
  })

  // The request has no phone field: a body that carries one is stripped, and
  // the stored number is Clerk's verified primary, not what was sent.
  it('ignores a phone supplied in the request body', async () => {
    const slug = await asResident()
    mockClerkUser(verifiedPrimary('+15551234567'))

    const res = await syncPhone(slug, { phone: '+15550000000' })

    expect(res.status).toBe(200)
    expect(res.data.phone.number).toBe('+15551234567')
    const user = await storedUser()
    expect(user.phone).toBe('+15551234567')
    expect(user.phone).not.toBe('+15550000000')
  })

  it('502s when Clerk cannot be read', async () => {
    const slug = await asResident()
    const clerkClient = service.app.get<ClerkClient>(
      CLERK_CLIENT_PROVIDER_TOKEN,
    )
    const spy = vi
      .spyOn(clerkClient.users, 'getUser')
      .mockRejectedValue(new Error('clerk down'))
    onTestFinished(() => spy.mockRestore())

    const res = await syncPhone(slug)

    expect(res.status).toBe(502)
  })
})

describe('GET /v1/resident-join/profile phone', () => {
  const readProfile = (officeSlug: string) =>
    service.client.get('/v1/resident-join/profile', {
      params: { officeSlug },
    })

  // A phone typed at sign-up has no verified stamp, so the profile read must
  // still say null: only a verified number counts as a fact about the person.
  it('returns null for a phone that was never verified', async () => {
    const slug = await asResident()
    await service.prisma.user.update({
      where: { id: service.user.id },
      data: { phone: '+15559999999' },
    })

    const res = await readProfile(slug)

    expect(res.status).toBe(200)
    expect(res.data.phone).toBeNull()
  })

  it('returns the phone once verified', async () => {
    const slug = await asResident()
    mockClerkUser(verifiedPrimary('+15551234567'))
    await syncPhone(slug)

    const res = await readProfile(slug)

    expect(res.status).toBe(200)
    expect(res.data.phone).toEqual({
      number: '+15551234567',
      verifiedAt: expect.any(String),
    })
  })

  // The stamp is a fact about the number it was written for. PUT /v1/users/me
  // accepts a typed phone, and a change there must drop the stamp or a typed
  // number would read back as verified here.
  it('drops the verification stamp when the number is typed in on the profile', async () => {
    const slug = await asResident()
    mockClerkUser(verifiedPrimary('+15551234567'))
    await syncPhone(slug)

    const put = await service.client.put('/v1/users/me', {
      phone: '+15557654321',
    })
    expect(put.status).toBe(200)

    const res = await readProfile(slug)

    expect(res.status).toBe(200)
    expect(res.data.phone).toBeNull()
    const user = await storedUser()
    expect(user.phone).toBe('+15557654321')
    expect(user.phoneVerifiedAt).toBeNull()
  })

  // Re-saving the same number is not a change, so the stamp stands.
  it('keeps the stamp when the profile save repeats the verified number', async () => {
    const slug = await asResident()
    mockClerkUser(verifiedPrimary('+15551234567'))
    await syncPhone(slug)

    const put = await service.client.put('/v1/users/me', {
      phone: '+15551234567',
    })
    expect(put.status).toBe(200)

    const res = await readProfile(slug)

    expect(res.data.phone?.number).toBe('+15551234567')
  })
})
