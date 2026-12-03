import { Injectable } from '@nestjs/common'
import { addHours } from 'date-fns'
import { createPrismaBase, MODELS } from 'src/prisma/util/prisma.util'
import type { JobRun, ScheduleData } from '@/jobs/jobs.registry'
import { JobsService } from '@/jobs/jobs.service'
import { OutreachCreditsService } from '@/outreachCredits/services/outreachCredits.service'
import {
  OutreachStatus,
  Prisma,
  RobocallSettleState,
} from '../../generated/prisma'

// How long an unpaid checkout sits before the sweep hands it back. Long enough
// that a candidate still on the pay step is not pulled out from under it.
export const ABANDONED_CHECKOUT_HOURS = 2

// A checkout the pay step made from a saved draft that no money has touched:
// no card saved, no hold, no charge, no promo spent. A checkout that never was
// a draft, or one money has touched, stays put.
const untouchedCheckout = (
  campaignId?: number,
): Prisma.OutreachRobocallWhereInput => ({
  settleState: RobocallSettleState.pending_payment,
  convertedFromDraftAt: { not: null },
  paymentMethodId: null,
  authorizationIntentId: null,
  chargeIntentId: null,
  promoRedeemedAt: null,
  outreach: {
    status: OutreachStatus.pending_payment,
    campaign: { isPro: true, ...(campaignId ? { id: campaignId } : {}) },
  },
})

// A paid candidate's robocall goes back to a saved draft when they leave
// checkout without paying, so it stays in their history to finish later.
// Reaching checkout converted the draft in place (its recording can belong to
// one row only), which hides it; this undoes that, and only before any money
// has moved, so no later payment can land on a row that is a draft again.
@Injectable()
export class OutreachRobocallReturnToDraftService extends createPrismaBase(
  MODELS.OutreachRobocall,
) {
  constructor(
    private readonly jobs: JobsService,
    private readonly credits: OutreachCreditsService,
  ) {
    super()
  }

  // The candidate left the pay step. Resolves whether the row went back.
  returnToDraft(campaignId: number, outreachId: number): Promise<boolean> {
    return this.revert(outreachId, untouchedCheckout(campaignId))
  }

  // The tab closed instead: the sweep finds checkouts idle past the window.
  async sweepAbandonedCheckouts(sweep: JobRun<ScheduleData>): Promise<void> {
    const candidates = await this.model.findMany({
      where: {
        ...untouchedCheckout(),
        updatedAt: { lt: addHours(new Date(), -ABANDONED_CHECKOUT_HOURS) },
      },
      select: { outreachId: true },
    })
    await this.jobs.sendMany(
      'robocallReturnToDraft',
      candidates.map(({ outreachId }) => ({
        data: { outreachId },
        key: `${outreachId}:${sweep.id}`,
      })),
    )
  }

  async returnAbandonedToDraft(
    job: JobRun<{ outreachId: number }>,
  ): Promise<void> {
    await this.revert(job.data.outreachId, {
      ...untouchedCheckout(),
      updatedAt: { lt: addHours(new Date(), -ABANDONED_CHECKOUT_HOURS) },
    })
  }

  // The satellite CAS is the claim: a card or hold landing between the read
  // and this write fails it, and the row stays a checkout.
  private async revert(
    outreachId: number,
    where: Prisma.OutreachRobocallWhereInput,
  ): Promise<boolean> {
    return this.client.$transaction(async (tx) => {
      const claimed = await tx.outreachRobocall.updateMany({
        where: { ...where, outreachId },
        data: {
          settleState: RobocallSettleState.draft,
          convertedFromDraftAt: null,
        },
      })
      if (claimed.count === 0) return false
      const row = await tx.outreach.findUniqueOrThrow({
        where: { id: outreachId },
        select: { date: true },
      })
      // A draft never carries `date`, which the send and hold sweeps read; the
      // day it was headed for becomes its planned day.
      await tx.outreach.update({
        where: { id: outreachId },
        data: {
          status: OutreachStatus.draft,
          plannedSendAt: row.date,
          date: null,
          scheduledLocalDate: null,
        },
      })
      await this.credits.unreserve(outreachId, tx)
      return true
    })
  }
}
