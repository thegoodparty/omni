import { randomUUID } from 'crypto'
import { BadGatewayException, NotFoundException } from '@nestjs/common'
import { PinoLogger } from 'nestjs-pino'
import { useTestService } from '@/test-service'
import { ElectionsService } from '@/elections/services/elections.service'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  AUTH_PROVIDER_TOKEN,
  AuthProvider,
} from '@/authentication/interfaces/auth-provider.interface'
import { OrganizationRole } from '../generated/prisma'

const service = useTestService()

const MACHINE_HEADERS = { Authorization: 'Bearer mt_test' }

// The admin org routes are M2M-only, so those suites call as a machine. The
// harness client only adds a session bearer when none is set, so this default
// is what makes the request a machine one; the 403 cases override it.
const asMachine = () => {
  vi.spyOn(
    service.app.get<AuthProvider>(AUTH_PROVIDER_TOKEN),
    'verifyM2MToken',
  ).mockResolvedValue({ id: 'mt_test', subject: 'mch_gp_admin' })
  service.client.defaults.headers.Authorization = MACHINE_HEADERS.Authorization
}

// Restored after each test so an admin block cannot leak into a self-service
// one.
const asSessionUser = () => {
  delete service.client.defaults.headers.Authorization
}

describe('GET /v1/organizations', () => {
  it('returns empty list when user has no organizations', async () => {
    const result = await service.client.get('/v1/organizations')

    expect(result).toMatchObject({
      status: 200,
      data: { organizations: [] },
    })
  })

  it('shows role: owner on a solo-owned org (regression, unchanged shape)', async () => {
    await service.prisma.organization.create({
      data: { slug: 'campaign-solo-owner', ownerId: service.user.id },
    })

    const result = await service.client.get('/v1/organizations')

    expect(result.status).toBe(200)
    expect(result.data.organizations).toEqual([
      expect.objectContaining({
        slug: 'campaign-solo-owner',
        role: 'owner',
      }),
    ])
  })

  it('shows an owned org and a member org, each with the viewer role', async () => {
    await service.prisma.organization.create({
      data: { slug: 'campaign-owned', ownerId: service.user.id },
    })
    const otherOwner = await service.prisma.user.create({
      data: {
        clerkId: `user_${randomUUID()}`,
        email: 'other-org-owner@example.com',
      },
    })
    await service.prisma.organization.create({
      data: { slug: 'campaign-member-of', ownerId: otherOwner.id },
    })
    await service.prisma.organizationMembership.create({
      data: {
        organizationSlug: 'campaign-member-of',
        userId: service.user.id,
        role: OrganizationRole.campaignAdmin,
      },
    })

    const result = await service.client.get('/v1/organizations')

    expect(result.status).toBe(200)
    expect(result.data.organizations).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ slug: 'campaign-owned', role: 'owner' }),
        expect.objectContaining({
          slug: 'campaign-member-of',
          role: 'campaignAdmin',
        }),
      ]),
    )
  })

  // A resident belongs to a civic panel, not to the organization, so holding a
  // panel seat never puts that office in the viewer's org list. Their own
  // campaign is the whole list.
  it('never lists an office whose civic panel the viewer holds a seat on', async () => {
    const official = await service.prisma.user.create({
      data: {
        clerkId: `user_${randomUUID()}`,
        email: 'panel-official@example.com',
      },
    })
    await service.prisma.organization.create({
      data: {
        slug: 'eo-resident-panel',
        ownerId: official.id,
        customPositionName: 'City Council',
      },
    })
    const panel = await service.prisma.managedCivicPanel.create({
      data: {
        organizationSlug: 'eo-resident-panel',
        inviteMessage: 'Reply JOIN to hear from me.',
        consentVersion: 'v1',
        approvedAt: new Date(),
        goalMembers: 100,
      },
    })
    await service.prisma.civicPanelMembership.create({
      data: { civicPanelId: panel.id, userId: service.user.id },
    })
    await service.prisma.organization.create({
      data: { slug: 'campaign-mine', ownerId: service.user.id },
    })

    const result = await service.client.get('/v1/organizations')

    expect(result.status).toBe(200)
    expect(
      result.data.organizations.map((o: { slug: string }) => o.slug),
    ).toEqual(['campaign-mine'])
  })

  // Transitional: a legacy `resident` row from the release before the civic
  // panel membership existed must not put that office in the list either.
  // Dropped with the enum value in the contract migration.
  it('never lists an office the viewer holds a legacy resident row on', async () => {
    const official = await service.prisma.user.create({
      data: {
        clerkId: `user_${randomUUID()}`,
        email: 'legacy-panel-official@example.com',
      },
    })
    await service.prisma.organization.create({
      data: { slug: 'eo-legacy-resident-panel', ownerId: official.id },
    })
    await service.prisma.organizationMembership.create({
      data: {
        organizationSlug: 'eo-legacy-resident-panel',
        userId: service.user.id,
        role: OrganizationRole.resident,
      },
    })

    const result = await service.client.get('/v1/organizations')

    expect(result.status).toBe(200)
    expect(result.data.organizations).toEqual([])
  })

  it('carries the owner display name (ENG-11041)', async () => {
    await service.prisma.organization.create({
      data: { slug: 'campaign-owned-name', ownerId: service.user.id },
    })

    const result = await service.client.get('/v1/organizations')

    expect(result.status).toBe(200)
    expect(result.data.organizations).toEqual([
      expect.objectContaining({
        slug: 'campaign-owned-name',
        ownerName: 'Johnny Goodparty',
      }),
    ])
  })

  it('nulls the owner display name when the owner has no name on file', async () => {
    const namelessOwner = await service.prisma.user.create({
      data: {
        clerkId: `user_${randomUUID()}`,
        email: 'nameless-owner@example.com',
      },
    })
    await service.prisma.organization.create({
      data: { slug: 'campaign-nameless-owner', ownerId: namelessOwner.id },
    })
    await service.prisma.organizationMembership.create({
      data: {
        organizationSlug: 'campaign-nameless-owner',
        userId: service.user.id,
        role: OrganizationRole.campaignAdmin,
      },
    })

    const result = await service.client.get('/v1/organizations')

    expect(result.status).toBe(200)
    expect(result.data.organizations).toEqual([
      expect.objectContaining({
        slug: 'campaign-nameless-owner',
        ownerName: null,
      }),
    ])
  })

  it('returns organizations with name from campaign electionDate', async () => {
    const electionsService = service.app.get(ElectionsService)
    vi.spyOn(electionsService, 'getPositionById').mockResolvedValue({
      id: 'pos-123',
      brPositionId: 'br-pos-123',
      brDatabaseId: 'br-db-123',
      state: 'CA',
      name: 'Mayor',
    })

    await service.prisma.organization.create({
      data: {
        slug: 'campaign-1',
        ownerId: service.user.id,
        positionId: 'br-pos-123',
      },
    })

    await service.prisma.campaign.create({
      data: {
        userId: service.user.id,
        slug: 'test-campaign',
        details: { electionDate: '2026-11-03' },
        organizationSlug: 'campaign-1',
      },
    })

    const result = await service.client.get('/v1/organizations')

    expect(result).toMatchObject({
      status: 200,
      data: {
        organizations: [
          {
            slug: 'campaign-1',
            name: '2026 Campaign',
            campaignId: 1,
            electedOfficeId: null,
          },
        ],
      },
    })
  })

  it('still returns the org when election-api omits position/district leaves', async () => {
    const electionsService = service.app.get(ElectionsService)
    // A real position whose optional leaves are simply ABSENT (undefined), not
    // null — this is what election-api actually returns. z.string().nullable()
    // rejects undefined ("Required") and 500s the whole list, bouncing the
    // dashboard back into onboarding; the schema must be nullish.
    vi.spyOn(electionsService, 'getPositionById').mockResolvedValue({
      id: 'pos-sparse',
      brDatabaseId: 'br-db-sparse',
      name: 'City Council',
      // brPositionId + state intentionally absent
      district: {
        id: 'dist-sparse',
        // state + L2DistrictType + L2DistrictName intentionally absent
      },
    } as unknown as Awaited<ReturnType<ElectionsService['getPositionById']>>)

    await service.prisma.organization.create({
      data: {
        slug: 'campaign-5',
        ownerId: service.user.id,
        positionId: 'pos-sparse',
      },
    })
    await service.prisma.campaign.create({
      data: {
        userId: service.user.id,
        slug: 'sparse-leaf-campaign',
        details: { electionDate: '2026-11-03' },
        organizationSlug: 'campaign-5',
      },
    })

    const result = await service.client.get('/v1/organizations')

    expect(result.status).toBe(200)
    expect(result.data.organizations).toHaveLength(1)
    expect(result.data.organizations[0]).toMatchObject({
      slug: 'campaign-5',
      campaignId: 5,
    })
  })

  it('returns "Campaign" as name when no electionDate', async () => {
    await service.prisma.organization.create({
      data: {
        slug: 'campaign-2',
        ownerId: service.user.id,
      },
    })

    await service.prisma.campaign.create({
      data: {
        userId: service.user.id,
        slug: 'test-campaign-no-pos',
        details: {},
        organizationSlug: 'campaign-2',
      },
    })

    const result = await service.client.get('/v1/organizations')

    expect(result).toMatchObject({
      status: 200,
      data: {
        organizations: [
          {
            slug: 'campaign-2',
            name: 'Campaign',
            campaignId: 2,
            electedOfficeId: null,
          },
        ],
      },
    })
  })

  it('ignores customPositionName for campaign orgs', async () => {
    await service.prisma.organization.create({
      data: {
        slug: 'campaign-3',
        ownerId: service.user.id,
        customPositionName: 'Custom Office Name',
      },
    })

    await service.prisma.campaign.create({
      data: {
        userId: service.user.id,
        slug: 'test-campaign-custom',
        details: { electionDate: '2026-11-03' },
        organizationSlug: 'campaign-3',
      },
    })

    const result = await service.client.get('/v1/organizations')

    expect(result).toMatchObject({
      status: 200,
      data: {
        organizations: [
          {
            slug: 'campaign-3',
            name: '2026 Campaign',
            positionName: 'Custom Office Name',
            campaignId: 3,
            electedOfficeId: null,
          },
        ],
      },
    })
  })

  it('names a test campaign after its race instead of "Campaign"', async () => {
    const electionsService = service.app.get(ElectionsService)
    vi.spyOn(electionsService, 'getPositionById').mockResolvedValue({
      id: 'pos-test-mayor',
      brPositionId: 'br-pos-test-mayor',
      brDatabaseId: 'br-db-test-mayor',
      state: 'CA',
      name: 'Mayor',
    })

    await service.prisma.organization.create({
      data: {
        slug: 'campaign-701',
        ownerId: service.user.id,
        positionId: 'br-pos-test-mayor',
        testModeCreatedAt: new Date(),
      },
    })
    await service.prisma.campaign.create({
      data: {
        userId: service.user.id,
        slug: 'test-mode-mayor',
        details: { electionDate: '2027-11-03' },
        organizationSlug: 'campaign-701',
      },
    })

    const result = await service.client.get('/v1/organizations')

    expect(result).toMatchObject({
      status: 200,
      data: {
        organizations: [{ slug: 'campaign-701', name: 'Test: 2027 Mayor' }],
      },
    })
  })

  it('prefers a test campaign custom position name over the resolved position', async () => {
    const electionsService = service.app.get(ElectionsService)
    vi.spyOn(electionsService, 'getPositionById').mockResolvedValue({
      id: 'pos-test-council',
      brPositionId: 'br-pos-test-council',
      brDatabaseId: 'br-db-test-council',
      state: 'NY',
      name: 'City Council',
    })

    await service.prisma.organization.create({
      data: {
        slug: 'campaign-702',
        ownerId: service.user.id,
        positionId: 'br-pos-test-council',
        customPositionName: 'Town Supervisor',
        testModeCreatedAt: new Date(),
      },
    })
    await service.prisma.campaign.create({
      data: {
        userId: service.user.id,
        slug: 'test-mode-council',
        details: { electionDate: '2027-11-03' },
        organizationSlug: 'campaign-702',
      },
    })

    const result = await service.client.get('/v1/organizations')

    expect(result).toMatchObject({
      status: 200,
      data: {
        organizations: [
          { slug: 'campaign-702', name: 'Test: 2027 Town Supervisor' },
        ],
      },
    })
  })

  it('falls back to "Test: <year> Campaign" for a test campaign with no office', async () => {
    await service.prisma.organization.create({
      data: {
        slug: 'campaign-703',
        ownerId: service.user.id,
        testModeCreatedAt: new Date(),
      },
    })
    await service.prisma.campaign.create({
      data: {
        userId: service.user.id,
        slug: 'test-mode-no-office',
        details: { electionDate: '2027-11-03' },
        organizationSlug: 'campaign-703',
      },
    })

    const result = await service.client.get('/v1/organizations')

    expect(result).toMatchObject({
      status: 200,
      data: {
        organizations: [{ slug: 'campaign-703', name: 'Test: 2027 Campaign' }],
      },
    })
  })

  it('numbers colliding test campaigns oldest-first, leaving the oldest unsuffixed', async () => {
    const electionsService = service.app.get(ElectionsService)
    vi.spyOn(electionsService, 'getPositionById').mockResolvedValue({
      id: 'pos-test-dup',
      brPositionId: 'br-pos-test-dup',
      brDatabaseId: 'br-db-test-dup',
      state: 'CA',
      name: 'Mayor',
    })

    // Created in reverse slug order: the counter follows the campaign id
    // (creation order), not the order the rows come back in.
    for (const slug of ['campaign-705', 'campaign-704', 'campaign-706']) {
      await service.prisma.organization.create({
        data: {
          slug,
          ownerId: service.user.id,
          positionId: 'br-pos-test-dup',
          testModeCreatedAt: new Date(),
        },
      })
      await service.prisma.campaign.create({
        data: {
          userId: service.user.id,
          slug: `test-mode-dup-${slug}`,
          details: { electionDate: '2027-11-03' },
          organizationSlug: slug,
        },
      })
    }

    const result = await service.client.get('/v1/organizations')

    expect(result.status).toBe(200)
    const names = Object.fromEntries(
      result.data.organizations.map((org: { slug: string; name: string }) => [
        org.slug,
        org.name,
      ]),
    )
    expect(names).toEqual({
      'campaign-704': 'Test: 2027 Mayor',
      'campaign-705': 'Test: 2027 Mayor #2',
      'campaign-706': 'Test: 2027 Mayor #3',
    })
  })

  it('leaves a non-test campaign name alone and never numbers it', async () => {
    const electionsService = service.app.get(ElectionsService)
    vi.spyOn(electionsService, 'getPositionById').mockResolvedValue({
      id: 'pos-real-mayor',
      brPositionId: 'br-pos-real-mayor',
      brDatabaseId: 'br-db-real-mayor',
      state: 'CA',
      name: 'Mayor',
    })

    await service.prisma.organization.create({
      data: {
        slug: 'campaign-707',
        ownerId: service.user.id,
        positionId: 'br-pos-real-mayor',
      },
    })
    await service.prisma.campaign.create({
      data: {
        userId: service.user.id,
        slug: 'real-mayor',
        details: { electionDate: '2026-11-03' },
        organizationSlug: 'campaign-707',
      },
    })

    const result = await service.client.get('/v1/organizations')

    expect(result).toMatchObject({
      status: 200,
      data: {
        organizations: [{ slug: 'campaign-707', name: '2026 Campaign' }],
      },
    })
  })

  it('prefixes a test elected office name but does not add a year', async () => {
    const electionsService = service.app.get(ElectionsService)
    vi.spyOn(electionsService, 'getPositionById').mockResolvedValue({
      id: 'pos-test-eo',
      brPositionId: 'br-pos-test-eo',
      brDatabaseId: 'br-db-test-eo',
      state: 'FL',
      name: 'School Board',
    })

    await service.prisma.organization.create({
      data: {
        slug: 'eo-test-456',
        ownerId: service.user.id,
        positionId: 'br-pos-test-eo',
        testModeCreatedAt: new Date(),
      },
    })

    const result = await service.client.get('/v1/organizations')

    expect(result).toMatchObject({
      status: 200,
      data: {
        organizations: [
          {
            slug: 'eo-test-456',
            name: 'Test: School Board',
            electedOfficeId: 'test-456',
          },
        ],
      },
    })
  })

  it('returns positionName from position when no customPositionName', async () => {
    const electionsService = service.app.get(ElectionsService)
    vi.spyOn(electionsService, 'getPositionById').mockResolvedValue({
      id: 'pos-pn1',
      brPositionId: 'br-pos-pn1',
      brDatabaseId: 'br-db-pn1',
      state: 'CA',
      name: 'Mayor',
    })

    await service.prisma.organization.create({
      data: {
        slug: 'campaign-4',
        ownerId: service.user.id,
        positionId: 'br-pos-pn1',
      },
    })

    await service.prisma.campaign.create({
      data: {
        userId: service.user.id,
        slug: 'test-campaign-pn1',
        details: { electionDate: '2026-11-03' },
        organizationSlug: 'campaign-4',
      },
    })

    const result = await service.client.get('/v1/organizations')

    expect(result).toMatchObject({
      status: 200,
      data: {
        organizations: [
          {
            slug: 'campaign-4',
            positionName: 'Mayor',
            name: '2026 Campaign',
          },
        ],
      },
    })
  })

  it('returns null positionName when no customPositionName or position', async () => {
    await service.prisma.organization.create({
      data: {
        slug: 'campaign-5',
        ownerId: service.user.id,
      },
    })

    await service.prisma.campaign.create({
      data: {
        userId: service.user.id,
        slug: 'test-campaign-pn2',
        details: {},
        organizationSlug: 'campaign-5',
      },
    })

    const result = await service.client.get('/v1/organizations')

    expect(result).toMatchObject({
      status: 200,
      data: {
        organizations: [
          {
            slug: 'campaign-5',
            positionName: null,
          },
        ],
      },
    })
  })

  it('prefers customPositionName over position name for positionName', async () => {
    const electionsService = service.app.get(ElectionsService)
    vi.spyOn(electionsService, 'getPositionById').mockResolvedValue({
      id: 'pos-pn2',
      brPositionId: 'br-pos-pn2',
      brDatabaseId: 'br-db-pn2',
      state: 'NY',
      name: 'City Council',
    })

    await service.prisma.organization.create({
      data: {
        slug: 'campaign-6',
        ownerId: service.user.id,
        positionId: 'br-pos-pn2',
        customPositionName: 'Custom Council',
      },
    })

    await service.prisma.campaign.create({
      data: {
        userId: service.user.id,
        slug: 'test-campaign-pn3',
        details: {},
        organizationSlug: 'campaign-6',
      },
    })

    const result = await service.client.get('/v1/organizations')

    expect(result).toMatchObject({
      status: 200,
      data: {
        organizations: [
          {
            slug: 'campaign-6',
            positionName: 'Custom Council',
          },
        ],
      },
    })
  })

  it('only returns organizations owned by the authenticated user', async () => {
    const otherUser = await service.prisma.user.create({
      data: { clerkId: `user_${randomUUID()}`, email: 'other@goodparty.org' },
    })

    await service.prisma.organization.create({
      data: {
        slug: 'other-org',
        ownerId: otherUser.id,
      },
    })

    await service.prisma.organization.create({
      data: {
        slug: 'campaign-700',
        ownerId: service.user.id,
      },
    })

    await service.prisma.campaign.create({
      data: {
        userId: service.user.id,
        slug: 'my-campaign',
        details: {},
        organizationSlug: 'campaign-700',
      },
    })

    const result = await service.client.get('/v1/organizations')

    expect(result.status).toBe(200)
    expect(result.data.organizations).toHaveLength(1)
    expect(result.data.organizations[0].slug).toBe('campaign-700')
  })

  it('returns multiple organizations from both campaigns and elected offices', async () => {
    const electionsService = service.app.get(ElectionsService)
    vi.spyOn(electionsService, 'getPositionById').mockResolvedValue({
      id: 'pos-456',
      brPositionId: 'br-pos-456',
      brDatabaseId: 'br-db-456',
      state: 'NY',
      name: 'City Council',
    })

    await service.prisma.organization.create({
      data: {
        slug: 'campaign-10',
        ownerId: service.user.id,
        positionId: 'br-pos-456',
      },
    })

    const campaign = await service.prisma.campaign.create({
      data: {
        userId: service.user.id,
        slug: 'test-campaign-multi',
        details: {},
        organizationSlug: 'campaign-10',
      },
    })

    await service.prisma.organization.create({
      data: {
        slug: 'eo-abc-123',
        ownerId: service.user.id,
        positionId: 'br-pos-456',
      },
    })

    await service.prisma.electedOffice.create({
      data: {
        organizationSlug: 'eo-abc-123',
        userId: service.user.id,
        campaignId: campaign.id,
        swornInDate: new Date('2026-01-15'),
      },
    })

    const result = await service.client.get('/v1/organizations')

    expect(result.status).toBe(200)
    expect(result.data.organizations).toHaveLength(2)

    const campaignOrg = result.data.organizations.find(
      (org: { slug: string }) => org.slug === 'campaign-10',
    )
    const eoOrg = result.data.organizations.find(
      (org: { slug: string }) => org.slug === 'eo-abc-123',
    )

    expect(campaignOrg).toMatchObject({
      slug: 'campaign-10',
      name: 'Campaign',
      campaignId: 10,
      electedOfficeId: null,
    })

    expect(eoOrg).toMatchObject({
      slug: 'eo-abc-123',
      name: 'City Council',
      positionName: 'City Council',
      electedOfficeId: 'abc-123',
      campaignId: null,
    })
  })

  it('marks the active campaign "active" and an ended office "past"', async () => {
    await service.prisma.organization.create({
      data: { slug: 'campaign-600', ownerId: service.user.id },
    })
    await service.prisma.campaign.create({
      data: {
        userId: service.user.id,
        slug: 'active-run',
        details: { electionDate: '2099-11-03' },
        organizationSlug: 'campaign-600',
      },
    })

    await service.prisma.organization.create({
      data: { slug: 'eo-ended-1', ownerId: service.user.id },
    })
    await service.prisma.electedOffice.create({
      data: {
        organizationSlug: 'eo-ended-1',
        userId: service.user.id,
        termEndDate: new Date('2000-01-01'),
      },
    })

    const result = await service.client.get('/v1/organizations')

    expect(result.status).toBe(200)
    const campaignOrg = result.data.organizations.find(
      (org: { slug: string }) => org.slug === 'campaign-600',
    )
    const officeOrg = result.data.organizations.find(
      (org: { slug: string }) => org.slug === 'eo-ended-1',
    )
    expect(campaignOrg.status).toBe('active')
    expect(officeOrg.status).toBe('past')
  })

  it('marks a held office "active" when its term has not ended', async () => {
    await service.prisma.organization.create({
      data: { slug: 'eo-held-1', ownerId: service.user.id },
    })
    await service.prisma.electedOffice.create({
      data: {
        organizationSlug: 'eo-held-1',
        userId: service.user.id,
        // Active is derived from a future (exclusive) term end; a null end now
        // reads as not held, so use a far-future end to represent a held office.
        termEndDate: new Date('2999-01-01'),
      },
    })

    const result = await service.client.get('/v1/organizations')

    expect(result.status).toBe(200)
    const officeOrg = result.data.organizations.find(
      (org: { slug: string }) => org.slug === 'eo-held-1',
    )
    expect(officeOrg.status).toBe('active')
  })

  it('marks a concluded campaign (past election date) "past"', async () => {
    await service.prisma.organization.create({
      data: { slug: 'campaign-601', ownerId: service.user.id },
    })
    await service.prisma.campaign.create({
      data: {
        userId: service.user.id,
        slug: 'concluded-run',
        details: { electionDate: '2000-11-07' },
        organizationSlug: 'campaign-601',
      },
    })

    const result = await service.client.get('/v1/organizations')

    expect(result.status).toBe(200)
    const campaignOrg = result.data.organizations.find(
      (org: { slug: string }) => org.slug === 'campaign-601',
    )
    expect(campaignOrg.status).toBe('past')
  })

  it('marks a primary-loss campaign "past" despite a future election date', async () => {
    await service.prisma.organization.create({
      data: { slug: 'campaign-602', ownerId: service.user.id },
    })
    await service.prisma.campaign.create({
      data: {
        userId: service.user.id,
        slug: 'primary-loss-run',
        primaryResult: 'lost',
        details: { electionDate: '2099-11-03' },
        organizationSlug: 'campaign-602',
      },
    })

    const result = await service.client.get('/v1/organizations')

    expect(result.status).toBe(200)
    const campaignOrg = result.data.organizations.find(
      (org: { slug: string }) => org.slug === 'campaign-602',
    )
    expect(campaignOrg.status).toBe('past')
  })
})

