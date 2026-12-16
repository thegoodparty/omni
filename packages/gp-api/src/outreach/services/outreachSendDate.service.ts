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
  OutreachHandoffHandler,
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

const FIRST_SEND_SEQ = 1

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
  sentOn: true,
  sendDateCorrectedAt: true,
  sendDateCorrectedBy: true,
  textHandoffs: {
    where: { sendSeq: FIRST_SEND_SEQ },
    take: 1,
    select: { handler: true, sentAt: true, timeZone: true },
  },
} satisfies Prisma.OutreachSelect

type SendRow = Prisma.OutreachGetPayload<{ select: typeof SEND_SELECT }>

type Tx = Prisma.TransactionClient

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

const RESULTS_UPLOAD = 'results upload'
const SCALE_TO_WIN_SWEEP = 'scale to win sweep'

const SENDER_RECORDED =
  'Scale to Win recorded when this text went out, so it cannot be changed here.'

// A send handed to Scale to Win through its API has its start recorded by
// the sweep (`s2wPanelWaveSweep`), in the hand-off's own zone. That is the
// real day, so staff see it but cannot override it.
const senderSentOn = (row: SendRow): string | null => {
  const handoff = row.textHandoffs[0]
  return handoff?.handler === OutreachHandoffHandler.api && handoff.sentAt
    ? formatInTimeZone(handoff.sentAt, handoff.timeZone, DAY)
    : null
}

/**
 * The day a Serve text really went out. Fulfilment sends by hand through
 * the vendor and can send before the scheduled day, and nothing reports
 * the real day back, so it is its own column (`sentOn`) that every surface
 * reads ahead of `scheduledLocalDate` and the first reply. The results
 * upload fills it from the file's earliest outbound row; staff can set it
 * by hand, and a day staff set is never overwritten by an upload.
 */
