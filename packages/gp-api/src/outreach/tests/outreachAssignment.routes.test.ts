import { randomUUID } from 'crypto'
import { HttpStatus } from '@nestjs/common'
import jwt from 'jsonwebtoken'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { GeoJsonPolygon } from '@goodparty_org/contracts'
import { useTestService } from '@/test-service'
import { AnalyticsService } from '@/analytics/analytics.service'
import {
  Campaign,
  DoorKnockingMode,
  DoorKnockOutcome,
  OrganizationRole,
  PhoneBankCallOutcome,
  PhoneBankingPurpose,
} from '../../generated/prisma'

const service = useTestService()

// A minimal placeholder — this suite is about the assignment/mine wiring,
// not the geometry, and geoPoly is NOT NULL on the turf.
const GEO_POLY: GeoJsonPolygon = {
  type: 'Polygon',
  coordinates: [
    [
      [-87.66, 41.89],
      [-87.64, 41.89],
      [-87.65, 41.91],
      [-87.66, 41.89],
    ],
  ],
}

const ORG_SLUG_HEADER = 'X-Organization-Slug'
const ORG_SLUG = 'assignment-org'
const OTHER_ORG_SLUG = 'assignment-other-org'

const authHeaderFor = (clerkId: string) => ({
  Authorization: `Bearer ${jwt.sign(
    { sub: clerkId },
    process.env.TRANSCRIPTION_SECRET!,
    { expiresIn: '1h' },
  )}`,
})

const orgHeaders = (extra: Record<string, string> = {}) => ({
  headers: { [ORG_SLUG_HEADER]: ORG_SLUG, ...extra },
})

let campaign: Campaign

const createMemberUser = (opts: { email: string; clerkId?: string }) =>
  service.prisma.user.create({
    data: {
      email: opts.email,
      clerkId: opts.clerkId ?? `user_${randomUUID()}`,
    },
  })

const addMembership = (
  userId: number,
  role: OrganizationRole,
  organizationSlug = ORG_SLUG,
) =>
  service.prisma.organizationMembership.create({
    data: { organizationSlug, userId, role },
  })

const createOutreach = (
  overrides: Partial<{
    organizationSlug: string | null
    campaignId: number | null
    name: string
  }> = {},
) =>
  service.prisma.outreach.create({
    data: {
      campaignId: campaign.id,
      outreachType: 'text',
      ...overrides,
    },
  })

const stubAnalytics = () => service.app.get(AnalyticsService)

beforeEach(async () => {
  await service.prisma.organization.create({
    data: { slug: ORG_SLUG, ownerId: service.user.id },
  })
  campaign = await service.prisma.campaign.create({
    data: {
      organizationSlug: ORG_SLUG,
      userId: service.user.id,
      slug: 'assignment-campaign',
    },
  })
})

