import { afterEach, describe, expect, it, vi } from 'vitest'
import { NotFoundException } from '@nestjs/common'
import { SERVE_IMPORT_CONTACTS_FLAG } from '@goodparty_org/contracts'
import type { FeaturesService } from '@/features/services/features.service'
import type { PositionsService } from '@/electionDb/positions/positions.service'
import type { PrismaService } from '@/prisma/prisma.service'
import type { ElectionDistrictService } from './electionDistrict.service'
import {
  PeopleDatasetService,
  SERVE_CONSUMER_DATA_FLAG,
} from './peopleDataset.service'

const ORG = {
  slug: 'eo-1',
  ownerId: 7,
  overrideDistrictId: null,
  positionId: 'position-1',
  owner: { email: 'owner@example.com' },
}

const setup = (
  flags: string[],
  { hasUploads = true, hasResidents = false } = {},
) => {
  const isFeatureEnabled = vi.fn(({ feature }: { feature: string }) =>
    Promise.resolve(flags.includes(feature)),
  )
  const getPositionById = vi.fn(() =>
    Promise.resolve({ district: { id: 'district-1' } }),
  )
  const findFirst = vi.fn(() =>
    Promise.resolve(hasUploads ? { id: 'match-1' } : null),
  )
  const membershipFindFirst = vi.fn(() =>
    Promise.resolve(hasResidents ? { userId: 3 } : null),
  )
  const findUnique = vi.fn()
  const findDistrictById = vi.fn(() =>
    Promise.resolve({
      id: 'district-1',
      state: 'MO',
      type: 'City_Ward',
      name: 'EXAMPLE WARD',
    }),
  )
  const service = new PeopleDatasetService(
    { isFeatureEnabled } as unknown as FeaturesService,
    { getPositionById } as unknown as PositionsService,
    {
      contactUploadMatch: { findFirst },
      civicPanelMembership: { findFirst: membershipFindFirst },
      organization: { findUnique },
    } as unknown as PrismaService,
    { findDistrictById } as unknown as ElectionDistrictService,
  )
  return {
    service,
    isFeatureEnabled,
    getPositionById,
    findFirst,
    membershipFindFirst,
    findUnique,
    findDistrictById,
  }
}

describe('PeopleDatasetService.resolve', () => {
  it('reads voters for a Win org without asking the consumer-data flag', async () => {
    const { service, isFeatureEnabled, getPositionById } = setup([
      SERVE_CONSUMER_DATA_FLAG,
    ])

    await expect(
      service.resolve({ ...ORG, slug: 'campaign-1' }),
    ).resolves.toEqual({ base: 'voters' })
    expect(isFeatureEnabled).not.toHaveBeenCalledWith(
      expect.objectContaining({ feature: SERVE_CONSUMER_DATA_FLAG }),
    )
    expect(getPositionById).not.toHaveBeenCalled()
  })

  it('joins a Win org to its imported contacts over voters when the flag is on', async () => {
    const { service, isFeatureEnabled } = setup([
      SERVE_CONSUMER_DATA_FLAG,
      SERVE_IMPORT_CONTACTS_FLAG,
    ])

    await expect(
      service.resolve({ ...ORG, slug: 'campaign-1' }),
    ).resolves.toEqual({
      base: 'voters',
      overlayOrgSlug: 'campaign-1',
      overlayDistrictId: 'district-1',
      overlayUploads: true,
    })
    expect(isFeatureEnabled).toHaveBeenCalledWith({
      user: 7,
      feature: SERVE_IMPORT_CONTACTS_FLAG,
    })
  })

  it('has no overlay when serve-import-contacts is off', async () => {
    const { service, getPositionById, findFirst } = setup([
      SERVE_CONSUMER_DATA_FLAG,
    ])

    await expect(service.resolve(ORG)).resolves.toEqual({
      base: 'constituents',
    })
    expect(findFirst).not.toHaveBeenCalled()
    expect(getPositionById).not.toHaveBeenCalled()
  })

  // The overlay is a federated read Databricks never caches, so joining an
  // org that has imported nobody costs every read a full run for no rows.
  it('has no overlay when the flag is on but the org has imported nobody', async () => {
    const { service, getPositionById, findFirst } = setup(
      [SERVE_IMPORT_CONTACTS_FLAG],
      { hasUploads: false },
    )

    await expect(service.resolve(ORG)).resolves.toEqual({ base: 'voters' })
    expect(findFirst).toHaveBeenCalledWith({
      where: { organizationSlug: 'eo-1', personId: { not: null } },
      select: { id: true },
    })
    expect(getPositionById).not.toHaveBeenCalled()
  })

  it('carries the org and its position district when the flag is on', async () => {
    const { service, isFeatureEnabled, getPositionById } = setup([
      SERVE_IMPORT_CONTACTS_FLAG,
    ])

    await expect(service.resolve(ORG)).resolves.toEqual({
      base: 'voters',
      overlayOrgSlug: 'eo-1',
      overlayDistrictId: 'district-1',
      overlayUploads: true,
    })
    expect(isFeatureEnabled).toHaveBeenCalledWith({
      user: 7,
      feature: SERVE_IMPORT_CONTACTS_FLAG,
    })
    expect(getPositionById).toHaveBeenCalledWith({
      id: 'position-1',
      includeDistrict: true,
    })
  })

  it('prefers the override district without a position lookup', async () => {
    const { service, getPositionById } = setup([SERVE_IMPORT_CONTACTS_FLAG])

    await expect(
      service.resolve({ ...ORG, overrideDistrictId: 'override-1' }),
    ).resolves.toEqual({
      base: 'voters',
      overlayOrgSlug: 'eo-1',
      overlayDistrictId: 'override-1',
      overlayUploads: true,
    })
    expect(getPositionById).not.toHaveBeenCalled()
  })

  describe('the resident layer', () => {
    afterEach(() => {
      vi.unstubAllEnvs()
    })

    it('joins for an org with residents, saying so on the dataset', async () => {
      vi.stubEnv('PEOPLE_DBX_RESIDENT_LAYER', 'true')
      const { service, membershipFindFirst } = setup(
        [SERVE_IMPORT_CONTACTS_FLAG],
        { hasUploads: false, hasResidents: true },
      )

      await expect(service.resolve(ORG)).resolves.toEqual({
        base: 'voters',
        overlayOrgSlug: 'eo-1',
        overlayDistrictId: 'district-1',
        residentLayer: true,
      })
      expect(membershipFindFirst).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({
            civicPanel: { organizationSlug: 'eo-1' },
            // Consent is per panel while residentPersonId is global, so only
            // a seat with this office's own consent opens the resident layer.
            consentAcceptedAt: { not: null },
          }),
        }),
      )
    })

    it('never joins an org with no residents, which is what ENG-11574 bought', async () => {
      vi.stubEnv('PEOPLE_DBX_RESIDENT_LAYER', 'true')
      const { service, membershipFindFirst } = setup([], { hasUploads: false })

      // No overlay, no resident layer: the plain table, exactly as for an org
      // that has imported nobody.
      await expect(service.resolve(ORG)).resolves.toEqual({ base: 'voters' })
      expect(membershipFindFirst).toHaveBeenCalled()
    })

    it('stays off while the view has not shipped the column', async () => {
      vi.stubEnv('PEOPLE_DBX_RESIDENT_LAYER', 'false')
      const { service, membershipFindFirst } = setup([], {
        hasUploads: false,
        hasResidents: true,
      })

      await expect(service.resolve(ORG)).resolves.toEqual({ base: 'voters' })
      // The switch short-circuits before the lookup, so no read is spent.
      expect(membershipFindFirst).not.toHaveBeenCalled()
    })
  })
})