describe('GET /v1/organizations/:slug', () => {
  it('returns an organization by slug with name', async () => {
    await service.prisma.organization.create({
      data: {
        slug: 'campaign-99',
        ownerId: service.user.id,
        positionId: 'br-pos-789',
      },
    })

    await service.prisma.campaign.create({
      data: {
        userId: service.user.id,
        slug: 'test-campaign-99',
        details: { electionDate: '2026-11-03' },
        organizationSlug: 'campaign-99',
      },
    })

    const result = await service.client.get('/v1/organizations/campaign-99')

    expect(result).toMatchObject({
      status: 200,
      data: {
        slug: 'campaign-99',
        name: '2026 Campaign',
        campaignId: 99,
        electedOfficeId: null,
      },
    })
  })

  it('returns a campaign organization with "Campaign" name when no electionDate', async () => {
    await service.prisma.organization.create({
      data: {
        slug: 'campaign-50',
        ownerId: service.user.id,
      },
    })

    const result = await service.client.get('/v1/organizations/campaign-50')

    expect(result).toMatchObject({
      status: 200,
      data: {
        slug: 'campaign-50',
        name: 'Campaign',
        campaignId: 50,
        electedOfficeId: null,
      },
    })
  })

  it('returns an elected office organization with name from position', async () => {
    const electionsService = service.app.get(ElectionsService)
    vi.spyOn(electionsService, 'getPositionById').mockResolvedValue({
      id: 'pos-eo',
      brPositionId: 'br-pos-eo',
      brDatabaseId: 'br-db-eo',
      state: 'FL',
      name: 'School Board',
    })

    await service.prisma.organization.create({
      data: {
        slug: 'eo-def-456',
        ownerId: service.user.id,
        positionId: 'br-pos-eo',
      },
    })

    const result = await service.client.get('/v1/organizations/eo-def-456')

    expect(result).toMatchObject({
      status: 200,
      data: {
        slug: 'eo-def-456',
        name: 'School Board',
        positionName: 'School Board',
        electedOfficeId: 'def-456',
        campaignId: null,
      },
    })
  })

  it('returns positionName from customPositionName on elected office org', async () => {
    const electionsService = service.app.get(ElectionsService)
    vi.spyOn(electionsService, 'getPositionById').mockResolvedValue({
      id: 'pos-eo-custom',
      brPositionId: 'br-pos-eo-custom',
      brDatabaseId: 'br-db-eo-custom',
      state: 'TX',
      name: 'County Judge',
    })

    await service.prisma.organization.create({
      data: {
        slug: 'eo-custom-123',
        ownerId: service.user.id,
        positionId: 'br-pos-eo-custom',
        customPositionName: 'Custom Judge Title',
      },
    })

    const result = await service.client.get('/v1/organizations/eo-custom-123')

    expect(result).toMatchObject({
      status: 200,
      data: {
        slug: 'eo-custom-123',
        name: 'Custom Judge Title',
        positionName: 'Custom Judge Title',
        electedOfficeId: 'custom-123',
        campaignId: null,
      },
    })
  })

  it('ignores customPositionName for campaign orgs', async () => {
    await service.prisma.organization.create({
      data: {
        slug: 'campaign-100',
        ownerId: service.user.id,
        customPositionName: 'Custom Office Name',
      },
    })

    await service.prisma.campaign.create({
      data: {
        userId: service.user.id,
        slug: 'test-campaign-100',
        details: { electionDate: '2026-11-03' },
        organizationSlug: 'campaign-100',
      },
    })

    const result = await service.client.get('/v1/organizations/campaign-100')

    expect(result).toMatchObject({
      status: 200,
      data: {
        slug: 'campaign-100',
        name: '2026 Campaign',
        campaignId: 100,
        electedOfficeId: null,
      },
    })
  })

  it('returns 404 for a non-existent slug', async () => {
    const result = await service.client.get('/v1/organizations/does-not-exist')

    expect(result.status).toBe(404)
  })

  it('returns 404 for an organization owned by another user', async () => {
    const otherUser = await service.prisma.user.create({
      data: { clerkId: `user_${randomUUID()}`, email: 'other2@goodparty.org' },
    })

    await service.prisma.organization.create({
      data: {
        slug: 'other-user-org',
        ownerId: otherUser.id,
      },
    })

    const result = await service.client.get('/v1/organizations/other-user-org')

    expect(result.status).toBe(404)
  })
})

