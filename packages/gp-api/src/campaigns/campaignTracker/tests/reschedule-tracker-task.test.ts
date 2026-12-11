import { useTestService } from '@/test-service'
import { AnalyticsService } from '@/analytics/analytics.service'
import { EVENTS } from 'src/vendors/segment/segment.types'
import { HttpStatus } from '@nestjs/common'
import { addDays, format } from 'date-fns'
import { describe, expect, it, vi } from 'vitest'
import { FeaturesService } from '@/features/services/features.service'
import {
  WIN_SMS_AUTO_APPROVE_FLAG,
  WIN_SMS_AUTO_REVIEW_FLAG,
} from '@/shared/util/winSmsHold.util'
import { CampaignTrackerTask } from '../../../generated/prisma'

const service = useTestService()

const BASE_PATH = '/v1/campaigns/tracker-tasks'
const ORG_SLUG = 'campaign-org-reschedule-tracker-task-test'
const orgHeaders = { headers: { 'x-organization-slug': ORG_SLUG } }

const day = (offset: number) =>
  format(addDays(new Date(), offset), 'yyyy-MM-dd')

const createTask = async ({
  title = 'Plan your launch event',
  date = new Date('2099-10-10'),
  details = {},
  completed = false,
  skipReason,
  flowType,
}: {
  title?: string
  date?: Date
  details?: Record<string, string>
  completed?: boolean
  skipReason?: 'later'
  flowType?: 'text' | 'robocall'
} = {}) => {
  const org = await service.prisma.organization.create({
    data: { slug: ORG_SLUG, ownerId: service.user.id },
  })
  const campaign = await service.prisma.campaign.create({
    data: {
      userId: service.user.id,
      slug: 'reschedule-tracker-task-campaign',
      details,
      organizationSlug: org.slug,
    },
  })
  return service.prisma.campaignTrackerTask.create({
    data: {
      campaignId: campaign.id,
      title,
      description: 'Pick a date and a place.',
      week: 0,
      date,
      phase: 'launch',
      isDefaultTask: true,
      completed,
      skipReason,
      flowType,
    },
  })
}

const reschedule = (id: string, body: Record<string, string>) =>
  service.client.put<CampaignTrackerTask>(
    `${BASE_PATH}/reschedule/${id}`,
    body,
    { ...orgHeaders, validateStatus: () => true },
  )

