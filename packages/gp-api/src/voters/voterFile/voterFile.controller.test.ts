import { NotFoundException } from '@nestjs/common'
import { FastifyReply } from 'fastify'
import { Campaign, Organization } from '../../generated/prisma'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { GetVoterFileSchema } from './schemas/GetVoterFile.schema'
import { VoterFileController } from './voterFile.controller'
import { createMockLogger } from '@/shared/test-utils/mockLogger.util'

describe('VoterFileController', () => {
  let controller: VoterFileController
  let mockVoterFileService: {
    getCount: ReturnType<typeof vi.fn>
    streamCsv: ReturnType<typeof vi.fn>
  }
  let mockOrganizationsService: {
    findFirstOrThrow: ReturnType<typeof vi.fn>
  }

  const baseOrg = { slug: 'campaign-1' } as Organization

  beforeEach(() => {
    mockVoterFileService = {
      getCount: vi.fn().mockResolvedValue(42),
      streamCsv: vi.fn().mockResolvedValue(undefined),
    }
    mockOrganizationsService = {
      findFirstOrThrow: vi.fn().mockResolvedValue(baseOrg),
    }

    controller = new VoterFileController(
      mockVoterFileService as never,
      {} as never,
      // Only reached when a request carries a boundary; these cases don't.
      { resolveGeoMemberIds: vi.fn() } as never,
      mockOrganizationsService as never,
      // Resolves PriorityResultsService lazily for a priority's unreached area.
      {} as never,
      createMockLogger(),
    )
  })

  describe('getVoterFile', () => {
    const campaign = {
      id: 1,
      slug: 'campaign-1',
      organizationSlug: 'campaign-1',
    } as Campaign
    const makeRes = () => ({ send: vi.fn() }) as unknown as FastifyReply

    it('404s when the request resolves no campaign', async () => {
      await expect(
        controller.getVoterFile(
          undefined as never,
          { type: 'full' } as GetVoterFileSchema,
          makeRes(),
        ),
      ).rejects.toThrow(NotFoundException)
    })

    it('sends the people-api count on countOnly', async () => {
      const res = makeRes()

      await controller.getVoterFile(
        campaign,
        { type: 'full', countOnly: true } as GetVoterFileSchema,
        res,
      )

      expect(mockVoterFileService.getCount).toHaveBeenCalledWith(baseOrg, {
        type: 'full',
        countOnly: true,
      })
      expect(res.send).toHaveBeenCalledWith(42)
    })

    it('streams the CSV when countOnly is not set', async () => {
      const res = makeRes()

      await controller.getVoterFile(
        campaign,
        { type: 'sms' } as GetVoterFileSchema,
        res,
      )

      expect(mockVoterFileService.streamCsv).toHaveBeenCalledWith(
        baseOrg,
        { type: 'sms' },
        res,
      )
      expect(res.send).not.toHaveBeenCalled()
    })
  })
})