describe('PATCH /v1/organizations/:slug', () => {
  it('updates customPositionName', async () => {
    await service.prisma.organization.create({
      data: {
        slug: 'campaign-200',
        ownerId: service.user.id,
      },
    })

    await service.prisma.campaign.create({
      data: {
        userId: service.user.id,
        slug: 'test-campaign-200',
        details: { electionDate: '2026-11-03' },
        organizationSlug: 'campaign-200',
      },
    })

    const result = await service.client.patch(
      '/v1/organizations/campaign-200',
      {
        customPositionName: 'New Custom Name',
      },
    )

    expect(result).toMatchObject({
      status: 200,
      data: {
        slug: 'campaign-200',
        name: '2026 Campaign',
        campaignId: 200,
        electedOfficeId: null,
      },
    })
  })

  it('updates ballotReadyPositionId and resolves position', async () => {
    const electionsService = service.app.get(ElectionsService)
    vi.spyOn(electionsService, 'getPositionByBallotReadyId').mockResolvedValue({
      id: 'pos-new',
      brPositionId: 'br-pos-new',
      brDatabaseId: 'br-db-new',
      state: 'TX',
      name: 'Governor',
    })
    vi.spyOn(electionsService, 'getPositionById').mockResolvedValue({
      id: 'pos-new',
      brPositionId: 'br-pos-new',
      brDatabaseId: 'br-db-new',
      state: 'TX',
      name: 'Governor',
    })

    await service.prisma.organization.create({
      data: {
        slug: 'campaign-201',
        ownerId: service.user.id,
      },
    })

    await service.prisma.campaign.create({
      data: {
        userId: service.user.id,
        slug: 'test-campaign-201',
        details: {},
        organizationSlug: 'campaign-201',
      },
    })

    const result = await service.client.patch(
      '/v1/organizations/campaign-201',
      {
        ballotReadyPositionId: 'br-pos-new',
      },
    )

    expect(result.status).toBe(200)
    expect(result.data.slug).toBe('campaign-201')
  })

  it('returns 400 when ballotReadyPositionId resolves to no position', async () => {
    const electionsService = service.app.get(ElectionsService)
    vi.spyOn(electionsService, 'getPositionByBallotReadyId').mockResolvedValue(
      null,
    )

    await service.prisma.organization.create({
      data: {
        slug: 'campaign-202',
        ownerId: service.user.id,
      },
    })

    await service.prisma.campaign.create({
      data: {
        userId: service.user.id,
        slug: 'test-campaign-202',
        details: {},
        organizationSlug: 'campaign-202',
      },
    })

    const result = await service.client.patch(
      '/v1/organizations/campaign-202',
      {
        ballotReadyPositionId: 'nonexistent',
      },
    )

    expect(result.status).toBe(400)
  })

  it('ignores overrideDistrictId from a self-service caller (IDOR guard)', async () => {
    await service.prisma.organization.create({
      data: {
        slug: 'campaign-204',
        ownerId: service.user.id,
      },
    })

    await service.prisma.campaign.create({
      data: {
        userId: service.user.id,
        slug: 'test-campaign-204',
        details: {},
        organizationSlug: 'campaign-204',
      },
    })

    const result = await service.client.patch(
      '/v1/organizations/campaign-204',
      {
        overrideDistrictId: 'attacker-chosen-district',
        customPositionName: 'Legit Name',
      },
    )

    expect(result.status).toBe(200)

    const updated = await service.prisma.organization.findUnique({
      where: { slug: 'campaign-204' },
    })
    expect(updated?.overrideDistrictId).toBeNull()
    expect(updated?.customPositionName).toBe('Legit Name')
  })

  it('returns 404 for a non-existent slug', async () => {
    const result = await service.client.patch(
      '/v1/organizations/does-not-exist',
      { customPositionName: 'test' },
    )

    expect(result.status).toBe(404)
  })

  it('returns 404 for an organization owned by another user', async () => {
    const otherUser = await service.prisma.user.create({
      data: {
        clerkId: `user_${randomUUID()}`,
        email: 'other-patch@goodparty.org',
      },
    })

    await service.prisma.organization.create({
      data: {
        slug: 'other-patch-org',
        ownerId: otherUser.id,
      },
    })

    const result = await service.client.patch(
      '/v1/organizations/other-patch-org',
      { customPositionName: 'test' },
    )

    expect(result.status).toBe(404)
  })

  it('ignores a null overrideDistrictId from a self-service caller', async () => {
    const electionsService = service.app.get(ElectionsService)
    vi.spyOn(electionsService, 'getDistrict').mockResolvedValue({
      id: 'existing-district',
      state: 'CA',
      L2DistrictType: 'County',
      L2DistrictName: 'Test County',
    })

    await service.prisma.organization.create({
      data: {
        slug: 'campaign-206',
        ownerId: service.user.id,
        overrideDistrictId: 'existing-district',
      },
    })

    await service.prisma.campaign.create({
      data: {
        userId: service.user.id,
        slug: 'test-campaign-206',
        details: {},
        organizationSlug: 'campaign-206',
      },
    })

    const result = await service.client.patch(
      '/v1/organizations/campaign-206',
      {
        overrideDistrictId: null,
      },
    )

    expect(result.status).toBe(200)

    const updated = await service.prisma.organization.findUnique({
      where: { slug: 'campaign-206' },
    })
    expect(updated?.overrideDistrictId).toBe('existing-district')
  })

  it('preserves overrideDistrictId when not included in update', async () => {
    const electionsService = service.app.get(ElectionsService)
    vi.spyOn(electionsService, 'getDistrict').mockResolvedValue({
      id: 'keep-this-district',
      state: 'CA',
      L2DistrictType: 'County',
      L2DistrictName: 'Test County',
    })

    await service.prisma.organization.create({
      data: {
        slug: 'campaign-207',
        ownerId: service.user.id,
        overrideDistrictId: 'keep-this-district',
      },
    })

    await service.prisma.campaign.create({
      data: {
        userId: service.user.id,
        slug: 'test-campaign-207',
        details: {},
        organizationSlug: 'campaign-207',
      },
    })

    const result = await service.client.patch(
      '/v1/organizations/campaign-207',
      {
        customPositionName: 'Some Name',
      },
    )

    expect(result.status).toBe(200)

    const updated = await service.prisma.organization.findUnique({
      where: { slug: 'campaign-207' },
    })
    expect(updated?.overrideDistrictId).toBe('keep-this-district')
  })

  it('passes includeDistrict: true when resolving position by ballotReadyPositionId', async () => {
    const electionsService = service.app.get(ElectionsService)
    const spy = vi
      .spyOn(electionsService, 'getPositionByBallotReadyId')
      .mockResolvedValue({
        id: 'pos-inc',
        brPositionId: 'br-pos-inc',
        brDatabaseId: 'br-db-inc',
        state: 'CA',
        name: 'Mayor',
        district: {
          id: 'dist-inc',
          state: 'CA',
          L2DistrictType: 'City',
          L2DistrictName: 'Oakland',
        },
      })
    vi.spyOn(electionsService, 'getPositionById').mockResolvedValue({
      id: 'pos-inc',
      brPositionId: 'br-pos-inc',
      brDatabaseId: 'br-db-inc',
      state: 'CA',
      name: 'Mayor',
    })

    await service.prisma.organization.create({
      data: {
        slug: 'campaign-208',
        ownerId: service.user.id,
      },
    })

    await service.prisma.campaign.create({
      data: {
        userId: service.user.id,
        slug: 'test-campaign-208',
        details: {},
        organizationSlug: 'campaign-208',
      },
    })

    await service.client.patch('/v1/organizations/campaign-208', {
      ballotReadyPositionId: 'br-pos-inc',
    })

    expect(spy).toHaveBeenCalledWith('br-pos-inc', { includeDistrict: true })
  })

  it('clears customPositionName when set to null', async () => {
    await service.prisma.organization.create({
      data: {
        slug: 'campaign-205',
        ownerId: service.user.id,
        customPositionName: 'Old Name',
      },
    })

    await service.prisma.campaign.create({
      data: {
        userId: service.user.id,
        slug: 'test-campaign-205',
        details: { electionDate: '2026-11-03' },
        organizationSlug: 'campaign-205',
      },
    })

    const result = await service.client.patch(
      '/v1/organizations/campaign-205',
      {
        customPositionName: null,
      },
    )

    expect(result).toMatchObject({
      status: 200,
      data: {
        slug: 'campaign-205',
        name: '2026 Campaign',
        campaignId: 205,
      },
    })
  })

  it('clears a stale customPositionName when a structured position is picked', async () => {
    const electionsService = service.app.get(ElectionsService)
    vi.spyOn(electionsService, 'getPositionByBallotReadyId').mockResolvedValue({
      id: 'pos-repick',
      brPositionId: 'br-pos-repick',
      brDatabaseId: 'br-db-repick',
      state: 'FL',
      name: 'City Council - District 1',
    })
    vi.spyOn(electionsService, 'getPositionById').mockResolvedValue({
      id: 'pos-repick',
      brPositionId: 'br-pos-repick',
      brDatabaseId: 'br-db-repick',
      state: 'FL',
      name: 'City Council - District 1',
    })

    await service.prisma.organization.create({
      data: {
        slug: 'campaign-209',
        ownerId: service.user.id,
        customPositionName: 'City Council',
      },
    })

    await service.prisma.campaign.create({
      data: {
        userId: service.user.id,
        slug: 'test-campaign-209',
        details: {},
        organizationSlug: 'campaign-209',
      },
    })

    const result = await service.client.patch(
      '/v1/organizations/campaign-209',
      {
        ballotReadyPositionId: 'br-pos-repick',
      },
    )

    expect(result).toMatchObject({
      status: 200,
      data: {
        slug: 'campaign-209',
        positionName: 'City Council - District 1',
        customPositionName: null,
        position: { name: 'City Council - District 1' },
      },
    })

    const updated = await service.prisma.organization.findUnique({
      where: { slug: 'campaign-209' },
    })
    expect(updated?.customPositionName).toBeNull()
    expect(updated?.positionId).toBe('pos-repick')
  })

  it('keeps an explicit customPositionName sent alongside a position', async () => {
    const electionsService = service.app.get(ElectionsService)
    vi.spyOn(electionsService, 'getPositionByBallotReadyId').mockResolvedValue({
      id: 'pos-both',
      brPositionId: 'br-pos-both',
      brDatabaseId: 'br-db-both',
      state: 'FL',
      name: 'Mayor',
    })
    vi.spyOn(electionsService, 'getPositionById').mockResolvedValue({
      id: 'pos-both',
      brPositionId: 'br-pos-both',
      brDatabaseId: 'br-db-both',
      state: 'FL',
      name: 'Mayor',
    })

    await service.prisma.organization.create({
      data: {
        slug: 'campaign-210',
        ownerId: service.user.id,
      },
    })

    await service.prisma.campaign.create({
      data: {
        userId: service.user.id,
        slug: 'test-campaign-210',
        details: {},
        organizationSlug: 'campaign-210',
      },
    })

    const result = await service.client.patch(
      '/v1/organizations/campaign-210',
      {
        ballotReadyPositionId: 'br-pos-both',
        customPositionName: 'Village Mayor',
      },
    )

    expect(result).toMatchObject({
      status: 200,
      data: {
        positionName: 'Village Mayor',
        customPositionName: 'Village Mayor',
      },
    })

    const updated = await service.prisma.organization.findUnique({
      where: { slug: 'campaign-210' },
    })
    expect(updated?.customPositionName).toBe('Village Mayor')
  })

  it('preserves customPositionName when the patch does not touch it', async () => {
    await service.prisma.organization.create({
      data: {
        slug: 'campaign-211',
        ownerId: service.user.id,
        customPositionName: 'Keep Me',
      },
    })

    await service.prisma.campaign.create({
      data: {
        userId: service.user.id,
        slug: 'test-campaign-211',
        details: {},
        organizationSlug: 'campaign-211',
      },
    })

    const result = await service.client.patch(
      '/v1/organizations/campaign-211',
      {},
    )

    expect(result.status).toBe(200)

    const updated = await service.prisma.organization.findUnique({
      where: { slug: 'campaign-211' },
    })
    expect(updated?.customPositionName).toBe('Keep Me')
  })

  it('clears a stale customPositionName when the position is unlinked', async () => {
    await service.prisma.organization.create({
      data: {
        slug: 'campaign-212',
        ownerId: service.user.id,
        positionId: 'pos-unlink',
        customPositionName: 'City Council',
      },
    })

    await service.prisma.campaign.create({
      data: {
        userId: service.user.id,
        slug: 'test-campaign-212',
        details: {},
        organizationSlug: 'campaign-212',
      },
    })

    const result = await service.client.patch(
      '/v1/organizations/campaign-212',
      { ballotReadyPositionId: null },
    )

    expect(result).toMatchObject({
      status: 200,
      data: { positionName: null, customPositionName: null },
    })

    const updated = await service.prisma.organization.findUnique({
      where: { slug: 'campaign-212' },
    })
    expect(updated?.positionId).toBeNull()
    expect(updated?.customPositionName).toBeNull()
  })

  it('rejects an empty-string ballotReadyPositionId', async () => {
    await service.prisma.organization.create({
      data: {
        slug: 'campaign-213',
        ownerId: service.user.id,
        customPositionName: 'Keep Me Too',
      },
    })

    await service.prisma.campaign.create({
      data: {
        userId: service.user.id,
        slug: 'test-campaign-213',
        details: {},
        organizationSlug: 'campaign-213',
      },
    })

    const result = await service.client.patch(
      '/v1/organizations/campaign-213',
      { ballotReadyPositionId: '' },
    )

    expect(result.status).toBe(400)

    const updated = await service.prisma.organization.findUnique({
      where: { slug: 'campaign-213' },
    })
    expect(updated?.customPositionName).toBe('Keep Me Too')
  })
})

