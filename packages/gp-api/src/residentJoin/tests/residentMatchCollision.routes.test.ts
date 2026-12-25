import { randomUUID } from 'crypto'
import { v7 as uuidv7 } from 'uuid'
import { ElectionsService } from '@/elections/services/elections.service'
import { useTestService } from '@/test-service'
import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import { ManagedCivicPanelStatus } from '../../generated/prisma'
import { FeaturesService } from '@/features/services/features.service'

// A file of its own, not a `describe` in `residentMatch.routes.test.ts`, so the
// `uuid` mock does not move that whole suite into `fresh-modules` (see
// `docs/writing-tests.md` § Module mocks). Only the one path that reaches
// `record()`'s unique-constraint catch reads the mock, and the mint is a uuid
// v7, so a mock is the only way in without a second live request.
vi.mock('uuid', { spy: true })

const service = useTestService()

// The test service's district stub is in Illinois; these residents live in
// Michigan, so the address step's state check must see the office there too.
beforeEach(() => {
  vi.spyOn(service.app.get(ElectionsService), 'getDistrict').mockImplementation(
    (id: string) =>
      Promise.resolve({
        id,
        state: 'MI',
        L2DistrictType: 'City Council',
        L2DistrictName: 'District 1',
      }),
  )
})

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
  await service.prisma.civicPanelMembership.create({
    data: { civicPanelId: panel.id, userId: service.user.id },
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

describe('POST /v1/resident-join/match, when the minted person is taken', () => {
  it('records nothing when the person it minted is already another account’s', async () => {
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
    await service.prisma.user.create({
      data: {
        clerkId: `user_${randomUUID()}`,
        email: `taken-${slug}@example.com`,
        residentPersonId: PERSON_A,
      },
    })
    const mint = vi.mocked(uuidv7).mockReturnValue(PERSON_A as never)
    onTestFinished(() => mint.mockRestore())

    const res = await service.client.post(
      '/v1/resident-join/match',
      { officeSlug: slug, decision: 'reject' },
      { validateStatus: () => true },
    )

    expect(res.data).toEqual({
      outcome: 'unavailable',
      residentPersonId: null,
      candidate: null,
      match: null,
      confirmable: false,
    })
    expect(await residentPersonId()).toBeNull()
  })
})