describe('POST /v1/outreach/:id/assignments', () => {
  it('the owner assigns an existing member', async () => {
    const outreach = await createOutreach()
    const member = await createMemberUser({ email: 'member@example.com' })
    await addMembership(member.id, OrganizationRole.volunteer)
    const track = vi
      .spyOn(stubAnalytics(), 'track')
      .mockResolvedValue(undefined as never)

    const result = await service.client.post(
      `/v1/outreach/${outreach.id}/assignments`,
      { assigneeUserId: member.id },
      orgHeaders(),
    )

    expect(result.status).toBe(HttpStatus.CREATED)
    expect(result.data).toEqual(
      expect.objectContaining({
        userId: member.id,
        role: 'volunteer',
        assignedByUserId: service.user.id,
        // Non-native outreachType ('text', the createOutreach default) has
        // no interaction table to count against.
        loggedCount: null,
      }),
    )

    const rows = await service.prisma.outreachAssignment.findMany({
      where: { outreachId: outreach.id, assigneeUserId: member.id },
    })
    expect(rows).toHaveLength(1)

    await vi.waitFor(() => expect(track).toHaveBeenCalled())
    expect(track).toHaveBeenCalledWith(
      service.user.id,
      'Team - Outreach Assigned',
      {
        outreachId: outreach.id,
        outreachType: 'text',
        assigneeUserId: member.id,
      },
    )
  })

  it('a manager can self-assign', async () => {
    const outreach = await createOutreach()

    const result = await service.client.post(
      `/v1/outreach/${outreach.id}/assignments`,
      { assigneeUserId: service.user.id },
      orgHeaders(),
    )

    expect(result.status).toBe(HttpStatus.CREATED)
    expect(result.data).toEqual(
      expect.objectContaining({ userId: service.user.id, role: 'owner' }),
    )
  })

  it('is idempotent on a repeat assign', async () => {
    const outreach = await createOutreach()
    const member = await createMemberUser({ email: 'twice@example.com' })
    await addMembership(member.id, OrganizationRole.campaignAdmin)

    const first = await service.client.post(
      `/v1/outreach/${outreach.id}/assignments`,
      { assigneeUserId: member.id },
      orgHeaders(),
    )
    const second = await service.client.post(
      `/v1/outreach/${outreach.id}/assignments`,
      { assigneeUserId: member.id },
      orgHeaders(),
    )

    expect(first.status).toBe(HttpStatus.CREATED)
    expect(second.status).toBe(HttpStatus.CREATED)

    const rows = await service.prisma.outreachAssignment.findMany({
      where: { outreachId: outreach.id, assigneeUserId: member.id },
    })
    expect(rows).toHaveLength(1)
  })

  it('422s assigning a non-member', async () => {
    const outreach = await createOutreach()
    const stranger = await createMemberUser({ email: 'stranger@example.com' })

    const result = await service.client.post(
      `/v1/outreach/${outreach.id}/assignments`,
      { assigneeUserId: stranger.id },
      orgHeaders(),
    )

    expect(result.status).toBe(HttpStatus.UNPROCESSABLE_ENTITY)
    expect(
      await service.prisma.outreachAssignment.count({
        where: { outreachId: outreach.id },
      }),
    ).toBe(0)
  })

  // A civic panel seat is not an org membership, so a resident is not an
  // eligible assignee either — the same 422 a non-member gets.
  it('422s assigning a civic panel member, like a non-member', async () => {
    const outreach = await createOutreach()
    const panel = await service.prisma.managedCivicPanel.create({
      data: {
        organizationSlug: ORG_SLUG,
        inviteMessage: 'Reply JOIN to hear from me.',
        consentVersion: 'v1',
        approvedAt: new Date(),
        goalMembers: 100,
      },
    })
    const resident = await createMemberUser({ email: 'panel@example.com' })
    await service.prisma.civicPanelMembership.create({
      data: { civicPanelId: panel.id, userId: resident.id },
    })

    const result = await service.client.post(
      `/v1/outreach/${outreach.id}/assignments`,
      { assigneeUserId: resident.id },
      orgHeaders(),
    )

    expect(result.status).toBe(HttpStatus.UNPROCESSABLE_ENTITY)
    expect(
      await service.prisma.outreachAssignment.count({
        where: { outreachId: outreach.id, assigneeUserId: resident.id },
      }),
    ).toBe(0)
  })

  // Transitional: a legacy `resident` row from the release before the civic
  // panel seat existed is not an eligible assignee either — the same 422 a
  // non-member gets. Dropped with the enum value.
  it('422s assigning a legacy resident row holder, like a non-member', async () => {
    const outreach = await createOutreach()
    const resident = await createMemberUser({
      email: 'legacy-panel@example.com',
    })
    await addMembership(resident.id, OrganizationRole.resident)

    const result = await service.client.post(
      `/v1/outreach/${outreach.id}/assignments`,
      { assigneeUserId: resident.id },
      orgHeaders(),
    )

    expect(result.status).toBe(HttpStatus.UNPROCESSABLE_ENTITY)
    expect(
      await service.prisma.outreachAssignment.count({
        where: { outreachId: outreach.id, assigneeUserId: resident.id },
      }),
    ).toBe(0)
  })

  it('404s assigning against an outreach in another organization, without leaking that it exists', async () => {
    const otherOwner = await createMemberUser({
      email: 'other-owner@example.com',
    })
    await service.prisma.organization.create({
      data: { slug: OTHER_ORG_SLUG, ownerId: otherOwner.id },
    })
    const otherCampaign = await service.prisma.campaign.create({
      data: {
        organizationSlug: OTHER_ORG_SLUG,
        userId: otherOwner.id,
        slug: 'other-org-campaign',
      },
    })
    const foreignOutreach = await service.prisma.outreach.create({
      data: { campaignId: otherCampaign.id, outreachType: 'text' },
    })
    const member = await createMemberUser({ email: 'cross-org@example.com' })
    await addMembership(member.id, OrganizationRole.volunteer)

    const result = await service.client.post(
      `/v1/outreach/${foreignOutreach.id}/assignments`,
      { assigneeUserId: member.id },
      orgHeaders(),
    )

    expect(result.status).toBe(HttpStatus.NOT_FOUND)
    // A plain "Outreach <id> not found" (assertOutreachInOrg) is fine — it
    // only echoes the id the caller already sent, same as a truly missing
    // id. What must never appear is assign()'s own guard message, which
    // names the OTHER org and confirms the outreach exists there.
    const body = JSON.stringify(result.data)
    expect(body).not.toContain(OTHER_ORG_SLUG)
    expect(body).not.toContain('belong')
    expect(
      await service.prisma.outreachAssignment.count({
        where: { outreachId: foreignOutreach.id },
      }),
    ).toBe(0)
  })

  it('403s when the caller is a volunteer, not a manager', async () => {
    const outreach = await createOutreach()
    const volunteer = await createMemberUser({
      email: 'assigner-volunteer@example.com',
      clerkId: 'user_assign_volunteer',
    })
    await addMembership(volunteer.id, OrganizationRole.volunteer)

    const result = await service.client.post(
      `/v1/outreach/${outreach.id}/assignments`,
      { assigneeUserId: volunteer.id },
      {
        headers: {
          [ORG_SLUG_HEADER]: ORG_SLUG,
          ...authHeaderFor('user_assign_volunteer'),
        },
      },
    )

    expect(result.status).toBe(HttpStatus.FORBIDDEN)
  })
})

