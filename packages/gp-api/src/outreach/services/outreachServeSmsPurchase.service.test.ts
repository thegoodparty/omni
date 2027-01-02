import { StripeService } from 'src/vendors/stripe/services/stripe.service'
import { BadRequestException } from '@nestjs/common'
import { Test } from '@nestjs/testing'
import { PinoLogger } from 'nestjs-pino'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { PrismaService } from '@/prisma/prisma.service'
import { createMockLogger } from '@/shared/test-utils/mockLogger.util'
import { firstOrThrow, nthOrThrow } from 'src/shared/test-utils/arrays.util'
import { calcTextAmountInCents } from '@/shared/util/textPricing.util'
import { OutreachStatus, OutreachType } from 'src/generated/prisma'
import { JobsService } from '@/jobs/jobs.service'
import { PriorityStatusService } from 'src/priorities/services/priorityStatus.service'
import { AnalyticsService } from '@/analytics/analytics.service'
import { OutreachReportBackService } from './outreachReportBack.service'
import { SlackService } from 'src/vendors/slack/services/slack.service'
import { SlackChannel } from 'src/vendors/slack/slackService.types'
import { EVENTS } from 'src/vendors/segment/segment.types'
import { OutreachServeSmsPurchaseHandlerService } from './outreachServeSmsPurchase.service'
import { OutreachDraftService } from './outreachDraft.service'

const OUTREACH_ID = 4242
const ORG = 'eo-city-council'
const SESSION_ID = 'cs_test_abc'

// What the checkout-create path hands the handler: the client's own JSON
// merged under the server-resolved org scope.
const metadata = { outreachId: OUTREACH_ID, organizationSlug: ORG }

// What the webhook path hands it: Stripe round-trips every value as a string.
const stripeMetadata = {
  outreachId: String(OUTREACH_ID),
  organizationSlug: ORG,
  purchaseType: 'SERVE_TEXT',
}

