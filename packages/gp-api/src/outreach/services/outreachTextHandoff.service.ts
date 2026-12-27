import { Injectable } from '@nestjs/common'
import { subDays, subHours } from 'date-fns'
import { formatInTimeZone } from 'date-fns-tz'
import {
  OutreachHandoffHandler,
  OutreachHandoffStatus,
} from '@/generated/prisma'
import { createPrismaBase, MODELS } from '@/prisma/util/prisma.util'
import { getUserFullName } from '@/users/util/users.util'
import { SlackService } from '@/vendors/slack/services/slack.service'
import {
  SlackChannel,
  SlackMessageType,
} from '@/vendors/slack/slackService.types'
import { recordManagedPanelHandoffAlarm } from '../observability/managedPanelHandoff.metrics'

export const HANDOFF_OVERDUE_REASON = 'overdue'
// Agent hand-offs do not run through gp-api's Scale to Win sweep, so gp-api
// never hears that a wave was scheduled, only that its replies landed. The
// only overdue signal for them is no replies by the end of the 48-hour reply
// window plus a few hours for the swarm to export and upload them. API rows
// record their own build and send progress and flag real failures with their
// own reason, so they never belong in this overdue sweep.
const OVERDUE_AFTER_SEND_HOURS = 48 + 6
const NON_PANEL_ALARM_DAYS = 7

// Dev is where the metrics must show first and prod is what they protect. Not
// previews: every PR stack would post the same rows at once.
const OVERDUE_DEPLOY_ENVIRONMENTS = new Set(['dev', 'prod'])

@Injectable()
export class OutreachTextHandoffService extends createPrismaBase(
  MODELS.OutreachTextHandoff,
) {
  constructor(private readonly slack: SlackService) {
    super()
  }

  // The outreachHandoffOverdueSweep schedule's worker, every 15 minutes, so
  // a missed export is flagged within the hour. The `updateMany where
  // needsHumanAt = null` in markOverdue elects one winner per row, so a
  // retried run posts once. A failure throws so the run retries.
  async sweepOverdue(): Promise<void> {
    if (
      !OVERDUE_DEPLOY_ENVIRONMENTS.has(
        process.env.OTEL_SERVICE_ENVIRONMENT ?? '',
      )
    ) {
      return
    }
    await this.markOverdue(new Date())
  }

  /**
   * Flags to a person every agent row with no replies well past its reply
   * window, and counts the rows that need one. Returns the outreach ids
   * flagged. API rows are excluded: they have no swarm export and gp-api
   * tracks their progress itself.
   */
  async markOverdue(now: Date): Promise<number[]> {
    const due = await this.model.findMany({
      where: {
        handler: OutreachHandoffHandler.agent,
        status: OutreachHandoffStatus.queued,
        needsHumanAt: null,
        sendAt: { lte: subHours(now, OVERDUE_AFTER_SEND_HOURS) },
      },
      select: { id: true, outreachId: true },
    })

    const moved: number[] = []
    for (const { id, outreachId } of due) {
      const claimed = await this.model.updateMany({
        where: {
          id,
          status: OutreachHandoffStatus.queued,
          needsHumanAt: null,
        },
        data: {
          needsHumanAt: now,
          needsHumanReason: HANDOFF_OVERDUE_REASON,
        },
      })
      if (claimed.count === 0) continue
      moved.push(outreachId)
      try {
        await this.announceOverdue(id)
      } catch (err) {
        this.logger.error({ err, handoffId: id }, 'Overdue notice failed')
      }
    }

    if (moved.length > 0) {
      this.logger.info(
        { outreachIds: moved },
        'Text hand-offs flagged as overdue',
      )
    }

    recordManagedPanelHandoffAlarm(
      'needs_human',
      await this.model.count({
        where: {
          status: OutreachHandoffStatus.queued,
          needsHumanAt: { not: null },
          // The alarm ends with the wave: once the wave job closes it without
          // replies there is nothing left to upload, and counting it forever
          // would page with no way to clear it. A send with no wave has no
          // such end, and the results upload refuses an empty file, so it
          // drops off after a week instead.
          OR: [
            {
              outreach: { managedPanelWave: { is: null } },
              sendAt: { gte: subDays(now, NON_PANEL_ALARM_DAYS) },
            },
            { outreach: { managedPanelWave: { is: { closedAt: null } } } },
          ],
        },
      }),
    )
    return moved
  }

  private async announceOverdue(id: string): Promise<void> {
    const row = await this.model.findUniqueOrThrow({
      where: { id },
      select: {
        outreachId: true,
        sendAt: true,
        timeZone: true,
        outreach: {
          select: {
            managedPanelWave: { select: { wave: true } },
            organization: {
              select: {
                owner: true,
              },
            },
          },
        },
      },
    })
    const { owner } = row.outreach.organization ?? {}
    const official = (owner && getUserFullName(owner)) || 'Unknown'
    const wave = row.outreach.managedPanelWave?.wave
    const sendTime = formatInTimeZone(
      row.sendAt,
      row.timeZone,
      'EEE MMM d, h:mm a zzz',
    )

    await this.slack.message(
      {
        blocks: [
          {
            type: SlackMessageType.HEADER,
            text: {
              type: SlackMessageType.PLAIN_TEXT,
              text: 'Text wave replies missing, needs a person',
              emoji: true,
            },
          },
          {
            type: SlackMessageType.SECTION,
            text: {
              type: SlackMessageType.MRKDWN,
              text:
                'No replies have come in for this send. Check it was sent in ' +
                'Scale to Win, then export the replies and upload them in ' +
                'gp-admin.\n' +
                `• Official: ${official}\n` +
                `• Outreach: ${row.outreachId}\n` +
                `• Wave: ${wave ?? 'n/a'}\n` +
                `• Send time: ${sendTime}`,
            },
          },
        ],
      },
      SlackChannel.botTevynApi,
    )
  }
}