describe('GET /v1/organizations/admin/:slug', () => {
  beforeEach(asMachine)
  afterEach(asSessionUser)

  it('returns 403 for a session user', async () => {
    asSessionUser()
    await service.prisma.organization.create({
      data: {
        slug: 'campaign-401',
        ownerId: service.user.id,
      },
    })

    const result = await service.client.get(
      '/v1/organizations/admin/campaign-401',
    )

    expect(result.status).toBe(403)
  })

  it('returns an organization owned by another user for a machine caller', async () => {
    const otherUser = await service.prisma.user.create({
      data: {
        clerkId: `user_${randomUUID()}`,
        email: 'admin-target@goodparty.org',
      },
    })

    await service.prisma.organization.create({
      data: {
        slug: 'campaign-402',
        ownerId: otherUser.id,
      },
    })

    await service.prisma.campaign.create({
      data: {
        userId: otherUser.id,
        slug: 'admin-target-campaign',
        details: { electionDate: '2026-11-03' },
        organizationSlug: 'campaign-402',
      },
    })

    const result = await service.client.get(
      '/v1/organizations/admin/campaign-402',
    )

    expect(result).toMatchObject({
      status: 200,
      data: {
        slug: 'campaign-402',
        name: '2026 Campaign',
        campaignId: 402,
        electedOfficeId: null,
      },
    })
  })

  it('returns an EO organization owned by another user for a machine caller', async () => {
    const electionsService = service.app.get(ElectionsService)
    vi.spyOn(electionsService, 'getPositionById').mockResolvedValue({
      id: 'pos-eo-admin',
      brPositionId: 'br-pos-eo-admin',
      brDatabaseId: 'br-db-eo-admin',
      state: 'CO',
      name: 'County Commissioner',
    })

    const otherUser = await service.prisma.user.create({
      data: {
        clerkId: `user_${randomUUID()}`,
        email: 'admin-eo-target@goodparty.org',
      },
    })

    await service.prisma.organization.create({
      data: {
        slug: 'eo-admin-1',
        ownerId: otherUser.id,
        positionId: 'br-pos-eo-admin',
      },
    })

    const result = await service.client.get(
      '/v1/organizations/admin/eo-admin-1',
    )

    expect(result).toMatchObject({
      status: 200,
      data: {
        slug: 'eo-admin-1',
        name: 'County Commissioner',
        positionName: 'County Commissioner',
        electedOfficeId: 'admin-1',
        campaignId: null,
      },
    })
  })

  it('returns 404 for a non-existent slug for a machine caller', async () => {
    const result = await service.client.get(
      '/v1/organizations/admin/does-not-exist',
    )

    expect(result.status).toBe(404)
  })
})