describe('PeopleDatasetService.resolveAgentScope', () => {
  afterEach(() => {
    vi.unstubAllEnvs()
  })

  it('uses the office override district and its owner flag', async () => {
    const { service, findUnique, findDistrictById, isFeatureEnabled } = setup([
      SERVE_CONSUMER_DATA_FLAG,
    ])
    findUnique.mockResolvedValue({
      ...ORG,
      overrideDistrictId: 'override-1',
      electedOffice: { winSource: null },
    })
    await expect(service.resolveAgentScope(ORG.slug, 'serve')).resolves.toEqual(
      {
        mode: 'serve',
        base: 'constituents',
        state: 'MO',
        districtType: 'City_Ward',
        districtName: 'EXAMPLE WARD',
      },
    )
    expect(findDistrictById).toHaveBeenCalledWith('override-1')
    expect(isFeatureEnabled).toHaveBeenCalledWith({
      user: ORG.ownerId,
      feature: SERVE_CONSUMER_DATA_FLAG,
    })
  })

  it.each([
    ['a synthetic test user', 'test-1+clerk_test@test.goodparty.org', true],
    [
      'a QA fixture user',
      'qa-0b6d2a8e-6f4c-4a8e-9d3b-1c2e3f4a5b6c+clerk_test@goodparty.org',
      true,
    ],
    ['a staff account', 'someone@goodparty.org', false],
    ['a real candidate', 'candidate@example.com', false],
  ] as const)(
    'fakes identities only when the owner is %s',
    async (_, email, fakes) => {
      const { service, findUnique } = setup([])
      findUnique.mockResolvedValue({
        ...ORG,
        slug: 'win-1',
        campaign: { isPro: true },
        owner: { email },
      })
      const scope = await service.resolveAgentScope('win-1', 'win')
      expect(scope).toMatchObject({ mode: 'win', base: 'voters' })
      expect(scope?.fakeIdentities).toBe(fakes ? true : undefined)
    },
  )

  it('joins a Win org to its imported contacts when the flag is on', async () => {
    const { service, findUnique, membershipFindFirst } = setup([
      SERVE_IMPORT_CONTACTS_FLAG,
    ])
    findUnique.mockResolvedValue({
      ...ORG,
      slug: 'campaign-1',
      campaign: { isPro: true },
    })

    await expect(
      service.resolveAgentScope('campaign-1', 'win'),
    ).resolves.toEqual({
      mode: 'win',
      base: 'voters',
      state: 'MO',
      districtType: 'City_Ward',
      districtName: 'EXAMPLE WARD',
      overlay: {
        organizationSlug: 'campaign-1',
        districtId: 'district-1',
        uploads: true,
      },
    })
    // Residents are a Serve concept: a Win scope never asks for them.
    expect(membershipFindFirst).not.toHaveBeenCalled()
  })

  it('keeps a Win org with no imports on the plain voter table', async () => {
    const { service, findUnique } = setup([SERVE_IMPORT_CONTACTS_FLAG], {
      hasUploads: false,
    })
    findUnique.mockResolvedValue({
      ...ORG,
      slug: 'campaign-1',
      campaign: { isPro: true },
    })

    await expect(
      service.resolveAgentScope('campaign-1', 'win'),
    ).resolves.toEqual({
      mode: 'win',
      base: 'voters',
      state: 'MO',
      districtType: 'City_Ward',
      districtName: 'EXAMPLE WARD',
    })
  })

  const serveOrg = {
    ...ORG,
    slug: 'eo-1',
    electedOffice: { winSource: null },
  }

  it('joins a Serve office to its imported contacts only', async () => {
    const { service, findUnique } = setup([SERVE_IMPORT_CONTACTS_FLAG])
    findUnique.mockResolvedValue(serveOrg)

    await expect(service.resolveAgentScope('eo-1', 'serve')).resolves.toEqual({
      mode: 'serve',
      base: 'voters',
      state: 'MO',
      districtType: 'City_Ward',
      districtName: 'EXAMPLE WARD',
      overlay: {
        organizationSlug: 'eo-1',
        districtId: 'district-1',
        uploads: true,
      },
    })
  })

  it('joins a Serve office to its residents only', async () => {
    vi.stubEnv('PEOPLE_DBX_RESIDENT_LAYER', 'true')
    const { service, findUnique } = setup([], {
      hasUploads: false,
      hasResidents: true,
    })
    findUnique.mockResolvedValue(serveOrg)

    await expect(service.resolveAgentScope('eo-1', 'serve')).resolves.toEqual({
      mode: 'serve',
      base: 'voters',
      state: 'MO',
      districtType: 'City_Ward',
      districtName: 'EXAMPLE WARD',
      overlay: {
        organizationSlug: 'eo-1',
        districtId: 'district-1',
        residents: true,
      },
    })
  })

  it('joins neither layer for a Serve office with no imports or residents', async () => {
    vi.stubEnv('PEOPLE_DBX_RESIDENT_LAYER', 'true')
    const { service, findUnique } = setup([], { hasUploads: false })
    findUnique.mockResolvedValue(serveOrg)

    await expect(service.resolveAgentScope('eo-1', 'serve')).resolves.toEqual({
      mode: 'serve',
      base: 'voters',
      state: 'MO',
      districtType: 'City_Ward',
      districtName: 'EXAMPLE WARD',
    })
  })

  it('asks Prisma for the owner email', async () => {
    const { service, findUnique } = setup([])
    findUnique.mockResolvedValue(null)
    await service.resolveAgentScope(ORG.slug, 'serve')
    expect(findUnique).toHaveBeenCalledWith(
      expect.objectContaining({
        include: expect.objectContaining({
          owner: { select: { email: true } },
        }),
      }),
    )
  })

  it.each([
    ['non-Pro Win', { ...ORG, slug: 'win', campaign: { isPro: false } }, 'win'],
    ['wrong product', { ...ORG, electedOffice: { winSource: null } }, 'win'],
    [
      'dormant Serve',
      { ...ORG, electedOffice: { winSource: 'pending' } },
      'serve',
    ],
    [
      'no district',
      {
        ...ORG,
        positionId: null,
        electedOffice: { winSource: null },
      },
      'serve',
    ],
  ] as const)('fails closed: %s', async (_, organization, product) => {
    const { service, findUnique, findDistrictById } = setup([])
    findUnique.mockResolvedValue(organization)
    await expect(
      service.resolveAgentScope(organization.slug, product),
    ).resolves.toBeNull()
    expect(findDistrictById).not.toHaveBeenCalled()
  })

  it('returns no scope for a missing organization', async () => {
    const { service, findUnique, findDistrictById } = setup([])
    findUnique.mockResolvedValue(null)

    await expect(
      service.resolveAgentScope(ORG.slug, 'serve'),
    ).resolves.toBeNull()
    expect(findDistrictById).not.toHaveBeenCalled()
  })

  it('does not fall back to the state when the district mapping disappeared', async () => {
    const { service, findUnique, findDistrictById } = setup([])
    findUnique.mockResolvedValue({
      ...ORG,
      electedOffice: { winSource: null },
    })
    findDistrictById.mockRejectedValue(
      new NotFoundException('missing district'),
    )

    await expect(
      service.resolveAgentScope(ORG.slug, 'serve'),
    ).resolves.toBeNull()
    expect(findDistrictById).toHaveBeenCalledExactlyOnceWith('district-1')
  })
})
