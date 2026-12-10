import { addDays, subDays } from 'date-fns'
import { formatInTimeZone } from 'date-fns-tz'
import type Stripe from 'stripe'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { EmailService } from '@/email/email.service'
import { useTestService } from '@/test-service'
import { PeerlyP2pJobService } from '@/vendors/peerly/services/peerlyP2pJob.service'
import { SlackService } from '@/vendors/slack/services/slack.service'
import { StripeService } from '@/vendors/stripe/services/stripe.service'
import {
  OutreachReviewVerdict,
  OutreachStatus,
  OutreachType,
  P2pSmsSettleState,
} from '../../generated/prisma'
import { AUTOMATED_REVIEW_APPROVER } from '../util/smsApproveRefusal.util'

const service = useTestService({ jobs: true })

const CAMPAIGN_ID = 996
const DAY_FMT = 'yyyy-MM-dd'
const ZONE = 'America/Chicago'
const CLOSED_DAY = formatInTimeZone(subDays(new Date(), 3), ZONE, DAY_FMT)
const OPEN_DAY = formatInTimeZone(addDays(new Date(), 3), ZONE, DAY_FMT)

const deleteJob = vi.fn()
const findJob = vi.fn()
const retrievePaymentIntent = vi.fn()
const voidHold = vi.fn()
const retrieveCheckoutSession = vi.fn()
const refundPaymentIntent = vi.fn()
const sendEmail = vi.fn()

let orgSlug: string
let nextJob = 1

beforeEach(async () => {
  nextJob = 1
  deleteJob.mockReset().mockResolvedValue(undefined)
  findJob.mockReset().mockResolvedValue({
    status: 'paused',
    has_canvassers_scheduled: false,
    canvassers_schedule: null,
  })
  retrievePaymentIntent.mockReset().mockResolvedValue({
    id: 'pi_hold',
    status: 'requires_capture',
    latest_charge: 'ch_hold',
  } as Stripe.Response<Stripe.PaymentIntent>)
  voidHold.mockReset().mockResolvedValue(undefined)
  retrieveCheckoutSession
    .mockReset()
    .mockResolvedValue({ payment_intent: 'pi_checkout' })
  refundPaymentIntent.mockReset().mockResolvedValue({ id: 're_1' })
  sendEmail.mockReset().mockResolvedValue(undefined)

  const peerly = service.app.get(PeerlyP2pJobService)
  vi.spyOn(peerly, 'deleteJob').mockImplementation(deleteJob)
  vi.spyOn(peerly, 'findJob').mockImplementation(findJob)
  vi.spyOn(service.app.get(SlackService), 'message').mockResolvedValue(
    undefined,
  )
  vi.spyOn(service.app.get(EmailService), 'sendEmail').mockImplementation(
    sendEmail,
  )
  const stripe = service.app.get(StripeService)
  vi.spyOn(stripe, 'retrievePaymentIntent').mockImplementation(
    retrievePaymentIntent,
  )
  vi.spyOn(stripe, 'voidHold').mockImplementation(voidHold)
  vi.spyOn(stripe, 'retrieveCheckoutSession').mockImplementation(
    retrieveCheckoutSession,
  )
  vi.spyOn(stripe, 'refundPaymentIntent').mockImplementation(
    refundPaymentIntent,
  )

  orgSlug = `campaign-${CAMPAIGN_ID}`
  await service.prisma.organization.create({
    data: { slug: orgSlug, ownerId: service.user.id, positionId: 'pos-1' },
  })
  await service.prisma.campaign.create({
    data: {
      id: CAMPAIGN_ID,
      organizationSlug: orgSlug,
      userId: service.user.id,
      slug: 'jane-doe-review-expire',
      isPro: true,
      details: { state: 'TX', zip: '78634' },
      data: {},
    },
  })
})

type SeedOptions = {
  funding?: 'hold' | 'checkout' | 'free'
  day?: string
  verdict?: OutreachReviewVerdict
  shadow?: boolean
  status?: OutreachStatus
  approvedAt?: Date | null
  deniedAt?: Date | null
  canceledBy?: string | null
}

