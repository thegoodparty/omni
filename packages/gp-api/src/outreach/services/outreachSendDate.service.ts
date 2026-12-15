import {
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common'
import { addBusinessDays, format, max, parseISO } from 'date-fns'
import { formatInTimeZone } from 'date-fns-tz'
import {
  FOLLOW_UP_BUSINESS_DAYS,
  type OutreachSendDate,
  type OutreachSendDateCorrectionRequest,
} from '@goodparty_org/contracts'
import {
  OutreachStatus,
  OutreachType,
  PollIndividualMessageSender,
  Prisma,
} from '@/generated/prisma'
import { UNDRAWN_SAMPLE_WHERE } from '@/priorities/util/roundTwo.util'
import { createPrismaBase, MODELS } from '@/prisma/util/prisma.util'
import { DEFAULT_SEND_WINDOW_TIMEZONE } from '@/shared/util/sendWindowTimeZone.util'
import { roundTwoDrawCutoff } from './outreachServeSmsCreate.service'

const DAY = 'yyyy-MM-dd'

// The sends the results upload takes results for (outreachResultsAdmin's
// UPLOADABLE_STATUSES and RESULTS_OUTREACH_TYPES): handed to fulfilment, so
// there is a real day it went out.
const DISPATCHED_STATUSES: OutreachStatus[] = [
  OutreachStatus.in_progress,
  OutreachStatus.completed,
]
const TEXT_TYPES: OutreachType[] = [OutreachType.text, OutreachType.poll]

const SEND_SELECT = {
  id: true,
  status: true,
  campaignId: true,
  organizationSlug: true,
  managedPanelWaveId: true,
  scheduledLocalDate: true,
  sendDateCorrectedAt: true,
  sendDateCorrectedBy: true,
} satisfies Prisma.OutreachSelect

type SendRow = Prisma.OutreachGetPayload<{ select: typeof SEND_SELECT }>

// A follow-up moves with its first send only while its draw is not due:
// past the cutoff the daily schedule may already have queued the draw.
const movableFollowUpWhere = (
  roundOneOutreachId: number,
  now: Date,
): Prisma.OutreachWhereInput => ({
  roundOneOutreachId,
  status: OutreachStatus.pending,
  voterFileFilter: UNDRAWN_SAMPLE_WHERE,
  scheduledLocalDate: { gt: roundTwoDrawCutoff(now) },
})

/**
 * Staff's correction of the day a Serve text went out. Fulfilment sends by
 * hand through the vendor and can send before the scheduled day, and
 * nothing reports the real day back. Every surface dates a Serve text by
 * `scheduledLocalDate` (and by its first reply, when that is earlier), so
 * the correction is written there rather than to a second column, and the
 * audit stamps record who moved it and from what.
 */
@Injectable()
export class OutreachSendDateService extends createPrismaBase(MODELS.Outreach) {
  async readFor(outreachId: number): Promise<OutreachSendDate | null> {
    const row = await this.model.findFirst({
      where: { id: outreachId, outreachType: { in: TEXT_TYPES } },
      select: SEND_SELECT,
    })
    if (!row || (await this.refusal(row)) !== null) return null
    return this.describe(row)
  }

  async correct(
    outreachId: number,
    input: OutreachSendDateCorrectionRequest,
  ): Promise<OutreachSendDate> {
    const row = await this.model.findFirst({
      where: { id: outreachId, outreachType: { in: TEXT_TYPES } },
      select: SEND_SELECT,
    })
    if (!row) throw new NotFoundException(`No text outreach ${outreachId}`)
    const refusal = await this.refusal(row)
    if (refusal !== null) throw new ConflictException(refusal)

    const now = new Date()
    const stamp = {
      sendDateCorrectedAt: now,
      sendDateCorrectedBy: input.correctedBy,
    }
    const followUpOn = format(
      max([
        addBusinessDays(parseISO(input.sentOn), FOLLOW_UP_BUSINESS_DAYS),
        addBusinessDays(parseISO(roundTwoDrawCutoff(now)), 1),
      ]),
      DAY,
    )
    const movedFollowUp = await this.client.$transaction(async (tx) => {
      const { count } = await tx.outreach.updateMany({
        where: { id: outreachId, status: { in: DISPATCHED_STATUSES } },
        data: {
          ...stamp,
          scheduledLocalDate: input.sentOn,
          sendDateCorrectedFrom: row.scheduledLocalDate,
        },
      })
      if (count === 0) {
        throw new ConflictException(
          `Outreach ${outreachId} changed while its date was being saved. ` +
            'Nothing was written.',
        )
      }
      const followUp = await tx.outreach.findFirst({
        where: movableFollowUpWhere(outreachId, now),
        select: { id: true, scheduledLocalDate: true },
      })
      if (!followUp || followUp.scheduledLocalDate === followUpOn) return null
      await tx.outreach.updateMany({
        where: { id: followUp.id, ...movableFollowUpWhere(outreachId, now) },
        data: {
          ...stamp,
          scheduledLocalDate: followUpOn,
          sendDateCorrectedFrom: followUp.scheduledLocalDate,
        },
      })
      return followUp.id
    })

    this.logger.info(
      {
        outreachId,
        from: row.scheduledLocalDate,
        to: input.sentOn,
        correctedBy: input.correctedBy,
        followUpOutreachId: movedFollowUp,
        followUpOn: movedFollowUp === null ? null : followUpOn,
      },
      '[Outreach] staff corrected the day a text went out',
    )

    return this.describe(
      await this.model.findUniqueOrThrow({
        where: { id: outreachId },
        select: SEND_SELECT,
      }),
    )
  }

  // Why staff may not correct this send's date, or null when they may.
  private async refusal(row: SendRow): Promise<string | null> {
    if (row.campaignId !== null || !row.organizationSlug) {
      return 'Only a Serve text can have its sent date corrected here.'
    }
    if (row.managedPanelWaveId !== null) {
      return 'A civic panel wave records when it went out on its own.'
    }
    if (
      !row.status ||
      !DISPATCHED_STATUSES.includes(row.status) ||
      !row.scheduledLocalDate
    ) {
      return 'This text has not gone to fulfilment yet.'
    }
    const handedOff = await this.client.outreachTextRecipient.findFirst({
      where: { outreachId: row.id },
      select: { id: true },
    })
    return handedOff ? null : 'This text has not gone to fulfilment yet.'
  }

  private async describe(row: SendRow): Promise<OutreachSendDate> {
    const [firstReply, followUp] = await Promise.all([
      this.client.pollIndividualMessage.aggregate({
        where: {
          outreachId: row.id,
          sender: PollIndividualMessageSender.CONSTITUENT,
        },
        _min: { sentAt: true },
      }),
      this.model.findFirst({
        where: movableFollowUpWhere(row.id, new Date()),
        select: { scheduledLocalDate: true },
      }),
    ])
    const firstReplyAt = firstReply._min.sentAt
    return {
      sentOn: row.scheduledLocalDate ?? '',
      // In the zone the person feed dates sends in (sendDaysFor). It only
      // drives the page's warning, so a reply near midnight in a western
      // district may read a day late; no district lookup is worth that.
      firstReplyOn: firstReplyAt
        ? formatInTimeZone(firstReplyAt, DEFAULT_SEND_WINDOW_TIMEZONE, DAY)
        : null,
      followUpOn: followUp?.scheduledLocalDate ?? null,
      correctedAt: row.sendDateCorrectedAt,
      correctedBy: row.sendDateCorrectedBy,
    }
  }
}