describe('PATCH /v1/organizations/admin/:slug', () => {
  beforeEach(asMachine)
  afterEach(asSessionUser)

  it('returns 403 for a session user', async () => {
    asSessionUser()
    await service.prisma.organization.create({
      data: {
        slug: 'campaign-501',
        ownerId: service.user.id,
      },
    })

    const result = await service.client.patch(
      '/v1/organizations/admin/campaign-501',
      { customPositionName: 'Forbidden' },
    )

    expect(result.status).toBe(403)
  })

  it('updates an organization owned by another user for a machine caller', async () => {
    const otherUser = await service.prisma.user.create({
      data: {
        clerkId: `user_${randomUUID()}`,
        email: 'admin-patch-target@goodparty.org',
      },
    })

    await service.prisma.organization.create({
      data: {
        slug: 'campaign-502',
        ownerId: otherUser.id,
      },
    })

    await service.prisma.campaign.create({
      data: {
        userId: otherUser.id,
        slug: 'admin-patch-target-campaign',
        details: { electionDate: '2026-11-03' },
        organizationSlug: 'campaign-502',
      },
    })

    const result = await service.client.patch(
      '/v1/organizations/admin/campaign-502',
      { customPositionName: 'Admin Set Name' },
    )

    expect(result).toMatchObject({
      status: 200,
      data: {
        slug: 'campaign-502',
        name: '2026 Campaign',
        campaignId: 502,
      },
    })

    const updated = await service.prisma.organization.findUnique({
      where: { slug: 'campaign-502' },
    })
    expect(updated?.customPositionName).toBe('Admin Set Name')
  })

  it('resolves ballotReadyPositionId via election service for a machine caller', async () => {
    const electionsService = service.app.get(ElectionsService)
    vi.spyOn(electionsService, 'getPositionByBallotReadyId').mockResolvedValue({
      id: 'pos-admin-patch',
      brPositionId: 'br-pos-admin-patch',
      brDatabaseId: 'br-db-admin-patch',
      state: 'CA',
      name: 'Mayor',
    })
    vi.spyOn(electionsService, 'getPositionById').mockResolvedValue({
      id: 'pos-admin-patch',
      brPositionId: 'br-pos-admin-patch',
      brDatabaseId: 'br-db-admin-patch',
      state: 'CA',
      name: 'Mayor',
    })

    const otherUser = await service.prisma.user.create({
      data: {
        clerkId: `user_${randomUUID()}`,
        email: 'admin-patch-position@goodparty.org',
      },
    })

    await service.prisma.organization.create({
      data: {
        slug: 'campaign-503',
        ownerId: otherUser.id,
      },
    })

    await service.prisma.campaign.create({
      data: {
        userId: otherUser.id,
        slug: 'admin-patch-position-campaign',
        details: {},
        organizationSlug: 'campaign-503',
      },
    })

    const result = await service.client.patch(
      '/v1/organizations/admin/campaign-503',
      { ballotReadyPositionId: 'br-pos-admin-patch' },
    )

    expect(result.status).toBe(200)

    const updated = await service.prisma.organization.findUnique({
      where: { slug: 'campaign-503' },
    })
    expect(updated?.positionId).toBe('pos-admin-patch')
  })

  it('clears a stale customPositionName when a machine caller picks a position', async () => {
    const electionsService = service.app.get(ElectionsService)
    vi.spyOn(electionsService, 'getPositionByBallotReadyId').mockResolvedValue({
      id: 'pos-admin-repick',
      brPositionId: 'br-pos-admin-repick',
      brDatabaseId: 'br-db-admin-repick',
      state: 'FL',
      name: 'City Council - District 1',
    })
    vi.spyOn(electionsService, 'getPositionById').mockResolvedValue({
      id: 'pos-admin-repick',
      brPositionId: 'br-pos-admin-repick',
      brDatabaseId: 'br-db-admin-repick',
      state: 'FL',
      name: 'City Council - District 1',
    })

    const otherUser = await service.prisma.user.create({
      data: {
        clerkId: `user_${randomUUID()}`,
        email: 'admin-repick-target@goodparty.org',
      },
    })

    await service.prisma.organization.create({
      data: {
        slug: 'campaign-506',
        ownerId: otherUser.id,
        customPositionName: 'City Council',
      },
    })

    await service.prisma.campaign.create({
      data: {
        userId: otherUser.id,
        slug: 'admin-repick-campaign',
        details: {},
        organizationSlug: 'campaign-506',
      },
    })

    const result = await service.client.patch(
      '/v1/organizations/admin/campaign-506',
      { ballotReadyPositionId: 'br-pos-admin-repick' },
    )

    expect(result).toMatchObject({
      status: 200,
      data: {
        positionName: 'City Council - District 1',
        customPositionName: null,
      },
    })

    const updated = await service.prisma.organization.findUnique({
      where: { slug: 'campaign-506' },
    })
    expect(updated?.customPositionName).toBeNull()
  })

  it('sets overrideDistrictId for a machine caller', async () => {
    const electionsService = service.app.get(ElectionsService)
    vi.spyOn(electionsService, 'getDistrict').mockResolvedValue({
      id: 'admin-set-district',
      state: 'CA',
      L2DistrictType: 'City',
      L2DistrictName: 'Oakland',
    })

    const otherUser = await service.prisma.user.create({
      data: {
        clerkId: `user_${randomUUID()}`,
        email: 'admin-override-target@goodparty.org',
      },
    })

    await service.prisma.organization.create({
      data: {
        slug: 'campaign-504',
        ownerId: otherUser.id,
      },
    })

    await service.prisma.campaign.create({
      data: {
        userId: otherUser.id,
        slug: 'admin-override-campaign',
        details: {},
        organizationSlug: 'campaign-504',
      },
    })

    const result = await service.client.patch(
      '/v1/organizations/admin/campaign-504',
      { overrideDistrictId: 'admin-set-district' },
    )

    expect(result.status).toBe(200)

    const updated = await service.prisma.organization.findUnique({
      where: { slug: 'campaign-504' },
    })
    expect(updated?.overrideDistrictId).toBe('admin-set-district')
  })

  it('clears overrideDistrictId via null for a machine caller', async () => {
    const otherUser = await service.prisma.user.create({
      data: {
        clerkId: `user_${randomUUID()}`,
        email: 'admin-clear-target@goodparty.org',
      },
    })

    await service.prisma.organization.create({
      data: {
        slug: 'campaign-505',
        ownerId: otherUser.id,
        overrideDistrictId: 'to-be-cleared',
      },
    })

    await service.prisma.campaign.create({
      data: {
        userId: otherUser.id,
        slug: 'admin-clear-campaign',
        details: {},
        organizationSlug: 'campaign-505',
      },
    })

    const result = await service.client.patch(
      '/v1/organizations/admin/campaign-505',
      { overrideDistrictId: null },
    )

    expect(result.status).toBe(200)

    const updated = await service.prisma.organization.findUnique({
      where: { slug: 'campaign-505' },
    })
    expect(updated?.overrideDistrictId).toBeNull()
  })

  it('returns 404 for a non-existent slug for a machine caller', async () => {
    const result = await service.client.patch(
      '/v1/organizations/admin/does-not-exist',
      { customPositionName: 'whatever' },
    )

    expect(result.status).toBe(404)
  })
})