describe('DELETE /v1/outreach/:id/assignments/:userId', () => {
  it('the owner removes an assignment', async () => {
    const outreach = await createOutreach()
    const member = await createMemberUser({ email: 'to-unassign@example.com' })
    await addMembership(member.id, OrganizationRole.volunteer)
    await service.prisma.outreachAssignment.create({
      data: {
        organizationSlug: ORG_SLUG,
        outreachId: outreach.id,
        assigneeUserId: member.id,
        assignedByUserId: service.user.id,
      },
    })
    const track = vi
      .spyOn(stubAnalytics(), 'track')
      .mockResolvedValue(undefined as never)

    const result = await service.client.delete(
      `/v1/outreach/${outreach.id}/assignments/${member.id}`,
      orgHeaders(),
    )

    expect(result.status).toBe(HttpStatus.NO_CONTENT)
    expect(
      await service.prisma.outreachAssignment.count({
        where: { outreachId: outreach.id, assigneeUserId: member.id },
      }),
    ).toBe(0)
    await vi.waitFor(() => expect(track).toHaveBeenCalled())
    expect(track).toHaveBeenCalledWith(
      service.user.id,
      'Team - Outreach Assignment Removed',
      {
        outreachId: outreach.id,
        outreachType: 'text',
        assigneeUserId: member.id,
      },
    )
  })

  it('unassign is allowed for a never-picked-up assignment (no completion state required)', async () => {
    const outreach = await createOutreach()
    const member = await createMemberUser({ email: 'never-picked@example.com' })
    await addMembership(member.id, OrganizationRole.campaignAdmin)
    await service.prisma.outreachAssignment.create({
      data: {
        organizationSlug: ORG_SLUG,
        outreachId: outreach.id,
        assigneeUserId: member.id,
      },
    })

    const result = await service.client.delete(
      `/v1/outreach/${outreach.id}/assignments/${member.id}`,
      orgHeaders(),
    )

    expect(result.status).toBe(HttpStatus.NO_CONTENT)
  })

  it('404s for an outreach in another organization', async () => {
    const otherOwner = await createMemberUser({
      email: 'unassign-other-owner@example.com',
    })
    await service.prisma.organization.create({
      data: { slug: OTHER_ORG_SLUG, ownerId: otherOwner.id },
    })
    const otherCampaign = await service.prisma.campaign.create({
      data: {
        organizationSlug: OTHER_ORG_SLUG,
        userId: otherOwner.id,
        slug: 'unassign-other-campaign',
      },
    })
    const foreignOutreach = await service.prisma.outreach.create({
      data: { campaignId: otherCampaign.id, outreachType: 'text' },
    })

    const result = await service.client.delete(
      `/v1/outreach/${foreignOutreach.id}/assignments/${service.user.id}`,
      orgHeaders(),
    )

    expect(result.status).toBe(HttpStatus.NOT_FOUND)
  })

  it("a volunteer's next mine call no longer returns the outreach", async () => {
    const outreach = await createOutreach()
    const volunteer = await createMemberUser({
      email: 'unassign-volunteer@example.com',
      clerkId: 'user_unassign_volunteer',
    })
    await addMembership(volunteer.id, OrganizationRole.volunteer)
    await service.prisma.outreachAssignment.create({
      data: {
        organizationSlug: ORG_SLUG,
        outreachId: outreach.id,
        assigneeUserId: volunteer.id,
      },
    })

    await service.client.delete(
      `/v1/outreach/${outreach.id}/assignments/${volunteer.id}`,
      orgHeaders(),
    )

    const mine = await service.client.get('/v1/outreach/assignments/mine', {
      headers: {
        [ORG_SLUG_HEADER]: ORG_SLUG,
        ...authHeaderFor('user_unassign_volunteer'),
      },
    })

    expect(mine.status).toBe(HttpStatus.OK)
    expect(mine.data.assignments).toEqual([])
  })

  // deleteMany returns { count: 0 } without throwing, so a DELETE for a user
  // who was never assigned (or a repeat DELETE) succeeds silently — the same
  // idempotency contract assign documents. Change to NOT_FOUND if a guard is
  // ever added.
  it('204s (idempotent) when the assignment does not exist', async () => {
    const outreach = await createOutreach()
    const member = await createMemberUser({
      email: 'never-assigned-unassign@example.com',
    })
    await addMembership(member.id, OrganizationRole.campaignAdmin)

    const result = await service.client.delete(
      `/v1/outreach/${outreach.id}/assignments/${member.id}`,
      orgHeaders(),
    )

    expect(result.status).toBe(HttpStatus.NO_CONTENT)
  })

  it('403s when the caller is a volunteer, not a manager', async () => {
    const outreach = await createOutreach()
    const volunteer = await createMemberUser({
      email: 'unassign-volunteer-forbidden@example.com',
      clerkId: 'user_unassign_volunteer_forbidden',
    })
    await addMembership(volunteer.id, OrganizationRole.volunteer)
    await service.prisma.outreachAssignment.create({
      data: {
        organizationSlug: ORG_SLUG,
        outreachId: outreach.id,
        assigneeUserId: volunteer.id,
        assignedByUserId: service.user.id,
      },
    })

    const result = await service.client.delete(
      `/v1/outreach/${outreach.id}/assignments/${volunteer.id}`,
      {
        headers: {
          [ORG_SLUG_HEADER]: ORG_SLUG,
          ...authHeaderFor('user_unassign_volunteer_forbidden'),
        },
      },
    )

    expect(result.status).toBe(HttpStatus.FORBIDDEN)
  })
})