@Injectable()
export class OutreachSendDateService extends createPrismaBase(MODELS.Outreach) {
  async readFor(outreachId: number): Promise<OutreachSendDate | null> {
    const row = await this.model.findFirst({
      where: { id: outreachId, outreachType: { in: TEXT_TYPES } },
      select: SEND_SELECT,
    })
    if (!row || !this.isServe(row)) return null
    if (senderSentOn(row) === null && (await this.refusal(row)) !== null) {
      return null
    }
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
    const movedFollowUp = await this.client.$transaction(async (tx) => {
      const { count } = await tx.outreach.updateMany({
        where: { id: outreachId, status: { in: DISPATCHED_STATUSES } },
        data: {
          ...stamp,
          sentOn: input.sentOn,
          sendDateCorrectedFrom: row.sentOn ?? row.scheduledLocalDate,
        },
      })
      if (count === 0) {
        throw new ConflictException(
          `Outreach ${outreachId} changed while its date was being saved. ` +
            'Nothing was written.',
        )
      }
      return this.moveFollowUp(tx, outreachId, input.sentOn, now, stamp)
    })

    this.logger.info(
      {
        outreachId,
        from: row.sentOn ?? row.scheduledLocalDate,
        to: input.sentOn,
        correctedBy: input.correctedBy,
        followUpOutreachId: movedFollowUp,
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

  // The results upload's earliest outbound row is the best evidence of the
  // day a text went out that nothing but staff can give. It only ever moves
  // the day earlier, and never touches a day staff set.
  async fillFromResults(
    outreachId: number,
    firstOutboundAt: Date,
  ): Promise<void> {
    const row = await this.model.findFirst({
      where: { id: outreachId, outreachType: { in: TEXT_TYPES } },
      select: SEND_SELECT,
    })
    if (!row || (await this.refusal(row)) !== null) return
    const sentOn = formatInTimeZone(
      firstOutboundAt,
      DEFAULT_SEND_WINDOW_TIMEZONE,
      DAY,
    )
    const now = new Date()
    const movedFollowUp = await this.client.$transaction(async (tx) => {
      const { count } = await tx.outreach.updateMany({
        where: {
          id: outreachId,
          // A follow-up carries the stamp from being moved with its first
          // send, so only a set `sentOn` beside a stamp is staff's day.
          OR: [
            { sentOn: null },
            { sentOn: { gt: sentOn }, sendDateCorrectedAt: null },
          ],
        },
        data: { sentOn },
      })
      if (count === 0) return undefined
      return this.moveFollowUp(tx, outreachId, sentOn, now, {
        sendDateCorrectedAt: now,
        sendDateCorrectedBy: RESULTS_UPLOAD,
      })
    })
    if (movedFollowUp === undefined) return
    this.logger.info(
      {
        outreachId,
        from: row.sentOn ?? row.scheduledLocalDate,
        to: sentOn,
        followUpOutreachId: movedFollowUp,
      },
      '[Outreach] results upload set the day a text went out',
    )
  }

  // The sweep saw a send it built through Scale to Win begin, which is the
  // real day. `senderSentOn` hides `sentOn` from staff and the upload once an
  // api row has `sentAt`, so this is the only writer left. The day is read in
  // the hand-off's zone, the one `senderSentOn` shows staff, so the two never
  // disagree near midnight. It runs in the transaction that records `sentAt`,
  // so one cannot land without the other. A day already set, by staff or by
  // an upload that ran first, stays.
  async recordFromSender(
    tx: Tx,
    outreachId: number,
    sentAt: Date,
    timeZone: string,
  ): Promise<void> {
    const sentOn = formatInTimeZone(sentAt, timeZone, DAY)
    const now = new Date()
    const { count } = await tx.outreach.updateMany({
      where: { id: outreachId, sentOn: null },
      data: { sentOn },
    })
    if (count === 0) return
    const followUpOutreachId = await this.moveFollowUp(
      tx,
      outreachId,
      sentOn,
      now,
      {
        sendDateCorrectedAt: now,
        sendDateCorrectedBy: SCALE_TO_WIN_SWEEP,
      },
    )
    this.logger.info(
      { outreachId, to: sentOn, followUpOutreachId },
      '[Outreach] Scale to Win recorded the day a text went out',
    )
  }

  // The follow-up goes FOLLOW_UP_BUSINESS_DAYS after the real send, but
  // never onto a day whose draw is already due, which would skip review.
  private async moveFollowUp(
    tx: Tx,
    outreachId: number,
    sentOn: string,
    now: Date,
    stamp: { sendDateCorrectedAt: Date; sendDateCorrectedBy: string },
  ): Promise<number | null> {
    const followUpOn = format(
      max([
        addBusinessDays(parseISO(sentOn), FOLLOW_UP_BUSINESS_DAYS),
        addBusinessDays(parseISO(roundTwoDrawCutoff(now)), 1),
      ]),
      DAY,
    )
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
  }

  private isServe(row: SendRow): boolean {
    return row.campaignId === null && !!row.organizationSlug
  }

  // Why this send's day may not be set, or null when it may.
  private async refusal(row: SendRow): Promise<string | null> {
    if (!this.isServe(row)) {
      return 'Only a Serve text can have its sent date corrected here.'
    }
    if (senderSentOn(row) !== null) return SENDER_RECORDED
    if (row.managedPanelWaveId !== null) {
      return 'A civic panel wave records when it went out on its own.'
    }
    if (!row.status || !DISPATCHED_STATUSES.includes(row.status)) {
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
    const recorded = senderSentOn(row)
    return {
      sentOn: recorded ?? row.sentOn,
      senderRecorded: recorded !== null,
      scheduledOn: row.scheduledLocalDate,
      // In the zone `sentOn` is filled in from an upload. It only drives
      // the page's warning, so a reply near midnight in a western district
      // may read a day late; no district lookup is worth that.
      firstReplyOn: firstReplyAt
        ? formatInTimeZone(firstReplyAt, DEFAULT_SEND_WINDOW_TIMEZONE, DAY)
        : null,
      followUpOn: followUp?.scheduledLocalDate ?? null,
      correctedAt: row.sendDateCorrectedAt,
      correctedBy: row.sendDateCorrectedBy,
    }
  }
}
