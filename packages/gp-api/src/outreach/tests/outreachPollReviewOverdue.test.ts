import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  type Mock,
  vi,
} from 'vitest'
import { OutreachStatus, OutreachType } from '@/generated/prisma'
import { useTestService } from '@/test-service'
import {
  OutreachPollReviewOverdueService,
  POLL_REVIEW_OVERDUE_LOG,
} from '../services/outreachPollReviewOverdue.service'

const service = useTestService({ jobs: true })

const ORG_SLUG = 'eo-poll-review-overdue'
const NEW_YORK_PAYMENT = new Date('2026-12-31T11:25:00Z')
const NEW_YEAR_SATURDAY = new Date('2027-01-02T11:33:06Z')
const SECOND_BUSINESS_DAY = new Date('2027-01-05T11:25:00Z')

const createPoll = (
  data: Partial<{
    status: OutreachStatus
    createdAt: Date
    approvedAt: Date
    deniedAt: Date
    pollReviewStartedAt: Date
  }> = {},
) =>
  service.prisma.outreach.create({
    data: {
      campaignId: null,
      organizationSlug: ORG_SLUG,
      outreachType: OutreachType.poll,
      status: OutreachStatus.pending,
      ...data,
    },
  })

const alertLines = (warn: Mock) =>
  warn.mock.calls.filter(([, message]) => message === POLL_REVIEW_OVERDUE_LOG)

let warn: Mock

beforeEach(async () => {
  await service.prisma.organization.create({
    data: { slug: ORG_SLUG, ownerId: service.user.id },
  })
  vi.useFakeTimers({ toFake: ['Date'], now: NEW_YEAR_SATURDAY })
  warn = vi.spyOn(
    service.app.get(OutreachPollReviewOverdueService).logger,
    'warn',
  )
})

afterEach(() => {
  warn.mockRestore()
  vi.useRealTimers()
})

describe('the pollReviewOverdue schedule', () => {
  it('does not flag a New Year payment over the holiday weekend', async () => {
    await createPoll({
      createdAt: NEW_YORK_PAYMENT,
      pollReviewStartedAt: NEW_YORK_PAYMENT,
    })

    await service.jobs.runSchedule('pollReviewOverdue')

    expect(alertLines(warn)).toHaveLength(0)
  })

  it('flags the poll only after its second business day in Eastern time', async () => {
    const poll = await createPoll({
      createdAt: new Date('2026-12-31T11:22:58Z'),
      pollReviewStartedAt: NEW_YORK_PAYMENT,
    })

    vi.setSystemTime(new Date(SECOND_BUSINESS_DAY.getTime() - 60_000))
    await service.jobs.runSchedule('pollReviewOverdue')
    expect(alertLines(warn)).toHaveLength(0)

    vi.setSystemTime(new Date(SECOND_BUSINESS_DAY.getTime() + 60_000))
    await service.jobs.runSchedule('pollReviewOverdue')
    const lines = alertLines(warn)
    expect(lines).toHaveLength(1)
    expect(lines[0]?.[0]).toMatchObject({ outreachId: poll.id })
  })

  it('logs a genuinely overdue poll and ignores the other queue states', async () => {
    const overdue = await createPoll({
      createdAt: new Date('2026-12-20T12:00:00Z'),
      pollReviewStartedAt: new Date('2026-12-20T12:00:00Z'),
    })
    await createPoll({
      createdAt: new Date('2026-12-20T12:00:00Z'),
      pollReviewStartedAt: new Date('2026-12-20T12:00:00Z'),
      approvedAt: new Date(),
    })
    await createPoll({
      createdAt: new Date('2026-12-20T12:00:00Z'),
      pollReviewStartedAt: new Date('2026-12-20T12:00:00Z'),
      deniedAt: new Date(),
    })
    await createPoll({
      createdAt: new Date('2026-12-20T12:00:00Z'),
      status: OutreachStatus.pending_payment,
    })
    await createPoll({
      createdAt: new Date('2026-12-30T12:00:00Z'),
      pollReviewStartedAt: new Date('2026-12-30T12:00:00Z'),
    })

    await service.jobs.runSchedule('pollReviewOverdue')

    const lines = alertLines(warn)
    expect(lines).toHaveLength(1)
    expect(lines[0]?.[0]).toMatchObject({ outreachId: overdue.id })
  })

  it('measures the SLA from payment time, not draft creation', async () => {
    const paidRecently = await createPoll({
      createdAt: new Date('2026-12-20T12:00:00Z'),
      pollReviewStartedAt: NEW_YORK_PAYMENT,
    })
    const paidLongAgo = await createPoll({
      createdAt: new Date('2026-12-31T11:22:58Z'),
      pollReviewStartedAt: new Date('2026-12-20T12:00:00Z'),
    })

    await service.jobs.runSchedule('pollReviewOverdue')

    const lines = alertLines(warn)
    expect(lines).toHaveLength(1)
    expect(lines[0]?.[0]).toMatchObject({ outreachId: paidLongAgo.id })
    expect(lines[0]?.[0]).not.toMatchObject({ outreachId: paidRecently.id })
  })
})