describe('Campaign tracker tasks - reschedule', () => {
  it('moves the task to the picked date and reports it', async () => {
    const track = vi
      .spyOn(service.app.get(AnalyticsService), 'track')
      .mockResolvedValue({ event: 'tracked', userId: 'tracked' })
    const task = await createTask()

    const result = await reschedule(task.id, {
      date: day(10),
      source: 'campaign_plan',
    })

    expect(result.status).toBe(HttpStatus.OK)
    expect(String(result.data.date).slice(0, 10)).toBe(day(10))
    expect(result.data.rescheduledAt).not.toBeNull()
    expect(result.data.skipReason).toBeNull()
    expect(track).toHaveBeenCalledWith(
      service.user.id,
      EVENTS.CampaignPlan.TaskRescheduled,
      {
        campaignPlanTaskId: task.id,
        taskTitle: task.title,
        channel: undefined,
        previousDate: '2099-10-10',
        newDate: day(10),
        source: 'campaign_plan',
      },
    )
  })

  // QA on #4154: moving a do-this-first task earlier moved the plan's start,
  // and with it about 20 other tasks.
  it('moves no other task when one moves earlier', async () => {
    const ein = await createTask({
      title: 'Get your EIN',
      date: new Date(`${day(6)}T00:00:00.000Z`),
      details: { electionDate: day(120) },
    })
    const other = await service.prisma.campaignTrackerTask.create({
      data: {
        campaignId: ein.campaignId,
        title: 'Design materials',
        description: 'Logo, palette, yard signs.',
        week: 0,
        date: new Date(`${day(6)}T00:00:00.000Z`),
        phase: 'launch',
        isDefaultTask: true,
      },
    })
    const readDates = async () => {
      const { data } = await service.client.get<CampaignTrackerTask[]>(
        BASE_PATH,
        orgHeaders,
      )
      return new Map(data.map((row) => [row.id, String(row.date).slice(0, 10)]))
    }
    const before = await readDates()

    await reschedule(ein.id, { date: day(1) })
    const after = await readDates()

    expect(after.get(ein.id)).toBe(day(1))
    expect(after.get(other.id)).toBe(before.get(other.id))
  })

  it('keeps the picked date when the tracker is read again', async () => {
    const task = await createTask({ title: 'Get your EIN' })
    await reschedule(task.id, { date: day(5) })

    const result = await service.client.get<CampaignTrackerTask[]>(
      BASE_PATH,
      orgHeaders,
    )

    const date = result.data.find((row) => row.id === task.id)?.date
    expect(String(date).slice(0, 10)).toBe(day(5))
  })

  it('takes the place of a put-off', async () => {
    const task = await createTask({ skipReason: 'later' })

    const result = await reschedule(task.id, { date: day(4) })

    expect(result.data.skipReason).toBeNull()
    expect(result.data.skippedAt).toBeNull()
  })

  it('refuses a date that is a fact', async () => {
    const task = await createTask({ title: 'Voter Registration Deadline' })

    const result = await reschedule(task.id, { date: day(5) })

    expect(result.status).toBe(HttpStatus.BAD_REQUEST)
  })

  it('refuses a done task', async () => {
    const task = await createTask({ completed: true })

    const result = await reschedule(task.id, { date: day(5) })

    expect(result.status).toBe(HttpStatus.BAD_REQUEST)
  })

  it('refuses a day that has passed', async () => {
    const task = await createTask()

    const result = await reschedule(task.id, { date: day(-3) })

    expect(result.status).toBe(HttpStatus.BAD_REQUEST)
  })

  const setFlags = ({
    review,
    approve,
  }: {
    review: boolean
    approve: boolean
  }) =>
    vi
      .spyOn(service.app.get(FeaturesService), 'isFeatureEnabled')
      .mockImplementation(
        async ({ feature }) =>
          (review && feature === WIN_SMS_AUTO_REVIEW_FLAG) ||
          (approve && feature === WIN_SMS_AUTO_APPROVE_FLAG),
      )
  const setAutoApprove = (on: boolean) => setFlags({ review: on, approve: on })

  // The picker holds sends to 48 hours out in the candidate's time zone; the
  // route keeps a day of slack for it, so UTC tomorrow can be her day two.
  it('refuses a text moved to today or tomorrow with auto-approve off', async () => {
    setAutoApprove(false)
    const task = await createTask({ flowType: 'text' })

    const today = await reschedule(task.id, { date: day(0) })
    const twoDaysOut = await reschedule(task.id, { date: day(2) })

    expect(today.status).toBe(HttpStatus.BAD_REQUEST)
    expect(twoDaysOut.status).toBe(HttpStatus.OK)
  })

  it('lets a text move to tomorrow with auto-approve on, not to yesterday', async () => {
    setAutoApprove(true)
    const task = await createTask({ flowType: 'text' })

    const yesterday = await reschedule(task.id, { date: day(-1) })
    const today = await reschedule(task.id, { date: day(0) })

    expect(yesterday.status).toBe(HttpStatus.BAD_REQUEST)
    expect(today.status).toBe(HttpStatus.OK)
  })

  it.each([
    { review: true, approve: false },
    { review: false, approve: true },
  ])(
    'keeps a text at 48 hours unless both flags are on (%o)',
    async (flags) => {
      setFlags(flags)
      const task = await createTask({ flowType: 'text' })

      const today = await reschedule(task.id, { date: day(0) })

      expect(today.status).toBe(HttpStatus.BAD_REQUEST)
    },
  )

  it('holds a robocall to 48 hours even with auto-approve on', async () => {
    setAutoApprove(true)
    const task = await createTask({ flowType: 'robocall' })

    const today = await reschedule(task.id, { date: day(0) })

    expect(today.status).toBe(HttpStatus.BAD_REQUEST)
  })

  it('lets a task that is not a send move to today', async () => {
    const task = await createTask()

    const result = await reschedule(task.id, { date: day(0) })

    expect(result.status).toBe(HttpStatus.OK)
  })

  it('refuses a day after Election Day', async () => {
    const task = await createTask({ details: { electionDate: day(20) } })

    const result = await reschedule(task.id, { date: day(21) })

    expect(result.status).toBe(HttpStatus.BAD_REQUEST)
  })

  it('refuses a date that is not a calendar day', async () => {
    const task = await createTask()

    const result = await reschedule(task.id, { date: 'next tuesday' })

    expect(result.status).toBe(HttpStatus.BAD_REQUEST)
  })

  it('404s on another campaign’s task', async () => {
    await createTask()

    const result = await reschedule('not-a-task', { date: day(5) })

    expect(result.status).toBe(HttpStatus.NOT_FOUND)
  })
})
