import { NotFoundException } from '@nestjs/common'
import { Test, TestingModule } from '@nestjs/testing'
import { subDays } from 'date-fns'
import { PinoLogger } from 'nestjs-pino'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { TcrComplianceStatus } from '../../../generated/prisma'
import { PrismaService } from '@/prisma/prisma.service'
import { createMockLogger } from '@/shared/test-utils/mockLogger.util'
import { PeerlyCvVerificationStatus } from '../../../vendors/peerly/peerly.types'
import {
  PEERLY_PROFILE_STATUS_FINALIZED,
  PEERLY_PROFILE_STATUS_PENDING,
  PEERLY_PROFILE_STATUS_WAITING_TO_FINALIZE,
} from '../../../vendors/peerly/services/peerly.const'
import { PeerlyIdentityService } from '../../../vendors/peerly/services/peerlyIdentity.service'
import { PeerlyApiException } from '../../../vendors/peerly/utils/peerlyApiError.util'
import { CampaignTcrComplianceService } from './campaignTcrCompliance.service'
import { CvStatusPollService } from './cvStatusPoll.service'
import * as sleepUtil from '@/shared/util/sleep.util'

const scanRecord = (
  id: string,
  campaignId: number,
  overrides: object = {},
) => ({
  id,
  campaignId,
  status: TcrComplianceStatus.submitted,
  peerlyIdentityId: `ident-${campaignId}`,
  pinDeliveryMethod: null,
  pinSentDetectedAt: null,
  peerlyCvStatus: null,
  peerlyCvStatusChangedAt: null,
  peerlyProfileStatus: null,
  peerlyProfileStatusChangedAt: null,
  cvInReviewEscalatedAt: null,
  finalizeStalledEscalatedAt: null,
  profileStalledAlertedAt: null,
  updatedAt: subDays(new Date(), 1),
  campaign: {
    id: campaignId,
    isPro: true,
    user: { id: campaignId + 5000 },
    data: {},
  },
  ...overrides,
})

