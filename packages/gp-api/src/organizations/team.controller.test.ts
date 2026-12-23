import { randomUUID } from 'crypto'
import { useTestService } from '@/test-service'
import { AnalyticsService } from '@/analytics/analytics.service'
import { EmailService } from '@/email/email.service'
import { ClerkInvitationsService } from '@/vendors/clerk/services/clerkInvitations.service'
import { CLERK_CLIENT_PROVIDER_TOKEN } from '@/vendors/clerk/providers/clerk-client.provider'
import { CrmTeamMembersService } from '@/crm/crmTeamMembers.service'
import { OutreachAssignmentService } from '@/outreach/services/outreachAssignment.service'
import { ClerkClient, Invitation } from '@clerk/backend'
import { FeaturesService } from '@/features/services/features.service'
import { WIN_PER_CAMPAIGN_PRICING_FLAG } from '@/shared/util/winPerCampaignPricingFlag.util'
import { TeamInviteMetadata } from '@goodparty_org/contracts'
import { BadGatewayException } from '@nestjs/common'
import jwt from 'jsonwebtoken'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { OrganizationRole } from '../generated/prisma'

const service = useTestService()

const ORG_SLUG_HEADER = 'X-Organization-Slug'
const ORG_SLUG = 'team-org'
const TEAM_PATH = '/v1/organizations/team'

const authHeaderFor = (clerkId: string) => ({
  Authorization: `Bearer ${jwt.sign(
    { sub: clerkId },
    process.env.TRANSCRIPTION_SECRET!,
    {
      expiresIn: '1h',
    },
  )}`,
})

const createOrg = () =>
  service.prisma.organization.create({
    data: { slug: ORG_SLUG, ownerId: service.user.id },
  })

const createMemberUser = (opts: { email: string; clerkId?: string }) =>
  service.prisma.user.create({
    data: {
      email: opts.email,
      clerkId: opts.clerkId ?? `user_${randomUUID()}`,
    },
  })

const addMembership = (userId: number, role: OrganizationRole) =>
  service.prisma.organizationMembership.create({
    data: { organizationSlug: ORG_SLUG, userId, role },
  })

// A real Outreach row this org can list-scope a volunteer invite to —
// assertOutreachInOrg resolves it through the campaign join.
// Campaign.organizationSlug is @unique, so callers use this at most once per
// org per test.
const createOutreachForOrg = async (organizationSlug = ORG_SLUG) => {
  const campaign = await service.prisma.campaign.create({
    data: {
      organizationSlug,
      userId: service.user.id,
      slug: `${organizationSlug}-outreach-campaign`,
    },
  })
  return service.prisma.outreach.create({
    data: { campaignId: campaign.id, outreachType: 'text' },
  })
}

const createOtherOwnedOrg = async () => {
  const otherOwner = await service.prisma.user.create({
    data: { clerkId: `user_${randomUUID()}`, email: 'other-owner@example.com' },
  })
  return service.prisma.organization.create({
    data: { slug: ORG_SLUG, ownerId: otherOwner.id },
  })
}

const mockInvitation = (overrides: Partial<Invitation> = {}): Invitation =>
  ({
    id: 'inv_1',
    emailAddress: 'invitee@example.com',
    publicMetadata: {
      organizationSlug: ORG_SLUG,
      role: 'campaignAdmin',
      name: 'Invitee Name',
      invitedByUserId: 1,
    },
    createdAt: Date.now(),
    updatedAt: Date.now(),
    status: 'pending',
    ...overrides,
  }) as unknown as Invitation

const stubClerkInvitations = () => service.app.get(ClerkInvitationsService)

// acceptInvite resolution reads getTeamInviteState (the metadata Clerk
// copied onto the user + their verified emails). Most tests exercise the
// metadata path, so no verified emails are needed; fallback tests below
// pass them explicitly.
const mockInviteState = (
  metadata: TeamInviteMetadata | null,
  verifiedEmails: string[] = [],
) =>
  vi.spyOn(stubClerkInvitations(), 'getTeamInviteState').mockResolvedValue({
    metadata,
    verifiedEmails,
  })
const stubEmail = () => service.app.get(EmailService)
const stubAnalytics = () => service.app.get(AnalyticsService)
const stubCrmTeamMembers = () => service.app.get(CrmTeamMembersService)

// Every membership-creation/role-change/removal path fire-and-forgets a
// HubSpot sync (ENG-10826, ENG-11030). Default both to a resolved no-op so
// tests that don't care about it don't leave a real, unmocked DB lookup
// racing in the background into the next test — individual tests below
// re-spy these to assert on them or to simulate a HubSpot failure.
// Amplitude is unconfigured in tests, so the flag read answers on for every
// flag. The per-campaign pricing flag is pinned explicitly (off by default),
// with the teamGateStart payload a human sets on the `on` variant.
const GATE_START = '2026-12-01T00:00:00.000Z'
const setPerCampaignPricing = (enabled: boolean, ...payload: [] | [unknown]) =>
  vi
    .spyOn(service.app.get(FeaturesService), 'getFeatureWithPayload')
    .mockImplementation(async ({ feature }) =>
      feature === WIN_PER_CAMPAIGN_PRICING_FLAG
        ? {
            enabled,
            payload: payload.length
              ? payload[0]
              : { teamGateStart: GATE_START },
          }
        : { enabled: true, payload: undefined },
    )

beforeEach(() => {
  setPerCampaignPricing(false)
  vi.spyOn(stubCrmTeamMembers(), 'syncTeamMember').mockResolvedValue(undefined)
  vi.spyOn(
    stubCrmTeamMembers(),
    'removeTeamMemberAssociation',
  ).mockResolvedValue(undefined)
})

const createCampaignWithHubspotId = (hubspotId: string) =>
  service.prisma.campaign.create({
    data: {
      userId: service.user.id,
      slug: `${ORG_SLUG}-campaign`,
      organizationSlug: ORG_SLUG,
      data: { hubspotId },
    },
  })

describe('GET /v1/organizations/team', () => {
  it('lists the owner via fallback with no members or invites', async () => {
    await createOrg()
    vi.spyOn(
      stubClerkInvitations(),
      'listPendingTeamInvitations',
    ).mockResolvedValue([])

    const result = await service.client.get(TEAM_PATH, {
      headers: { [ORG_SLUG_HEADER]: ORG_SLUG },
    })

    expect(result.status).toBe(200)
    expect(result.data.members).toEqual([
      expect.objectContaining({
        userId: service.user.id,
        role: 'owner',
        email: service.user.email,
      }),
    ])
    expect(result.data.pendingInvites).toEqual([])
  })

  it('still lists members when Clerk cannot list pending invites', async () => {
    await createOrg()
    const member = await createMemberUser({ email: 'member@example.com' })
    await addMembership(member.id, OrganizationRole.campaignAdmin)
    vi.spyOn(
      stubClerkInvitations(),
      'listPendingTeamInvitations',
    ).mockRejectedValue(
      new BadGatewayException('Failed to list team invitations'),
    )

    const result = await service.client.get(TEAM_PATH, {
      headers: { [ORG_SLUG_HEADER]: ORG_SLUG },
    })

    expect(result.status).toBe(200)
    expect(result.data.members).toHaveLength(2)
    expect(result.data.pendingInvites).toEqual([])
  })

  it('includes members and pending invites scoped to this org', async () => {
    await createOrg()
    const member = await createMemberUser({ email: 'member@example.com' })
    await addMembership(member.id, OrganizationRole.campaignAdmin)
    vi.spyOn(
      stubClerkInvitations(),
      'listPendingTeamInvitations',
    ).mockResolvedValue([mockInvitation()])

    const result = await service.client.get(TEAM_PATH, {
      headers: { [ORG_SLUG_HEADER]: ORG_SLUG },
    })

    expect(result.status).toBe(200)
    expect(result.data.members).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ userId: member.id, role: 'campaignAdmin' }),
      ]),
    )
    expect(result.data.pendingInvites).toEqual([
      expect.objectContaining({
        id: 'inv_1',
        email: 'invitee@example.com',
        role: 'campaignAdmin',
        outreachId: null,
      }),
    ])
  })

  // ENG-11049/ENG-11056: the manager drawer filters pending invites by
  // outreachId, so a list-scoped volunteer invite must surface it.
  it('exposes outreachId on a pending volunteer invite', async () => {
    await createOrg()
    vi.spyOn(
      stubClerkInvitations(),
      'listPendingTeamInvitations',
    ).mockResolvedValue([
      mockInvitation({
        publicMetadata: {
          organizationSlug: ORG_SLUG,
          role: 'volunteer',
          name: 'Volunteer Invitee',
          invitedByUserId: service.user.id,
          outreachId: 42,
        },
      }),
    ])

    const result = await service.client.get(TEAM_PATH, {
      headers: { [ORG_SLUG_HEADER]: ORG_SLUG },
    })

    expect(result.status).toBe(200)
    expect(result.data.pendingInvites).toEqual([
      expect.objectContaining({ role: 'volunteer', outreachId: 42 }),
    ])
  })

  it('404s for a non-member', async () => {
    await createOtherOwnedOrg()

    const result = await service.client.get(TEAM_PATH, {
      headers: { [ORG_SLUG_HEADER]: ORG_SLUG },
    })

    expect(result.status).toBe(404)
  })

  // Transitional: `listTeam` hides a legacy `resident` row from the release
  // before the civic panel seat existed. Dropped with the enum value.
  it('leaves a legacy resident row out of the team list', async () => {
    await createOrg()
    const resident = await createMemberUser({ email: 'legacy-list@x.com' })
    await addMembership(resident.id, OrganizationRole.resident)
    vi.spyOn(
      stubClerkInvitations(),
      'listPendingTeamInvitations',
    ).mockResolvedValue([])

    const result = await service.client.get(TEAM_PATH, {
      headers: { [ORG_SLUG_HEADER]: ORG_SLUG },
    })

    expect(result.status).toBe(200)
    expect(
      (result.data.members as { userId: number }[]).map((m) => m.userId),
    ).not.toContain(resident.id)
  })
})

