import { beforeEach, describe, expect, it } from 'vitest'
import { addHours } from 'date-fns'
import { useTestService } from '@/test-service'
import {
  OutreachStatus,
  OutreachType,
  RobocallSettleState,
} from '../../generated/prisma'

const service = useTestService({ jobs: true })

let campaignId: number
let orgSlug: string

beforeEach(async () => {
  orgSlug = `campaign-${Date.now()}-${Math.random().toString(36).slice(2)}`
  await service.prisma.organization.create({
    data: { slug: orgSlug, ownerId: service.user.id },
  })
  const campaign = await service.prisma.campaign.create({
    data: {
      organizationSlug: orgSlug,
      userId: service.user.id,
      slug: orgSlug,
      isPro: true,
      details: {},
      data: {},
    },
  })
  campaignId = campaign.id
})

const sendDate = addHours(new Date(), 24 * 7)

const seedCheckout = async (
  idleHours: number,
  satellite: Partial<{
    paymentMethodId: string
    authorizationIntentId: string
    chargeIntentId: string
    promoRedeemedAt: Date
    convertedFromDraftAt: Date | null
  }> = {},
) => {
  const outreach = await service.prisma.outreach.create({
    data: {
      campaignId,
      organizationSlug: orgSlug,
      outreachType: OutreachType.robocall,
      status: OutreachStatus.pending_payment,
      date: sendDate,
      scheduledLocalDate: '2026-12-08',
    },
  })
  await service.prisma.outreachRobocall.create({
    data: {
      outreachId: outreach.id,
      audioKey: `robocall/${outreach.id}.webm`,
      callbackNumber: '+15125550123',
      settleState: RobocallSettleState.pending_payment,
      convertedFromDraftAt: addHours(new Date(), -idleHours),
      updatedAt: addHours(new Date(), -idleHours),
      ...satellite,
    },
  })
  return outreach.id
}

const statusOf = async (id: number) =>
  (await service.prisma.outreach.findUniqueOrThrow({ where: { id } })).status

describe('robocallAbandonedCheckoutSweep', () => {
  it('returns an idle, unpaid checkout to drafts', async () => {
    const id = await seedCheckout(3)

    await service.jobs.runSchedule('robocallAbandonedCheckoutSweep')

    const row = await service.prisma.outreach.findUniqueOrThrow({
      where: { id },
      include: { robocall: true },
    })
    expect(row.status).toBe(OutreachStatus.draft)
    expect(row.date).toBeNull()
    expect(row.plannedSendAt).toEqual(sendDate)
    expect(row.robocall?.settleState).toBe(RobocallSettleState.draft)
    expect(row.robocall?.convertedFromDraftAt).toBeNull()
    expect(row.scheduledLocalDate).toBeNull()
  })

  it('gives back credit the checkout was holding', async () => {
    const id = await seedCheckout(3)
    await service.prisma.outreach.update({
      where: { id },
      data: { creditReservedCents: 500 },
    })

    await service.jobs.runSchedule('robocallAbandonedCheckoutSweep')

    const row = await service.prisma.outreach.findUniqueOrThrow({
      where: { id },
    })
    expect(row.status).toBe(OutreachStatus.draft)
    expect(row.creditReservedCents).toBe(0)
  })

  it.each([
    ['a saved card', { paymentMethodId: 'pm_saved' }],
    ['a hold', { authorizationIntentId: 'pi_hold' }],
    ['a charge', { chargeIntentId: 'pi_charge' }],
    ['a spent promo', { promoRedeemedAt: new Date() }],
    ['no draft behind it', { convertedFromDraftAt: null }],
  ])('leaves a checkout with %s', async (_label, satellite) => {
    const id = await seedCheckout(3, satellite)

    await service.jobs.runSchedule('robocallAbandonedCheckoutSweep')

    expect(await statusOf(id)).toBe(OutreachStatus.pending_payment)
  })

  it('leaves a checkout on a campaign without Pro', async () => {
    const id = await seedCheckout(3)
    await service.prisma.campaign.update({
      where: { id: campaignId },
      data: { isPro: false },
    })

    await service.jobs.runSchedule('robocallAbandonedCheckoutSweep')

    expect(await statusOf(id)).toBe(OutreachStatus.pending_payment)
  })

  it('leaves a checkout the candidate may still be on', async () => {
    const id = await seedCheckout(0)

    await service.jobs.runSchedule('robocallAbandonedCheckoutSweep')

    expect(await statusOf(id)).toBe(OutreachStatus.pending_payment)
  })
})
