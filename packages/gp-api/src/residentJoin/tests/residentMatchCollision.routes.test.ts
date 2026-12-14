import { randomUUID } from 'crypto'
import { useTestService } from '@/test-service'
import { describe, expect, it, onTestFinished, vi } from 'vitest'
import {
  ManagedCivicPanelStatus,
  OrganizationRole,
} from '../../generated/prisma'
import { FeaturesService } from '@/features/services/features.service'
import { VoterQueryService } from '@/peopleDb/services/voterQuery.service'

const service = useTestService()

const PERSON_A = '0a0a0a0a-0000-4000-8000-00000000000a'

let seq = 0
const nextSlug = (label: string) => `${label}-${++seq}-${Date.now()}`

const asResident = async () => {
  const flag = vi
    .spyOn(service.app.get(FeaturesService), 'isFeatureEnabled')
    .mockResolvedValue(true)
  onTestFinished(() => flag.mockRestore())
  const slug = `eo-${nextSlug('resident-match-collision')}`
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
      overrideDistrictId: '635757db-0000-4000-8000-000000000000',
    },
  })
  await service.prisma.electedOffice.create({
    data: { userId: owner.id, organizationSlug: slug },
  })
  await service.prisma.managedCivicPanel.create({
    data: {
      organizationSlug: slug,
      status: ManagedCivicPanelStatus.building,
      inviteMessage: 'Reply JOIN to hear from me.',
      consentVersion: 'v1',
      approvedAt: new Date(),
      goalMembers: 100,
    },
  })
  await service.prisma.organizationMembership.create({
    data: {
      organizationSlug: slug,
      userId: service.user.id,
      role: OrganizationRole.resident,
    },
  })
  return slug
}

const residentPersonId = async () => {
  const row = await service.prisma.user.findUniqueOrThrow({
    where: { id: service.user.id },
    select: { residentPersonId: true },
  })
  return row.residentPersonId
}

const match = (officeSlug: string, body = {}) =>
  service.client.post(
    '/v1/resident-join/match',
    { officeSlug, ...body },
    { validateStatus: () => true },
  )

// A resident of an office with nobody to show, with the voter file mocked out
// so only the write path is under test.
const asUnmatchedResident = async () => {
  const slug = await asResident()
  await service.prisma.user.update({
    where: { id: service.user.id },
    data: { firstName: 'Jane', lastName: 'Doe' },
  })
  await service.client.put('/v1/resident-join/profile', {
    officeSlug: slug,
    addressLine1: '123 Oak St',
    city: 'Grand Rapids',
    state: 'MI',
    zip: '49503',
    consentVersion: 'v1',
  })
  const read = vi
    .spyOn(service.app.get(VoterQueryService), 'matchContactUploadRows')
    .mockResolvedValue([])
  onTestFinished(() => read.mockRestore())
  return slug
}

// `User.residentPersonId` is `@unique`, so a second account holding the same
// person is a write Postgres refuses. Nothing on this route writes the column
// today, which is what keeps that refusal out of reach: the test pins the
// absence of the write rather than the error it would raise.
describe('POST /v1/resident-join/match, when the person is already another account’s', () => {
  it('never tries to write a person another account already holds', async () => {
    const slug = await asUnmatchedResident()
    await service.prisma.user.create({
      data: {
        clerkId: `user_${randomUUID()}`,
        email: `taken-${slug}@example.com`,
        residentPersonId: PERSON_A,
      },
    })
    const write = vi.spyOn(service.prisma.user, 'updateMany')
    onTestFinished(() => write.mockRestore())

    const res = await match(slug)

    expect(res.data).toEqual({
      outcome: 'new',
      residentPersonId: null,
      candidate: null,
      match: null,
      confirmable: false,
    })
    expect(write).not.toHaveBeenCalled()
    expect(await residentPersonId()).toBeNull()
  })

  it('never tries to write one on a reject either', async () => {
    const slug = await asUnmatchedResident()
    const write = vi.spyOn(service.prisma.user, 'updateMany')
    onTestFinished(() => write.mockRestore())

    const res = await match(slug, { decision: 'reject' })

    expect(res.data).toEqual({
      outcome: 'new',
      residentPersonId: null,
      candidate: null,
      match: null,
      confirmable: false,
    })
    expect(write).not.toHaveBeenCalled()
    expect(await residentPersonId()).toBeNull()
  })
})