describe('POST /v1/organizations/team/invites', () => {
  const INVITES_PATH = `${TEAM_PATH}/invites`

  // ENG-11058: a general volunteer invite (no outreach) is legal — the
  // outreach drawer's list-scoped invite (ENG-11049) is a second, optional
  // entry point, not a requirement.
  it('accepts a volunteer invite with no outreachId, creating a pending invite with a null outreachId', async () => {
    await createOrg()
    vi.spyOn(
      stubClerkInvitations(),
      'listPendingTeamInvitations',
    ).mockResolvedValue([])
    vi.spyOn(stubClerkInvitations(), 'createTeamInvitation').mockResolvedValue(
      mockInvitation({ emailAddress: 'general-vol@x.com' }),
    )
    const track = vi
      .spyOn(stubAnalytics(), 'track')
      .mockResolvedValue(undefined as never)

    const result = await service.client.post(
      INVITES_PATH,
      {
        email: 'general-vol@x.com',
        name: 'General Volunteer',
        role: 'volunteer',
      },
      { headers: { [ORG_SLUG_HEADER]: ORG_SLUG } },
    )

    expect(result.status).toBe(201)
    expect(result.data).toEqual({
      status: 'pending',
      invite: expect.objectContaining({
        email: 'general-vol@x.com',
        role: 'volunteer',
        outreachId: null,
      }),
    })
    // Delegate review (round 2, PR #1738): listScoped used to be a bare
    // `role === 'volunteer'`, which misclassified a general (no-outreach)
    // volunteer invite as list-scoped.
    await vi.waitFor(() => expect(track).toHaveBeenCalled())
    expect(track).toHaveBeenCalledWith(
      service.user.id,
      'Team - Member Invited',
      expect.objectContaining({ role: 'volunteer', listScoped: false }),
    )
  })

  it('rejects a campaignAdmin invite that carries an outreachId', async () => {
    await createOrg()
    const outreach = await createOutreachForOrg()

    const result = await service.client.post(
      INVITES_PATH,
      {
        email: 'new@example.com',
        name: 'New Person',
        role: 'campaignAdmin',
        outreachId: outreach.id,
      },
      { headers: { [ORG_SLUG_HEADER]: ORG_SLUG } },
    )

    expect(result.status).toBe(400)
  })

  it("rejects a volunteer invite pointing at another org's outreach, persisting nothing and never reaching Clerk", async () => {
    await createOrg()
    const otherOrg = await service.prisma.organization.create({
      data: { slug: 'other-outreach-org', ownerId: service.user.id },
    })
    const otherOutreach = await createOutreachForOrg(otherOrg.slug)
    const createInvitation = vi.spyOn(
      stubClerkInvitations(),
      'createTeamInvitation',
    )

    const result = await service.client.post(
      INVITES_PATH,
      {
        email: 'cross-org@example.com',
        name: 'Cross Org',
        role: 'volunteer',
        outreachId: otherOutreach.id,
      },
      { headers: { [ORG_SLUG_HEADER]: ORG_SLUG } },
    )

    expect(result.status).toBe(404)
    expect(createInvitation).not.toHaveBeenCalled()
    expect(await service.prisma.organizationMembership.count()).toBe(0)
  })

  it('404s for a non-member', async () => {
    await createOtherOwnedOrg()

    const result = await service.client.post(
      INVITES_PATH,
      { email: 'new@example.com', name: 'New Person', role: 'campaignAdmin' },
      { headers: { [ORG_SLUG_HEADER]: ORG_SLUG } },
    )

    expect(result.status).toBe(404)
  })

  // Team accounts are Win-only in Phase 1 (ENG-10816 non-goal): a
  // membership row on an eo- org would half-work, since no Serve surface
  // checks for anything but ownership.
  it('rejects an eo- (elected-office) organization even when the flag is on', async () => {
    setPerCampaignPricing(true)
    const EO_SLUG = 'eo-team-org'
    await service.prisma.organization.create({
      data: { slug: EO_SLUG, ownerId: service.user.id },
    })

    const result = await service.client.post(
      INVITES_PATH,
      { email: 'new@example.com', name: 'New Person', role: 'campaignAdmin' },
      { headers: { [ORG_SLUG_HEADER]: EO_SLUG } },
    )

    expect(result.status).toBe(400)
  })

  it('GET team reports ELECTED_OFFICE for an eo- organization', async () => {
    vi.spyOn(
      stubClerkInvitations(),
      'listPendingTeamInvitations',
    ).mockResolvedValue([])
    const EO_SLUG = 'eo-team-org'
    await service.prisma.organization.create({
      data: { slug: EO_SLUG, ownerId: service.user.id },
    })

    const result = await service.client.get(TEAM_PATH, {
      headers: { [ORG_SLUG_HEADER]: EO_SLUG },
    })

    expect(result.data.invites).toEqual({
      allowed: false,
      reason: 'ELECTED_OFFICE',
    })
  })

  describe('Team plan gate', () => {
    const AFTER_GATE = new Date('2099-01-01T00:00:00.000Z')
    const BEFORE_GATE = new Date('2020-01-01T00:00:00.000Z')

    const seedCampaign = (createdAt: Date, plan: 'free' | 'pro' | 'team') =>
      service.prisma.campaign.create({
        data: {
          organizationSlug: ORG_SLUG,
          userId: service.user.id,
          slug: 'gate-campaign',
          createdAt,
          plan,
          isPro: plan !== 'free',
        },
      })

    const invite = () =>
      service.client.post(
        INVITES_PATH,
        {
          email: 'gated@example.com',
          name: 'Gated Person',
          role: 'campaignAdmin',
        },
        { headers: { [ORG_SLUG_HEADER]: ORG_SLUG } },
      )

    const stubClerkSuccess = () => {
      vi.spyOn(
        stubClerkInvitations(),
        'listPendingTeamInvitations',
      ).mockResolvedValue([])
      vi.spyOn(
        stubClerkInvitations(),
        'createTeamInvitation',
      ).mockResolvedValue(mockInvitation({ emailAddress: 'gated@example.com' }))
      vi.spyOn(stubAnalytics(), 'track').mockResolvedValue(undefined as never)
    }

    it('403s TEAM_PLAN_REQUIRED for a Pro campaign created after the gate', async () => {
      setPerCampaignPricing(true)
      await createOrg()
      await seedCampaign(AFTER_GATE, 'pro')
      const createInvitation = vi.spyOn(
        stubClerkInvitations(),
        'createTeamInvitation',
      )

      const result = await invite()

      expect(result.status).toBe(403)
      expect(result.data).toMatchObject({ code: 'TEAM_PLAN_REQUIRED' })
      expect(createInvitation).not.toHaveBeenCalled()
    })

    it('creates the invite for a Team campaign created after the gate', async () => {
      setPerCampaignPricing(true)
      await createOrg()
      await seedCampaign(AFTER_GATE, 'team')
      stubClerkSuccess()

      const result = await invite()

      expect(result.status).toBe(201)
    })

    it('creates the invite for a Pro campaign created before the gate', async () => {
      setPerCampaignPricing(true)
      await createOrg()
      await seedCampaign(BEFORE_GATE, 'pro')
      stubClerkSuccess()

      const result = await invite()

      expect(result.status).toBe(201)
    })

    const getInvites = async () => {
      vi.spyOn(
        stubClerkInvitations(),
        'listPendingTeamInvitations',
      ).mockResolvedValue([])
      const result = await service.client.get(TEAM_PATH, {
        headers: { [ORG_SLUG_HEADER]: ORG_SLUG },
      })
      expect(result.status).toBe(200)
      return result.data.invites
    }

    it('GET team reports TEAM_PLAN_REQUIRED for a Pro campaign created after the gate', async () => {
      setPerCampaignPricing(true)
      await createOrg()
      await seedCampaign(AFTER_GATE, 'pro')

      expect(await getInvites()).toEqual({
        allowed: false,
        reason: 'TEAM_PLAN_REQUIRED',
      })
    })

    it('GET team allows invites for a Team campaign created after the gate', async () => {
      setPerCampaignPricing(true)
      await createOrg()
      await seedCampaign(AFTER_GATE, 'team')

      expect(await getInvites()).toEqual({ allowed: true, reason: null })
    })

    it('GET team allows invites for a Pro campaign created before the gate', async () => {
      setPerCampaignPricing(true)
      await createOrg()
      await seedCampaign(BEFORE_GATE, 'pro')

      expect(await getInvites()).toEqual({ allowed: true, reason: null })
    })

    it('gates a campaign created on the payload date exactly', async () => {
      setPerCampaignPricing(true, { teamGateStart: AFTER_GATE.toISOString() })
      await createOrg()
      await seedCampaign(AFTER_GATE, 'pro')

      expect(await getInvites()).toEqual({
        allowed: false,
        reason: 'TEAM_PLAN_REQUIRED',
      })
    })

    it('GET team allows a campaign created before the payload date', async () => {
      setPerCampaignPricing(true, { teamGateStart: AFTER_GATE.toISOString() })
      await createOrg()
      await seedCampaign(BEFORE_GATE, 'pro')

      expect(await getInvites()).toEqual({ allowed: true, reason: null })
    })

    it.each([
      ['missing', undefined],
      ['empty', {}],
      ['unparseable date', { teamGateStart: 'soon' }],
      ['non-string date', { teamGateStart: null }],
    ])('GET team allows invites when the payload is %s', async (_, payload) => {
      setPerCampaignPricing(true, payload)
      await createOrg()
      await seedCampaign(AFTER_GATE, 'pro')

      expect(await getInvites()).toEqual({ allowed: true, reason: null })
    })

    it('creates the invite after the gate when the payload is malformed', async () => {
      setPerCampaignPricing(true, { teamGateStart: 'soon' })
      await createOrg()
      await seedCampaign(AFTER_GATE, 'pro')
      stubClerkSuccess()

      expect((await invite()).status).toBe(201)
    })

    it('GET team allows invites after the gate when the flag is off', async () => {
      await createOrg()
      await seedCampaign(AFTER_GATE, 'pro')

      expect(await getInvites()).toEqual({ allowed: true, reason: null })
    })

    it('GET team reports TEST_ORGANIZATION and the invite 409s the same way', async () => {
      setPerCampaignPricing(true)
      await createOrg()
      await seedCampaign(AFTER_GATE, 'free')
      await service.prisma.organization.update({
        where: { slug: ORG_SLUG },
        data: { testModeCreatedAt: new Date() },
      })

      expect(await getInvites()).toEqual({
        allowed: false,
        reason: 'TEST_ORGANIZATION',
      })
      expect((await invite()).status).toBe(409)
    })

    it('GET team still lists members and allows invites when the flag lookup hangs', async () => {
      await createOrg()
      await seedCampaign(AFTER_GATE, 'pro')
      vi.spyOn(
        service.app.get(FeaturesService),
        'getFeatureWithPayload',
      ).mockImplementation(
        () =>
          new Promise<{ enabled: boolean; payload: unknown }>(() => undefined),
      )

      expect(await getInvites()).toEqual({ allowed: true, reason: null })
    })

    it('GET team for a manager follows the owner flag, not the manager flag', async () => {
      await createOrg()
      await seedCampaign(AFTER_GATE, 'pro')
      const manager = await createMemberUser({
        email: 'manager@example.com',
        clerkId: 'user_manager_1',
      })
      await addMembership(manager.id, OrganizationRole.campaignAdmin)
      const ownerId = service.user.id
      vi.spyOn(
        service.app.get(FeaturesService),
        'getFeatureWithPayload',
      ).mockImplementation(async ({ user, feature }) => ({
        enabled: feature !== WIN_PER_CAMPAIGN_PRICING_FLAG || user === ownerId,
        payload: { teamGateStart: GATE_START },
      }))

      const result = await service.client.get(TEAM_PATH, {
        headers: {
          [ORG_SLUG_HEADER]: ORG_SLUG,
          ...authHeaderFor('user_manager_1'),
        },
      })

      expect(result.data.invites).toEqual({
        allowed: false,
        reason: 'TEAM_PLAN_REQUIRED',
      })
    })

    it('creates the invite after the gate when the flag is off', async () => {
      setPerCampaignPricing(false)
      await createOrg()
      await seedCampaign(AFTER_GATE, 'pro')
      stubClerkSuccess()

      const result = await invite()

      expect(result.status).toBe(201)
    })
  })

  it('a campaignAdmin member can invite', async () => {
    await createOrg()
    const admin = await createMemberUser({
      email: 'admin@example.com',
      clerkId: 'user_admin_1',
    })
    await addMembership(admin.id, OrganizationRole.campaignAdmin)
    const createInvitation = vi
      .spyOn(stubClerkInvitations(), 'createTeamInvitation')
      .mockResolvedValue(mockInvitation({ emailAddress: 'brandnew@x.com' }))
    vi.spyOn(
      stubClerkInvitations(),
      'listPendingTeamInvitations',
    ).mockResolvedValue([])
    vi.spyOn(stubAnalytics(), 'track').mockResolvedValue(undefined as never)

    const result = await service.client.post(
      INVITES_PATH,
      { email: 'brandnew@x.com', name: 'Brand New', role: 'campaignAdmin' },
      {
        headers: {
          [ORG_SLUG_HEADER]: ORG_SLUG,
          ...authHeaderFor('user_admin_1'),
        },
      },
    )

    expect(result.status).toBe(201)
    expect(createInvitation).toHaveBeenCalled()
  })

  describe('existing-account branch', () => {
    it('creates the membership row and sends the notification email', async () => {
      await createOrg()
      const invitee = await createMemberUser({ email: 'known@example.com' })
      const sendEmail = vi
        .spyOn(stubEmail(), 'sendTeamMemberAddedEmail')
        .mockResolvedValue(undefined as never)
      vi.spyOn(stubAnalytics(), 'track').mockResolvedValue(undefined as never)

      const result = await service.client.post(
        INVITES_PATH,
        {
          email: ' Known@Example.com ',
          name: 'Known Person',
          role: 'campaignAdmin',
        },
        { headers: { [ORG_SLUG_HEADER]: ORG_SLUG } },
      )

      expect(result.status).toBe(201)
      expect(result.data).toEqual({
        status: 'added',
        member: expect.objectContaining({
          userId: invitee.id,
          email: 'known@example.com',
          role: 'campaignAdmin',
        }),
      })
      expect(sendEmail).toHaveBeenCalledWith(
        expect.objectContaining({ id: invitee.id }),
        expect.any(String),
        'campaignAdmin',
      )

      const rows = await service.prisma.organizationMembership.findMany({
        where: { organizationSlug: ORG_SLUG, userId: invitee.id },
      })
      expect(rows).toHaveLength(1)
      expect(rows[0]?.role).toBe(OrganizationRole.campaignAdmin)
      // Flush the fire-and-forget HubSpot sync before the test ends — the
      // default mock is re-installed per test, but a call still in flight
      // when the next test's beforeEach re-spies would otherwise land on
      // that test's spy instead.
      await vi.waitFor(() =>
        expect(stubCrmTeamMembers().syncTeamMember).toHaveBeenCalled(),
      )
    })

    it('syncs a HubSpot contact with role and company id', async () => {
      await createOrg()
      await createCampaignWithHubspotId('company-123')
      const invitee = await service.prisma.user.create({
        data: {
          clerkId: `user_${randomUUID()}`,
          email: 'synced@example.com',
          firstName: 'Sandy',
          lastName: 'Synced',
        },
      })
      vi.spyOn(stubEmail(), 'sendTeamMemberAddedEmail').mockResolvedValue(
        undefined as never,
      )
      vi.spyOn(stubAnalytics(), 'track').mockResolvedValue(undefined as never)
      const syncTeamMember = vi
        .spyOn(stubCrmTeamMembers(), 'syncTeamMember')
        .mockResolvedValue(undefined)

      const result = await service.client.post(
        INVITES_PATH,
        {
          email: 'synced@example.com',
          name: 'ignored — role invite name, not the member record',
          role: 'campaignAdmin',
        },
        { headers: { [ORG_SLUG_HEADER]: ORG_SLUG } },
      )

      expect(result.status).toBe(201)
      expect(result.data.member.userId).toBe(invitee.id)
      await vi.waitFor(() => expect(syncTeamMember).toHaveBeenCalled())
      expect(syncTeamMember).toHaveBeenCalledWith({
        email: 'synced@example.com',
        name: 'Sandy Synced',
        role: 'campaignAdmin',
        crmCompanyId: 'company-123',
      })
    })

    it('does not fail the request when the HubSpot sync throws', async () => {
      await createOrg()
      const invitee = await createMemberUser({ email: 'resilient@x.com' })
      vi.spyOn(stubEmail(), 'sendTeamMemberAddedEmail').mockResolvedValue(
        undefined as never,
      )
      vi.spyOn(stubAnalytics(), 'track').mockResolvedValue(undefined as never)
      // Mocks the dependency to throw what production would throw on a
      // HubSpot outage — asserts the try/catch around the fire-and-forget
      // dispatch, not a mock standing in for that behavior.
      const syncTeamMember = vi
        .spyOn(stubCrmTeamMembers(), 'syncTeamMember')
        .mockRejectedValue(new Error('hubspot down'))

      const result = await service.client.post(
        INVITES_PATH,
        {
          email: 'resilient@x.com',
          name: 'Resilient Person',
          role: 'campaignAdmin',
        },
        { headers: { [ORG_SLUG_HEADER]: ORG_SLUG } },
      )

      expect(result.status).toBe(201)
      await vi.waitFor(() => expect(syncTeamMember).toHaveBeenCalled())
      const rows = await service.prisma.organizationMembership.findMany({
        where: { organizationSlug: ORG_SLUG, userId: invitee.id },
      })
      expect(rows).toHaveLength(1)
    })

    it('409s when the invitee is already a member', async () => {
      await createOrg()
      const invitee = await createMemberUser({ email: 'already@example.com' })
      await addMembership(invitee.id, OrganizationRole.campaignAdmin)

      const result = await service.client.post(
        INVITES_PATH,
        {
          email: 'already@example.com',
          name: 'Already',
          role: 'campaignAdmin',
        },
        { headers: { [ORG_SLUG_HEADER]: ORG_SLUG } },
      )

      expect(result.status).toBe(409)
    })

    it('409s when the invitee is the organization owner', async () => {
      await createOrg()

      const result = await service.client.post(
        INVITES_PATH,
        {
          email: service.user.email,
          name: 'Owner',
          role: 'campaignAdmin',
        },
        { headers: { [ORG_SLUG_HEADER]: ORG_SLUG } },
      )

      expect(result.status).toBe(409)
    })

    it('works for an email that already owns another campaign', async () => {
      await createOrg()
      const otherOwner = await createMemberUser({
        email: 'multi-campaign@example.com',
      })
      await service.prisma.organization.create({
        data: { slug: 'their-own-org', ownerId: otherOwner.id },
      })
      vi.spyOn(stubEmail(), 'sendTeamMemberAddedEmail').mockResolvedValue(
        undefined as never,
      )

      const result = await service.client.post(
        INVITES_PATH,
        {
          email: 'multi-campaign@example.com',
          name: 'Multi Campaign',
          role: 'campaignAdmin',
        },
        { headers: { [ORG_SLUG_HEADER]: ORG_SLUG } },
      )

      expect(result.status).toBe(201)
      await vi.waitFor(() =>
        expect(stubCrmTeamMembers().syncTeamMember).toHaveBeenCalled(),
      )
    })

    it('still returns 201 when the notification email fails to send', async () => {
      await createOrg()
      const invitee = await createMemberUser({ email: 'email-down@x.com' })
      vi.spyOn(stubEmail(), 'sendTeamMemberAddedEmail').mockRejectedValue(
        new Error('mailgun down'),
      )

      const result = await service.client.post(
        INVITES_PATH,
        {
          email: 'email-down@x.com',
          name: 'Email Down',
          role: 'campaignAdmin',
        },
        { headers: { [ORG_SLUG_HEADER]: ORG_SLUG } },
      )

      expect(result.status).toBe(201)
      const row = await service.prisma.organizationMembership.findUnique({
        where: {
          organizationSlug_userId: {
            organizationSlug: ORG_SLUG,
            userId: invitee.id,
          },
        },
      })
      expect(row).not.toBeNull()
      await vi.waitFor(() =>
        expect(stubCrmTeamMembers().syncTeamMember).toHaveBeenCalled(),
      )
    })

    // ENG-11049: a list-scoped volunteer invite for an existing account
    // creates the membership AND the assignment in the same act.
    it('creates the membership and the outreach assignment atomically for a volunteer', async () => {
      await createOrg()
      const outreach = await createOutreachForOrg()
      const invitee = await createMemberUser({ email: 'vol-known@x.com' })
      const sendEmail = vi
        .spyOn(stubEmail(), 'sendTeamMemberAddedEmail')
        .mockResolvedValue(undefined as never)
      const track = vi
        .spyOn(stubAnalytics(), 'track')
        .mockResolvedValue(undefined as never)

      const result = await service.client.post(
        INVITES_PATH,
        {
          email: 'vol-known@x.com',
          name: 'Volunteer Known',
          role: 'volunteer',
          outreachId: outreach.id,
        },
        { headers: { [ORG_SLUG_HEADER]: ORG_SLUG } },
      )

      expect(result.status).toBe(201)
      expect(result.data).toEqual({
        status: 'added',
        member: expect.objectContaining({
          userId: invitee.id,
          role: 'volunteer',
        }),
      })
      const assignments = await service.prisma.outreachAssignment.findMany({
        where: { outreachId: outreach.id, assigneeUserId: invitee.id },
      })
      expect(assignments).toHaveLength(1)
      expect(assignments[0]?.assignedByUserId).toBe(service.user.id)
      expect(sendEmail).toHaveBeenCalledWith(
        expect.objectContaining({ id: invitee.id }),
        expect.any(String),
        'volunteer',
      )
      // Delegate review (round 2, PR #1738): the counterpart to the general
      // (no-outreach) volunteer invite's listScoped: false above.
      await vi.waitFor(() => expect(track).toHaveBeenCalled())
      expect(track).toHaveBeenCalledWith(
        service.user.id,
        'Team - Member Invited',
        expect.objectContaining({ role: 'volunteer', listScoped: true }),
      )
    })

    // ENG-11058: a general volunteer invite (no outreachId) for an existing
    // account still direct-adds, and creates no assignment at all — there's
    // no outreach for tryAssignOutreachInTx's sibling on this branch to
    // point at.
    it('adds an existing user as a general volunteer with no assignment when outreachId is omitted', async () => {
      await createOrg()
      const invitee = await createMemberUser({
        email: 'general-vol-known@x.com',
      })
      vi.spyOn(stubEmail(), 'sendTeamMemberAddedEmail').mockResolvedValue(
        undefined as never,
      )
      vi.spyOn(stubAnalytics(), 'track').mockResolvedValue(undefined as never)

      const result = await service.client.post(
        INVITES_PATH,
        {
          email: 'general-vol-known@x.com',
          name: 'General Volunteer Known',
          role: 'volunteer',
        },
        { headers: { [ORG_SLUG_HEADER]: ORG_SLUG } },
      )

      expect(result.status).toBe(201)
      expect(result.data).toEqual({
        status: 'added',
        member: expect.objectContaining({
          userId: invitee.id,
          role: 'volunteer',
        }),
      })
      const assignments = await service.prisma.outreachAssignment.findMany({
        where: { assigneeUserId: invitee.id },
      })
      expect(assignments).toHaveLength(0)
    })

    // ENG-11058: phone is scoped to "User.phone is currently empty" — a
    // direct-add invite must never clobber a number already on the account.
    it('writes the invite phone onto an existing user with no phone', async () => {
      await createOrg()
      const invitee = await createMemberUser({ email: 'phone-empty@x.com' })
      vi.spyOn(stubEmail(), 'sendTeamMemberAddedEmail').mockResolvedValue(
        undefined as never,
      )
      vi.spyOn(stubAnalytics(), 'track').mockResolvedValue(undefined as never)

      const result = await service.client.post(
        INVITES_PATH,
        {
          email: 'phone-empty@x.com',
          name: 'Phone Empty',
          role: 'campaignAdmin',
          phone: '2025551234',
        },
        { headers: { [ORG_SLUG_HEADER]: ORG_SLUG } },
      )

      expect(result.status).toBe(201)
      const updatedUser = await service.prisma.user.findUnique({
        where: { id: invitee.id },
      })
      // The invite body's bare digits are canonicalized on the way in, so what
      // lands on the column is the E.164 form every vendor and the read schema
      // expect.
      expect(updatedUser?.phone).toBe('+12025551234')
    })

    it('does not overwrite an existing phone on an existing user', async () => {
      await createOrg()
      const invitee = await service.prisma.user.create({
        data: {
          clerkId: `user_${randomUUID()}`,
          email: 'phone-set@x.com',
          phone: '2025559999',
        },
      })
      vi.spyOn(stubEmail(), 'sendTeamMemberAddedEmail').mockResolvedValue(
        undefined as never,
      )
      vi.spyOn(stubAnalytics(), 'track').mockResolvedValue(undefined as never)

      const result = await service.client.post(
        INVITES_PATH,
        {
          email: 'phone-set@x.com',
          name: 'Phone Set',
          role: 'campaignAdmin',
          phone: '2025551234',
        },
        { headers: { [ORG_SLUG_HEADER]: ORG_SLUG } },
      )

      expect(result.status).toBe(201)
      const updatedUser = await service.prisma.user.findUnique({
        where: { id: invitee.id },
      })
      expect(updatedUser?.phone).toBe('2025559999')
    })
  })

  describe('new-email branch', () => {
    it('creates a Clerk invitation with the right metadata and writes nothing to Postgres', async () => {
      await createOrg()
      const createInvitation = vi
        .spyOn(stubClerkInvitations(), 'createTeamInvitation')
        .mockResolvedValue(mockInvitation({ emailAddress: 'fresh@x.com' }))
      vi.spyOn(
        stubClerkInvitations(),
        'listPendingTeamInvitations',
      ).mockResolvedValue([])

      const result = await service.client.post(
        INVITES_PATH,
        { email: 'fresh@x.com', name: 'Fresh Person', role: 'campaignAdmin' },
        { headers: { [ORG_SLUG_HEADER]: ORG_SLUG } },
      )

      expect(result.status).toBe(201)
      expect(result.data).toEqual({
        status: 'pending',
        invite: expect.objectContaining({
          id: 'inv_1',
          email: 'fresh@x.com',
          role: 'campaignAdmin',
        }),
      })
      expect(createInvitation).toHaveBeenCalledWith(
        expect.objectContaining({
          emailAddress: 'fresh@x.com',
          publicMetadata: {
            organizationSlug: ORG_SLUG,
            role: 'campaignAdmin',
            name: 'Fresh Person',
            invitedByUserId: service.user.id,
          },
        }),
      )

      const rows = await service.prisma.organizationMembership.findMany({
        where: { organizationSlug: ORG_SLUG },
      })
      expect(rows).toHaveLength(0)
    })

    // ENG-11049: the Clerk invitation for a volunteer carries the outreachId
    // in its metadata, and the response surfaces it too (ENG-11056 filters
    // the pending list by it).
    it('carries outreachId in the Clerk metadata for a volunteer invite', async () => {
      await createOrg()
      const outreach = await createOutreachForOrg()
      const createInvitation = vi
        .spyOn(stubClerkInvitations(), 'createTeamInvitation')
        .mockResolvedValue(mockInvitation({ emailAddress: 'vol-fresh@x.com' }))
      vi.spyOn(
        stubClerkInvitations(),
        'listPendingTeamInvitations',
      ).mockResolvedValue([])

      const result = await service.client.post(
        INVITES_PATH,
        {
          email: 'vol-fresh@x.com',
          name: 'Volunteer Fresh',
          role: 'volunteer',
          outreachId: outreach.id,
        },
        { headers: { [ORG_SLUG_HEADER]: ORG_SLUG } },
      )

      expect(result.status).toBe(201)
      expect(result.data).toEqual({
        status: 'pending',
        invite: expect.objectContaining({
          email: 'vol-fresh@x.com',
          role: 'volunteer',
          outreachId: outreach.id,
        }),
      })
      expect(createInvitation).toHaveBeenCalledWith(
        expect.objectContaining({
          publicMetadata: expect.objectContaining({ outreachId: outreach.id }),
        }),
      )
    })

    it('409s when an invitation is already pending for the email', async () => {
      await createOrg()
      vi.spyOn(
        stubClerkInvitations(),
        'listPendingTeamInvitations',
      ).mockResolvedValue([mockInvitation({ emailAddress: 'pending@x.com' })])

      const result = await service.client.post(
        INVITES_PATH,
        { email: 'pending@x.com', name: 'Pending', role: 'campaignAdmin' },
        { headers: { [ORG_SLUG_HEADER]: ORG_SLUG } },
      )

      expect(result.status).toBe(409)
    })

    it('502s and persists nothing when Clerk throws', async () => {
      await createOrg()
      vi.spyOn(
        stubClerkInvitations(),
        'listPendingTeamInvitations',
      ).mockResolvedValue([])
      // Earlier tests in this file stub createTeamInvitation itself;
      // clearMocks resets call history but not implementations, so restore
      // the real method here — this test needs its actual try/catch to run.
      vi.spyOn(stubClerkInvitations(), 'createTeamInvitation').mockRestore()
      // Reject at the raw Clerk SDK call, not at ClerkInvitationsService —
      // exercises the real try/catch that converts a Clerk failure into a
      // BadGatewayException, not a mock standing in for that behavior.
      const clerkClient = service.app.get<ClerkClient>(
        CLERK_CLIENT_PROVIDER_TOKEN,
      )
      vi.spyOn(clerkClient.invitations, 'createInvitation').mockRejectedValue(
        new Error('clerk_error: down'),
      )

      const result = await service.client.post(
        INVITES_PATH,
        { email: 'boom@x.com', name: 'Boom', role: 'campaignAdmin' },
        { headers: { [ORG_SLUG_HEADER]: ORG_SLUG } },
      )

      expect(result.status).toBe(502)
      const rows = await service.prisma.organizationMembership.findMany({
        where: { organizationSlug: ORG_SLUG },
      })
      expect(rows).toHaveLength(0)
    })
  })

  it('fires Team - Member Invited with role/invitedByRole/listScoped', async () => {
    await createOrg()
    vi.spyOn(
      stubClerkInvitations(),
      'listPendingTeamInvitations',
    ).mockResolvedValue([])
    vi.spyOn(stubClerkInvitations(), 'createTeamInvitation').mockResolvedValue(
      mockInvitation({ emailAddress: 'track-me@x.com' }),
    )
    const track = vi
      .spyOn(stubAnalytics(), 'track')
      .mockResolvedValue(undefined as never)

    const result = await service.client.post(
      INVITES_PATH,
      { email: 'track-me@x.com', name: 'Track Me', role: 'campaignAdmin' },
      { headers: { [ORG_SLUG_HEADER]: ORG_SLUG } },
    )

    expect(result.status).toBe(201)
    await vi.waitFor(() => expect(track).toHaveBeenCalled())
    expect(track).toHaveBeenCalledWith(
      service.user.id,
      'Team - Member Invited',
      { role: 'campaignAdmin', invitedByRole: 'owner', listScoped: false },
    )
  })
})

