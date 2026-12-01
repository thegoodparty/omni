import { forwardRef, Inject, Injectable } from '@nestjs/common'
import { addDays, differenceInCalendarDays, subDays } from 'date-fns'
import { CampaignTaskType, Prisma } from '../../../generated/prisma'
import { createPrismaBase, MODELS } from 'src/prisma/util/prisma.util'
import {
  getMidnightForDate,
  parseIsoDateAsUTC,
  toDateOnlyString,
} from 'src/shared/util/date.util'
import { AnalyticsService } from '@/analytics/analytics.service'
import { WrapperType } from '@/shared/types/utility.types'
import { EVENTS } from 'src/vendors/segment/segment.types'
import { JobsService } from '@/jobs/jobs.service'
import type { JobRun } from '@/jobs/jobs.registry'
import { CampaignTrackerTasksService } from './campaignTrackerTasks.service'

export type SendReminderStage = 'threeDaysBefore' | 'dayOf' | 'dayAfter'

// Days from the run to the plan send, and the reminder that day earns.
// Ordered by urgency: when two sends land on one run, the first wins.
const STAGES: { daysUntil: number; stage: SendReminderStage }[] = [
  { daysUntil: 0, stage: 'dayOf' },
  { daysUntil: -1, stage: 'dayAfter' },
  { daysUntil: 3, stage: 'threeDaysBefore' },
]

const SEND_FLOW_TYPES: CampaignTaskType[] = [
  CampaignTaskType.text,
  CampaignTaskType.robocall,
]

const openPlanSends = (
  from: Date,
  to: Date,
): Prisma.CampaignTrackerTaskWhereInput => ({
  isDefaultTask: true,
  flowType: { in: SEND_FLOW_TYPES },
  completed: false,
  OR: [{ skipReason: null }, { skipReason: { not: 'notForMe' } }],
  date: { gte: from, lte: to },
})

@Injectable()
export class CampaignPlanSendRemindersService extends createPrismaBase(
  MODELS.CampaignTrackerTask,
) {
  constructor(
    private readonly trackerTasks: CampaignTrackerTasksService,
    @Inject(forwardRef(() => AnalyticsService))
    private readonly analytics: WrapperType<AnalyticsService>,
    private readonly jobs: JobsService,
  ) {
    super()
  }

  // The campaignPlanSendReminders schedule's worker. One job per campaign
  // with a plan send in reminder range, keyed to the day so a second run
  // sends nothing new.
  async fanOut(): Promise<void> {
    const today = getMidnightForDate(new Date())
    const rows = await this.model.findMany({
      where: {
        ...openPlanSends(subDays(today, 1), addDays(today, 3)),
        campaign: { isActive: true, isDemo: false },
      },
      select: { campaignId: true },
      distinct: ['campaignId'],
    })
    const date = today.toISOString().slice(0, 10)
    await this.jobs.sendMany(
      'campaignPlanSendRemindersCampaign',
      rows.map(({ campaignId }) => ({
        data: { campaignId, date },
        key: `${campaignId}:${date}`,
      })),
    )
    this.logger.info(
      { date, campaigns: rows.length },
      'Campaign plan send reminders fanned out',
    )
  }

  // At most one reminder per campaign a day, so sends dated close together
  // don't stack nudges. The tracker is brought up to date first, as the GET
  // does, so a send scheduled from the plan button has already closed its
  // task, and a closed race's texts have become robocalls.
  async sendCampaignReminder(
    job: JobRun<{ campaignId: number; date: string }>,
  ): Promise<void> {
    const { campaignId } = job.data
    const campaign = await this.client.campaign.findFirst({
      where: { id: campaignId, isActive: true, isDemo: false },
    })
    if (!campaign || campaign.primaryResult === 'lost') return

    await this.trackerTasks.completeTasksWithScheduledOutreach(campaign)
    await this.trackerTasks.alignTrackerTaskDates(campaign)

    const today = parseIsoDateAsUTC(job.data.date)
    const sends = await this.model.findMany({
      where: {
        campaignId,
        ...openPlanSends(subDays(today, 1), addDays(today, 3)),
      },
    })
    const reminder = STAGES.flatMap(({ daysUntil, stage }) =>
      sends
        .filter(
          (send) => differenceInCalendarDays(send.date, today) === daysUntil,
        )
        .map((send) => ({ send, stage })),
    )[0]
    if (!reminder) return

    const { send, stage } = reminder
    const dueDate = toDateOnlyString(send.date)
    await this.analytics.track(
      campaign.userId,
      EVENTS.CampaignPlan.SendReminderTriggered,
      {
        campaignPlanTaskId: send.id,
        campaignPlanDueDate: dueDate,
        stage,
        channel: send.flowType,
        taskTitle: send.title,
      },
      undefined,
      `${send.id}:reminder:${stage}:${dueDate}`,
    )
  }
}
