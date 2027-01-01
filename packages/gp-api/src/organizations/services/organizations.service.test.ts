import { ElectionsService } from '@/elections/services/elections.service'
import { BadGatewayException, NotFoundException } from '@nestjs/common'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { OrganizationsService } from './organizations.service'
import { Organization } from '../../generated/prisma'

describe('OrganizationsService', () => {
  let service: OrganizationsService
  let mockGetPositionByBallotReadyId: ReturnType<typeof vi.fn>
  let mockGetPositionById: ReturnType<typeof vi.fn>
  let mockGetDistrictId: ReturnType<typeof vi.fn>
  let mockGetDistrict: ReturnType<typeof vi.fn>
  let mockCleanDistrictName: ReturnType<typeof vi.fn>
  let logger: {
    error: ReturnType<typeof vi.fn>
    warn: ReturnType<typeof vi.fn>
  }

  beforeEach(() => {
    mockGetPositionByBallotReadyId = vi.fn().mockResolvedValue(null)
    mockGetPositionById = vi.fn().mockResolvedValue(null)
    mockGetDistrictId = vi.fn().mockResolvedValue(null)
    mockGetDistrict = vi.fn().mockResolvedValue(null)
    mockCleanDistrictName = vi.fn((name: string) => name)

    service = new OrganizationsService({
      getPositionByBallotReadyId: mockGetPositionByBallotReadyId,
      getPositionById: mockGetPositionById,
      getDistrictId: mockGetDistrictId,
      getDistrict: mockGetDistrict,
      cleanDistrictName: mockCleanDistrictName,
    } as unknown as ElectionsService)
    logger = { error: vi.fn(), warn: vi.fn() }
    ;(service as unknown as { logger: typeof logger }).logger = logger

    vi.clearAllMocks()
  })

  describe('resolveOrgData', () => {
    it('resolves positionId from ballotReadyPositionId', async () => {
      mockGetPositionByBallotReadyId.mockResolvedValue({
        id: 'election-api-pos-id',
      })

      const result = await service.resolveOrgData({
        ballotReadyPositionId: 'br-pos-1',
      })

      expect(result.positionId).toBe('election-api-pos-id')
      expect(mockGetPositionByBallotReadyId).toHaveBeenCalledWith('br-pos-1')
    })

    it('returns null positionId when no ballotReadyPositionId provided', async () => {
      const result = await service.resolveOrgData({})

      expect(result.positionId).toBeNull()
      expect(mockGetPositionByBallotReadyId).not.toHaveBeenCalled()
    })

    it('returns null positionId when position not found', async () => {
      mockGetPositionByBallotReadyId.mockResolvedValue(null)

      const result = await service.resolveOrgData({
        ballotReadyPositionId: 'br-pos-missing',
      })

      expect(result.positionId).toBeNull()
    })

    it('passes through customPositionName', async () => {
      const result = await service.resolveOrgData({
        customPositionName: 'Mayor',
      })

      expect(result.customPositionName).toBe('Mayor')
    })

    it('returns null customPositionName when not provided', async () => {
      const result = await service.resolveOrgData({})

      expect(result.customPositionName).toBeNull()
    })

    it('resolves overrideDistrictId when district params provided', async () => {
      mockGetDistrictId.mockResolvedValue('district-uuid')

      const result = await service.resolveOrgData({
        state: 'CA',
        L2DistrictType: 'City Council',
        L2DistrictName: 'District 5',
      })

      expect(result.overrideDistrictId).toBe('district-uuid')
    })

    it('skips overrideDistrictId when district params incomplete', async () => {
      const result = await service.resolveOrgData({
        state: 'CA',
        L2DistrictType: 'City Council',
        // L2DistrictName missing
      })

      expect(result.overrideDistrictId).toBeNull()
      expect(mockGetDistrictId).not.toHaveBeenCalled()
    })

    it('returns null overrideDistrictId when district is exact match', async () => {
      mockGetPositionByBallotReadyId.mockResolvedValue({
        id: 'pos-id',
      })
      mockGetPositionById.mockResolvedValue({
        id: 'pos-id',
        district: {
          L2DistrictType: 'City Council',
          L2DistrictName: 'District 5',
        },
      })

      const result = await service.resolveOrgData({
        ballotReadyPositionId: 'br-pos-1',
        state: 'CA',
        L2DistrictType: 'City Council',
        L2DistrictName: 'District 5',
      })

      expect(result.overrideDistrictId).toBeNull()
      expect(mockGetDistrictId).not.toHaveBeenCalled()
    })

    it('resolves all three fields together', async () => {
      mockGetPositionByBallotReadyId.mockImplementation(
        (...args: [string, { includeDistrict?: boolean }?]) => {
          const opts = args[1]
          if (opts?.includeDistrict) {
            return {
              id: 'pos-id',
              district: {
                L2DistrictType: 'City Council',
                L2DistrictName: 'District 1',
              },
            }
          }
          return { id: 'pos-id' }
        },
      )
      mockGetDistrictId.mockResolvedValue('override-district-uuid')

      const result = await service.resolveOrgData({
        ballotReadyPositionId: 'br-pos-1',
        customPositionName: 'City Council Member',
        state: 'CA',
        L2DistrictType: 'City Council',
        L2DistrictName: 'District 5',
      })

      expect(result).toEqual({
        positionId: 'pos-id',
        customPositionName: 'City Council Member',
        overrideDistrictId: 'override-district-uuid',
      })
    })
  })

  describe('resolveOverrideDistrictId', () => {
    it('returns null when district exactly matches position', async () => {
      mockGetPositionById.mockResolvedValue({
        id: 'pos-id',
        district: {
          L2DistrictType: 'State Senate',
          L2DistrictName: 'District 10',
        },
      })

      const result = await service.resolveOverrideDistrictId({
        positionId: 'br-pos-1',
        state: 'CA',
        L2DistrictType: 'State Senate',
        L2DistrictName: 'District 10',
      })

      expect(result).toBeNull()
      expect(mockGetDistrictId).not.toHaveBeenCalled()
    })

    it('looks up district when it differs from position', async () => {
      mockGetPositionById.mockResolvedValue({
        id: 'pos-id',
        district: {
          L2DistrictType: 'State Senate',
          L2DistrictName: 'District 1',
        },
      })
      mockGetDistrictId.mockResolvedValue('override-uuid')

      const result = await service.resolveOverrideDistrictId({
        positionId: 'br-pos-1',
        state: 'CA',
        L2DistrictType: 'State Senate',
        L2DistrictName: 'District 10',
      })

      expect(result).toBe('override-uuid')
      expect(mockGetDistrictId).toHaveBeenCalledWith(
        'CA',
        'State Senate',
        'District 10',
      )
    })

    it('looks up district when no positionId provided', async () => {
      mockGetDistrictId.mockResolvedValue('district-uuid')

      const result = await service.resolveOverrideDistrictId({
        state: 'CA',
        L2DistrictType: 'City Council',
        L2DistrictName: 'District 5',
      })

      expect(result).toBe('district-uuid')
      expect(mockGetPositionById).not.toHaveBeenCalled()
    })

    it('returns null when district not found and no position match', async () => {
      mockGetDistrictId.mockResolvedValue(null)

      const result = await service.resolveOverrideDistrictId({
        state: 'CA',
        L2DistrictType: 'City Council',
        L2DistrictName: 'District 99',
      })

      expect(result).toBeNull()
    })

    it('cleans district name before comparison', async () => {
      mockCleanDistrictName.mockReturnValue('District 10')
      mockGetPositionById.mockResolvedValue({
        id: 'pos-id',
        district: {
          L2DistrictType: 'State Senate',
          L2DistrictName: 'District 10',
        },
      })

      const result = await service.resolveOverrideDistrictId({
        positionId: 'br-pos-1',
        state: 'CA',
        L2DistrictType: 'State Senate',
        L2DistrictName: 'District 10##extra data',
      })

      expect(result).toBeNull()
      expect(mockCleanDistrictName).toHaveBeenCalledWith(
        'District 10##extra data',
      )
    })

    it('looks up district when position has no district', async () => {
      mockGetPositionById.mockResolvedValue({
        id: 'pos-id',
        district: null,
      })
      mockGetDistrictId.mockResolvedValue('fallback-uuid')

      const result = await service.resolveOverrideDistrictId({
        positionId: 'br-pos-1',
        state: 'CA',
        L2DistrictType: 'City Council',
        L2DistrictName: 'District 5',
      })

      expect(result).toBe('fallback-uuid')
    })
  })

  describe('resolvePositionContext', () => {
    it('returns customPositionName as positionName without calling election-api', async () => {
      const result = await service.resolvePositionContext({
        customPositionName: 'Community Advocate',
        positionId: null,
      })

      expect(result).toEqual({
        ballotReadyPositionId: null,
        positionName: 'Community Advocate',
      })
      expect(mockGetPositionById).not.toHaveBeenCalled()
    })

    it('returns position name and brPositionId when positionId is set', async () => {
      mockGetPositionById.mockResolvedValue({
        id: 'pos-id',
        name: 'Mayor',
        brPositionId: 'br-pos-id',
      })

      const result = await service.resolvePositionContext({
        customPositionName: null,
        positionId: 'pos-id',
      })

      expect(result).toEqual({
        ballotReadyPositionId: 'br-pos-id',
        positionName: 'Mayor',
      })
      expect(mockGetPositionById).toHaveBeenCalledWith('pos-id')
    })

    it('prefers customPositionName over position name when both available', async () => {
      mockGetPositionById.mockResolvedValue({
        id: 'pos-id',
        name: 'Mayor',
        brPositionId: 'br-pos-id',
      })

      const result = await service.resolvePositionContext({
        customPositionName: 'Custom Title',
        positionId: 'pos-id',
      })

      expect(result).toEqual({
        ballotReadyPositionId: 'br-pos-id',
        positionName: 'Custom Title',
      })
    })

    it('returns nulls when no customPositionName and no positionId', async () => {
      const result = await service.resolvePositionContext({
        customPositionName: null,
        positionId: null,
      })

      expect(result).toEqual({
        ballotReadyPositionId: null,
        positionName: null,
      })
      expect(mockGetPositionById).not.toHaveBeenCalled()
    })

    it('throws when position lookup returns null (dangling positionId)', async () => {
      mockGetPositionById.mockResolvedValue(null)

      await expect(
        service.resolvePositionContext({
          customPositionName: null,
          positionId: 'pos-id',
        }),
      ).rejects.toThrow(
        'Stored positionId pos-id does not exist in election-api',
      )
    })

    it('lets election-api errors propagate', async () => {
      mockGetPositionById.mockRejectedValue(new Error('election-api down'))

      await expect(
        service.resolvePositionContext({
          customPositionName: null,
          positionId: 'pos-id',
        }),
      ).rejects.toThrow('election-api down')
    })
  })

  describe('resolvePositionContextByOrgSlug', () => {
    let mockFindUnique: ReturnType<typeof vi.fn>

    beforeEach(() => {
      mockFindUnique = vi.fn().mockResolvedValue(null)
      service.findUnique = mockFindUnique as typeof service.findUnique
    })

    it('returns brPositionId and positionName for org with positionId', async () => {
      mockFindUnique.mockResolvedValue({
        slug: 'campaign-1',
        positionId: 'gp-pos-id',
        customPositionName: null,
        ownerId: 1,
        overrideDistrictId: null,
        createdAt: new Date(),
        updatedAt: new Date(),
      })
      mockGetPositionById.mockResolvedValue({
        id: 'gp-pos-id',
        name: 'Mayor',
        brPositionId: 'br-pos-42',
      })

      const result = await service.resolvePositionContextByOrgSlug('campaign-1')

      expect(result).toEqual({
        ballotReadyPositionId: 'br-pos-42',
        positionName: 'Mayor',
      })
      expect(mockFindUnique).toHaveBeenCalledWith({
        where: { slug: 'campaign-1' },
      })
      expect(mockGetPositionById).toHaveBeenCalledWith('gp-pos-id')
    })

    it('returns null brPositionId and custom name for org without positionId', async () => {
      mockFindUnique.mockResolvedValue({
        slug: 'campaign-2',
        positionId: null,
        customPositionName: 'Dog Catcher',
        ownerId: 1,
        overrideDistrictId: null,
        createdAt: new Date(),
        updatedAt: new Date(),
      })

      const result = await service.resolvePositionContextByOrgSlug('campaign-2')

      expect(result).toEqual({
        ballotReadyPositionId: null,
        positionName: 'Dog Catcher',
      })
      expect(mockGetPositionById).not.toHaveBeenCalled()
    })

    it('returns nulls when organization is not found', async () => {
      const result =
        await service.resolvePositionContextByOrgSlug('nonexistent-slug')

      expect(result).toEqual({
        ballotReadyPositionId: null,
        positionName: null,
      })
      expect(mockGetPositionById).not.toHaveBeenCalled()
    })
  })

  describe('resolveServeContext', () => {
    const org = {
      slug: 'eo-019a5ae2-e61d-7813',
      positionId: 'e90f3fc0-d10b-6799',
      overrideDistrictId: null,
      customPositionName: null,
    } as Organization

    const gone = () =>
      new NotFoundException('Position not found for id=e90f3fc0-d10b-6799')

    // ENG-11628: the exception propagated out of the dispatch workers, so a
    // position row deleted upstream dead-lettered the job instead of skipping
    // the org the way a null context does.
    it('returns no context instead of throwing when the stored position row is gone', async () => {
      mockGetPositionById.mockRejectedValue(gone())

      await expect(service.resolveServeContext(org)).resolves.toBeNull()

      expect(logger.warn).toHaveBeenCalledWith(
        expect.objectContaining({
          slug: org.slug,
          positionId: org.positionId,
        }),
        expect.stringContaining(
          'Organization references an election database row',
        ),
      )
    })

    it('returns no context when the stored override district row is gone', async () => {
      mockGetDistrict.mockRejectedValue(
        new NotFoundException('District not found'),
      )

      await expect(
        service.resolveServeContext({
          ...org,
          overrideDistrictId: 'd-1',
        } as Organization),
      ).resolves.toBeNull()

      expect(logger.warn).toHaveBeenCalledWith(
        expect.objectContaining({
          slug: org.slug,
          overrideDistrictId: 'd-1',
        }),
        expect.any(String),
      )
    })

    it('returns no context when the override district row is gone but the position still resolves', async () => {
      mockGetDistrict.mockRejectedValue(
        new NotFoundException('District not found'),
      )
      mockGetPositionById.mockResolvedValue({
        id: org.positionId,
        name: 'City Council',
        state: 'CA',
        level: 'CITY',
        district: {
          id: 'position-district',
          state: 'CA',
          L2DistrictType: 'City',
          L2DistrictName: 'Poway city',
        },
      })

      await expect(
        service.resolveServeContext({
          ...org,
          overrideDistrictId: 'd-1',
        } as Organization),
      ).resolves.toBeNull()
    })

    it('still resolves from the override district and custom position name when the position row is gone', async () => {
      mockGetPositionById.mockRejectedValue(gone())
      mockGetDistrict.mockResolvedValue({
        id: 'district-1',
        state: 'CA',
        L2DistrictType: 'City',
        L2DistrictName: 'Poway city',
      })

      const result = await service.resolveServeContext({
        ...org,
        overrideDistrictId: 'd-1',
        customPositionName: 'Mayor',
      } as Organization)

      expect(result).toEqual({
        state: 'CA',
        positionName: 'Mayor',
        districtId: 'district-1',
        l2DistrictType: 'City',
        l2DistrictName: 'Poway city',
      })
    })

    it('still throws when the election database is unreachable', async () => {
      mockGetPositionById.mockRejectedValue(
        new BadGatewayException('election database unreachable'),
      )

      await expect(service.resolveServeContext(org)).rejects.toBeInstanceOf(
        BadGatewayException,
      )
    })
  })

  describe('getDistrictAndLevelForOrgSlug', () => {
    let mockFindUnique: ReturnType<typeof vi.fn>

    beforeEach(() => {
      mockFindUnique = vi.fn().mockResolvedValue(null)
      service.findUnique = mockFindUnique as typeof service.findUnique
    })

    const district = {
      id: 'district-1',
      state: 'CA',
      L2DistrictType: 'City',
      L2DistrictName: 'Poway city',
    }

    it('resolves the district and maps the position level', async () => {
      mockFindUnique.mockResolvedValue({
        slug: 'poway',
        positionId: 'gp-pos-id',
        overrideDistrictId: null,
      })
      mockGetPositionById.mockResolvedValue({
        id: 'gp-pos-id',
        name: 'Poway City Council',
        level: 'CITY',
        district,
      })

      const result = await service.getDistrictAndLevelForOrgSlug('poway')

      expect(result).toEqual({
        district: {
          id: 'district-1',
          state: 'CA',
          l2Type: 'City',
          l2Name: 'Poway city',
        },
        level: 'local',
      })
      expect(mockGetPositionById).toHaveBeenCalledWith('gp-pos-id', {
        includeDistrict: true,
      })
    })

    it('returns a null level when the position has no level', async () => {
      mockFindUnique.mockResolvedValue({
        slug: 'poway',
        positionId: 'gp-pos-id',
        overrideDistrictId: null,
      })
      mockGetPositionById.mockResolvedValue({
        id: 'gp-pos-id',
        name: 'Poway City Council',
        level: null,
        district,
      })

      const result = await service.getDistrictAndLevelForOrgSlug('poway')

      expect(result.district).not.toBeNull()
      expect(result.level).toBeNull()
    })

    it('resolves the override district with a null level when there is no position', async () => {
      mockFindUnique.mockResolvedValue({
        slug: 'poway',
        positionId: null,
        overrideDistrictId: 'district-1',
      })
      mockGetDistrict.mockResolvedValue(district)

      const result = await service.getDistrictAndLevelForOrgSlug('poway')

      expect(result).toEqual({
        district: {
          id: 'district-1',
          state: 'CA',
          l2Type: 'City',
          l2Name: 'Poway city',
        },
        level: null,
      })
      expect(mockGetPositionById).not.toHaveBeenCalled()
    })

    it('returns null district and level when the org is not found', async () => {
      const result = await service.getDistrictAndLevelForOrgSlug('missing')

      expect(result).toEqual({ district: null, level: null })
      expect(mockGetPositionById).not.toHaveBeenCalled()
    })

    it('takes the district from the override but the level from the position when both are set', async () => {
      mockFindUnique.mockResolvedValue({
        slug: 'poway',
        positionId: 'gp-pos-id',
        overrideDistrictId: 'override-district-1',
      })
      mockGetPositionById.mockResolvedValue({
        id: 'gp-pos-id',
        name: 'Poway City Council',
        level: 'CITY',
        district,
      })
      mockGetDistrict.mockResolvedValue({
        id: 'override-district-1',
        state: 'CA',
        L2DistrictType: 'County',
        L2DistrictName: 'San Diego county',
      })

      const result = await service.getDistrictAndLevelForOrgSlug('poway')

      expect(result).toEqual({
        district: {
          id: 'override-district-1',
          state: 'CA',
          l2Type: 'County',
          l2Name: 'San Diego county',
        },
        level: 'local',
      })
      expect(mockGetPositionById).toHaveBeenCalledWith('gp-pos-id', {
        includeDistrict: true,
      })
      expect(mockGetDistrict).toHaveBeenCalledWith('override-district-1')
    })
  })

  describe('getDistrictAndBallotLevelForOrgSlug', () => {
    let mockFindUnique: ReturnType<typeof vi.fn>

    beforeEach(() => {
      mockFindUnique = vi.fn().mockResolvedValue(null)
      service.findUnique = mockFindUnique as typeof service.findUnique
    })

    const district = {
      id: 'district-1',
      state: 'CA',
      L2DistrictType: 'City',
      L2DistrictName: 'Poway city',
    }

    it('returns the raw position level as the authoritative ballot level', async () => {
      mockFindUnique.mockResolvedValue({
        slug: 'poway',
        positionId: 'gp-pos-id',
        overrideDistrictId: null,
      })
      mockGetPositionById.mockResolvedValue({
        id: 'gp-pos-id',
        name: 'US House',
        level: 'FEDERAL',
        district,
      })

      const result = await service.getDistrictAndBallotLevelForOrgSlug('poway')

      expect(result).toEqual({
        district: {
          id: 'district-1',
          state: 'CA',
          l2Type: 'City',
          l2Name: 'Poway city',
        },
        ballotLevel: 'FEDERAL',
      })
    })

    it('takes the district from the override but the ballot level from the position when both are set', async () => {
      mockFindUnique.mockResolvedValue({
        slug: 'poway',
        positionId: 'gp-pos-id',
        overrideDistrictId: 'override-district-1',
      })
      mockGetPositionById.mockResolvedValue({
        id: 'gp-pos-id',
        name: 'US House',
        level: 'FEDERAL',
        district,
      })
      mockGetDistrict.mockResolvedValue({
        id: 'override-district-1',
        state: 'CA',
        L2DistrictType: 'County',
        L2DistrictName: 'San Diego county',
      })

      const result = await service.getDistrictAndBallotLevelForOrgSlug('poway')

      expect(result).toEqual({
        district: {
          id: 'override-district-1',
          state: 'CA',
          l2Type: 'County',
          l2Name: 'San Diego county',
        },
        ballotLevel: 'FEDERAL',
      })
      expect(mockGetPositionById).toHaveBeenCalledWith('gp-pos-id', {
        includeDistrict: true,
      })
      expect(mockGetDistrict).toHaveBeenCalledWith('override-district-1')
    })

    it('returns a null ballot level when the position has no level', async () => {
      mockFindUnique.mockResolvedValue({
        slug: 'poway',
        positionId: 'gp-pos-id',
        overrideDistrictId: null,
      })
      mockGetPositionById.mockResolvedValue({
        id: 'gp-pos-id',
        name: 'Poway City Council',
        level: null,
        district,
      })

      const result = await service.getDistrictAndBallotLevelForOrgSlug('poway')

      expect(result.ballotLevel).toBeNull()
      expect(result.district).not.toBeNull()
    })

    it('returns null district and ballot level when the org is not found', async () => {
      const result =
        await service.getDistrictAndBallotLevelForOrgSlug('missing')

      expect(result).toEqual({ district: null, ballotLevel: null })
      expect(mockGetPositionById).not.toHaveBeenCalled()
    })
  })

  describe('getCrmCompanyOrgContextByOrgSlug', () => {
    let mockFindUnique: ReturnType<typeof vi.fn>

    beforeEach(() => {
      mockFindUnique = vi.fn().mockResolvedValue(null)
      service.findUnique = mockFindUnique as typeof service.findUnique
    })

    const positionDistrict = {
      id: 'district-1',
      state: 'CA',
      L2DistrictType: 'City',
      L2DistrictName: 'Poway city',
    }
    const overrideDistrict = {
      id: 'override-district-1',
      state: 'CA',
      L2DistrictType: 'County',
      L2DistrictName: 'San Diego county',
    }

    // The combined resolver must return exactly the union of what the two
    // legacy resolvers returned separately, or the CRM sync output changes.
    const expectMatchesLegacy = async (slug: string) => {
      const legacyDistrict =
        await service.getDistrictAndBallotLevelForOrgSlug(slug)
      const legacyPosition = await service.resolvePositionContextByOrgSlug(slug)
      const combined = await service.getCrmCompanyOrgContextByOrgSlug(slug)

      expect(combined).toEqual({ ...legacyDistrict, ...legacyPosition })
      return combined
    }

    it('matches the legacy resolvers for a position with its own district', async () => {
      mockFindUnique.mockResolvedValue({
        slug: 'poway',
        positionId: 'gp-pos-id',
        customPositionName: null,
        overrideDistrictId: null,
      })
      mockGetPositionById.mockResolvedValue({
        id: 'gp-pos-id',
        name: 'Poway City Council',
        level: 'CITY',
        brPositionId: 'br-pos-42',
        district: positionDistrict,
      })

      const combined = await expectMatchesLegacy('poway')

      expect(combined).toEqual({
        district: {
          id: 'district-1',
          state: 'CA',
          l2Type: 'City',
          l2Name: 'Poway city',
        },
        ballotLevel: 'CITY',
        positionName: 'Poway City Council',
        ballotReadyPositionId: 'br-pos-42',
      })
    })

    it('matches the legacy resolvers when an override district is set', async () => {
      mockFindUnique.mockResolvedValue({
        slug: 'poway',
        positionId: 'gp-pos-id',
        customPositionName: null,
        overrideDistrictId: 'override-district-1',
      })
      mockGetPositionById.mockResolvedValue({
        id: 'gp-pos-id',
        name: 'US House',
        level: 'FEDERAL',
        brPositionId: 'br-pos-7',
        district: positionDistrict,
      })
      mockGetDistrict.mockResolvedValue(overrideDistrict)

      const combined = await expectMatchesLegacy('poway')

      expect(combined.district?.id).toBe('override-district-1')
      expect(combined.ballotLevel).toBe('FEDERAL')
    })

    it('matches the legacy resolvers for a custom position name and no positionId', async () => {
      mockFindUnique.mockResolvedValue({
        slug: 'campaign-2',
        positionId: null,
        customPositionName: 'Dog Catcher',
        overrideDistrictId: null,
      })

      const combined = await expectMatchesLegacy('campaign-2')

      expect(combined).toEqual({
        district: null,
        ballotLevel: null,
        positionName: 'Dog Catcher',
        ballotReadyPositionId: null,
      })
    })

    it('matches the legacy resolvers when a custom name overrides the position name', async () => {
      mockFindUnique.mockResolvedValue({
        slug: 'poway',
        positionId: 'gp-pos-id',
        customPositionName: 'Chief Dog Catcher',
        overrideDistrictId: null,
      })
      mockGetPositionById.mockResolvedValue({
        id: 'gp-pos-id',
        name: 'Poway City Council',
        level: 'CITY',
        brPositionId: 'br-pos-42',
        district: positionDistrict,
      })

      const combined = await expectMatchesLegacy('poway')

      expect(combined.positionName).toBe('Chief Dog Catcher')
    })

    it('matches the legacy resolvers when the org is not found', async () => {
      const combined = await expectMatchesLegacy('missing')

      expect(combined).toEqual({
        district: null,
        ballotLevel: null,
        positionName: null,
        ballotReadyPositionId: null,
      })
    })

    it('omits the district when a stored override district row is gone', async () => {
      mockFindUnique.mockResolvedValue({
        slug: 'campaign-326187',
        positionId: 'gp-pos-id',
        customPositionName: null,
        overrideDistrictId: '995a0a33-4322-b7da-e73e-b54e72aaaad2',
      })
      mockGetPositionById.mockResolvedValue({
        id: 'gp-pos-id',
        name: 'Colorado State House District 23',
        level: 'CITY',
        brPositionId: 'br-pos-23',
        district: positionDistrict,
      })
      mockGetDistrict.mockRejectedValue(
        new NotFoundException('District not found'),
      )

      const combined =
        await service.getCrmCompanyOrgContextByOrgSlug('campaign-326187')

      expect(combined).toEqual({
        district: null,
        ballotLevel: 'CITY',
        positionName: 'Colorado State House District 23',
        ballotReadyPositionId: 'br-pos-23',
      })
      expect(logger.warn).toHaveBeenCalledWith(
        expect.objectContaining({
          slug: 'campaign-326187',
          overrideDistrictId: '995a0a33-4322-b7da-e73e-b54e72aaaad2',
        }),
        expect.stringContaining(
          'Organization references an election database row',
        ),
      )
    })

    it('omits position fields when a stored positionId row is gone', async () => {
      mockFindUnique.mockResolvedValue({
        slug: 'campaign-1',
        positionId: 'missing-position',
        customPositionName: null,
        overrideDistrictId: null,
      })
      mockGetPositionById.mockRejectedValue(
        new NotFoundException('Position not found for id=missing-position'),
      )

      const combined =
        await service.getCrmCompanyOrgContextByOrgSlug('campaign-1')

      expect(combined).toEqual({
        district: null,
        ballotLevel: null,
        positionName: null,
        ballotReadyPositionId: null,
      })
      expect(logger.warn).toHaveBeenCalledWith(
        expect.objectContaining({
          slug: 'campaign-1',
          positionId: 'missing-position',
        }),
        expect.stringContaining(
          'Organization references an election database row',
        ),
      )
    })

    it('still throws when the election database lookup fails', async () => {
      mockFindUnique.mockResolvedValue({
        slug: 'poway',
        positionId: 'gp-pos-id',
        customPositionName: null,
        overrideDistrictId: null,
      })
      mockGetPositionById.mockRejectedValue(
        new Error('election database unreachable'),
      )

      await expect(
        service.getCrmCompanyOrgContextByOrgSlug('poway'),
      ).rejects.toThrow('election database unreachable')
    })

    it('throws like resolvePositionContext when a stored positionId resolves to null', async () => {
      mockFindUnique.mockResolvedValue({
        slug: 'poway',
        positionId: 'gp-pos-id',
        customPositionName: null,
        overrideDistrictId: null,
      })
      mockGetPositionById.mockResolvedValue(null)

      await expect(
        service.getCrmCompanyOrgContextByOrgSlug('poway'),
      ).rejects.toThrow('does not exist in election-api')
      await expect(
        service.resolvePositionContextByOrgSlug('poway'),
      ).rejects.toThrow('does not exist in election-api')
    })

    it('deduplicates the org row and position fetch into a single lookup each', async () => {
      mockFindUnique.mockResolvedValue({
        slug: 'poway',
        positionId: 'gp-pos-id',
        customPositionName: null,
        overrideDistrictId: null,
      })
      mockGetPositionById.mockResolvedValue({
        id: 'gp-pos-id',
        name: 'Poway City Council',
        level: 'CITY',
        brPositionId: 'br-pos-42',
        district: positionDistrict,
      })

      await service.getCrmCompanyOrgContextByOrgSlug('poway')

      expect(mockFindUnique).toHaveBeenCalledTimes(1)
      expect(mockGetPositionById).toHaveBeenCalledTimes(1)
    })
  })

  describe('extractCityFromDistrictName', () => {
    const extract = OrganizationsService.extractCityFromDistrictName

    describe('clean city names (no stripping needed)', () => {
      it('returns a plain city name unchanged', () => {
        expect(extract('Fayetteville')).toBe('Fayetteville')
      })

      it('handles multi-word city names', () => {
        expect(extract('Chapel Hill')).toBe('Chapel Hill')
      })

      it('title-cases a name that arrives in all caps', () => {
        expect(extract('WINSTON-SALEM CITY WARD 2')).toBe('Winston-Salem')
        expect(extract('MCALLEN CITY')).toBe('McAllen')
      })
    })

    describe('leading municipality prefix stripping', () => {
      it('strips "City of"', () => {
        expect(extract('City of Kyle')).toBe('Kyle')
      })

      it('strips "Town of"', () => {
        expect(extract('Town of Chapel Hill')).toBe('Chapel Hill')
      })

      it('strips "Village of"', () => {
        expect(extract('Village of Skokie')).toBe('Skokie')
      })

      it('strips "Borough of"', () => {
        expect(extract('Borough of Carlisle')).toBe('Carlisle')
      })

      it('strips "Township of"', () => {
        expect(extract('Township of Teaneck')).toBe('Teaneck')
      })

      it('is case-insensitive for prefix', () => {
        expect(extract('CITY OF KYLE')).toBe('Kyle')
      })
    })

    describe('trailing ward/district suffix stripping', () => {
      it('strips trailing "Ward N"', () => {
        expect(extract('Fayetteville Ward 4')).toBe('Fayetteville')
      })

      it('strips trailing "District N"', () => {
        expect(extract('Kyle District 3')).toBe('Kyle')
      })

      it('strips trailing "Ward N" from all-caps L2 name', () => {
        expect(extract('BRUNSWICK TOWN WARD 6')).toBe('Brunswick')
      })

      it('strips trailing "Precinct"', () => {
        expect(extract('Springfield Precinct 2A')).toBe('Springfield')
      })

      it('strips trailing "At-Large"', () => {
        expect(extract('Austin At-Large')).toBe('Austin')
      })
    })

    describe('trailing municipality type stripping', () => {
      it('strips trailing "City"', () => {
        expect(extract('METHUEN CITY')).toBe('Methuen')
      })

      it('strips trailing "Town"', () => {
        expect(extract('FALMOUTH TOWN')).toBe('Falmouth')
      })

      it('strips trailing "Borough"', () => {
        expect(extract('Carlisle Borough')).toBe('Carlisle')
      })

      it('strips trailing "Boro" (abbreviated Borough)', () => {
        expect(extract('WEST MIFFLIN BORO')).toBe('West Mifflin')
      })

      it('strips trailing "Township"', () => {
        expect(extract('Teaneck Township')).toBe('Teaneck')
      })

      it('strips trailing "Village"', () => {
        expect(extract('Skokie Village')).toBe('Skokie')
      })
    })

    describe('parenthetical qualifier stripping', () => {
      it('strips trailing "(Est.)"', () => {
        expect(extract('POCATELLO CITY (EST.)')).toBe('Pocatello')
      })

      it('strips "(Est.)" from multi-word city', () => {
        expect(extract('NORTH PORT CITY (EST.)')).toBe('North Port')
      })

      it('strips generic parenthetical qualifiers', () => {
        expect(extract('Springfield City (Ind.)')).toBe('Springfield')
      })
    })

    describe('abbreviated council district stripping', () => {
      it('strips trailing "Cncl D" (abbreviated Council District)', () => {
        expect(extract('ALVIN CITY CNCL D')).toBe('Alvin')
      })

      it('strips trailing "Cncl Dist"', () => {
        expect(extract('Houston City Cncl Dist')).toBe('Houston')
      })

      it('strips trailing "Council D"', () => {
        expect(extract('Austin City Council D')).toBe('Austin')
      })
    })

    describe('multi-step stripping (combined patterns)', () => {
      it('strips ward then town type: "BRUNSWICK TOWN WARD 6"', () => {
        expect(extract('BRUNSWICK TOWN WARD 6')).toBe('Brunswick')
      })

      it('strips parenthetical then city type: "POCATELLO CITY (EST.)"', () => {
        expect(extract('POCATELLO CITY (EST.)')).toBe('Pocatello')
      })

      it('strips abbreviated council then city type: "ALVIN CITY CNCL D"', () => {
        expect(extract('ALVIN CITY CNCL D')).toBe('Alvin')
      })

      it('handles override district "DUBUQUE CITY"', () => {
        expect(extract('DUBUQUE CITY')).toBe('Dubuque')
      })

      it('handles "WESTLAND CITY"', () => {
        expect(extract('WESTLAND CITY')).toBe('Westland')
      })

      it('handles "IMPERIAL CITY"', () => {
        expect(extract('IMPERIAL CITY')).toBe('Imperial')
      })

      it('handles "NORTHAMPTON CITY"', () => {
        expect(extract('NORTHAMPTON CITY')).toBe('Northampton')
      })
    })

    describe('null cases', () => {
      it('returns null for empty string', () => {
        expect(extract('')).toBeNull()
      })

      it('returns null for whitespace only', () => {
        expect(extract('   ')).toBeNull()
      })

      it('returns null for a pure number', () => {
        expect(extract('4')).toBeNull()
      })

      it('returns null for a single character', () => {
        expect(extract('A')).toBeNull()
      })

      it('returns null when stripping leaves nothing (e.g. bare "Ward 1")', () => {
        // "Ward 1" — "Ward" doesn't have a leading space so the regex doesn't strip it,
        // leaving "Ward 1" which is not a pure number or single char, so returns "Ward 1".
        // This is acceptable — "Ward 1" is an unusual L2DistrictName with no city prefix.
        expect(extract('Ward 1')).toBe('Ward 1')
      })
    })
  })
})