describe('DELETE /v1/organizations/team/invites/:id', () => {
  it('revokes a pending invitation belonging to this org', async () => {
    await createOrg()
    vi.spyOn(
      stubClerkInvitations(),
      'listPendingTeamInvitations',
    ).mockResolvedValue([mockInvitation({ id: 'inv_mine' })])
    const revoke = vi
      .spyOn(stubClerkInvitations(), 'revokeInvitation')
      .mockResolvedValue(mockInvitation({ id: 'inv_mine', revoked: true }))
    const clearByEmail = vi
      .spyOn(stubClerkInvitations(), 'clearTeamInviteMetadataByEmail')
      .mockResolvedValue(undefined)

    const result = await service.client.delete(
      `${TEAM_PATH}/invites/inv_mine`,
      { headers: { [ORG_SLUG_HEADER]: ORG_SLUG } },
    )

    expect(result.status).toBe(204)
    expect(revoke).toHaveBeenCalledWith('inv_mine')
    expect(clearByEmail).toHaveBeenCalledWith('invitee@example.com')
  })

  it('404s revoking an id that belongs to another org', async () => {
    await createOrg()
    vi.spyOn(
      stubClerkInvitations(),
      'listPendingTeamInvitations',
    ).mockResolvedValue([])

    const result = await service.client.delete(
      `${TEAM_PATH}/invites/inv_other_org`,
      { headers: { [ORG_SLUG_HEADER]: ORG_SLUG } },
    )

    expect(result.status).toBe(404)
  })

  it('still revokes when clearing the signed-up invitee metadata fails', async () => {
    await createOrg()
    vi.spyOn(
      stubClerkInvitations(),
      'listPendingTeamInvitations',
    ).mockResolvedValue([mockInvitation({ id: 'inv_mine' })])
    const revoke = vi
      .spyOn(stubClerkInvitations(), 'revokeInvitation')
      .mockResolvedValue(mockInvitation({ id: 'inv_mine', revoked: true }))
    vi.spyOn(
      stubClerkInvitations(),
      'clearTeamInviteMetadataByEmail',
    ).mockRejectedValue(new Error('down'))

    const result = await service.client.delete(
      `${TEAM_PATH}/invites/inv_mine`,
      { headers: { [ORG_SLUG_HEADER]: ORG_SLUG } },
    )

    expect(result.status).toBe(204)
    expect(revoke).toHaveBeenCalledWith('inv_mine')
  })

  it('a revoked invite cannot be accepted by an invitee who already signed up', async () => {
    await createOrg()
    await service.prisma.user.create({
      data: { email: 'signed-up@x.com', clerkId: 'user_signedup_1' },
    })

    // Stands in for Clerk's real publicMetadata store: the invitee already
    // signed up, so their own Clerk user carries the invite metadata that
    // accept reads. clearTeamInviteMetadataByEmail (called by revoke) is
    // what must null it out — accept must not still see it afterward.
    let liveMetadata: TeamInviteMetadata | null = {
      organizationSlug: ORG_SLUG,
      role: 'campaignAdmin',
      name: 'Signed Up',
      invitedByUserId: service.user.id,
    }
    vi.spyOn(stubClerkInvitations(), 'getTeamInviteState').mockImplementation(
      () => Promise.resolve({ metadata: liveMetadata, verifiedEmails: [] }),
    )
    vi.spyOn(
      stubClerkInvitations(),
      'clearTeamInviteMetadataByEmail',
    ).mockImplementation(() => {
      liveMetadata = null
      return Promise.resolve()
    })
    vi.spyOn(
      stubClerkInvitations(),
      'listPendingTeamInvitations',
    ).mockResolvedValue([
      mockInvitation({
        id: 'inv_signed_up',
        emailAddress: 'signed-up@x.com',
      }),
    ])
    vi.spyOn(stubClerkInvitations(), 'revokeInvitation').mockResolvedValue(
      mockInvitation({ id: 'inv_signed_up', revoked: true }),
    )

    const revokeResult = await service.client.delete(
      `${TEAM_PATH}/invites/inv_signed_up`,
      { headers: { [ORG_SLUG_HEADER]: ORG_SLUG } },
    )
    expect(revokeResult.status).toBe(204)

    const acceptResult = await service.client.post(
      `${TEAM_PATH}/invites/accept`,
      {},
      { headers: authHeaderFor('user_signedup_1') },
    )
    expect(acceptResult.status).toBe(404)
  })
})