describe('GET /v1/organizations/admin/list', () => {
  beforeEach(asMachine)
  afterEach(asSessionUser)

  it('returns 403 for a session user', async () => {
    asSessionUser()
    const result = await service.client.get('/v1/organizations/admin/list')

    expect(result.status).toBe(403)
  })

  it('returns organizations with extra owner and campaign fields', async () => {
    const otherUser = await service.prisma.user.create({
      data: {
        clerkId: `user_${randomUUID()}`,
        email: 'org-owner@goodparty.org',
        firstName: 'Jane',
        lastName: 'Doe',
        phone: '555-1234',
      },
    })

    await service.prisma.organization.create({
      data: {
        slug: 'campaign-300',
        ownerId: otherUser.id,
      },
    })

    await service.prisma.campaign.create({
      data: {
        userId: otherUser.id,
        slug: 'admin-list-campaign',
        details: {},
        organizationSlug: 'campaign-300',
      },
    })

    const result = await service.client.get(
      '/v1/organizations/admin/list?slug=campaign-300',
    )

    expect(result.status).toBe(200)
    expect(result.data.organizations).toHaveLength(1)
    expect(result.data.organizations[0]).toMatchObject({
      slug: 'campaign-300',
      name: 'Campaign',
      campaignId: 300,
      electedOfficeId: null,
      extra: {
        owner: {
          id: otherUser.id,
          email: 'org-owner@goodparty.org',
          firstName: 'Jane',
          lastName: 'Doe',
          phone: '555-1234',
        },
        campaign: {
          slug: 'admin-list-campaign',
        },
      },
    })
  })

  it('returns null campaign in extra when org has no campaign', async () => {
    const otherUser = await service.prisma.user.create({
      data: {
        clerkId: `user_${randomUUID()}`,
        email: 'no-campaign-owner@goodparty.org',
      },
    })

    await service.prisma.organization.create({
      data: {
        slug: 'campaign-310',
        ownerId: otherUser.id,
      },
    })

    const result = await service.client.get(
      '/v1/organizations/admin/list?slug=campaign-310',
    )

    expect(result.status).toBe(200)
    expect(result.data.organizations[0].extra.campaign).toBeNull()
  })

  it('filters organizations by owner email', async () => {
    const user1 = await service.prisma.user.create({
      data: { clerkId: `user_${randomUUID()}`, email: 'alice@goodparty.org' },
    })
    const user2 = await service.prisma.user.create({
      data: { clerkId: `user_${randomUUID()}`, email: 'bob@example.com' },
    })

    await service.prisma.organization.create({
      data: { slug: 'campaign-301', ownerId: user1.id },
    })
    await service.prisma.campaign.create({
      data: {
        userId: user1.id,
        slug: 'alice-campaign',
        details: {},
        organizationSlug: 'campaign-301',
      },
    })

    await service.prisma.organization.create({
      data: { slug: 'campaign-302', ownerId: user2.id },
    })
    await service.prisma.campaign.create({
      data: {
        userId: user2.id,
        slug: 'bob-campaign',
        details: {},
        organizationSlug: 'campaign-302',
      },
    })

    const result = await service.client.get(
      '/v1/organizations/admin/list?email=alice',
    )

    expect(result.status).toBe(200)
    expect(result.data.organizations).toHaveLength(1)
    expect(result.data.organizations[0].slug).toBe('campaign-301')
  })

  it('returns empty list when filter matches no users', async () => {
    const result = await service.client.get(
      '/v1/organizations/admin/list?filter=nonexistent@nowhere.com',
    )

    expect(result.status).toBe(200)
    expect(result.data.organizations).toHaveLength(0)
  })
})