describe('OutreachServeSmsPurchaseHandlerService', () => {
  let service: OutreachServeSmsPurchaseHandlerService
  let prisma: {
    outreach: {
      findFirst: ReturnType<typeof vi.fn>
      findUnique: ReturnType<typeof vi.fn>
      updateMany: ReturnType<typeof vi.fn>
    }
  }
  let slack: { message: ReturnType<typeof vi.fn> }
  let analytics: { track: ReturnType<typeof vi.fn> }
  let jobs: { sendMany: ReturnType<typeof vi.fn> }
  let priorityStatus: { recordOutreachSent: ReturnType<typeof vi.fn> }
  let drafts: {
    deleteServeSourceDraft: ReturnType<typeof vi.fn>
    takeCardKey: ReturnType<typeof vi.fn>
  }

  beforeEach(async () => {
    prisma = {
      outreach: {
        findFirst: vi.fn(),
        findUnique: vi.fn(),
        updateMany: vi.fn(),
      },
    }
    slack = { message: vi.fn() }
    analytics = { track: vi.fn() }
    jobs = { sendMany: vi.fn().mockResolvedValue(['job-1']) }
    priorityStatus = { recordOutreachSent: vi.fn() }
    drafts = {
      deleteServeSourceDraft: vi.fn(),
      takeCardKey: vi.fn(),
    }

    const module = await Test.createTestingModule({
      providers: [
        OutreachServeSmsPurchaseHandlerService,
        { provide: PrismaService, useValue: prisma },
        { provide: JobsService, useValue: jobs },
        { provide: PriorityStatusService, useValue: priorityStatus },
        { provide: StripeService, useValue: {} },
        { provide: SlackService, useValue: slack },
        { provide: AnalyticsService, useValue: analytics },
        { provide: OutreachReportBackService, useValue: {} },
        { provide: OutreachDraftService, useValue: drafts },
        { provide: PinoLogger, useValue: createMockLogger() },
      ],
    }).compile()

    service = module.get(OutreachServeSmsPurchaseHandlerService)
  })

  describe('calculateAmount — server-side re-derivation', () => {
    it('prices the row’s server-written textCount, not the client’s', async () => {
      prisma.outreach.findFirst.mockResolvedValue({
        status: OutreachStatus.pending_payment,
        textCount: 2500,
      })

      const amount = await service.calculateAmount({
        ...metadata,
        // Everything below is client-controlled and must be ignored.
        contactCount: 1,
        textCount: 1,
        recipientCount: 1,
        amount: 1,
      })

      expect(amount).toBe(calcTextAmountInCents(2500))
      expect(amount).not.toBe(calcTextAmountInCents(1))
    })

    it('scopes the lookup to a Serve text or poll draft in the caller’s org', async () => {
      prisma.outreach.findFirst.mockResolvedValue({
        status: OutreachStatus.pending_payment,
        textCount: 10,
      })

      await service.calculateAmount(metadata)

      expect(prisma.outreach.findFirst).toHaveBeenCalledWith(
        expect.objectContaining({
          where: {
            id: OUTREACH_ID,
            organizationSlug: ORG,
            campaignId: null,
            outreachType: { in: [OutreachType.text, OutreachType.poll] },
          },
        }),
      )
    })

    it('refuses a row that is not this org’s (no cross-org pricing)', async () => {
      prisma.outreach.findFirst.mockResolvedValue(null)

      await expect(service.calculateAmount(metadata)).rejects.toThrow(
        BadRequestException,
      )
    })

    it('refuses a draft with no server-derived recipient count', async () => {
      prisma.outreach.findFirst.mockResolvedValue({
        status: OutreachStatus.pending_payment,
        textCount: null,
      })

      await expect(
        service.calculateAmount({ ...metadata, contactCount: 5000 }),
      ).rejects.toThrow(BadRequestException)
    })

    it('refuses malformed metadata rather than pricing a guess', async () => {
      await expect(
        service.calculateAmount({ organizationSlug: ORG }),
      ).rejects.toThrow(BadRequestException)
      expect(prisma.outreach.findFirst).not.toHaveBeenCalled()
    })
  })

  describe('validatePurchase', () => {
    it('accepts a draft awaiting payment', async () => {
      prisma.outreach.findFirst.mockResolvedValue({
        status: OutreachStatus.pending_payment,
        textCount: 100,
      })

      await expect(service.validatePurchase(metadata)).resolves.toBeUndefined()
    })

    it('refuses a second checkout for an already-paid send', async () => {
      prisma.outreach.findFirst.mockResolvedValue({
        status: OutreachStatus.pending,
        textCount: 100,
      })

      await expect(service.validatePurchase(metadata)).rejects.toThrow(
        BadRequestException,
      )
    })
  })

  describe('executePostPurchase — claim and enqueue', () => {
    it('claims pending_payment -> pending and enqueues the send', async () => {
      prisma.outreach.findFirst.mockResolvedValue({
        textCount: 300,
        outreachType: OutreachType.text,
      })
      prisma.outreach.updateMany.mockResolvedValue({ count: 1 })

      await service.executePostPurchase(SESSION_ID, stripeMetadata)

      expect(prisma.outreach.updateMany).toHaveBeenCalledWith({
        where: {
          id: OUTREACH_ID,
          organizationSlug: ORG,
          campaignId: null,
          outreachType: OutreachType.text,
          status: OutreachStatus.pending_payment,
        },
        data: {
          status: OutreachStatus.pending,
          billableTextCount: 300,
          stripeCheckoutSessionId: SESSION_ID,
        },
      })
      expect(jobs.sendMany).toHaveBeenCalledWith('outreachTextSend', [
        {
          data: { outreachId: OUTREACH_ID, sendSeq: 1 },
          key: `${OUTREACH_ID}:1`,
          group: String(OUTREACH_ID),
        },
      ])
      // Paid and scheduled is when a text from a priority's check is out.
      expect(priorityStatus.recordOutreachSent).toHaveBeenCalledWith(
        OUTREACH_ID,
      )
    })

    it('serializes deliveries per outreach and dedupes a racing duplicate', async () => {
      prisma.outreach.findFirst.mockResolvedValue({
        textCount: 10,
        outreachType: OutreachType.text,
      })
      prisma.outreach.updateMany.mockResolvedValue({ count: 1 })

      await service.executePostPurchase(SESSION_ID, stripeMetadata)

      const [, [item]] = firstOrThrow(jobs.sendMany.mock.calls)
      expect(item.group).toBe(String(OUTREACH_ID))
      expect(item.key).toBe(`${OUTREACH_ID}:1`)
    })

    it('does not persist a synthetic free-purchase session id', async () => {
      prisma.outreach.findFirst.mockResolvedValue({
        textCount: 10,
        outreachType: OutreachType.text,
      })
      prisma.outreach.updateMany.mockResolvedValue({ count: 1 })

      await service.executePostPurchase('free_confirmed_123', stripeMetadata)

      const [{ data }] = firstOrThrow(prisma.outreach.updateMany.mock.calls)
      expect(data).not.toHaveProperty('stripeCheckoutSessionId')
    })

    it('rejects an outreachId that names nothing in this org, without claiming', async () => {
      prisma.outreach.findFirst.mockResolvedValue(null)

      await expect(
        service.executePostPurchase(SESSION_ID, stripeMetadata),
      ).rejects.toThrow(BadRequestException)
      expect(prisma.outreach.updateMany).not.toHaveBeenCalled()
      expect(jobs.sendMany).not.toHaveBeenCalled()
    })
  })

  describe('executePostPurchase — idempotency on redelivery', () => {
    it('does not claim or enqueue twice when the row already moved on', async () => {
      prisma.outreach.findFirst
        .mockResolvedValueOnce({
          textCount: 300,
          outreachType: OutreachType.text,
        })
        .mockResolvedValueOnce({ status: OutreachStatus.in_progress })
      prisma.outreach.updateMany.mockResolvedValue({ count: 0 })

      await service.executePostPurchase(SESSION_ID, stripeMetadata)

      expect(jobs.sendMany).not.toHaveBeenCalled()
      // Recorded again, so a status write that failed the first time heals.
      expect(priorityStatus.recordOutreachSent).toHaveBeenCalledWith(
        OUTREACH_ID,
      )
    })

    it('re-enqueues a claimed-but-unproven send rather than assuming it happened', async () => {
      prisma.outreach.findFirst
        .mockResolvedValueOnce({
          textCount: 300,
          outreachType: OutreachType.text,
        })
        .mockResolvedValueOnce({ status: OutreachStatus.pending })
      prisma.outreach.updateMany.mockResolvedValue({ count: 0 })

      await service.executePostPurchase(SESSION_ID, stripeMetadata)

      expect(jobs.sendMany).toHaveBeenCalledTimes(1)
      expect(firstOrThrow(jobs.sendMany.mock.calls)[1]).toEqual([
        expect.objectContaining({ key: `${OUTREACH_ID}:1` }),
      ])
    })

    it('throws a retryable error when a lost claim left the row unpaid-looking', async () => {
      prisma.outreach.findFirst
        .mockResolvedValueOnce({
          textCount: 300,
          outreachType: OutreachType.text,
        })
        .mockResolvedValueOnce({ status: OutreachStatus.pending_payment })
      prisma.outreach.updateMany.mockResolvedValue({ count: 0 })

      const error = await service
        .executePostPurchase(SESSION_ID, stripeMetadata)
        .catch((err: unknown) => err)

      // NOT a BadRequestException: the webhook acks those permanently, and
      // this one has to come back.
      expect(error).toBeInstanceOf(Error)
      expect(error).not.toBeInstanceOf(BadRequestException)
      expect(jobs.sendMany).not.toHaveBeenCalled()
    })

    it('refuses to send against a canceled draft', async () => {
      prisma.outreach.findFirst
        .mockResolvedValueOnce({
          textCount: 300,
          outreachType: OutreachType.text,
        })
        .mockResolvedValueOnce({ status: OutreachStatus.canceled })
      prisma.outreach.updateMany.mockResolvedValue({ count: 0 })

      await expect(
        service.executePostPurchase(SESSION_ID, stripeMetadata),
      ).rejects.toThrow(BadRequestException)
      expect(jobs.sendMany).not.toHaveBeenCalled()
    })
  })

  describe('executePostPurchase — failure after the claim', () => {
    it('reverts the claim and rethrows when the enqueue fails', async () => {
      prisma.outreach.findFirst.mockResolvedValue({
        textCount: 300,
        outreachType: OutreachType.text,
      })
      prisma.outreach.updateMany.mockResolvedValue({ count: 1 })
      jobs.sendMany.mockRejectedValue(new Error('queue down'))

      await expect(
        service.executePostPurchase(SESSION_ID, stripeMetadata),
      ).rejects.toThrow('queue down')

      expect(priorityStatus.recordOutreachSent).not.toHaveBeenCalled()
      expect(prisma.outreach.updateMany).toHaveBeenCalledTimes(2)
      expect(prisma.outreach.updateMany).toHaveBeenLastCalledWith({
        where: {
          id: OUTREACH_ID,
          organizationSlug: ORG,
          status: OutreachStatus.pending,
        },
        data: { status: OutreachStatus.pending_payment },
      })
    })

    it('leaves the checkout session id on the reverted row', async () => {
      prisma.outreach.findFirst.mockResolvedValue({
        textCount: 300,
        outreachType: OutreachType.text,
      })
      prisma.outreach.updateMany.mockResolvedValue({ count: 1 })
      jobs.sendMany.mockRejectedValue(new Error('queue down'))

      await service
        .executePostPurchase(SESSION_ID, stripeMetadata)
        .catch(() => undefined)

      const [{ data }] = nthOrThrow(prisma.outreach.updateMany.mock.calls, 1)
      expect(data).not.toHaveProperty('stripeCheckoutSessionId')
    })

    it('surfaces an enqueue failure as retryable, not permanently rejected', async () => {
      prisma.outreach.findFirst.mockResolvedValue({
        textCount: 300,
        outreachType: OutreachType.text,
      })
      prisma.outreach.updateMany.mockResolvedValue({ count: 1 })
      jobs.sendMany.mockRejectedValue(new Error('queue down'))

      const error = await service
        .executePostPurchase(SESSION_ID, stripeMetadata)
        .catch((err: unknown) => err)

      expect(error).not.toBeInstanceOf(BadRequestException)
    })
  })

  describe('executePostPurchase — poll', () => {
    const pollRow = { textCount: 250, outreachType: OutreachType.poll }
    const pollRecord = {
      message: 'Hi, do you support the park?',
      textCount: 250,
      organization: {
        slug: ORG,
        customPositionName: null,
        owner: { id: 9, firstName: 'Ada', lastName: 'Lovelace' },
      },
    }

    it('holds the paid poll at pending: no enqueue, one Slack notice', async () => {
      prisma.outreach.findFirst.mockResolvedValue(pollRow)
      prisma.outreach.updateMany.mockResolvedValue({ count: 1 })
      prisma.outreach.findUnique.mockResolvedValue(pollRecord)

      await service.executePostPurchase(SESSION_ID, stripeMetadata)

      expect(prisma.outreach.updateMany).toHaveBeenCalledWith({
        where: {
          id: OUTREACH_ID,
          organizationSlug: ORG,
          campaignId: null,
          outreachType: OutreachType.poll,
          status: OutreachStatus.pending_payment,
        },
        data: {
          status: OutreachStatus.pending,
          billableTextCount: 250,
          stripeCheckoutSessionId: SESSION_ID,
          pollReviewStartedAt: expect.any(Date),
        },
      })
      expect(jobs.sendMany).not.toHaveBeenCalled()
      expect(priorityStatus.recordOutreachSent).not.toHaveBeenCalled()
      expect(slack.message).toHaveBeenCalledTimes(1)
      const [message, channel] = firstOrThrow(slack.message.mock.calls)
      expect(channel).toBe(SlackChannel.botTevynApi)
      expect(JSON.stringify(message)).toContain('New poll awaiting review')
      expect(JSON.stringify(message)).toContain(ORG)
      expect(JSON.stringify(message)).toContain('Hi, do you support the park?')
      expect(JSON.stringify(message)).toContain('250')
      expect(analytics.track).toHaveBeenCalledWith(
        9,
        EVENTS.Polls.PollSubmitted,
        { outreachId: OUTREACH_ID, recipientCount: 250 },
        undefined,
        `${EVENTS.Polls.PollSubmitted}-${OUTREACH_ID}`,
      )
    })

    it('deletes the saved poll it was finished from', async () => {
      prisma.outreach.findFirst
        .mockResolvedValueOnce({ ...pollRow, sourceDraftOutreachId: 55 })
        .mockResolvedValueOnce(null)
      prisma.outreach.updateMany.mockResolvedValue({ count: 1 })
      prisma.outreach.findUnique.mockResolvedValue(pollRecord)
      const tx = { ...prisma, $executeRaw: vi.fn() }
      Object.assign(prisma, {
        $transaction: (run: (client: typeof tx) => Promise<object>) => run(tx),
      })

      await service.executePostPurchase(SESSION_ID, stripeMetadata)

      expect(drafts.deleteServeSourceDraft).toHaveBeenCalledWith(
        ORG,
        55,
        OutreachType.poll,
      )
    })

    it('posts no second notice and does not enqueue on a redelivered webhook', async () => {
      prisma.outreach.findFirst
        .mockResolvedValueOnce(pollRow)
        .mockResolvedValueOnce({ status: OutreachStatus.pending })
      prisma.outreach.updateMany.mockResolvedValue({ count: 0 })

      await service.executePostPurchase(SESSION_ID, stripeMetadata)

      expect(slack.message).not.toHaveBeenCalled()
      expect(jobs.sendMany).not.toHaveBeenCalled()
    })

    it('keeps the claim when the review notice fails', async () => {
      prisma.outreach.findFirst.mockResolvedValue(pollRow)
      prisma.outreach.updateMany.mockResolvedValue({ count: 1 })
      prisma.outreach.findUnique.mockResolvedValue(pollRecord)
      slack.message.mockRejectedValue(new Error('slack down'))

      await expect(
        service.executePostPurchase(SESSION_ID, stripeMetadata),
      ).resolves.toBeUndefined()
      expect(prisma.outreach.updateMany).toHaveBeenCalledTimes(1)
    })

    it('prices a poll draft like a text', async () => {
      prisma.outreach.findFirst.mockResolvedValue({
        id: OUTREACH_ID,
        status: OutreachStatus.pending_payment,
        textCount: 250,
        reportBackForOutreachId: null,
      })

      await expect(service.calculateAmount(metadata)).resolves.toBe(
        calcTextAmountInCents(250),
      )
    })
  })
})