describe('POST /v1/organizations/team/invites/accept', () => {
  const ACCEPT_PATH = `${TEAM_PATH}/invites/accept`

  it('creates a membership row and clears Clerk metadata on the happy path', async () => {
    await createOrg()
    const invitee = await service.prisma.user.create({
      data: { email: 'accepting@x.com', clerkId: 'user_accept_1' },
    })
    mockInviteState({
      organizationSlug: ORG_SLUG,
      role: 'campaignAdmin',
      name: 'Accepting Person',
      invitedByUserId: service.user.id,
    })
    const clear = vi
      .spyOn(stubClerkInvitations(), 'clearTeamInviteMetadata')
      .mockResolvedValue(undefined)
    vi.spyOn(stubAnalytics(), 'track').mockResolvedValue(undefined as never)

    const result = await service.client.post(
      ACCEPT_PATH,
      {},
      { headers: authHeaderFor('user_accept_1') },
    )

    expect(result.status).toBe(201)
    expect(result.data).toEqual({
      organizationSlug: ORG_SLUG,
      role: 'campaignAdmin',
      assignment: null,
    })
    expect(clear).toHaveBeenCalledWith('user_accept_1')

    const row = await service.prisma.organizationMembership.findUnique({
      where: {
        organizationSlug_userId: {
          organizationSlug: ORG_SLUG,
          userId: invitee.id,
        },
      },
    })
    expect(row).not.toBeNull()

    const updatedUser = await service.prisma.user.findUnique({
      where: { id: invitee.id },
    })
    expect(updatedUser?.name).toBe('Accepting Person')
    await vi.waitFor(() =>
      expect(stubCrmTeamMembers().syncTeamMember).toHaveBeenCalled(),
    )
  })

  it('syncs a HubSpot contact with role and company id on accept', async () => {
    await createOrg()
    await createCampaignWithHubspotId('company-456')
    await service.prisma.user.create({
      data: { email: 'accept-synced@x.com', clerkId: 'user_accept_sync_1' },
    })
    mockInviteState({
      organizationSlug: ORG_SLUG,
      role: 'volunteer',
      name: 'Synced Acceptor',
      invitedByUserId: service.user.id,
    })
    vi.spyOn(
      stubClerkInvitations(),
      'clearTeamInviteMetadata',
    ).mockResolvedValue(undefined)
    vi.spyOn(stubAnalytics(), 'track').mockResolvedValue(undefined as never)
    const syncTeamMember = vi
      .spyOn(stubCrmTeamMembers(), 'syncTeamMember')
      .mockResolvedValue(undefined)

    const result = await service.client.post(
      ACCEPT_PATH,
      {},
      { headers: authHeaderFor('user_accept_sync_1') },
    )

    expect(result.status).toBe(201)
    await vi.waitFor(() => expect(syncTeamMember).toHaveBeenCalled())
    expect(syncTeamMember).toHaveBeenCalledWith({
      email: 'accept-synced@x.com',
      name: 'Synced Acceptor',
      role: 'volunteer',
      crmCompanyId: 'company-456',
    })
  })

  it('does not fail accept when the HubSpot sync throws', async () => {
    await createOrg()
    await service.prisma.user.create({
      data: { email: 'accept-resilient@x.com', clerkId: 'user_accept_res_1' },
    })
    mockInviteState({
      organizationSlug: ORG_SLUG,
      role: 'campaignAdmin',
      name: 'Resilient Acceptor',
      invitedByUserId: service.user.id,
    })
    vi.spyOn(
      stubClerkInvitations(),
      'clearTeamInviteMetadata',
    ).mockResolvedValue(undefined)
    vi.spyOn(stubAnalytics(), 'track').mockResolvedValue(undefined as never)
    const syncTeamMember = vi
      .spyOn(stubCrmTeamMembers(), 'syncTeamMember')
      .mockRejectedValue(new Error('hubspot down'))

    const result = await service.client.post(
      ACCEPT_PATH,
      {},
      { headers: authHeaderFor('user_accept_res_1') },
    )

    expect(result.status).toBe(201)
    await vi.waitFor(() => expect(syncTeamMember).toHaveBeenCalled())
  })

  it('does not overwrite an existing user name', async () => {
    await createOrg()
    const invitee = await service.prisma.user.create({
      data: {
        email: 'named@x.com',
        clerkId: 'user_named_1',
        firstName: 'Existing',
      },
    })
    mockInviteState({
      organizationSlug: ORG_SLUG,
      role: 'campaignAdmin',
      name: 'Invite Name',
      invitedByUserId: service.user.id,
    })
    vi.spyOn(
      stubClerkInvitations(),
      'clearTeamInviteMetadata',
    ).mockResolvedValue(undefined)

    const result = await service.client.post(
      ACCEPT_PATH,
      {},
      { headers: authHeaderFor('user_named_1') },
    )

    expect(result.status).toBe(201)
    const updatedUser = await service.prisma.user.findUnique({
      where: { id: invitee.id },
    })
    expect(updatedUser?.name).not.toBe('Invite Name')
    await vi.waitFor(() =>
      expect(stubCrmTeamMembers().syncTeamMember).toHaveBeenCalled(),
    )
  })

  // ENG-11058: the invite's optional phone backfills a blank User.phone on
  // accept, in the same transaction as the membership row.
  it('writes the invite phone onto an accepting user with no phone', async () => {
    await createOrg()
    const invitee = await service.prisma.user.create({
      data: { email: 'accept-phone-empty@x.com', clerkId: 'user_phone_1' },
    })
    mockInviteState({
      organizationSlug: ORG_SLUG,
      role: 'campaignAdmin',
      name: 'Phone Acceptor',
      invitedByUserId: service.user.id,
      // A pending invite written as bare digits, as every one created before
      // the canonical form was. TeamInviteMetadataSchema parses a stored phone
      // leniently so this invite still resolves, and the accept path then
      // canonicalizes it on the way to the column — a legacy shape must neither
      // make the invitation vanish nor put a fresh legacy shape on the profile.
      phone: '2025551234',
    })
    vi.spyOn(
      stubClerkInvitations(),
      'clearTeamInviteMetadata',
    ).mockResolvedValue(undefined)

    const result = await service.client.post(
      ACCEPT_PATH,
      {},
      { headers: authHeaderFor('user_phone_1') },
    )

    expect(result.status).toBe(201)
    const updatedUser = await service.prisma.user.findUnique({
      where: { id: invitee.id },
    })
    expect(updatedUser?.phone).toBe('+12025551234')
    await vi.waitFor(() =>
      expect(stubCrmTeamMembers().syncTeamMember).toHaveBeenCalled(),
    )
  })

  it('does not overwrite an existing phone on accept', async () => {
    await createOrg()
    const invitee = await service.prisma.user.create({
      data: {
        email: 'accept-phone-set@x.com',
        clerkId: 'user_phone_2',
        phone: '2025559999',
      },
    })
    mockInviteState({
      organizationSlug: ORG_SLUG,
      role: 'campaignAdmin',
      name: 'Phone Acceptor Two',
      invitedByUserId: service.user.id,
      phone: '2025551234',
    })
    vi.spyOn(
      stubClerkInvitations(),
      'clearTeamInviteMetadata',
    ).mockResolvedValue(undefined)

    const result = await service.client.post(
      ACCEPT_PATH,
      {},
      { headers: authHeaderFor('user_phone_2') },
    )

    expect(result.status).toBe(201)
    const updatedUser = await service.prisma.user.findUnique({
      where: { id: invitee.id },
    })
    expect(updatedUser?.phone).toBe('2025559999')
    await vi.waitFor(() =>
      expect(stubCrmTeamMembers().syncTeamMember).toHaveBeenCalled(),
    )
  })

  it('is idempotent on a double accept', async () => {
    await createOrg()
    await service.prisma.user.create({
      data: { email: 'twice@x.com', clerkId: 'user_twice_1' },
    })
    mockInviteState({
      organizationSlug: ORG_SLUG,
      role: 'campaignAdmin',
      name: 'Twice',
      invitedByUserId: service.user.id,
    })
    vi.spyOn(
      stubClerkInvitations(),
      'clearTeamInviteMetadata',
    ).mockResolvedValue(undefined)

    const first = await service.client.post(
      ACCEPT_PATH,
      {},
      { headers: authHeaderFor('user_twice_1') },
    )
    const second = await service.client.post(
      ACCEPT_PATH,
      {},
      { headers: authHeaderFor('user_twice_1') },
    )

    expect(first.status).toBe(201)
    expect(second.status).toBe(201)
    expect(second.data).toEqual(first.data)

    const rows = await service.prisma.organizationMembership.findMany({
      where: { organizationSlug: ORG_SLUG },
    })
    expect(rows).toHaveLength(1)
    await vi.waitFor(() =>
      expect(stubCrmTeamMembers().syncTeamMember).toHaveBeenCalled(),
    )
  })

  // A resident holds no OrganizationMembership row, so an invite against the
  // office whose civic panel they joined is accepted normally. The panel seat
  // is its own row and is never touched by the team accept.
  it('accepts an invite for an office whose civic panel the invitee already sits on', async () => {
    await createOrg()
    const invitee = await service.prisma.user.create({
      data: { email: 'panel-first@x.com', clerkId: 'user_panel_first_1' },
    })
    const panel = await service.prisma.managedCivicPanel.create({
      data: {
        organizationSlug: ORG_SLUG,
        inviteMessage: 'Reply JOIN to hear from me.',
        consentVersion: 'v1',
        approvedAt: new Date(),
        goalMembers: 100,
      },
    })
    await service.prisma.civicPanelMembership.create({
      data: { civicPanelId: panel.id, userId: invitee.id },
    })
    mockInviteState({
      organizationSlug: ORG_SLUG,
      role: 'campaignAdmin',
      name: 'Panel First',
      invitedByUserId: service.user.id,
    })
    vi.spyOn(stubAnalytics(), 'track').mockResolvedValue(undefined as never)
    vi.spyOn(stubCrmTeamMembers(), 'syncTeamMember').mockResolvedValue(
      undefined,
    )
    vi.spyOn(
      stubClerkInvitations(),
      'clearTeamInviteMetadata',
    ).mockResolvedValue(undefined)

    const result = await service.client.post(
      ACCEPT_PATH,
      {},
      { headers: authHeaderFor('user_panel_first_1') },
    )

    expect(result.status).toBe(201)
    const row = await service.prisma.organizationMembership.findUnique({
      where: {
        organizationSlug_userId: {
          organizationSlug: ORG_SLUG,
          userId: invitee.id,
        },
      },
    })
    expect(row?.role).toBe(OrganizationRole.campaignAdmin)
    expect(
      await service.prisma.civicPanelMembership.count({
        where: { civicPanelId: panel.id, userId: invitee.id },
      }),
    ).toBe(1)
  })

  // Transitional: a legacy `resident` row from the release before the civic
  // panel seat existed still resolves to no pending invite, so an accept 404s
  // before touching it and the invitation stays pending for the admin.
  // Dropped with the enum value.
  it('refuses an accept over a legacy resident row and leaves the invite pending', async () => {
    await createOrg()
    const invitee = await service.prisma.user.create({
      data: { email: 'legacy-accept@x.com', clerkId: 'user_legacy_accept_1' },
    })
    await addMembership(invitee.id, OrganizationRole.resident)
    mockInviteState(null, ['legacy-accept@x.com'])
    vi.spyOn(
      stubClerkInvitations(),
      'findPendingTeamInvitationsByEmail',
    ).mockResolvedValue([
      mockInvitation({
        id: 'inv_legacy_accept_1',
        emailAddress: 'legacy-accept@x.com',
        publicMetadata: {
          organizationSlug: ORG_SLUG,
          role: 'campaignAdmin',
          name: 'Legacy Accept',
          invitedByUserId: service.user.id,
        },
      }),
    ])
    const clear = vi
      .spyOn(stubClerkInvitations(), 'clearTeamInviteMetadata')
      .mockResolvedValue(undefined)
    const revoke = vi
      .spyOn(stubClerkInvitations(), 'revokeInvitation')
      .mockResolvedValue(mockInvitation({ id: 'inv_legacy_accept_1' }))
    vi.spyOn(stubAnalytics(), 'track').mockResolvedValue(undefined as never)

    const result = await service.client.post(
      ACCEPT_PATH,
      {},
      { headers: authHeaderFor('user_legacy_accept_1') },
    )

    expect(result.status).toBe(404)
    expect(result.data.message).toBe('No pending invitation found')
    expect(clear).not.toHaveBeenCalled()
    expect(revoke).not.toHaveBeenCalled()
    const row = await service.prisma.organizationMembership.findUnique({
      where: {
        organizationSlug_userId: {
          organizationSlug: ORG_SLUG,
          userId: invitee.id,
        },
      },
    })
    expect(row?.role).toBe(OrganizationRole.resident)
  })

  // Transitional: the one way a legacy `resident` row can still reach the
  // accept is a row landing between `resolvePendingInvite` and the create,
  // where the unique constraint surfaces it to the catch. That catch must
  // 409 rather than hand out a team seat over the resident row. Dropped with
  // the enum value.
  it('409s an accept that races a legacy resident row and leaves the row unchanged', async () => {
    await createOrg()
    const invitee = await service.prisma.user.create({
      data: { email: 'legacy-race@x.com', clerkId: 'user_legacy_race_1' },
    })
    await addMembership(invitee.id, OrganizationRole.resident)
    const residentRow =
      await service.prisma.organizationMembership.findUniqueOrThrow({
        where: {
          organizationSlug_userId: {
            organizationSlug: ORG_SLUG,
            userId: invitee.id,
          },
        },
      })
    vi.spyOn(service.prisma.organizationMembership, 'findUnique')
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce(residentRow)
    mockInviteState({
      organizationSlug: ORG_SLUG,
      role: 'campaignAdmin',
      name: 'Legacy Race',
      invitedByUserId: service.user.id,
    })
    vi.spyOn(stubAnalytics(), 'track').mockResolvedValue(undefined as never)

    const result = await service.client.post(
      ACCEPT_PATH,
      {},
      { headers: authHeaderFor('user_legacy_race_1') },
    )

    expect(result.status).toBe(409)
    const row = await service.prisma.organizationMembership.findUnique({
      where: {
        organizationSlug_userId: {
          organizationSlug: ORG_SLUG,
          userId: invitee.id,
        },
      },
    })
    expect(row?.role).toBe(OrganizationRole.resident)
  })

  // ENG-11049: the retried call's own transaction throws on the membership
  // create BEFORE ever reaching tryAssignOutreachInTx, so the double-accept
  // recovery path can't rely on this call having set assignedOutreachId —
  // it must consult the persisted assignment the WINNING call created.
  // Response source is always the DB, never re-derived from request state.
  it('a double accept of a volunteer invite still returns the assignment pointer', async () => {
    await createOrg()
    const outreach = await createOutreachForOrg()
    const invitee = await service.prisma.user.create({
      data: { email: 'vol-twice@x.com', clerkId: 'user_vol_twice_1' },
    })
    mockInviteState({
      organizationSlug: ORG_SLUG,
      role: 'volunteer',
      name: 'Volunteer Twice',
      invitedByUserId: service.user.id,
      outreachId: outreach.id,
    })
    vi.spyOn(
      stubClerkInvitations(),
      'clearTeamInviteMetadata',
    ).mockResolvedValue(undefined)
    vi.spyOn(stubAnalytics(), 'track').mockResolvedValue(undefined as never)

    const first = await service.client.post(
      ACCEPT_PATH,
      {},
      { headers: authHeaderFor('user_vol_twice_1') },
    )
    const second = await service.client.post(
      ACCEPT_PATH,
      {},
      { headers: authHeaderFor('user_vol_twice_1') },
    )

    expect(first.status).toBe(201)
    expect(second.status).toBe(201)
    expect(second.data).toEqual(first.data)
    expect(second.data).toEqual({
      organizationSlug: ORG_SLUG,
      role: 'volunteer',
      assignment: {
        outreachId: outreach.id,
        outreachType: 'text',
        phoneBankingListId: null,
        doorKnockingRouteId: null,
      },
    })

    expect(
      await service.prisma.organizationMembership.count({
        where: { organizationSlug: ORG_SLUG },
      }),
    ).toBe(1)
    expect(
      await service.prisma.outreachAssignment.count({
        where: { outreachId: outreach.id, assigneeUserId: invitee.id },
      }),
    ).toBe(1)
  })

  // ENG-11049: a list-scoped volunteer invite creates the assignment in the
  // same transaction as the membership, and the response carries a pointer
  // so the webapp can route the volunteer straight to their work.
  it('creates the outreach assignment atomically with the membership for a volunteer invite', async () => {
    await createOrg()
    const outreach = await createOutreachForOrg()
    const invitee = await service.prisma.user.create({
      data: { email: 'vol-accept@x.com', clerkId: 'user_vol_accept_1' },
    })
    mockInviteState({
      organizationSlug: ORG_SLUG,
      role: 'volunteer',
      name: 'Volunteer Acceptor',
      invitedByUserId: service.user.id,
      outreachId: outreach.id,
    })
    vi.spyOn(
      stubClerkInvitations(),
      'clearTeamInviteMetadata',
    ).mockResolvedValue(undefined)
    vi.spyOn(stubAnalytics(), 'track').mockResolvedValue(undefined as never)

    const result = await service.client.post(
      ACCEPT_PATH,
      {},
      { headers: authHeaderFor('user_vol_accept_1') },
    )

    expect(result.status).toBe(201)
    expect(result.data).toEqual({
      organizationSlug: ORG_SLUG,
      role: 'volunteer',
      assignment: {
        outreachId: outreach.id,
        outreachType: 'text',
        phoneBankingListId: null,
        doorKnockingRouteId: null,
      },
    })

    const assignments = await service.prisma.outreachAssignment.findMany({
      where: { outreachId: outreach.id, assigneeUserId: invitee.id },
    })
    expect(assignments).toHaveLength(1)
    expect(assignments[0]?.assignedByUserId).toBe(service.user.id)
    await vi.waitFor(() =>
      expect(stubCrmTeamMembers().syncTeamMember).toHaveBeenCalled(),
    )
  })

  // Never nest $transaction: the assignment create runs inside the same
  // transaction as the membership create, so an unexpected failure there
  // must roll the membership back too, not leave a seat with no assignment.
  it('rolls back the membership when the assignment create fails unexpectedly', async () => {
    await createOrg()
    const outreach = await createOutreachForOrg()
    await service.prisma.user.create({
      data: { email: 'vol-fail@x.com', clerkId: 'user_vol_fail_1' },
    })
    mockInviteState({
      organizationSlug: ORG_SLUG,
      role: 'volunteer',
      name: 'Volunteer Fail',
      invitedByUserId: service.user.id,
      outreachId: outreach.id,
    })
    vi.spyOn(
      stubClerkInvitations(),
      'clearTeamInviteMetadata',
    ).mockResolvedValue(undefined)
    // Mocks the dependency to throw what an unexpected production failure
    // would look like — not the known deleted-outreach NotFoundException,
    // which is tolerated — to prove the transaction actually rolls back
    // rather than the membership create simply always succeeding.
    const assignSpy = vi
      .spyOn(service.app.get(OutreachAssignmentService), 'assign')
      .mockRejectedValue(new Error('db exploded'))

    try {
      const result = await service.client.post(
        ACCEPT_PATH,
        {},
        { headers: authHeaderFor('user_vol_fail_1') },
      )

      expect(result.status).toBe(500)
      expect(await service.prisma.organizationMembership.count()).toBe(0)
    } finally {
      // clearMocks resets call history, not implementation — a permanent
      // rejection left installed here would silently break every later
      // test in this file that accepts a volunteer invite with an
      // outreachId (e.g. the deleted-outreach test right after this one).
      assignSpy.mockRestore()
    }
  })

  // The invite and the accept can straddle a deletion of the outreach in
  // between — the membership still commits, and the response just carries
  // no assignment pointer, rather than failing an otherwise-valid accept.
  it('creates the membership and skips the assignment when the outreach was deleted before accept', async () => {
    await createOrg()
    const outreach = await createOutreachForOrg()
    const deletedOutreachId = outreach.id
    await service.prisma.outreach.delete({ where: { id: outreach.id } })
    const invitee = await service.prisma.user.create({
      data: { email: 'vol-gone@x.com', clerkId: 'user_vol_gone_1' },
    })
    mockInviteState({
      organizationSlug: ORG_SLUG,
      role: 'volunteer',
      name: 'Volunteer Gone',
      invitedByUserId: service.user.id,
      outreachId: deletedOutreachId,
    })
    vi.spyOn(
      stubClerkInvitations(),
      'clearTeamInviteMetadata',
    ).mockResolvedValue(undefined)
    vi.spyOn(stubAnalytics(), 'track').mockResolvedValue(undefined as never)

    const result = await service.client.post(
      ACCEPT_PATH,
      {},
      { headers: authHeaderFor('user_vol_gone_1') },
    )

    expect(result.status).toBe(201)
    expect(result.data).toEqual({
      organizationSlug: ORG_SLUG,
      role: 'volunteer',
      assignment: null,
    })
    const row = await service.prisma.organizationMembership.findUnique({
      where: {
        organizationSlug_userId: {
          organizationSlug: ORG_SLUG,
          userId: invitee.id,
        },
      },
    })
    expect(row).not.toBeNull()
    expect(await service.prisma.outreachAssignment.count()).toBe(0)
  })

  // ENG-11049 blocker fix: if the outreach's org changed between invite and
  // accept (reassigned to a different campaign), assign()'s own cross-org
  // guard throws BadRequestException carrying the org slug + outreach id in
  // its message — that must be tolerated the same way a deleted outreach
  // is, never left to roll back the accept or leak into the response.
  it('creates the membership and skips the assignment when the outreach belongs to a different org at accept time', async () => {
    await createOrg()
    const outreach = await createOutreachForOrg()
    const otherOrg = await service.prisma.organization.create({
      data: { slug: 'other-org-at-accept', ownerId: service.user.id },
    })
    const otherCampaign = await service.prisma.campaign.create({
      data: {
        organizationSlug: otherOrg.slug,
        userId: service.user.id,
        slug: `${otherOrg.slug}-campaign`,
      },
    })
    // Simulates the outreach moving to a different org's campaign after
    // the invite was sent but before it was accepted.
    await service.prisma.outreach.update({
      where: { id: outreach.id },
      data: { campaignId: otherCampaign.id },
    })
    const invitee = await service.prisma.user.create({
      data: { email: 'vol-crossorg@x.com', clerkId: 'user_vol_crossorg_1' },
    })
    mockInviteState({
      organizationSlug: ORG_SLUG,
      role: 'volunteer',
      name: 'Volunteer CrossOrg',
      invitedByUserId: service.user.id,
      outreachId: outreach.id,
    })
    vi.spyOn(
      stubClerkInvitations(),
      'clearTeamInviteMetadata',
    ).mockResolvedValue(undefined)
    vi.spyOn(stubAnalytics(), 'track').mockResolvedValue(undefined as never)

    const result = await service.client.post(
      ACCEPT_PATH,
      {},
      { headers: authHeaderFor('user_vol_crossorg_1') },
    )

    expect(result.status).toBe(201)
    // Exact equality — only these three fields, so assign()'s cross-org
    // BadRequestException message (which carries the org slug + outreach
    // id) cannot have leaked into the response.
    expect(result.data).toEqual({
      organizationSlug: ORG_SLUG,
      role: 'volunteer',
      assignment: null,
    })

    const row = await service.prisma.organizationMembership.findUnique({
      where: {
        organizationSlug_userId: {
          organizationSlug: ORG_SLUG,
          userId: invitee.id,
        },
      },
    })
    expect(row).not.toBeNull()
    expect(await service.prisma.outreachAssignment.count()).toBe(0)
  })

  it('404s with no invite metadata', async () => {
    await service.prisma.user.create({
      data: { email: 'nothing@x.com', clerkId: 'user_nothing_1' },
    })
    mockInviteState(null)

    const result = await service.client.post(
      ACCEPT_PATH,
      {},
      { headers: authHeaderFor('user_nothing_1') },
    )

    expect(result.status).toBe(404)
  })

  // ENG-11027: an invitee who signed up organically (not through the
  // ticket) never received the metadata copy — accept falls back to the
  // pending invitation addressed to their verified email.
  it('falls back to the pending invitation on a verified email and revokes it', async () => {
    await createOrg()
    const invitee = await service.prisma.user.create({
      data: { email: 'organic@x.com', clerkId: 'user_organic_1' },
    })
    mockInviteState(null, ['organic@x.com'])
    const findByEmail = vi
      .spyOn(stubClerkInvitations(), 'findPendingTeamInvitationsByEmail')
      .mockResolvedValue([
        mockInvitation({
          id: 'inv_fallback_1',
          emailAddress: 'organic@x.com',
          publicMetadata: {
            organizationSlug: ORG_SLUG,
            role: 'campaignAdmin',
            name: 'Organic Signup',
            invitedByUserId: service.user.id,
          },
        }),
      ])
    const revoke = vi
      .spyOn(stubClerkInvitations(), 'revokeInvitation')
      .mockResolvedValue(mockInvitation({ id: 'inv_fallback_1' }))
    vi.spyOn(
      stubClerkInvitations(),
      'clearTeamInviteMetadata',
    ).mockResolvedValue(undefined)
    vi.spyOn(stubAnalytics(), 'track').mockResolvedValue(undefined as never)

    const result = await service.client.post(
      ACCEPT_PATH,
      {},
      { headers: authHeaderFor('user_organic_1') },
    )

    expect(result.status).toBe(201)
    expect(result.data).toEqual({
      organizationSlug: ORG_SLUG,
      role: 'campaignAdmin',
      assignment: null,
    })
    expect(findByEmail).toHaveBeenCalledWith('organic@x.com')
    expect(revoke).toHaveBeenCalledWith('inv_fallback_1')

    const row = await service.prisma.organizationMembership.findUnique({
      where: {
        organizationSlug_userId: {
          organizationSlug: ORG_SLUG,
          userId: invitee.id,
        },
      },
    })
    expect(row?.role).toBe('campaignAdmin')
  })

  // ENG-11049: the fallback-accept path (organic signup, no Clerk metadata
  // copy) reads outreachId off the pending invitation's metadata the same
  // way the primary path reads it off the user's own metadata — the
  // assignment must still be created.
  it('creates the outreach assignment on a fallback accept with an outreachId', async () => {
    await createOrg()
    const outreach = await createOutreachForOrg()
    const invitee = await service.prisma.user.create({
      data: { email: 'organic-vol@x.com', clerkId: 'user_organic_vol_1' },
    })
    mockInviteState(null, ['organic-vol@x.com'])
    vi.spyOn(
      stubClerkInvitations(),
      'findPendingTeamInvitationsByEmail',
    ).mockResolvedValue([
      mockInvitation({
        id: 'inv_fallback_vol_1',
        emailAddress: 'organic-vol@x.com',
        publicMetadata: {
          organizationSlug: ORG_SLUG,
          role: 'volunteer',
          name: 'Organic Volunteer',
          invitedByUserId: service.user.id,
          outreachId: outreach.id,
        },
      }),
    ])
    vi.spyOn(stubClerkInvitations(), 'revokeInvitation').mockResolvedValue(
      mockInvitation({ id: 'inv_fallback_vol_1' }),
    )
    vi.spyOn(
      stubClerkInvitations(),
      'clearTeamInviteMetadata',
    ).mockResolvedValue(undefined)
    vi.spyOn(stubAnalytics(), 'track').mockResolvedValue(undefined as never)

    const result = await service.client.post(
      ACCEPT_PATH,
      {},
      { headers: authHeaderFor('user_organic_vol_1') },
    )

    expect(result.status).toBe(201)
    expect(result.data).toEqual({
      organizationSlug: ORG_SLUG,
      role: 'volunteer',
      assignment: {
        outreachId: outreach.id,
        outreachType: 'text',
        phoneBankingListId: null,
        doorKnockingRouteId: null,
      },
    })
    const assignments = await service.prisma.outreachAssignment.findMany({
      where: { outreachId: outreach.id, assigneeUserId: invitee.id },
    })
    expect(assignments).toHaveLength(1)
  })

  it('still succeeds when revoking the fallback invitation fails', async () => {
    await createOrg()
    const invitee = await service.prisma.user.create({
      data: { email: 'organic-revoke@x.com', clerkId: 'user_organic_2' },
    })
    mockInviteState(null, ['organic-revoke@x.com'])
    vi.spyOn(
      stubClerkInvitations(),
      'findPendingTeamInvitationsByEmail',
    ).mockResolvedValue([
      mockInvitation({
        id: 'inv_fallback_2',
        emailAddress: 'organic-revoke@x.com',
        publicMetadata: {
          organizationSlug: ORG_SLUG,
          role: 'campaignAdmin',
          name: 'Organic Signup',
          invitedByUserId: service.user.id,
        },
      }),
    ])
    vi.spyOn(stubClerkInvitations(), 'revokeInvitation').mockRejectedValue(
      new Error('clerk down'),
    )
    vi.spyOn(
      stubClerkInvitations(),
      'clearTeamInviteMetadata',
    ).mockResolvedValue(undefined)
    vi.spyOn(stubAnalytics(), 'track').mockResolvedValue(undefined as never)

    const result = await service.client.post(
      ACCEPT_PATH,
      {},
      { headers: authHeaderFor('user_organic_2') },
    )

    expect(result.status).toBe(201)
    const row = await service.prisma.organizationMembership.findUnique({
      where: {
        organizationSlug_userId: {
          organizationSlug: ORG_SLUG,
          userId: invitee.id,
        },
      },
    })
    expect(row).not.toBeNull()
  })

  it('never consults pending invitations when the user has no verified email', async () => {
    await createOrg()
    await service.prisma.user.create({
      data: { email: 'unverified@x.com', clerkId: 'user_unverified_1' },
    })
    mockInviteState(null, [])
    const findByEmail = vi.spyOn(
      stubClerkInvitations(),
      'findPendingTeamInvitationsByEmail',
    )

    const result = await service.client.post(
      ACCEPT_PATH,
      {},
      { headers: authHeaderFor('user_unverified_1') },
    )

    expect(result.status).toBe(404)
    expect(findByEmail).not.toHaveBeenCalled()
  })

  it('redeems when two verified emails hold invites to the same org', async () => {
    await createOrg()
    const invitee = await service.prisma.user.create({
      data: { email: 'two-emails@x.com', clerkId: 'user_two_emails_1' },
    })
    mockInviteState(null, ['two-emails@x.com', 'work@x.com'])
    vi.spyOn(
      stubClerkInvitations(),
      'findPendingTeamInvitationsByEmail',
    ).mockImplementation(async (email: string) => [
      mockInvitation({
        id: email === 'work@x.com' ? 'inv_work' : 'inv_personal',
        emailAddress: email,
        publicMetadata: {
          organizationSlug: ORG_SLUG,
          role: 'campaignAdmin',
          name: 'Two Emails',
          invitedByUserId: service.user.id,
        },
      }),
    ])
    vi.spyOn(stubClerkInvitations(), 'revokeInvitation').mockResolvedValue(
      mockInvitation({ id: 'inv_personal' }),
    )
    vi.spyOn(
      stubClerkInvitations(),
      'clearTeamInviteMetadata',
    ).mockResolvedValue(undefined)
    vi.spyOn(stubAnalytics(), 'track').mockResolvedValue(undefined as never)

    const result = await service.client.post(
      ACCEPT_PATH,
      {},
      { headers: authHeaderFor('user_two_emails_1') },
    )

    expect(result.status).toBe(201)
    const row = await service.prisma.organizationMembership.findUnique({
      where: {
        organizationSlug_userId: {
          organizationSlug: ORG_SLUG,
          userId: invitee.id,
        },
      },
    })
    expect(row).not.toBeNull()
  })

  it('404s when several pending invitations match rather than guessing', async () => {
    await createOrg()
    await service.prisma.user.create({
      data: { email: 'ambiguous@x.com', clerkId: 'user_ambiguous_1' },
    })
    mockInviteState(null, ['ambiguous@x.com'])
    vi.spyOn(
      stubClerkInvitations(),
      'findPendingTeamInvitationsByEmail',
    ).mockResolvedValue([
      mockInvitation({ id: 'inv_a', emailAddress: 'ambiguous@x.com' }),
      mockInvitation({
        id: 'inv_b',
        emailAddress: 'ambiguous@x.com',
        publicMetadata: {
          organizationSlug: 'another-org',
          role: 'campaignAdmin',
          name: 'Ambiguous',
          invitedByUserId: service.user.id,
        },
      }),
    ])

    const result = await service.client.post(
      ACCEPT_PATH,
      {},
      { headers: authHeaderFor('user_ambiguous_1') },
    )

    expect(result.status).toBe(404)
    expect(await service.prisma.organizationMembership.count()).toBe(0)
  })
})

