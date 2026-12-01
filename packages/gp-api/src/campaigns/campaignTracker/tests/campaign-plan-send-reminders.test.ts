import { useTestService } from '@/test-service'
import { AnalyticsService } from '@/analytics/analytics.service'
import { EVENTS } from 'src/vendors/segment/segment.types'
import { addDays } from 'date-fns'
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  type MockInstance,
  vi,
} from 'vitest'
import {
  CampaignTaskType,
  OutreachStatus,
  OutreachType,
  TrackerTaskSkipReason,
} from '../../../generated/prisma'

// Runs the real campaignPlanSendReminders schedule and its per-campaign jobs
// (src/jobs/AGENTS.md § Tests).
const service = useTestService({ jobs: true })

const TODAY = new Date('2026-10-01T00:00:00.000Z')

let slugCount = 0

const createCampaign = async (
  overrides: { isDemo?: boolean; primaryResult?: string } = {},
) => {
  slugCount += 1
  const org = await service.prisma.organization.create({
    data: { slug: `send-reminders-org-${slugCount}`, ownerId: service.user.id },
  })
  return service.prisma.campaign.create({
    data: {
      userId: service.user.id,
      slug: `send-reminders-campaign-${slugCount}`,
      details: { electionDate: '2027-11-02' },
      organizationSlug: org.slug,
      isActive: true,
      ...overrides,
    },
  })
}

// Titles outside the catalog, so the tracker's date alignment leaves the
// seeded dates alone.
const createSend = (
  campaignId: number,
  daysFromToday: number,
  overrides: {
    flowType?: CampaignTaskType
    completed?: boolean
    skipReason?: TrackerTaskSkipReason
    title?: string
  } = {},
) =>
  service.prisma.campaignTrackerTask.create({
    data: {
      campaignId,
      title: overrides.title ?? `Send ${daysFromToday}`,
      description: '',
      week: 0,
      date: addDays(TODAY, daysFromToday),
      phase: 'active',
      flowType: overrides.flowType ?? CampaignTaskType.text,
      isDefaultTask: true,
      completed: overrides.completed ?? false,
      skipReason: overrides.skipReason,
    },
  })

let track: MockInstance<AnalyticsService['track']>

const reminders = () =>
  track.mock.calls.filter(
    ([, event]) => event === EVENTS.CampaignPlan.SendReminderTriggered,
  )

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-10-01T14:09Z') })
  track = vi
    .spyOn(service.app.get(AnalyticsService), 'track')
    .mockResolvedValue({ event: 'tracked', userId: 'tracked' })
})

afterEach(() => {
  vi.useRealTimers()
})

describe('Campaign plan send reminders', () => {
  it('reminds three days before a send', async () => {
    const campaign = await createCampaign()
    const send = await createSend(campaign.id, 3, {
      flowType: CampaignTaskType.robocall,
    })

    await service.jobs.runSchedule('campaignPlanSendReminders')

    expect(reminders()).toEqual([
      [
        campaign.userId,
        EVENTS.CampaignPlan.SendReminderTriggered,
        {
          campaignPlanTaskId: send.id,
          campaignPlanDueDate: '2026-10-04',
          stage: 'threeDaysBefore',
          channel: CampaignTaskType.robocall,
          taskTitle: send.title,
        },
        undefined,
        `${send.id}:reminder:threeDaysBefore:2026-10-04`,
      ],
    ])
  })

  it('reminds on the day and the day after', async () => {
    const dayOf = await createCampaign()
    const dayOfSend = await createSend(dayOf.id, 0)
    const dayAfter = await createCampaign()
    const dayAfterSend = await createSend(dayAfter.id, -1)

    await service.jobs.runSchedule('campaignPlanSendReminders')

    const sent = reminders().map(([, , properties]) => properties)
    expect(sent).toHaveLength(2)
    expect(sent).toContainEqual(
      expect.objectContaining({
        campaignPlanTaskId: dayOfSend.id,
        stage: 'dayOf',
      }),
    )
    expect(sent).toContainEqual(
      expect.objectContaining({
        campaignPlanTaskId: dayAfterSend.id,
        stage: 'dayAfter',
      }),
    )
  })

  it('sends one reminder a day, for the most urgent send', async () => {
    const campaign = await createCampaign()
    await createSend(campaign.id, 3)
    await createSend(campaign.id, -1)
    const today = await createSend(campaign.id, 0)

    await service.jobs.runSchedule('campaignPlanSendReminders')

    expect(reminders()).toHaveLength(1)
    expect(reminders()[0]?.[2]).toMatchObject({
      campaignPlanTaskId: today.id,
      stage: 'dayOf',
    })
  })

  it('skips sends that are done, set aside, or out of range', async () => {
    const campaign = await createCampaign()
    await createSend(campaign.id, 0, { completed: true })
    await createSend(campaign.id, 3, {
      skipReason: TrackerTaskSkipReason.notForMe,
    })
    await createSend(campaign.id, 2)
    await createSend(campaign.id, -2)
    await createSend(campaign.id, 0, {
      flowType: CampaignTaskType.doorKnocking,
    })

    await service.jobs.runSchedule('campaignPlanSendReminders')

    expect(reminders()).toEqual([])
  })

  it('still reminds about a send the candidate put off', async () => {
    const campaign = await createCampaign()
    const send = await createSend(campaign.id, 3, {
      skipReason: TrackerTaskSkipReason.later,
    })

    await service.jobs.runSchedule('campaignPlanSendReminders')

    expect(reminders()[0]?.[2]).toMatchObject({ campaignPlanTaskId: send.id })
  })

  it('stops once the send is scheduled from its plan task', async () => {
    const campaign = await createCampaign()
    const send = await createSend(campaign.id, 0)
    await service.prisma.outreach.create({
      data: {
        campaignId: campaign.id,
        organizationSlug: campaign.organizationSlug,
        outreachType: OutreachType.text,
        status: OutreachStatus.pending,
        trackerTaskId: send.id,
      },
    })

    await service.jobs.runSchedule('campaignPlanSendReminders')

    expect(reminders()).toEqual([])
    const after = await service.prisma.campaignTrackerTask.findUniqueOrThrow({
      where: { id: send.id },
    })
    expect(after.completed).toBe(true)
  })

  it('leaves out demo campaigns and campaigns that lost the primary', async () => {
    const demo = await createCampaign({ isDemo: true })
    await createSend(demo.id, 0)
    const lost = await createCampaign({ primaryResult: 'lost' })
    await createSend(lost.id, 0)

    await service.jobs.runSchedule('campaignPlanSendReminders')

    expect(reminders()).toEqual([])
  })

  it('follows a rescheduled date', async () => {
    const campaign = await createCampaign()
    const send = await createSend(campaign.id, 10)
    await service.prisma.campaignTrackerTask.update({
      where: { id: send.id },
      data: { date: addDays(TODAY, 3), rescheduledAt: new Date() },
    })

    await service.jobs.runSchedule('campaignPlanSendReminders')

    expect(reminders()[0]?.[2]).toMatchObject({
      campaignPlanTaskId: send.id,
      campaignPlanDueDate: '2026-10-04',
      stage: 'threeDaysBefore',
    })
  })
})