describe('GET /v1/outreach/:id/assignments', () => {
  it('returns assignees with id/name/role/createdAt/assignedBy for a manager', async () => {
    const outreach = await createOutreach()
    const member = await service.prisma.user.create({
      data: {
        clerkId: `user_${randomUUID()}`,
        email: 'list-member@example.com',
        firstName: 'List',
        lastName: 'Member',
      },
    })
    await addMembership(member.id, OrganizationRole.campaignAdmin)
    await service.prisma.outreachAssignment.create({
      data: {
        organizationSlug: ORG_SLUG,
        outreachId: outreach.id,
        assigneeUserId: member.id,
        assignedByUserId: service.user.id,
      },
    })

    const result = await service.client.get(
      `/v1/outreach/${outreach.id}/assignments`,
      orgHeaders(),
    )

    expect(result.status).toBe(HttpStatus.OK)
    expect(result.data.assignees).toEqual([
      expect.objectContaining({
        userId: member.id,
        name: 'List Member',
        role: 'campaignAdmin',
        assignedByUserId: service.user.id,
        // Non-native outreachType ('text') has no interaction table.
        loggedCount: null,
      }),
    ])
  })

  it('lists every assignment whose assignee holds a team membership row', async () => {
    const outreach = await createOutreach()
    const member = await createMemberUser({
      email: 'list-member-2@example.com',
    })
    await addMembership(member.id, OrganizationRole.volunteer)
    await service.prisma.outreachAssignment.create({
      data: {
        organizationSlug: ORG_SLUG,
        outreachId: outreach.id,
        assigneeUserId: member.id,
        assignedByUserId: service.user.id,
      },
    })

    const result = await service.client.get(
      `/v1/outreach/${outreach.id}/assignments`,
      orgHeaders(),
    )

    expect(result.status).toBe(HttpStatus.OK)
    expect(
      (result.data.assignees as { userId: number }[]).map((a) => a.userId),
    ).toEqual([member.id])
  })

  // Transitional: the list's role fallback reads "userId missing from
  // memberships" as the OWNER. Filtering a legacy `resident` row out of that
  // map alone would relabel a leftover assignment as one, so the assignment
  // itself has to be dropped. Dropped with the enum value.
  it('leaves out an assignment whose assignee holds a legacy resident row', async () => {
    const outreach = await createOutreach()
    const resident = await createMemberUser({
      email: 'legacy-panel-list@example.com',
    })
    await addMembership(resident.id, OrganizationRole.resident)
    const member = await createMemberUser({
      email: 'list-member-3@example.com',
    })
    await addMembership(member.id, OrganizationRole.volunteer)
    await service.prisma.outreachAssignment.create({
      data: {
        organizationSlug: ORG_SLUG,
        outreachId: outreach.id,
        assigneeUserId: resident.id,
        assignedByUserId: service.user.id,
      },
    })
    await service.prisma.outreachAssignment.create({
      data: {
        organizationSlug: ORG_SLUG,
        outreachId: outreach.id,
        assigneeUserId: member.id,
        assignedByUserId: service.user.id,
      },
    })

    const result = await service.client.get(
      `/v1/outreach/${outreach.id}/assignments`,
      orgHeaders(),
    )

    expect(result.status).toBe(HttpStatus.OK)
    expect(
      (result.data.assignees as { userId: number }[]).map((a) => a.userId),
    ).toEqual([member.id])
  })

  it('returns per-assignee loggedCount for a nativePhoneBanking list', async () => {
    const filter = await service.prisma.voterFileFilter.create({
      data: { organizationSlug: ORG_SLUG, name: 'assignments PB audience' },
    })
    const list = await service.prisma.phoneBankingList.create({
      data: {
        organizationSlug: ORG_SLUG,
        voterFileFilterId: filter.id,
        name: 'Assignments list',
        script: 'Hi',
        sheetCount: 1,
        purpose: PhoneBankingPurpose.persuade_voters,
      },
    })
    const outreach = await createOutreach({
      organizationSlug: ORG_SLUG,
      name: 'Assignments list',
    })
    await service.prisma.outreach.update({
      where: { id: outreach.id },
      data: { outreachType: 'nativePhoneBanking', phoneBankingListId: list.id },
    })

    const active = await createMemberUser({ email: 'pb-active@example.com' })
    const idle = await createMemberUser({ email: 'pb-idle@example.com' })
    await addMembership(active.id, OrganizationRole.volunteer)
    await addMembership(idle.id, OrganizationRole.volunteer)
    await service.prisma.outreachAssignment.create({
      data: {
        organizationSlug: ORG_SLUG,
        outreachId: outreach.id,
        assigneeUserId: active.id,
      },
    })
    await service.prisma.outreachAssignment.create({
      data: {
        organizationSlug: ORG_SLUG,
        outreachId: outreach.id,
        assigneeUserId: idle.id,
      },
    })
    for (let i = 0; i < 2; i++) {
      await service.prisma.contactInteractionPhoneBanking.create({
        data: {
          organizationSlug: ORG_SLUG,
          personId: `pb-assignments-person-${i}`,
          occurredAt: new Date(),
          phoneBankingListId: list.id,
          outcome: PhoneBankCallOutcome.answered,
          actorUserId: active.id,
        },
      })
    }

    const result = await service.client.get(
      `/v1/outreach/${outreach.id}/assignments`,
      orgHeaders(),
    )

    expect(result.status).toBe(HttpStatus.OK)
    expect(result.data.assignees).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ userId: active.id, loggedCount: 2 }),
        expect.objectContaining({ userId: idle.id, loggedCount: 0 }),
      ]),
    )
  })

  it('returns per-assignee loggedCount (distinct people) for a nativeDoorKnocking route', async () => {
    const filter = await service.prisma.voterFileFilter.create({
      data: { organizationSlug: ORG_SLUG, name: 'assignments DK audience' },
    })
    const turf = await service.prisma.doorKnockingTurf.create({
      data: {
        voterFileFilterId: filter.id,
        name: 'Assignments turf',
        color: '#334455',
        geoPoly: GEO_POLY,
      },
    })
    const route = await service.prisma.doorKnockingRoute.create({
      data: {
        doorKnockingTurfId: turf.id,
        mode: DoorKnockingMode.walk,
        loop: false,
        totalSeconds: 0,
        totalMeters: 0,
        credits: 0,
      },
    })
    const stop = await service.prisma.doorKnockingStop.create({
      data: {
        doorKnockingTurfId: route.doorKnockingTurfId,
        seq: 1,
        lat: 0,
        lng: 0,
        displayAddress: '1 Main St',
        legSeconds: 1,
        legMeters: 1,
      },
    })
    await service.prisma.doorKnockingStopTarget.create({
      data: {
        doorKnockingStopId: stop.id,
        personId: 'dk-assignments-person-1',
        addressKey: 'key-1',
      },
    })
    const outreach = await createOutreach({
      organizationSlug: ORG_SLUG,
      name: 'Assignments route',
    })
    await service.prisma.outreach.update({
      where: { id: outreach.id },
      data: {
        outreachType: 'nativeDoorKnocking',
        doorKnockingTurfId: route.doorKnockingTurfId,
        doorKnockingRouteId: route.id,
      },
    })

    const active = await createMemberUser({ email: 'dk-active@example.com' })
    await addMembership(active.id, OrganizationRole.volunteer)
    await service.prisma.outreachAssignment.create({
      data: {
        organizationSlug: ORG_SLUG,
        outreachId: outreach.id,
        assigneeUserId: active.id,
      },
    })
    // Two rows on the same on-route person — must fold to one.
    await service.prisma.contactInteractionDoorKnock.create({
      data: {
        organizationSlug: ORG_SLUG,
        personId: 'dk-assignments-person-1',
        occurredAt: new Date(),
        outcome: DoorKnockOutcome.not_home,
        actorUserId: active.id,
        sourceId: 'dk-assignments-source-1',
      },
    })
    await service.prisma.contactInteractionDoorKnock.create({
      data: {
        organizationSlug: ORG_SLUG,
        personId: 'dk-assignments-person-1',
        occurredAt: new Date(),
        outcome: DoorKnockOutcome.answered,
        actorUserId: active.id,
        sourceId: 'dk-assignments-source-1-correction',
      },
    })

    const result = await service.client.get(
      `/v1/outreach/${outreach.id}/assignments`,
      orgHeaders(),
    )

    expect(result.status).toBe(HttpStatus.OK)
    expect(result.data.assignees).toEqual([
      expect.objectContaining({ userId: active.id, loggedCount: 1 }),
    ])
  })

  it('403s a volunteer', async () => {
    const outreach = await createOutreach()
    const volunteer = await createMemberUser({
      email: 'list-volunteer@example.com',
      clerkId: 'user_list_volunteer',
    })
    await addMembership(volunteer.id, OrganizationRole.volunteer)

    const result = await service.client.get(
      `/v1/outreach/${outreach.id}/assignments`,
      {
        headers: {
          [ORG_SLUG_HEADER]: ORG_SLUG,
          ...authHeaderFor('user_list_volunteer'),
        },
      },
    )

    expect(result.status).toBe(HttpStatus.FORBIDDEN)
  })

  it('404s for an outreach in another organization', async () => {
    const otherOwner = await createMemberUser({
      email: 'list-other-owner@example.com',
    })
    await service.prisma.organization.create({
      data: { slug: OTHER_ORG_SLUG, ownerId: otherOwner.id },
    })
    const otherCampaign = await service.prisma.campaign.create({
      data: {
        organizationSlug: OTHER_ORG_SLUG,
        userId: otherOwner.id,
        slug: 'list-other-campaign',
      },
    })
    const foreignOutreach = await service.prisma.outreach.create({
      data: { campaignId: otherCampaign.id, outreachType: 'text' },
    })

    const result = await service.client.get(
      `/v1/outreach/${foreignOutreach.id}/assignments`,
      orgHeaders(),
    )

    expect(result.status).toBe(HttpStatus.NOT_FOUND)
  })
})