describe('GET /v1/organizations/team/invites/mine', () => {
  const MINE_PATH = `${TEAM_PATH}/invites/mine`

  it('returns the invite off the Clerk metadata copy', async () => {
    await service.prisma.user.create({
      data: { email: 'mine-meta@x.com', clerkId: 'user_mine_1' },
    })
    mockInviteState({
      organizationSlug: ORG_SLUG,
      role: 'campaignAdmin',
      name: 'Mine Meta',
      invitedByUserId: service.user.id,
    })

    const result = await service.client.get(MINE_PATH, {
      headers: authHeaderFor('user_mine_1'),
    })

    expect(result.status).toBe(200)
    expect(result.data).toEqual({
      invite: { organizationSlug: ORG_SLUG, role: 'campaignAdmin' },
    })
  })

  it('falls back to the pending invitation without consuming it', async () => {
    await service.prisma.user.create({
      data: { email: 'mine-fallback@x.com', clerkId: 'user_mine_2' },
    })
    mockInviteState(null, ['mine-fallback@x.com'])
    vi.spyOn(
      stubClerkInvitations(),
      'findPendingTeamInvitationsByEmail',
    ).mockResolvedValue([
      mockInvitation({
        id: 'inv_mine_1',
        emailAddress: 'mine-fallback@x.com',
      }),
    ])
    const revoke = vi.spyOn(stubClerkInvitations(), 'revokeInvitation')

    const result = await service.client.get(MINE_PATH, {
      headers: authHeaderFor('user_mine_2'),
    })

    expect(result.status).toBe(200)
    expect(result.data).toEqual({
      invite: { organizationSlug: ORG_SLUG, role: 'campaignAdmin' },
    })
    expect(revoke).not.toHaveBeenCalled()
    expect(await service.prisma.organizationMembership.count()).toBe(0)
  })

  it('returns null when nothing is pending', async () => {
    await service.prisma.user.create({
      data: { email: 'mine-none@x.com', clerkId: 'user_mine_3' },
    })
    mockInviteState(null, ['mine-none@x.com'])
    vi.spyOn(
      stubClerkInvitations(),
      'findPendingTeamInvitationsByEmail',
    ).mockResolvedValue([])

    const result = await service.client.get(MINE_PATH, {
      headers: authHeaderFor('user_mine_3'),
    })

    expect(result.status).toBe(200)
    expect(result.data).toEqual({ invite: null })
  })

  it('returns null instead of a 502 when Clerk is unavailable', async () => {
    await service.prisma.user.create({
      data: { email: 'mine-clerk-down@x.com', clerkId: 'user_mine_4' },
    })
    vi.spyOn(stubClerkInvitations(), 'getTeamInviteState').mockRejectedValue(
      new BadGatewayException('Failed to fetch Clerk user'),
    )

    const result = await service.client.get(MINE_PATH, {
      headers: authHeaderFor('user_mine_4'),
    })

    expect(result.status).toBe(200)
    expect(result.data).toEqual({ invite: null })
  })

  // A civic panel seat is not an org membership, so it neither blocks the
  // invite nor hides it: the invitee is a normal pending invitee.
  it('returns an invite naming an org whose civic panel the user sits on', async () => {
    const invitee = await service.prisma.user.create({
      data: { email: 'mine-resident@x.com', clerkId: 'user_mine_5' },
    })
    await createOrg()
    const panel = await service.prisma.managedCivicPanel.create({
      data: {
        organizationSlug: ORG_SLUG,
        inviteMessage: 'Reply JOIN to hear from me.',
        consentVersion: 'v1',
        approvedAt: new Date(),
        goalMembers: 100,
      },
    })
    await service.prisma.civicPanelMembership.create({
      data: { civicPanelId: panel.id, userId: invitee.id },
    })
    mockInviteState({
      organizationSlug: ORG_SLUG,
      role: 'campaignAdmin',
      name: 'Mine Resident',
      invitedByUserId: service.user.id,
    })

    const result = await service.client.get(MINE_PATH, {
      headers: authHeaderFor('user_mine_5'),
    })

    expect(result.status).toBe(200)
    expect(result.data).toEqual({
      invite: { organizationSlug: ORG_SLUG, role: 'campaignAdmin' },
    })
  })

  // Transitional: an invite naming the office whose legacy `resident` row the
  // caller holds resolves to no invite, so the invitee is never sent to an
  // accept screen that must fail. Dropped with the enum value.
  it('returns null for an invite naming an org the user holds a legacy resident row on', async () => {
    const invitee = await service.prisma.user.create({
      data: { email: 'legacy-mine@x.com', clerkId: 'user_legacy_mine_1' },
    })
    await createOrg()
    await addMembership(invitee.id, OrganizationRole.resident)
    mockInviteState({
      organizationSlug: ORG_SLUG,
      role: 'campaignAdmin',
      name: 'Legacy Mine',
      invitedByUserId: service.user.id,
    })
    const clear = vi.spyOn(stubClerkInvitations(), 'clearTeamInviteMetadata')

    const result = await service.client.get(MINE_PATH, {
      headers: authHeaderFor('user_legacy_mine_1'),
    })

    expect(result.status).toBe(200)
    expect(result.data).toEqual({ invite: null })
    expect(clear).not.toHaveBeenCalled()
    const row = await service.prisma.organizationMembership.findUnique({
      where: {
        organizationSlug_userId: {
          organizationSlug: ORG_SLUG,
          userId: invitee.id,
        },
      },
    })
    expect(row?.role).toBe(OrganizationRole.resident)
  })
})

