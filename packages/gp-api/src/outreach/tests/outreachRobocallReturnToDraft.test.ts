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
  satellite: { paymentMethodId?: string } = {},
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
  })

  it('leaves a checkout the candidate may still be on', async () => {
    const id = await seedCheckout(0)

    await service.jobs.runSchedule('robocallAbandonedCheckoutSweep')

    expect(await statusOf(id)).toBe(OutreachStatus.pending_payment)
  })

  it('leaves a checkout with a card saved', async () => {
    const id = await seedCheckout(3, { paymentMethodId: 'pm_saved' })

    await service.jobs.runSchedule('robocallAbandonedCheckoutSweep')

    expect(await statusOf(id)).toBe(OutreachStatus.pending_payment)
  })
})