const seed = async ({
  funding = 'checkout',
  day = CLOSED_DAY,
  verdict = 'fail',
  shadow = false,
  status = OutreachStatus.pending,
  approvedAt = null,
  deniedAt = null,
  canceledBy = null,
}: SeedOptions = {}) => {
  const jobNumber = nextJob++
  const row = await service.prisma.outreach.create({
    data: {
      campaignId: CAMPAIGN_ID,
      organizationSlug: orgSlug,
      outreachType: OutreachType.p2p,
      status,
      projectId: `peerly-job-${jobNumber}`,
      didState: 'TX',
      scheduledLocalDate: day,
      scheduledLocalTime: '10:00',
      date: new Date(`${day}T15:00:00Z`),
      message: 'Hi {first_name}, vote on Nov 3. Reply STOP to opt out.',
      approvedAt,
      deniedAt,
      canceledBy,
      canceledAt: canceledBy ? new Date() : null,
      stripeCheckoutSessionId: funding === 'checkout' ? 'cs_paid_1' : null,
    },
  })
  if (funding === 'hold') {
    await service.prisma.outreachP2pSms.create({
      data: {
        outreachId: row.id,
        settleState: P2pSmsSettleState.authorized,
        authorizationIntentId: 'pi_hold',
        authorizedAmountInCents: 5000,
      },
    })
  }
  const review = await addReview(row.id, verdict, shadow)
  return { id: row.id, reviewId: review.id }
}

const addReview = (
  outreachId: number,
  verdict: OutreachReviewVerdict,
  shadow: boolean,
) =>
  service.prisma.outreachReview.create({
    data: {
      outreachId,
      trigger: 'finalize',
      verdict,
      findings: [
        { rule: 'jurisdiction_disclaimer', source: 'ai', verdict: 'unsure' },
      ],
      messageHash: 'hash',
      shadow,
      durationMs: 1,
    },
  })

const readRow = (id: number) =>
  service.prisma.outreach.findUniqueOrThrow({ where: { id } })

const runSweep = () => service.jobs.runSchedule('outreachSmsReviewExpire')