describe('PATCH /v1/organizations/team/members/:userId', () => {
  it('the owner can promote a member and role change fires the analytics event', async () => {
    await createOrg()
    const member = await createMemberUser({ email: 'role-change@x.com' })
    await addMembership(member.id, OrganizationRole.volunteer)
    const track = vi
      .spyOn(stubAnalytics(), 'track')
      .mockResolvedValue(undefined as never)

    const result = await service.client.patch(
      `${TEAM_PATH}/members/${member.id}`,
      { role: 'campaignAdmin' },
      { headers: { [ORG_SLUG_HEADER]: ORG_SLUG } },
    )

    expect(result.status).toBe(200)
    expect(result.data.role).toBe('campaignAdmin')
    await vi.waitFor(() => expect(track).toHaveBeenCalled())
    expect(track).toHaveBeenCalledWith(service.user.id, 'Team - Role Changed', {
      fromRole: 'volunteer',
      toRole: 'campaignAdmin',
    })
    await vi.waitFor(() =>
      expect(stubCrmTeamMembers().syncTeamMember).toHaveBeenCalled(),
    )
  })

  // A resident holds a civic panel seat, not an org membership, so a role
  // change against them is just what it looks like: not a team member (404).
  it('refuses a panel-seat holder as not a team member', async () => {
    await createOrg()
    const resident = await createMemberUser({ email: 'hidden@x.com' })
    const panel = await service.prisma.managedCivicPanel.create({
      data: {
        organizationSlug: ORG_SLUG,
        inviteMessage: 'Reply JOIN to hear from me.',
        consentVersion: 'v1',
        approvedAt: new Date(),
        goalMembers: 100,
      },
    })
    await service.prisma.civicPanelMembership.create({
      data: { civicPanelId: panel.id, userId: resident.id },
    })

    const result = await service.client.patch(
      `${TEAM_PATH}/members/${resident.id}`,
      { role: 'campaignAdmin' },
      { headers: { [ORG_SLUG_HEADER]: ORG_SLUG } },
    )

    expect(result.status).toBe(404)
    expect(
      await service.prisma.organizationMembership.count({
        where: { organizationSlug: ORG_SLUG, userId: resident.id },
      }),
    ).toBe(0)
  })

  // Transitional: a legacy `resident` row is not a team seat, so a role
  // change against it is refused and the row is left alone. Dropped with the
  // enum value.
  it('refuses a legacy resident row and leaves the role unchanged', async () => {
    await createOrg()
    const resident = await createMemberUser({ email: 'legacy-patch@x.com' })
    await addMembership(resident.id, OrganizationRole.resident)

    const result = await service.client.patch(
      `${TEAM_PATH}/members/${resident.id}`,
      { role: 'campaignAdmin' },
      { headers: { [ORG_SLUG_HEADER]: ORG_SLUG } },
    )

    expect(result.status).toBe(404)
    const row = await service.prisma.organizationMembership.findUnique({
      where: {
        organizationSlug_userId: {
          organizationSlug: ORG_SLUG,
          userId: resident.id,
        },
      },
    })
    expect(row?.role).toBe(OrganizationRole.resident)
  })

  it('syncs the new role to the HubSpot contact', async () => {
    await createOrg()
    await createCampaignWithHubspotId('company-789')
    const member = await createMemberUser({ email: 'role-synced@x.com' })
    await addMembership(member.id, OrganizationRole.volunteer)
    vi.spyOn(stubAnalytics(), 'track').mockResolvedValue(undefined as never)
    const syncTeamMember = vi
      .spyOn(stubCrmTeamMembers(), 'syncTeamMember')
      .mockResolvedValue(undefined)

    const result = await service.client.patch(
      `${TEAM_PATH}/members/${member.id}`,
      { role: 'campaignAdmin' },
      { headers: { [ORG_SLUG_HEADER]: ORG_SLUG } },
    )

    expect(result.status).toBe(200)
    await vi.waitFor(() => expect(syncTeamMember).toHaveBeenCalled())
    expect(syncTeamMember).toHaveBeenCalledWith({
      email: 'role-synced@x.com',
      name: null,
      role: 'campaignAdmin',
      crmCompanyId: 'company-789',
      fromRole: 'volunteer',
    })
  })

  it('does not fail a role change when the HubSpot sync throws', async () => {
    await createOrg()
    const member = await createMemberUser({ email: 'role-resilient@x.com' })
    await addMembership(member.id, OrganizationRole.volunteer)
    vi.spyOn(stubAnalytics(), 'track').mockResolvedValue(undefined as never)
    const syncTeamMember = vi
      .spyOn(stubCrmTeamMembers(), 'syncTeamMember')
      .mockRejectedValue(new Error('hubspot down'))

    const result = await service.client.patch(
      `${TEAM_PATH}/members/${member.id}`,
      { role: 'campaignAdmin' },
      { headers: { [ORG_SLUG_HEADER]: ORG_SLUG } },
    )

    expect(result.status).toBe(200)
    await vi.waitFor(() => expect(syncTeamMember).toHaveBeenCalled())
  })

  it('403s for a campaignAdmin', async () => {
    await createOrg()
    const admin = await createMemberUser({
      email: 'admin2@x.com',
      clerkId: 'user_admin_2',
    })
    await addMembership(admin.id, OrganizationRole.campaignAdmin)
    const target = await createMemberUser({ email: 'target@x.com' })
    await addMembership(target.id, OrganizationRole.volunteer)

    const result = await service.client.patch(
      `${TEAM_PATH}/members/${target.id}`,
      { role: 'campaignAdmin' },
      {
        headers: {
          [ORG_SLUG_HEADER]: ORG_SLUG,
          ...authHeaderFor('user_admin_2'),
        },
      },
    )

    expect(result.status).toBe(403)
  })

  it('400s when the target is the owner', async () => {
    await createOrg()

    const result = await service.client.patch(
      `${TEAM_PATH}/members/${service.user.id}`,
      { role: 'campaignAdmin' },
      { headers: { [ORG_SLUG_HEADER]: ORG_SLUG } },
    )

    expect(result.status).toBe(400)
  })

  // ENG-11049: the owner can move a member between manager and volunteer.
  it('the owner can demote a member to volunteer and creates no assignment', async () => {
    await createOrg()
    const member = await createMemberUser({ email: 'demote-req@x.com' })
    await addMembership(member.id, OrganizationRole.campaignAdmin)
    vi.spyOn(stubAnalytics(), 'track').mockResolvedValue(undefined as never)

    const result = await service.client.patch(
      `${TEAM_PATH}/members/${member.id}`,
      { role: 'volunteer' },
      { headers: { [ORG_SLUG_HEADER]: ORG_SLUG } },
    )

    expect(result.status).toBe(200)
    expect(result.data.role).toBe('volunteer')
    expect(await service.prisma.outreachAssignment.count()).toBe(0)
    await vi.waitFor(() =>
      expect(stubCrmTeamMembers().syncTeamMember).toHaveBeenCalled(),
    )
  })

  it('400s for a role the enum does not carry', async () => {
    await createOrg()
    const member = await createMemberUser({ email: 'bad-role-req@x.com' })
    await addMembership(member.id, OrganizationRole.campaignAdmin)

    const result = await service.client.patch(
      `${TEAM_PATH}/members/${member.id}`,
      { role: 'owner' },
      { headers: { [ORG_SLUG_HEADER]: ORG_SLUG } },
    )

    expect(result.status).toBe(400)
  })

  it('404s a non-existent member', async () => {
    await createOrg()

    const result = await service.client.patch(
      `${TEAM_PATH}/members/999999`,
      { role: 'campaignAdmin' },
      { headers: { [ORG_SLUG_HEADER]: ORG_SLUG } },
    )

    expect(result.status).toBe(404)
  })

  it('400s on a non-numeric :userId instead of 500ing', async () => {
    await createOrg()

    const result = await service.client.patch(
      `${TEAM_PATH}/members/abc`,
      { role: 'campaignAdmin' },
      { headers: { [ORG_SLUG_HEADER]: ORG_SLUG } },
    )

    expect(result.status).toBe(400)
  })
})