describe('GET /v1/outreach/assignments/mine', () => {
  it('returns a volunteer’s own assignments in the header org', async () => {
    const outreach = await createOutreach({ name: 'My List' })
    const volunteer = await createMemberUser({
      email: 'mine-volunteer@example.com',
      clerkId: 'user_mine_volunteer',
    })
    await addMembership(volunteer.id, OrganizationRole.volunteer)
    await service.prisma.outreachAssignment.create({
      data: {
        organizationSlug: ORG_SLUG,
        outreachId: outreach.id,
        assigneeUserId: volunteer.id,
      },
    })

    const result = await service.client.get('/v1/outreach/assignments/mine', {
      headers: {
        [ORG_SLUG_HEADER]: ORG_SLUG,
        ...authHeaderFor('user_mine_volunteer'),
      },
    })

    expect(result.status).toBe(HttpStatus.OK)
    expect(result.data.assignments).toEqual([
      expect.objectContaining({
        outreachId: outreach.id,
        outreachType: 'text',
        name: 'My List',
      }),
    ])
    // A non-native type carries no channel-pointer/progress block.
    expect(result.data.assignments[0].phoneBanking).toBeUndefined()
    expect(result.data.assignments[0].doorKnocking).toBeUndefined()
  })

  it('a manager can also call mine (not volunteer-only)', async () => {
    const outreach = await createOutreach()
    await service.prisma.outreachAssignment.create({
      data: {
        organizationSlug: ORG_SLUG,
        outreachId: outreach.id,
        assigneeUserId: service.user.id,
      },
    })

    const result = await service.client.get(
      '/v1/outreach/assignments/mine',
      orgHeaders(),
    )

    expect(result.status).toBe(HttpStatus.OK)
    expect(result.data.assignments).toHaveLength(1)
  })

  it('excludes an assignment from a different org sharing the same user', async () => {
    const outreach = await createOutreach()
    await service.prisma.outreachAssignment.create({
      data: {
        organizationSlug: ORG_SLUG,
        outreachId: outreach.id,
        assigneeUserId: service.user.id,
      },
    })

    await service.prisma.organization.create({
      data: { slug: OTHER_ORG_SLUG, ownerId: service.user.id },
    })
    const otherCampaign = await service.prisma.campaign.create({
      data: {
        organizationSlug: OTHER_ORG_SLUG,
        userId: service.user.id,
        slug: 'mine-other-campaign',
      },
    })
    const otherOutreach = await service.prisma.outreach.create({
      data: { campaignId: otherCampaign.id, outreachType: 'text' },
    })
    await service.prisma.outreachAssignment.create({
      data: {
        organizationSlug: OTHER_ORG_SLUG,
        outreachId: otherOutreach.id,
        assigneeUserId: service.user.id,
      },
    })

    const result = await service.client.get(
      '/v1/outreach/assignments/mine',
      orgHeaders(),
    )

    expect(result.status).toBe(HttpStatus.OK)
    expect(result.data.assignments).toEqual([
      expect.objectContaining({ outreachId: outreach.id }),
    ])
  })

  // Regression guard: assignments/mine is declared ahead of :id/assignments
  // in the controller specifically so Nest doesn't swallow "mine" as an
  // :id param — if that ordering ever regresses, ParseIntPipe 400s trying
  // to parse "mine" as a number instead of matching this route.
  it('is not swallowed by the :id/assignments route', async () => {
    const result = await service.client.get(
      '/v1/outreach/assignments/mine',
      orgHeaders(),
    )
    expect(result.status).toBe(HttpStatus.OK)
  })

  it('loads the phoneBankingListId pointer for a nativePhoneBanking assignment', async () => {
    const filter = await service.prisma.voterFileFilter.create({
      data: { organizationSlug: ORG_SLUG, name: 'PB audience' },
    })
    const list = await service.prisma.phoneBankingList.create({
      data: {
        organizationSlug: ORG_SLUG,
        voterFileFilterId: filter.id,
        name: 'Tuesday calls',
        script: 'Hi, this is a volunteer calling.',
        sheetCount: 1,
        purpose: 'persuade_voters',
      },
    })
    const outreach = await service.prisma.outreach.create({
      data: {
        campaignId: campaign.id,
        organizationSlug: ORG_SLUG,
        outreachType: 'nativePhoneBanking',
        phoneBankingListId: list.id,
        name: 'Tuesday calls',
        status: 'pending',
      },
    })
    const volunteer = await createMemberUser({
      email: 'mine-pb-volunteer@example.com',
      clerkId: 'user_mine_pb_volunteer',
    })
    await addMembership(volunteer.id, OrganizationRole.volunteer)
    await service.prisma.outreachAssignment.create({
      data: {
        organizationSlug: ORG_SLUG,
        outreachId: outreach.id,
        assigneeUserId: volunteer.id,
      },
    })

    const result = await service.client.get('/v1/outreach/assignments/mine', {
      headers: {
        [ORG_SLUG_HEADER]: ORG_SLUG,
        ...authHeaderFor('user_mine_pb_volunteer'),
      },
    })

    expect(result.status).toBe(HttpStatus.OK)
    expect(result.data.assignments).toEqual([
      expect.objectContaining({
        outreachId: outreach.id,
        outreachType: 'nativePhoneBanking',
        phoneBanking: expect.objectContaining({
          listId: list.id,
          entriesTotal: 0,
        }),
      }),
    ])
  })

  it('loads the turf-id pointer for a nativeDoorKnocking assignment', async () => {
    const filter = await service.prisma.voterFileFilter.create({
      data: { organizationSlug: ORG_SLUG, name: 'DK audience' },
    })
    // No stops needed: DoorKnockingTurfCountsService.forRoutes seeds every
    // requested route id, so a route with none comes back zeroed rather than
    // absent — this suite is about the mine/assignment wiring, not counting.
    const turf = await service.prisma.doorKnockingTurf.create({
      data: {
        voterFileFilterId: filter.id,
        name: 'Elm St walk',
        color: '#22aa55',
        geoPoly: GEO_POLY,
      },
    })
    const route = await service.prisma.doorKnockingRoute.create({
      data: {
        doorKnockingTurfId: turf.id,
        mode: 'walk',
        loop: false,
        totalSeconds: 0,
        totalMeters: 0,
        credits: 0,
      },
    })
    const outreach = await service.prisma.outreach.create({
      data: {
        campaignId: campaign.id,
        organizationSlug: ORG_SLUG,
        outreachType: 'nativeDoorKnocking',
        doorKnockingTurfId: route.doorKnockingTurfId,
        doorKnockingRouteId: route.id,
        name: 'Elm St walk',
        status: 'in_progress',
      },
    })
    const volunteer = await createMemberUser({
      email: 'mine-dk-volunteer@example.com',
      clerkId: 'user_mine_dk_volunteer',
    })
    await addMembership(volunteer.id, OrganizationRole.volunteer)
    await service.prisma.outreachAssignment.create({
      data: {
        organizationSlug: ORG_SLUG,
        outreachId: outreach.id,
        assigneeUserId: volunteer.id,
      },
    })

    const result = await service.client.get('/v1/outreach/assignments/mine', {
      headers: {
        [ORG_SLUG_HEADER]: ORG_SLUG,
        ...authHeaderFor('user_mine_dk_volunteer'),
      },
    })

    expect(result.status).toBe(HttpStatus.OK)
    expect(result.data.assignments).toEqual([
      expect.objectContaining({
        outreachId: outreach.id,
        outreachType: 'nativeDoorKnocking',
        doorKnocking: expect.objectContaining({
          turfId: turf.id,
          routeId: route.id,
          doorCount: 0,
          peopleCount: 0,
          loggedCount: 0,
        }),
      }),
    ])
  })
})