describe('GET /v1/organizations when an org references a deleted election-db row', () => {
  // The admin routes here are M2M-only. The bearer goes on those calls alone,
  // because the surrounding GETs assert what a session user sees.
  beforeEach(() => {
    vi.spyOn(
      service.app.get<AuthProvider>(AUTH_PROVIDER_TOKEN),
      'verifyM2MToken',
    ).mockResolvedValue({ id: 'mt_test', subject: 'mch_gp_admin' })
  })

  it('still lists the org when its district override no longer exists', async () => {
    const electionsService = service.app.get(ElectionsService)
    vi.spyOn(electionsService, 'getDistrict').mockRejectedValue(
      new NotFoundException('District not found'),
    )
    const warn = vi.spyOn(PinoLogger.prototype, 'warn')
    await service.prisma.organization.create({
      data: {
        slug: 'campaign-73711',
        ownerId: service.user.id,
        overrideDistrictId: 'district-deleted',
      },
    })
    await service.prisma.campaign.create({
      data: {
        userId: service.user.id,
        slug: 'campaign-73711',
        details: { electionDate: '2026-11-03' },
        organizationSlug: 'campaign-73711',
      },
    })

    const result = await service.client.get('/v1/organizations')

    expect(result.status).toBe(200)
    expect(result.data.organizations).toEqual([
      expect.objectContaining({
        slug: 'campaign-73711',
        name: '2026 Campaign',
        district: null,
      }),
    ])
    expect(warn).toHaveBeenCalledWith(
      expect.objectContaining({
        slug: 'campaign-73711',
        overrideDistrictId: 'district-deleted',
      }),
      expect.stringContaining('no longer exists'),
    )
  })

  it('still lists the org when its position no longer exists', async () => {
    const electionsService = service.app.get(ElectionsService)
    vi.spyOn(electionsService, 'getPositionById').mockRejectedValue(
      new NotFoundException('Position not found for id=pos-deleted'),
    )
    const warn = vi.spyOn(PinoLogger.prototype, 'warn')
    await service.prisma.organization.create({
      data: {
        slug: 'campaign-332562',
        ownerId: service.user.id,
        positionId: 'pos-deleted',
      },
    })

    const result = await service.client.get('/v1/organizations')

    expect(result.status).toBe(200)
    expect(result.data.organizations).toEqual([
      expect.objectContaining({
        slug: 'campaign-332562',
        position: null,
        district: null,
      }),
    ])
    expect(warn).toHaveBeenCalledWith(
      expect.objectContaining({
        slug: 'campaign-332562',
        positionId: 'pos-deleted',
      }),
      expect.stringContaining('no longer exists'),
    )
  })

  it('keeps a stale positionId when the patch does not touch the position', async () => {
    const electionsService = service.app.get(ElectionsService)
    vi.spyOn(electionsService, 'getPositionById').mockRejectedValue(
      new NotFoundException('Position not found for id=pos-deleted'),
    )
    await service.prisma.organization.create({
      data: {
        slug: 'campaign-46413',
        ownerId: service.user.id,
        positionId: 'pos-deleted',
      },
    })

    const result = await service.client.patch(
      '/v1/organizations/admin/campaign-46413',
      { overrideDistrictId: null },
      { headers: MACHINE_HEADERS },
    )

    expect(result.status).toBe(200)
    const stored = await service.prisma.organization.findUnique({
      where: { slug: 'campaign-46413' },
    })
    expect(stored?.positionId).toBe('pos-deleted')
  })

  it('still opens the org in gp-admin so staff can clear the override', async () => {
    const electionsService = service.app.get(ElectionsService)
    vi.spyOn(electionsService, 'getDistrict').mockRejectedValue(
      new NotFoundException('District not found'),
    )
    const otherUser = await service.prisma.user.create({
      data: {
        clerkId: `user_${randomUUID()}`,
        email: 'deleted-district-target@goodparty.org',
      },
    })
    await service.prisma.organization.create({
      data: {
        slug: 'campaign-46411',
        ownerId: otherUser.id,
        overrideDistrictId: 'district-deleted',
      },
    })

    const result = await service.client.get(
      '/v1/organizations/admin/campaign-46411',
      { headers: MACHINE_HEADERS },
    )

    expect(result.status).toBe(200)
    expect(result.data).toMatchObject({
      slug: 'campaign-46411',
      district: null,
    })
  })

  it('still fails the admin read when the election API is down', async () => {
    const electionsService = service.app.get(ElectionsService)
    vi.spyOn(electionsService, 'getDistrict').mockRejectedValue(
      new BadGatewayException('Election API GET districts/d-1 failed'),
    )
    await service.prisma.organization.create({
      data: {
        slug: 'campaign-46412',
        ownerId: service.user.id,
        overrideDistrictId: 'd-1',
      },
    })

    const result = await service.client.get(
      '/v1/organizations/admin/campaign-46412',
      { headers: MACHINE_HEADERS },
    )

    expect(result.status).toBe(502)
  })
})