describe('DELETE /v1/organizations/team/members/:userId', () => {
  it('the owner can remove a member and removal fires the analytics event', async () => {
    await createOrg()
    const member = await createMemberUser({ email: 'to-remove@x.com' })
    await addMembership(member.id, OrganizationRole.campaignAdmin)
    const track = vi
      .spyOn(stubAnalytics(), 'track')
      .mockResolvedValue(undefined as never)

    const result = await service.client.delete(
      `${TEAM_PATH}/members/${member.id}`,
      { headers: { [ORG_SLUG_HEADER]: ORG_SLUG } },
    )

    expect(result.status).toBe(204)
    const row = await service.prisma.organizationMembership.findUnique({
      where: {
        organizationSlug_userId: {
          organizationSlug: ORG_SLUG,
          userId: member.id,
        },
      },
    })
    expect(row).toBeNull()
    await vi.waitFor(() => expect(track).toHaveBeenCalled())
    expect(track).toHaveBeenCalledWith(
      service.user.id,
      'Team - Member Removed',
      { role: 'campaignAdmin' },
    )
  })

  it('refuses to remove a panel-seat holder, who is not a team member', async () => {
    await createOrg()
    const resident = await createMemberUser({ email: 'hidden-remove@x.com' })
    const panel = await service.prisma.managedCivicPanel.create({
      data: {
        organizationSlug: ORG_SLUG,
        inviteMessage: 'Reply JOIN to hear from me.',
        consentVersion: 'v1',
        approvedAt: new Date(),
        goalMembers: 100,
      },
    })
    await service.prisma.civicPanelMembership.create({
      data: { civicPanelId: panel.id, userId: resident.id },
    })

    const result = await service.client.delete(
      `${TEAM_PATH}/members/${resident.id}`,
      { headers: { [ORG_SLUG_HEADER]: ORG_SLUG } },
    )

    expect(result.status).toBe(404)
    expect(
      await service.prisma.civicPanelMembership.count({
        where: { civicPanelId: panel.id, userId: resident.id },
      }),
    ).toBe(1)
  })

  // Transitional: a legacy `resident` row is hidden from the team list already,
  // so removing it is refused too and the row is left alone. Dropped with the
  // enum value.
  it('refuses to remove a legacy resident row', async () => {
    await createOrg()
    const resident = await createMemberUser({ email: 'legacy-remove@x.com' })
    await addMembership(resident.id, OrganizationRole.resident)

    const result = await service.client.delete(
      `${TEAM_PATH}/members/${resident.id}`,
      { headers: { [ORG_SLUG_HEADER]: ORG_SLUG } },
    )

    expect(result.status).toBe(404)
    expect(
      await service.prisma.organizationMembership.count({
        where: { organizationSlug: ORG_SLUG, userId: resident.id },
      }),
    ).toBe(1)
  })

  it('syncs the removal to HubSpot and clears team_role when no membership remains', async () => {
    await createOrg()
    await createCampaignWithHubspotId('company-remove-1')
    const member = await createMemberUser({ email: 'remove-synced@x.com' })
    await addMembership(member.id, OrganizationRole.campaignAdmin)
    const removeTeamMemberAssociation = vi
      .spyOn(stubCrmTeamMembers(), 'removeTeamMemberAssociation')
      .mockResolvedValue(undefined)

    const result = await service.client.delete(
      `${TEAM_PATH}/members/${member.id}`,
      { headers: { [ORG_SLUG_HEADER]: ORG_SLUG } },
    )

    expect(result.status).toBe(204)
    // Fire-and-forget: a previous test's late call can land during this
    // one, so anchor the wait on THIS call's exact args (toHaveBeenCalledWith
    // matches any recorded call) rather than a bare toHaveBeenCalled(),
    // which a stale call would satisfy before the real one has landed.
    await vi.waitFor(() =>
      expect(removeTeamMemberAssociation).toHaveBeenCalledWith({
        email: 'remove-synced@x.com',
        role: 'campaignAdmin',
        crmCompanyId: 'company-remove-1',
        clearTeamRole: true,
      }),
    )
  })

  it('does not clear team_role when the member has a membership on another team', async () => {
    await createOrg()
    await createCampaignWithHubspotId('company-remove-2')
    const member = await createMemberUser({ email: 'multi-team@x.com' })
    await addMembership(member.id, OrganizationRole.campaignAdmin)
    const otherOrg = await service.prisma.organization.create({
      data: { slug: 'other-team-org', ownerId: service.user.id },
    })
    await service.prisma.organizationMembership.create({
      data: {
        organizationSlug: otherOrg.slug,
        userId: member.id,
        role: OrganizationRole.volunteer,
      },
    })
    const removeTeamMemberAssociation = vi
      .spyOn(stubCrmTeamMembers(), 'removeTeamMemberAssociation')
      .mockResolvedValue(undefined)

    const result = await service.client.delete(
      `${TEAM_PATH}/members/${member.id}`,
      { headers: { [ORG_SLUG_HEADER]: ORG_SLUG } },
    )

    expect(result.status).toBe(204)
    // Same fire-and-forget hazard as above — anchor on this test's own
    // email/clearTeamRole combination so a stale call from a previous test
    // (a different email, clearTeamRole: true) can't satisfy the wait.
    await vi.waitFor(() =>
      expect(removeTeamMemberAssociation).toHaveBeenCalledWith({
        email: 'multi-team@x.com',
        role: 'campaignAdmin',
        crmCompanyId: 'company-remove-2',
        clearTeamRole: false,
      }),
    )
  })

  // A civic panel seat is not a team seat, so it cannot keep `team_role` alive
  // on the contact: the count reads OrganizationMembership rows only.
  it('clears team_role when the only remaining seat is a civic panel membership', async () => {
    await createOrg()
    await createCampaignWithHubspotId('company-remove-3')
    const member = await createMemberUser({ email: 'also-a-resident@x.com' })
    await addMembership(member.id, OrganizationRole.volunteer)
    const panelOwner = await createMemberUser({ email: 'panel-owner@x.com' })
    await service.prisma.organization.create({
      data: { slug: 'resident-panel-org', ownerId: panelOwner.id },
    })
    const panel = await service.prisma.managedCivicPanel.create({
      data: {
        organizationSlug: 'resident-panel-org',
        inviteMessage: 'Reply JOIN to hear from me.',
        consentVersion: 'v1',
        approvedAt: new Date(),
        goalMembers: 100,
      },
    })
    await service.prisma.civicPanelMembership.create({
      data: { civicPanelId: panel.id, userId: member.id },
    })
    const removeTeamMemberAssociation = vi
      .spyOn(stubCrmTeamMembers(), 'removeTeamMemberAssociation')
      .mockResolvedValue(undefined)

    const result = await service.client.delete(
      `${TEAM_PATH}/members/${member.id}`,
      { headers: { [ORG_SLUG_HEADER]: ORG_SLUG } },
    )

    expect(result.status).toBe(204)
    await vi.waitFor(() =>
      expect(removeTeamMemberAssociation).toHaveBeenCalledWith({
        email: 'also-a-resident@x.com',
        role: 'volunteer',
        crmCompanyId: 'company-remove-3',
        clearTeamRole: true,
      }),
    )
  })

  // Transitional: a legacy `resident` row is not a team seat either, so it
  // cannot keep `team_role` alive on the contact. Dropped with the enum value.
  it('clears team_role when the only remaining row is a legacy resident row', async () => {
    await createOrg()
    await createCampaignWithHubspotId('company-remove-4')
    const member = await createMemberUser({ email: 'also-legacy@x.com' })
    await addMembership(member.id, OrganizationRole.volunteer)
    const panelOwner = await createMemberUser({ email: 'legacy-panel@x.com' })
    await service.prisma.organization.create({
      data: { slug: 'legacy-resident-panel-org', ownerId: panelOwner.id },
    })
    await service.prisma.organizationMembership.create({
      data: {
        organizationSlug: 'legacy-resident-panel-org',
        userId: member.id,
        role: OrganizationRole.resident,
      },
    })
    const removeTeamMemberAssociation = vi
      .spyOn(stubCrmTeamMembers(), 'removeTeamMemberAssociation')
      .mockResolvedValue(undefined)

    const result = await service.client.delete(
      `${TEAM_PATH}/members/${member.id}`,
      { headers: { [ORG_SLUG_HEADER]: ORG_SLUG } },
    )

    expect(result.status).toBe(204)
    await vi.waitFor(() =>
      expect(removeTeamMemberAssociation).toHaveBeenCalledWith({
        email: 'also-legacy@x.com',
        role: 'volunteer',
        crmCompanyId: 'company-remove-4',
        clearTeamRole: true,
      }),
    )
  })

  it('does not fail removal when the HubSpot sync throws', async () => {
    await createOrg()
    const member = await createMemberUser({ email: 'remove-resilient@x.com' })
    await addMembership(member.id, OrganizationRole.campaignAdmin)
    const removeTeamMemberAssociation = vi
      .spyOn(stubCrmTeamMembers(), 'removeTeamMemberAssociation')
      .mockRejectedValue(new Error('hubspot down'))

    const result = await service.client.delete(
      `${TEAM_PATH}/members/${member.id}`,
      { headers: { [ORG_SLUG_HEADER]: ORG_SLUG } },
    )

    expect(result.status).toBe(204)
    await vi.waitFor(() =>
      expect(removeTeamMemberAssociation).toHaveBeenCalled(),
    )
    const row = await service.prisma.organizationMembership.findUnique({
      where: {
        organizationSlug_userId: {
          organizationSlug: ORG_SLUG,
          userId: member.id,
        },
      },
    })
    expect(row).toBeNull()
  })

  it("a removed member's next org-scoped request 404s", async () => {
    await createOrg()
    const member = await createMemberUser({
      email: 'kicked@x.com',
      clerkId: 'user_kicked_1',
    })
    await addMembership(member.id, OrganizationRole.campaignAdmin)

    await service.client.delete(`${TEAM_PATH}/members/${member.id}`, {
      headers: { [ORG_SLUG_HEADER]: ORG_SLUG },
    })

    const result = await service.client.get(TEAM_PATH, {
      headers: {
        [ORG_SLUG_HEADER]: ORG_SLUG,
        ...authHeaderFor('user_kicked_1'),
      },
    })

    expect(result.status).toBe(404)
  })

  // ENG-11048: assignments are access grants, not attribution, so removal
  // deletes them outright rather than leaving a stale grant behind.
  it("deletes the member's outreach assignments in the same removal", async () => {
    await createOrg()
    const member = await createMemberUser({ email: 'assigned-remove@x.com' })
    await addMembership(member.id, OrganizationRole.volunteer)
    const campaign = await service.prisma.campaign.create({
      data: {
        organizationSlug: ORG_SLUG,
        userId: service.user.id,
        slug: `${ORG_SLUG}-remove-campaign`,
      },
    })
    const outreach = await service.prisma.outreach.create({
      data: { campaignId: campaign.id, outreachType: 'text' },
    })
    await service.prisma.outreachAssignment.create({
      data: {
        organizationSlug: ORG_SLUG,
        outreachId: outreach.id,
        assigneeUserId: member.id,
      },
    })

    const result = await service.client.delete(
      `${TEAM_PATH}/members/${member.id}`,
      { headers: { [ORG_SLUG_HEADER]: ORG_SLUG } },
    )

    expect(result.status).toBe(204)
    expect(
      await service.prisma.outreachAssignment.count({
        where: { assigneeUserId: member.id },
      }),
    ).toBe(0)
  })

  it('403s for a campaignAdmin, including removing themselves', async () => {
    await createOrg()
    const admin = await createMemberUser({
      email: 'admin3@x.com',
      clerkId: 'user_admin_3',
    })
    await addMembership(admin.id, OrganizationRole.campaignAdmin)

    const result = await service.client.delete(
      `${TEAM_PATH}/members/${admin.id}`,
      {
        headers: {
          [ORG_SLUG_HEADER]: ORG_SLUG,
          ...authHeaderFor('user_admin_3'),
        },
      },
    )

    expect(result.status).toBe(403)
  })

  it('400s when the target is the owner', async () => {
    await createOrg()

    const result = await service.client.delete(
      `${TEAM_PATH}/members/${service.user.id}`,
      { headers: { [ORG_SLUG_HEADER]: ORG_SLUG } },
    )

    expect(result.status).toBe(400)
  })

  it('400s on a non-numeric :userId instead of 500ing', async () => {
    await createOrg()

    const result = await service.client.delete(`${TEAM_PATH}/members/abc`, {
      headers: { [ORG_SLUG_HEADER]: ORG_SLUG },
    })

    expect(result.status).toBe(400)
  })
})