describe('outreachSmsReviewExpire schedule', () => {
  it('cancels a flagged hold-model text past its window, releases the hold and emails once', async () => {
    const { id, reviewId } = await seed({ funding: 'hold' })

    await runSweep()

    const row = await readRow(id)
    expect(row.status).toBe(OutreachStatus.canceled)
    expect(row.canceledBy).toBe(AUTOMATED_REVIEW_APPROVER)
    expect(deleteJob).toHaveBeenCalledWith('peerly-job-1')
    expect(voidHold).toHaveBeenCalledWith('pi_hold')
    expect(refundPaymentIntent).not.toHaveBeenCalled()
    const satellite = await service.prisma.outreachP2pSms.findUniqueOrThrow({
      where: { outreachId: id },
    })
    expect(satellite.settleState).toBe(P2pSmsSettleState.voided)
    expect(sendEmail).toHaveBeenCalledTimes(1)
    expect(sendEmail).toHaveBeenCalledWith(
      expect.objectContaining({
        to: service.user.email,
        message: expect.stringContaining('Pick a new date'),
      }),
    )
    const review = await service.prisma.outreachReview.findUniqueOrThrow({
      where: { id: reviewId },
    })
    expect(review.expiredAt).not.toBeNull()
  })

  it('cancels a flagged Stripe-checkout text past its window and refunds the payment', async () => {
    const { id } = await seed({ funding: 'checkout', verdict: 'unsure' })

    await runSweep()

    expect((await readRow(id)).status).toBe(OutreachStatus.canceled)
    expect(retrieveCheckoutSession).toHaveBeenCalledWith('cs_paid_1')
    expect(refundPaymentIntent).toHaveBeenCalledTimes(1)
    expect(refundPaymentIntent).toHaveBeenCalledWith(
      'pi_checkout',
      'outreach-cancel-pi_checkout',
    )
    expect(deleteJob).toHaveBeenCalledWith('peerly-job-1')
    expect(sendEmail).toHaveBeenCalledTimes(1)
  })

  it('leaves a flagged text alone while its window is still open', async () => {
    const { id } = await seed({ day: OPEN_DAY })

    await runSweep()

    expect((await readRow(id)).status).toBe(OutreachStatus.pending)
    expect(deleteJob).not.toHaveBeenCalled()
    expect(sendEmail).not.toHaveBeenCalled()
  })

  it('leaves a text whose only flag is a shadow review alone', async () => {
    const { id } = await seed({ shadow: true })

    await runSweep()

    expect((await readRow(id)).status).toBe(OutreachStatus.pending)
    expect(deleteJob).not.toHaveBeenCalled()
    expect(sendEmail).not.toHaveBeenCalled()
  })

  it('leaves a text alone when its latest review is a pass, even after an older flag', async () => {
    const { id } = await seed()
    await addReview(id, 'pass', false)

    await runSweep()

    expect((await readRow(id)).status).toBe(OutreachStatus.pending)
    expect(sendEmail).not.toHaveBeenCalled()
  })

  it('leaves approved, denied and staff-canceled texts alone', async () => {
    const approved = await seed({ approvedAt: new Date() })
    const denied = await seed({ deniedAt: new Date() })
    const staffCanceled = await seed({
      status: OutreachStatus.canceled,
      canceledBy: 'staff@goodparty.org',
    })

    await runSweep()

    expect((await readRow(approved.id)).status).toBe(OutreachStatus.pending)
    expect((await readRow(denied.id)).status).toBe(OutreachStatus.pending)
    expect((await readRow(staffCanceled.id)).canceledBy).toBe(
      'staff@goodparty.org',
    )
    expect(deleteJob).not.toHaveBeenCalled()
    expect(refundPaymentIntent).not.toHaveBeenCalled()
    expect(sendEmail).not.toHaveBeenCalled()
  })

  it('cancels an in-progress text the same way', async () => {
    const { id } = await seed({ status: OutreachStatus.in_progress })

    await runSweep()

    expect((await readRow(id)).status).toBe(OutreachStatus.canceled)
    expect(refundPaymentIntent).toHaveBeenCalledTimes(1)
    expect(sendEmail).toHaveBeenCalledTimes(1)
  })

  it('leaves a text staff booked by hand in Peerly: no delete, no refund, no email', async () => {
    const { id } = await seed()
    findJob.mockResolvedValue({
      status: 'active',
      has_canvassers_scheduled: true,
      canvassers_schedule: { start: '2026-12-06T15:00:00Z' },
    })

    await runSweep()

    expect((await readRow(id)).status).toBe(OutreachStatus.pending)
    expect(deleteJob).not.toHaveBeenCalled()
    expect(refundPaymentIntent).not.toHaveBeenCalled()
    expect(sendEmail).not.toHaveBeenCalled()
  })

  it('cancels a text whose Peerly job staff already deleted', async () => {
    const { id } = await seed()
    findJob.mockResolvedValue(null)

    await runSweep()

    expect((await readRow(id)).status).toBe(OutreachStatus.canceled)
    expect(sendEmail).toHaveBeenCalledTimes(1)
  })

  it('does not say a payment was returned for a text that was never paid', async () => {
    await seed({ funding: 'free' })

    await runSweep()

    expect(refundPaymentIntent).not.toHaveBeenCalled()
    const message = sendEmail.mock.calls.at(0)?.at(0)?.message
    expect(message).toContain('We canceled it.')
    expect(message).not.toContain('returned your payment')
  })

  it('sends no email for a bot-canceled hold that was never released', async () => {
    await seed({
      funding: 'hold',
      status: OutreachStatus.canceled,
      canceledBy: AUTOMATED_REVIEW_APPROVER,
    })

    await runSweep()

    expect(sendEmail).not.toHaveBeenCalled()
  })

  it('cancels and emails once however many times the sweep runs', async () => {
    await seed({ funding: 'hold' })

    await runSweep()
    await runSweep()

    expect(deleteJob).toHaveBeenCalledTimes(1)
    expect(voidHold).toHaveBeenCalledTimes(1)
    expect(sendEmail).toHaveBeenCalledTimes(1)
  })

  it('finishes the email for a text the bot canceled before its notice was claimed', async () => {
    const { id } = await seed({
      status: OutreachStatus.canceled,
      canceledBy: AUTOMATED_REVIEW_APPROVER,
    })

    await runSweep()
    await runSweep()

    expect(deleteJob).not.toHaveBeenCalled()
    expect(sendEmail).toHaveBeenCalledTimes(1)
    expect((await readRow(id)).status).toBe(OutreachStatus.canceled)
  })

  it('keeps sweeping the other texts when one cancel fails, and leaves the failed one for the next run', async () => {
    const failing = await seed()
    const healthy = await seed()
    deleteJob.mockImplementation(async (jobId: string) => {
      if (jobId === 'peerly-job-1') throw new Error('Peerly down')
    })

    const { deadLetters } = await service.jobs.runSchedule(
      'outreachSmsReviewExpire',
      { allowDeadLetters: true },
    )

    expect(deadLetters).toHaveLength(1)
    expect(deadLetters[0]?.name).toBe('outreachSmsReviewExpireRow')
    expect((await readRow(failing.id)).status).toBe(OutreachStatus.pending)
    expect((await readRow(healthy.id)).status).toBe(OutreachStatus.canceled)
    expect(sendEmail).toHaveBeenCalledTimes(1)
  })
})