describe('GET /v1/organizations when the election API is unavailable', () => {
  it('still lists the organization without position or district', async () => {
    const electionsService = service.app.get(ElectionsService)
    vi.spyOn(electionsService, 'getPositionById').mockRejectedValue(
      new BadGatewayException('Election API GET positions/pos-1 failed'),
    )
    vi.spyOn(electionsService, 'getDistrict').mockRejectedValue(
      new BadGatewayException('Election API GET districts/d-1 failed'),
    )
    await service.prisma.organization.create({
      data: {
        slug: 'campaign-election-api-down',
        ownerId: service.user.id,
        positionId: 'pos-1',
      },
    })

    const result = await service.client.get('/v1/organizations')

    expect(result.status).toBe(200)
    expect(result.data.organizations).toEqual([
      expect.objectContaining({ slug: 'campaign-election-api-down' }),
    ])
  })

  it('still fails when the position lookup returns nothing', async () => {
    const electionsService = service.app.get(ElectionsService)
    vi.spyOn(electionsService, 'getPositionById').mockResolvedValue(null)
    await service.prisma.organization.create({
      data: {
        slug: 'campaign-missing-position',
        ownerId: service.user.id,
        positionId: 'pos-gone',
      },
    })

    const result = await service.client.get('/v1/organizations')

    expect(result.status).toBe(500)
  })

  describe('default order', () => {
    const createOrg = (slug: string, createdAt: string) =>
      service.prisma.organization.create({
        data: {
          slug,
          ownerId: service.user.id,
          createdAt: new Date(createdAt),
        },
      })
    const listSlugs = async () => {
      const result = await service.client.get('/v1/organizations')
      expect(result.status).toBe(200)
      return result.data.organizations.map((o: { slug: string }) => o.slug)
    }

    it('lists campaigns newest-created first', async () => {
      await createOrg('campaign-old', '2026-01-01')
      await createOrg('campaign-new', '2026-03-01')
      await createOrg('campaign-mid', '2026-02-01')

      expect(await listSlugs()).toEqual([
        'campaign-new',
        'campaign-mid',
        'campaign-old',
      ])
    })

    it('puts a dormant office newer than the campaigns behind them', async () => {
      await createOrg('campaign-old', '2026-01-01')
      await createOrg('campaign-new', '2026-02-01')
      await createOrg('eo-dormant', '2026-03-01')
      await service.prisma.electedOffice.create({
        data: { organizationSlug: 'eo-dormant', userId: service.user.id },
      })

      expect(await listSlugs()).toEqual([
        'campaign-new',
        'campaign-old',
        'eo-dormant',
      ])
    })

    it('leads with a held, onboarded office over newer campaigns', async () => {
      await createOrg('eo-held', '2026-01-01')
      await service.prisma.electedOffice.create({
        data: {
          organizationSlug: 'eo-held',
          userId: service.user.id,
          termEndDate: new Date('2100-01-01'),
          onboardingCompletedAt: new Date('2026-01-02'),
        },
      })
      await createOrg('campaign-new', '2026-03-01')

      expect(await listSlugs()).toEqual(['eo-held', 'campaign-new'])
    })
  })
})