// ENG-11137: self-removal. Same removal semantics as the owner-driven
// delete above, with the caller as the target — the one route on this
// controller a volunteer can write to besides their assignments.
describe('DELETE /v1/organizations/team/members/me', () => {
  it('a volunteer can leave, deleting their membership and assignments, and removal fires the analytics event', async () => {
    await createOrg()
    const member = await createMemberUser({
      email: 'leaving-vol@x.com',
      clerkId: 'user_leaving_vol',
    })
    await addMembership(member.id, OrganizationRole.volunteer)
    const outreach = await createOutreachForOrg()
    await service.prisma.outreachAssignment.create({
      data: {
        organizationSlug: ORG_SLUG,
        outreachId: outreach.id,
        assigneeUserId: member.id,
      },
    })
    const track = vi
      .spyOn(stubAnalytics(), 'track')
      .mockResolvedValue(undefined as never)

    const result = await service.client.delete(`${TEAM_PATH}/members/me`, {
      headers: {
        [ORG_SLUG_HEADER]: ORG_SLUG,
        ...authHeaderFor('user_leaving_vol'),
      },
    })

    expect(result.status).toBe(204)
    expect(
      await service.prisma.organizationMembership.count({
        where: { organizationSlug: ORG_SLUG, userId: member.id },
      }),
    ).toBe(0)
    expect(
      await service.prisma.outreachAssignment.count({
        where: { assigneeUserId: member.id },
      }),
    ).toBe(0)
    await vi.waitFor(() => expect(track).toHaveBeenCalled())
    expect(track).toHaveBeenCalledWith(member.id, 'Team - Member Removed', {
      role: 'volunteer',
    })
  })

  it('a campaignAdmin can leave', async () => {
    await createOrg()
    const admin = await createMemberUser({
      email: 'leaving-admin@x.com',
      clerkId: 'user_leaving_admin',
    })
    await addMembership(admin.id, OrganizationRole.campaignAdmin)

    const result = await service.client.delete(`${TEAM_PATH}/members/me`, {
      headers: {
        [ORG_SLUG_HEADER]: ORG_SLUG,
        ...authHeaderFor('user_leaving_admin'),
      },
    })

    expect(result.status).toBe(204)
    expect(
      await service.prisma.organizationMembership.count({
        where: { organizationSlug: ORG_SLUG, userId: admin.id },
      }),
    ).toBe(0)
  })

  it('400s for the owner — ownership transfer is the only way an owner leaves', async () => {
    await createOrg()

    const result = await service.client.delete(`${TEAM_PATH}/members/me`, {
      headers: { [ORG_SLUG_HEADER]: ORG_SLUG },
    })

    expect(result.status).toBe(400)
    expect(
      await service.prisma.organization.count({ where: { slug: ORG_SLUG } }),
    ).toBe(1)
  })

  it('404s for a non-member', async () => {
    await createOrg()
    await createMemberUser({
      email: 'outsider-leave@x.com',
      clerkId: 'user_outsider_leave',
    })

    const result = await service.client.delete(`${TEAM_PATH}/members/me`, {
      headers: {
        [ORG_SLUG_HEADER]: ORG_SLUG,
        ...authHeaderFor('user_outsider_leave'),
      },
    })

    expect(result.status).toBe(404)
  })
})

describe('GET /v1/organizations/team/stats', () => {
  const STATS_PATH = `${TEAM_PATH}/stats`

  it('200s for the owner with per-member stats, response validates against TeamStatsResponseSchema', async () => {
    await createOrg()
    const member = await createMemberUser({ email: 'stats-member@x.com' })
    await addMembership(member.id, OrganizationRole.campaignAdmin)
    await service.prisma.contactInteractionDoorKnock.create({
      data: {
        organizationSlug: ORG_SLUG,
        personId: 'p1',
        occurredAt: new Date('2026-03-01T15:00:00.000Z'),
        outcome: 'answered',
        actorUserId: member.id,
      },
    })

    const result = await service.client.get(STATS_PATH, {
      headers: { [ORG_SLUG_HEADER]: ORG_SLUG },
    })

    expect(result.status).toBe(200)
    expect(result.data.stats).toEqual(
      expect.arrayContaining([
        {
          userId: member.id,
          doorsKnocked: 1,
          callsMade: 0,
          totalLogged: 1,
          lastActivityAt: '2026-03-01T15:00:00.000Z',
        },
      ]),
    )
  })

  it('200s for a campaignAdmin', async () => {
    await createOrg()
    const admin = await createMemberUser({
      email: 'stats-admin@x.com',
      clerkId: 'user_stats_admin_1',
    })
    await addMembership(admin.id, OrganizationRole.campaignAdmin)

    const result = await service.client.get(STATS_PATH, {
      headers: {
        [ORG_SLUG_HEADER]: ORG_SLUG,
        ...authHeaderFor('user_stats_admin_1'),
      },
    })

    expect(result.status).toBe(200)
  })

  it('403s for a volunteer (fail-closed default posture)', async () => {
    await createOrg()
    const volunteer = await createMemberUser({
      email: 'stats-volunteer@x.com',
      clerkId: 'user_stats_volunteer_1',
    })
    await addMembership(volunteer.id, OrganizationRole.volunteer)

    const result = await service.client.get(STATS_PATH, {
      headers: {
        [ORG_SLUG_HEADER]: ORG_SLUG,
        ...authHeaderFor('user_stats_volunteer_1'),
      },
    })

    expect(result.status).toBe(403)
  })

  it('404s for a non-member', async () => {
    await createOtherOwnedOrg()

    const result = await service.client.get(STATS_PATH, {
      headers: { [ORG_SLUG_HEADER]: ORG_SLUG },
    })

    expect(result.status).toBe(404)
  })

  // Transitional: a legacy `resident` row is not a team seat, so its activity
  // is left out of the stats rows. Dropped with the enum value.
  it('leaves a legacy resident row out of the stats', async () => {
    await createOrg()
    const resident = await createMemberUser({
      email: 'legacy-stats@x.com',
      clerkId: 'user_legacy_stats_1',
    })
    await addMembership(resident.id, OrganizationRole.resident)
    await service.prisma.contactInteractionDoorKnock.create({
      data: {
        organizationSlug: ORG_SLUG,
        personId: 'p-legacy',
        occurredAt: new Date('2026-03-01T15:00:00.000Z'),
        outcome: 'answered',
        actorUserId: resident.id,
      },
    })

    const result = await service.client.get(STATS_PATH, {
      headers: { [ORG_SLUG_HEADER]: ORG_SLUG },
    })

    expect(result.status).toBe(200)
    expect(
      (result.data.stats as { userId: number }[]).map((s) => s.userId),
    ).not.toContain(resident.id)
  })
})