describe('CvStatusPollService', () => {
  let service: CvStatusPollService
  let mockModel: {
    findMany: ReturnType<typeof vi.fn>
    update: ReturnType<typeof vi.fn>
  }
  let mockPeerly: {
    retrieveCampaignVerifyDetails: ReturnType<typeof vi.fn>
    getIdentityProfile: ReturnType<typeof vi.fn>
    reportBackgroundReadPassFailures: ReturnType<typeof vi.fn>
  }
  let mockTcr: { applyCvDetection: ReturnType<typeof vi.fn> }

  beforeEach(async () => {
    // The scan sleeps RETRIEVE_CV_SPACING_MS (1 minute in prod) between records;
    // real timers would hang every multi-record test.
    vi.spyOn(sleepUtil, 'sleep').mockResolvedValue(undefined)
    mockModel = {
      findMany: vi.fn().mockResolvedValue([]),
      update: vi.fn().mockResolvedValue({}),
    }
    mockPeerly = {
      retrieveCampaignVerifyDetails: vi
        .fn()
        .mockResolvedValue({ status: null, pinDelivery: null }),
      getIdentityProfile: vi.fn().mockResolvedValue(null),
      reportBackgroundReadPassFailures: vi.fn(),
    }
    mockTcr = { applyCvDetection: vi.fn().mockResolvedValue(undefined) }

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        { provide: PrismaService, useValue: { tcrCompliance: mockModel } },
        { provide: PeerlyIdentityService, useValue: mockPeerly },
        { provide: CampaignTcrComplianceService, useValue: mockTcr },
        { provide: PinoLogger, useValue: createMockLogger() },
        CvStatusPollService,
      ],
    }).compile()

    service = module.get(CvStatusPollService)
  })

  describe('runScan — CV pass', () => {
    it('polls only pre-VERIFIED, non-terminal, Pro, identity-bearing records', async () => {
      await service.runScan('slot')

      const [cvCall] = mockModel.findMany.mock.calls[0] as [
        {
          where: {
            peerlyIdentityId: object
            status: object
            OR: object[]
            campaign: { isPro: boolean }
          }
          orderBy: object
        },
      ]
      expect(cvCall.where.peerlyIdentityId).toEqual({ not: null })
      expect(cvCall.where.status).toEqual({
        in: [TcrComplianceStatus.submitted, TcrComplianceStatus.pending],
      })
      expect(cvCall.where.OR).toEqual([
        { peerlyCvStatus: null },
        {
          peerlyCvStatus: {
            in: [
              PeerlyCvVerificationStatus.REQUESTED,
              PeerlyCvVerificationStatus.IN_REVIEW,
              PeerlyCvVerificationStatus.APPROVED,
            ],
          },
        },
      ])
      expect(cvCall.where.campaign.isPro).toBe(true)
      // Oldest-touched first — the per-scan cap drops the tail, not the head.
      expect(cvCall.orderBy).toEqual({ updatedAt: 'asc' })
    })

    it('reads retrieve_cv once per record with Slack alerts suppressed', async () => {
      const a = scanRecord('tcr-a', 1)
      const b = scanRecord('tcr-b', 2)
      mockModel.findMany.mockResolvedValueOnce([a, b])

      await service.runScan('slot')

      expect(mockPeerly.retrieveCampaignVerifyDetails).toHaveBeenCalledTimes(2)
      expect(mockPeerly.retrieveCampaignVerifyDetails).toHaveBeenCalledWith(
        'ident-1',
        a.campaign,
        { backgroundRead: true },
      )
    })

    it('feeds the observation into applyCvDetection', async () => {
      const record = scanRecord('tcr-a', 1)
      mockModel.findMany.mockResolvedValueOnce([record])
      const details = {
        status: PeerlyCvVerificationStatus.APPROVED,
        pinDelivery: { method: 'text', destination: '3125550000' },
      }
      mockPeerly.retrieveCampaignVerifyDetails.mockResolvedValueOnce(details)

      await service.runScan('slot')

      expect(mockTcr.applyCvDetection).toHaveBeenCalledExactlyOnceWith(
        record,
        record.campaign,
        details,
      )
    })

    it('stamps status + changedAt on first observation (null → REQUESTED)', async () => {
      const record = scanRecord('tcr-a', 1)
      mockModel.findMany.mockResolvedValueOnce([record])
      mockPeerly.retrieveCampaignVerifyDetails.mockResolvedValueOnce({
        status: PeerlyCvVerificationStatus.REQUESTED,
        pinDelivery: null,
      })

      await service.runScan('slot')

      expect(mockModel.update).toHaveBeenCalledWith({
        where: { id: 'tcr-a' },
        data: {
          peerlyCvStatus: PeerlyCvVerificationStatus.REQUESTED,
          peerlyCvStatusChangedAt: expect.any(Date),
        },
      })
    })

    it('does not touch the row on a repeat observation', async () => {
      const record = scanRecord('tcr-a', 1, {
        peerlyCvStatus: PeerlyCvVerificationStatus.REQUESTED,
      })
      mockModel.findMany.mockResolvedValueOnce([record])
      mockPeerly.retrieveCampaignVerifyDetails.mockResolvedValueOnce({
        status: PeerlyCvVerificationStatus.REQUESTED,
        pinDelivery: null,
      })

      await service.runScan('slot')

      expect(mockModel.update).not.toHaveBeenCalled()
    })

    it('does not erase an observed CV status when Peerly returns no CV request', async () => {
      const record = scanRecord('tcr-a', 1, {
        peerlyCvStatus: PeerlyCvVerificationStatus.REQUESTED,
      })
      mockModel.findMany.mockResolvedValueOnce([record])
      mockPeerly.retrieveCampaignVerifyDetails.mockResolvedValueOnce({
        status: null,
        pinDelivery: null,
      })

      await service.runScan('slot')

      expect(mockModel.update).not.toHaveBeenCalled()
    })

    it('clears cvInReviewEscalatedAt when the record leaves IN_REVIEW', async () => {
      const record = scanRecord('tcr-a', 1, {
        peerlyCvStatus: PeerlyCvVerificationStatus.IN_REVIEW,
        cvInReviewEscalatedAt: subDays(new Date(), 2),
      })
      mockModel.findMany.mockResolvedValueOnce([record])
      mockPeerly.retrieveCampaignVerifyDetails.mockResolvedValueOnce({
        status: PeerlyCvVerificationStatus.APPROVED,
        pinDelivery: null,
      })

      await service.runScan('slot')

      expect(mockModel.update).toHaveBeenCalledWith({
        where: { id: 'tcr-a' },
        data: {
          peerlyCvStatus: PeerlyCvVerificationStatus.APPROVED,
          peerlyCvStatusChangedAt: expect.any(Date),
          cvInReviewEscalatedAt: null,
        },
      })
    })

    it('reads the profile in the same pass when the CV reaches VERIFIED', async () => {
      const record = scanRecord('tcr-a', 1, {
        peerlyCvStatus: PeerlyCvVerificationStatus.APPROVED,
      })
      mockModel.findMany.mockResolvedValueOnce([record])
      mockPeerly.retrieveCampaignVerifyDetails.mockResolvedValueOnce({
        status: PeerlyCvVerificationStatus.VERIFIED,
        pinDelivery: null,
      })
      mockPeerly.getIdentityProfile.mockResolvedValueOnce({
        profile: { status: PEERLY_PROFILE_STATUS_PENDING },
      })

      await service.runScan('slot')

      expect(mockPeerly.getIdentityProfile).toHaveBeenCalledWith(
        'ident-1',
        record.campaign,
        { backgroundRead: true },
      )
      expect(mockModel.update).toHaveBeenCalledWith({
        where: { id: 'tcr-a' },
        data: {
          peerlyProfileStatus: PEERLY_PROFILE_STATUS_PENDING,
          peerlyProfileStatusChangedAt: expect.any(Date),
        },
      })
    })

    it('does not read the profile for a non-VERIFIED CV status', async () => {
      const record = scanRecord('tcr-a', 1)
      mockModel.findMany.mockResolvedValueOnce([record])
      mockPeerly.retrieveCampaignVerifyDetails.mockResolvedValueOnce({
        status: PeerlyCvVerificationStatus.IN_REVIEW,
        pinDelivery: null,
      })

      await service.runScan('slot')

      expect(mockPeerly.getIdentityProfile).not.toHaveBeenCalled()
    })

    it("one record's Peerly error does not stop the next record's poll", async () => {
      const a = scanRecord('tcr-a', 1)
      const b = scanRecord('tcr-b', 2)
      mockModel.findMany.mockResolvedValueOnce([a, b])
      mockPeerly.retrieveCampaignVerifyDetails
        .mockRejectedValueOnce(new Error('peerly down'))
        .mockResolvedValueOnce({
          status: PeerlyCvVerificationStatus.REQUESTED,
          pinDelivery: null,
        })

      await service.runScan('slot')

      expect(mockModel.update).toHaveBeenCalledExactlyOnceWith({
        where: { id: 'tcr-b' },
        data: {
          peerlyCvStatus: PeerlyCvVerificationStatus.REQUESTED,
          peerlyCvStatusChangedAt: expect.any(Date),
        },
      })
    })

    it('skips the status persist when detection fails so the record retries next scan', async () => {
      const record = scanRecord('tcr-a', 1)
      mockModel.findMany.mockResolvedValueOnce([record])
      mockPeerly.retrieveCampaignVerifyDetails.mockResolvedValueOnce({
        status: PeerlyCvVerificationStatus.REQUESTED,
        pinDelivery: null,
      })
      mockTcr.applyCvDetection.mockRejectedValueOnce(new Error('segment down'))

      await service.runScan('slot')

      expect(mockModel.update).not.toHaveBeenCalled()
    })

    it('throws between records once shutdown aborts the signal', async () => {
      mockModel.findMany.mockResolvedValueOnce([
        scanRecord('tcr-a', 1),
        scanRecord('tcr-b', 2),
      ])
      const shutdown = new AbortController()
      mockPeerly.retrieveCampaignVerifyDetails.mockImplementationOnce(
        async () => {
          shutdown.abort()
          return { status: null, pinDelivery: null }
        },
      )

      await expect(service.runScan('slot', shutdown.signal)).rejects.toThrow(
        'Stopped for shutdown',
      )

      expect(mockPeerly.retrieveCampaignVerifyDetails).toHaveBeenCalledTimes(1)
      // The profile pass never starts either.
      expect(mockModel.findMany).toHaveBeenCalledTimes(1)
    })

    it('caps a runaway backlog at 300 polled records per scan', async () => {
      const records = Array.from({ length: 301 }, (_, i) =>
        scanRecord(`tcr-${i}`, i),
      )
      mockModel.findMany.mockResolvedValueOnce(records)

      await service.runScan('slot')

      expect(mockPeerly.retrieveCampaignVerifyDetails).toHaveBeenCalledTimes(
        300,
      )
    })
  })

  describe('runFreshScan', () => {
    it('polls only fresh, undetected submissions', async () => {
      await service.runFreshScan('slot')

      const [freshCall] = mockModel.findMany.mock.calls[0] as [
        {
          where: {
            peerlyIdentityId: object
            pinSentDetectedAt: null
            peerlySubmissionStartedAt: { gte: Date }
            status: object
            OR: object[]
            campaign: { isPro: boolean }
          }
        },
      ]
      expect(freshCall.where.peerlyIdentityId).toEqual({ not: null })
      expect(freshCall.where.pinSentDetectedAt).toBeNull()
      expect(freshCall.where.peerlySubmissionStartedAt.gte).toBeInstanceOf(Date)
      expect(freshCall.where.status).toEqual({
        in: [TcrComplianceStatus.submitted, TcrComplianceStatus.pending],
      })
      expect(freshCall.where.OR).toEqual([
        { peerlyCvStatus: null },
        {
          peerlyCvStatus: {
            in: [
              PeerlyCvVerificationStatus.REQUESTED,
              PeerlyCvVerificationStatus.IN_REVIEW,
              PeerlyCvVerificationStatus.APPROVED,
            ],
          },
        },
      ])
      expect(freshCall.where.campaign.isPro).toBe(true)
    })

    it('scopes to one campaign when a campaignId filter is given', async () => {
      await service.runFreshScan('slot', { campaignId: 77, spacingMs: 0 })

      const [call] = mockModel.findMany.mock.calls[0] as [
        { where: { campaign: unknown } },
      ]
      expect(call.where.campaign).toEqual({ id: 77 })
    })

    it('runs the same per-record pipeline as the full scan', async () => {
      const record = scanRecord('tcr-a', 1)
      mockModel.findMany.mockResolvedValueOnce([record])
      const details = {
        status: PeerlyCvVerificationStatus.APPROVED,
        pinDelivery: { method: 'email', destination: 'a@b.com' },
      }
      mockPeerly.retrieveCampaignVerifyDetails.mockResolvedValueOnce(details)

      await service.runFreshScan('slot')

      expect(mockTcr.applyCvDetection).toHaveBeenCalledExactlyOnceWith(
        record,
        record.campaign,
        details,
      )
      expect(mockModel.update).toHaveBeenCalledWith({
        where: { id: 'tcr-a' },
        data: {
          peerlyCvStatus: PeerlyCvVerificationStatus.APPROVED,
          peerlyCvStatusChangedAt: expect.any(Date),
        },
      })
    })

    it("one record's Peerly error does not stop the next record's poll", async () => {
      const a = scanRecord('tcr-a', 1)
      const b = scanRecord('tcr-b', 2)
      mockModel.findMany.mockResolvedValueOnce([a, b])
      mockPeerly.retrieveCampaignVerifyDetails
        .mockRejectedValueOnce(new Error('peerly down'))
        .mockResolvedValueOnce({
          status: PeerlyCvVerificationStatus.REQUESTED,
          pinDelivery: null,
        })

      await service.runFreshScan('slot')

      expect(mockModel.update).toHaveBeenCalledExactlyOnceWith({
        where: { id: 'tcr-b' },
        data: {
          peerlyCvStatus: PeerlyCvVerificationStatus.REQUESTED,
          peerlyCvStatusChangedAt: expect.any(Date),
        },
      })
    })

    it('caps a runaway fresh backlog at 15 polled records', async () => {
      const records = Array.from({ length: 16 }, (_, i) =>
        scanRecord(`tcr-${i}`, i),
      )
      mockModel.findMany.mockResolvedValueOnce(records)

      await service.runFreshScan('slot')

      expect(mockPeerly.retrieveCampaignVerifyDetails).toHaveBeenCalledTimes(15)
    })
  })

  describe('runScan — profile pass', () => {
    it('reads only VERIFIED in-flight records, with no retrieve_cv call', async () => {
      const record = scanRecord('tcr-v', 9, {
        peerlyCvStatus: PeerlyCvVerificationStatus.VERIFIED,
        peerlyProfileStatus: PEERLY_PROFILE_STATUS_PENDING,
      })
      mockModel.findMany
        .mockResolvedValueOnce([])
        .mockResolvedValueOnce([record])
      mockPeerly.getIdentityProfile.mockResolvedValueOnce({
        profile: { status: PEERLY_PROFILE_STATUS_WAITING_TO_FINALIZE },
      })

      await service.runScan('slot')

      const [profileCall] = mockModel.findMany.mock.calls[1] as [
        { where: { peerlyCvStatus: string } },
      ]
      expect(profileCall.where.peerlyCvStatus).toBe(
        PeerlyCvVerificationStatus.VERIFIED,
      )
      expect(mockPeerly.retrieveCampaignVerifyDetails).not.toHaveBeenCalled()
      expect(mockModel.update).toHaveBeenCalledWith({
        where: { id: 'tcr-v' },
        data: {
          peerlyProfileStatus: PEERLY_PROFILE_STATUS_WAITING_TO_FINALIZE,
          peerlyProfileStatusChangedAt: expect.any(Date),
          // Leaving `pending` clears the claim unconditionally, even though
          // it was already null here (mirrors finalizeStalledEscalatedAt).
          profileStalledAlertedAt: null,
        },
      })
    })

    it('clears finalizeStalledEscalatedAt when the profile leaves waiting_to_finalize', async () => {
      const record = scanRecord('tcr-v', 9, {
        peerlyCvStatus: PeerlyCvVerificationStatus.VERIFIED,
        peerlyProfileStatus: PEERLY_PROFILE_STATUS_WAITING_TO_FINALIZE,
        finalizeStalledEscalatedAt: subDays(new Date(), 2),
      })
      mockModel.findMany
        .mockResolvedValueOnce([])
        .mockResolvedValueOnce([record])
      mockPeerly.getIdentityProfile.mockResolvedValueOnce({
        profile: { status: PEERLY_PROFILE_STATUS_FINALIZED },
      })

      await service.runScan('slot')

      expect(mockModel.update).toHaveBeenCalledWith({
        where: { id: 'tcr-v' },
        data: {
          peerlyProfileStatus: PEERLY_PROFILE_STATUS_FINALIZED,
          peerlyProfileStatusChangedAt: expect.any(Date),
          finalizeStalledEscalatedAt: null,
        },
      })
    })

    // ENG-10966 review-round finding: the nightly report's case 3a alert
    // claims this column once-only, but `pending` can genuinely recur —
    // Peerly's finalized -> pending reopening (retrieveCampaignVerifyToken /
    // submit-cv-pin retry) means a row alerted once can stall again for
    // real, so the claim must reset when the profile leaves `pending` or
    // that second stall would never re-alert.
    it('clears profileStalledAlertedAt when the profile leaves pending', async () => {
      const record = scanRecord('tcr-v', 9, {
        peerlyCvStatus: PeerlyCvVerificationStatus.VERIFIED,
        peerlyProfileStatus: PEERLY_PROFILE_STATUS_PENDING,
        profileStalledAlertedAt: subDays(new Date(), 2),
      })
      mockModel.findMany
        .mockResolvedValueOnce([])
        .mockResolvedValueOnce([record])
      mockPeerly.getIdentityProfile.mockResolvedValueOnce({
        profile: { status: PEERLY_PROFILE_STATUS_WAITING_TO_FINALIZE },
      })

      await service.runScan('slot')

      expect(mockModel.update).toHaveBeenCalledWith({
        where: { id: 'tcr-v' },
        data: {
          peerlyProfileStatus: PEERLY_PROFILE_STATUS_WAITING_TO_FINALIZE,
          peerlyProfileStatusChangedAt: expect.any(Date),
          profileStalledAlertedAt: null,
        },
      })
    })

    it('keeps a stored profile status when getProfile succeeds with an empty body', async () => {
      const record = scanRecord('tcr-v', 9, {
        peerlyCvStatus: PeerlyCvVerificationStatus.VERIFIED,
        peerlyProfileStatus: PEERLY_PROFILE_STATUS_PENDING,
      })
      mockModel.findMany
        .mockResolvedValueOnce([])
        .mockResolvedValueOnce([record])
      mockPeerly.getIdentityProfile.mockResolvedValueOnce(null)

      await service.runScan('slot')

      expect(mockModel.update).not.toHaveBeenCalled()
    })

    it('clears a stale profile status when getProfile 404s (identity gone)', async () => {
      const record = scanRecord('tcr-v', 9, {
        peerlyCvStatus: PeerlyCvVerificationStatus.VERIFIED,
        peerlyProfileStatus: PEERLY_PROFILE_STATUS_PENDING,
      })
      mockModel.findMany
        .mockResolvedValueOnce([])
        .mockResolvedValueOnce([record])
      mockPeerly.getIdentityProfile.mockRejectedValueOnce(
        new NotFoundException('identity gone'),
      )

      await service.runScan('slot')

      expect(mockModel.update).toHaveBeenCalledWith({
        where: { id: 'tcr-v' },
        data: {
          peerlyProfileStatus: null,
          peerlyProfileStatusChangedAt: expect.any(Date),
          // Leaving `pending` (even via a 404 clear) resets the claim.
          profileStalledAlertedAt: null,
        },
      })
    })
  })
  describe('background-read failure reporting', () => {
    const peerlyApiError = () => new PeerlyApiException('Peerly API error: 400')

    // The per-record lines are `warn`s now, so a Peerly outage is only still
    // visible through this one pass total.
    it('reports one total for a pass where several records failed', async () => {
      const cvRecords = [scanRecord('tcr-a', 1), scanRecord('tcr-b', 2)]
      const profileRecords = [
        scanRecord('tcr-v', 9, {
          peerlyCvStatus: PeerlyCvVerificationStatus.VERIFIED,
        }),
      ]
      mockModel.findMany
        .mockResolvedValueOnce(cvRecords)
        .mockResolvedValueOnce(profileRecords)
      mockPeerly.retrieveCampaignVerifyDetails.mockRejectedValue(
        peerlyApiError(),
      )
      mockPeerly.getIdentityProfile.mockRejectedValue(peerlyApiError())

      await service.runScan('slot')

      expect(
        mockPeerly.reportBackgroundReadPassFailures,
      ).toHaveBeenCalledExactlyOnceWith({
        pass: 'CV status scan',
        scanKey: 'slot',
        failed: 3,
        polled: 3,
      })
    })

    // A Segment or DB failure in the same loop is not evidence Peerly is
    // down, so it must not inflate the outage count.
    it('counts only Peerly API errors, not other failures in the pass', async () => {
      mockModel.findMany.mockResolvedValueOnce([scanRecord('tcr-a', 1)])
      mockPeerly.retrieveCampaignVerifyDetails.mockRejectedValueOnce(
        new Error('segment down'),
      )

      await service.runScan('slot')

      expect(mockPeerly.reportBackgroundReadPassFailures).toHaveBeenCalledWith({
        pass: 'CV status scan',
        scanKey: 'slot',
        failed: 0,
        polled: 1,
      })
    })

    // A record that reaches VERIFIED during the CV pass is profile-polled
    // twice in one pass; counting records rather than calls keeps one failure
    // a single failure instead of a threshold crossing.
    it('counts a record once when it is profile-polled twice', async () => {
      const record = scanRecord('tcr-a', 1, {
        peerlyCvStatus: PeerlyCvVerificationStatus.APPROVED,
      })
      mockModel.findMany
        .mockResolvedValueOnce([record])
        .mockResolvedValueOnce([record])
      mockPeerly.retrieveCampaignVerifyDetails.mockResolvedValueOnce({
        status: PeerlyCvVerificationStatus.VERIFIED,
        pinDelivery: null,
      })
      mockPeerly.getIdentityProfile.mockRejectedValue(peerlyApiError())

      await service.runScan('slot')

      expect(mockPeerly.getIdentityProfile).toHaveBeenCalledTimes(2)
      expect(mockPeerly.reportBackgroundReadPassFailures).toHaveBeenCalledWith({
        pass: 'CV status scan',
        scanKey: 'slot',
        failed: 1,
        polled: 2,
      })
    })

    // The report is the pass's only error-level line, so an aborted pass has
    // to write it too or a shutdown during an outage pages nobody.
    it('reports the pass total when shutdown aborts mid-pass', async () => {
      mockModel.findMany.mockResolvedValueOnce([
        scanRecord('tcr-a', 1),
        scanRecord('tcr-b', 2),
      ])
      const shutdown = new AbortController()
      mockPeerly.retrieveCampaignVerifyDetails.mockImplementationOnce(
        async () => {
          shutdown.abort()
          throw peerlyApiError()
        },
      )

      await expect(service.runScan('slot', shutdown.signal)).rejects.toThrow(
        'Stopped for shutdown',
      )

      expect(mockPeerly.reportBackgroundReadPassFailures).toHaveBeenCalledWith({
        pass: 'CV status scan',
        scanKey: 'slot',
        failed: 1,
        polled: 1,
      })
    })

    it('reports the fresh poll as its own pass', async () => {
      mockModel.findMany.mockResolvedValueOnce([
        scanRecord('tcr-a', 1),
        scanRecord('tcr-b', 2),
      ])
      mockPeerly.retrieveCampaignVerifyDetails.mockRejectedValue(
        peerlyApiError(),
      )

      await service.runFreshScan('slot')

      expect(
        mockPeerly.reportBackgroundReadPassFailures,
      ).toHaveBeenCalledExactlyOnceWith({
        pass: 'CV fresh poll',
        scanKey: 'slot',
        failed: 2,
        polled: 2,
      })
    })
  })
})
