import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  type Mock,
  vi,
} from 'vitest'
import {
  OutreachHandoffApiStep,
  OutreachHandoffHandler,
  OutreachHandoffStatus,
  OutreachStatus,
  OutreachType,
  Prisma,
} from '@/generated/prisma'
import { useTestService } from '@/test-service'
import { SlackService } from '@/vendors/slack/services/slack.service'
import { recordManagedPanelHandoffAlarm } from '../observability/managedPanelHandoff.metrics'
import { OutreachTextHandoffService } from '../services/outreachTextHandoff.service'
import { OutreachTextIngestService } from '../services/outreachTextIngest.service'

vi.mock('../observability/managedPanelHandoff.metrics', () => ({
  recordManagedPanelHandoffAlarm: vi.fn(),
}))

const service = useTestService({ jobs: true })

let slug: string
let slackMessage: Mock<SlackService['message']>

const handoffs = () => service.app.get(OutreachTextHandoffService)

// 11am in Los Angeles, which is 19:00 UTC: a UTC-based cut-off or rendering
// would be off by the zone's offset.
const SEND_AT = new Date('2026-11-10T19:00:00Z')
const TIME_ZONE = 'America/Los_Angeles'
// The sweep's cut-off: the 48-hour reply window plus 6 hours of grace.
const CUTOFF = new Date(SEND_AT.getTime() + 54 * 60 * 60_000)
const daysAfterSend = (days: number) =>
  new Date(SEND_AT.getTime() + days * 24 * 60 * 60_000)
const minutesPastCutoff = (minutes: number) =>
  new Date(CUTOFF.getTime() + minutes * 60_000)

beforeEach(async () => {
  slug = `eo-handoff-${Date.now()}-${Math.random().toString(36).slice(2)}`
  await service.prisma.organization.create({
    data: { slug, ownerId: service.user.id },
  })
  slackMessage = vi.fn<SlackService['message']>().mockResolvedValue(undefined)
  vi.spyOn(service.app.get(SlackService), 'message').mockImplementation(
    slackMessage,
  )
})

const handoff = async (
  data: Partial<Prisma.OutreachTextHandoffUncheckedCreateInput> = {},
) => {
  const outreach = await service.prisma.outreach.create({
    data: {
      organizationSlug: slug,
      campaignId: null,
      outreachType: OutreachType.text,
      status: OutreachStatus.pending,
      textCount: 50,
    },
  })
  const row = await service.prisma.outreachTextHandoff.create({
    data: {
      outreachId: outreach.id,
      handler: OutreachHandoffHandler.agent,
      mode: 'auto',
      sendAt: SEND_AT,
      timeZone: TIME_ZONE,
      ...data,
    },
  })
  return { outreach, row }
}

const reload = (id: string) =>
  service.prisma.outreachTextHandoff.findUniqueOrThrow({ where: { id } })

describe('OutreachTextHandoffService.markOverdue', () => {
  it('flags a row with no replies past the cut-off and posts once', async () => {
    const { outreach, row } = await handoff()
    const now = minutesPastCutoff(1)

    expect(await handoffs().markOverdue(now)).toEqual([outreach.id])

    const after = await reload(row.id)
    expect(after.status).toBe(OutreachHandoffStatus.queued)
    expect(after.needsHumanReason).toBe('overdue')
    expect(after.needsHumanAt).toEqual(now)
    expect(slackMessage).toHaveBeenCalledTimes(1)
    const text = JSON.stringify(slackMessage.mock.calls[0]?.[0])
    expect(text).toContain(`Outreach: ${outreach.id}`)
    expect(text).toContain('Nov 10, 11:00 AM PST')

    expect(
      await handoffs().markOverdue(new Date(now.getTime() + 60_000)),
    ).toEqual([])
    expect(slackMessage).toHaveBeenCalledTimes(1)
  })

  it('leaves a row alone until the cut-off', async () => {
    const { row } = await handoff()

    expect(await handoffs().markOverdue(minutesPastCutoff(-1))).toEqual([])

    expect((await reload(row.id)).status).toBe(OutreachHandoffStatus.queued)
    expect(slackMessage).not.toHaveBeenCalled()
  })

  it('leaves a replies_submitted row alone', async () => {
    const { row } = await handoff({
      status: OutreachHandoffStatus.replies_submitted,
    })

    expect(await handoffs().markOverdue(minutesPastCutoff(30))).toEqual([])

    expect((await reload(row.id)).needsHumanAt).toBeNull()
    expect(slackMessage).not.toHaveBeenCalled()
  })

  it('leaves a sent api row unflagged and uncounted', async () => {
    const counter = vi.mocked(recordManagedPanelHandoffAlarm)
    const { row } = await handoff({
      handler: OutreachHandoffHandler.api,
      mode: 'shadow',
      apiStep: OutreachHandoffApiStep.sent,
      apiCampaignId: 'campaign-sent',
      sentAt: SEND_AT,
    })

    counter.mockClear()
    expect(await handoffs().markOverdue(minutesPastCutoff(30))).toEqual([])

    const after = await reload(row.id)
    expect(after.status).toBe(OutreachHandoffStatus.queued)
    expect(after.needsHumanAt).toBeNull()
    expect(after.needsHumanReason).toBeNull()
    expect(after.apiStep).toBe(OutreachHandoffApiStep.sent)
    expect(counter).toHaveBeenCalledWith('needs_human', 0)
    expect(slackMessage).not.toHaveBeenCalled()
  })

  it('flags an api row still short of sent, the never-sent backstop', async () => {
    const counter = vi.mocked(recordManagedPanelHandoffAlarm)
    const { outreach, row } = await handoff({
      handler: OutreachHandoffHandler.api,
      mode: 'shadow',
      apiStep: OutreachHandoffApiStep.checked,
      apiCampaignId: 'campaign-1',
    })
    const now = minutesPastCutoff(30)

    counter.mockClear()
    expect(await handoffs().markOverdue(now)).toEqual([outreach.id])

    const after = await reload(row.id)
    expect(after.status).toBe(OutreachHandoffStatus.queued)
    expect(after.needsHumanAt).toEqual(now)
    expect(after.needsHumanReason).toBe('overdue')
    expect(after.apiStep).toBe(OutreachHandoffApiStep.checked)
    expect(counter).toHaveBeenCalledWith('needs_human', 1)
    expect(slackMessage).toHaveBeenCalledTimes(1)
  })

  it('clears a stale overdue flag on a sent api row instead of counting it', async () => {
    const counter = vi.mocked(recordManagedPanelHandoffAlarm)
    const flaggedAt = minutesPastCutoff(1)
    const { row } = await handoff({
      handler: OutreachHandoffHandler.api,
      mode: 'shadow',
      apiStep: OutreachHandoffApiStep.sent,
      apiCampaignId: 'campaign-stale',
      sentAt: SEND_AT,
      needsHumanAt: flaggedAt,
      needsHumanReason: 'overdue',
    })

    counter.mockClear()
    expect(await handoffs().markOverdue(minutesPastCutoff(30))).toEqual([])

    const after = await reload(row.id)
    expect(after.needsHumanAt).toBeNull()
    expect(after.needsHumanReason).toBeNull()
    expect(counter).toHaveBeenCalledWith('needs_human', 0)
    expect(slackMessage).not.toHaveBeenCalled()
  })

  it('leaves manual rows alone', async () => {
    const { row } = await handoff({ handler: OutreachHandoffHandler.manual })

    await handoffs().markOverdue(minutesPastCutoff(30))

    expect((await reload(row.id)).status).toBe(OutreachHandoffStatus.queued)
    expect(slackMessage).not.toHaveBeenCalled()
  })

  it('posts once when overlapping runs race on the same row', async () => {
    await handoff()
    const now = minutesPastCutoff(30)

    const results = await Promise.all([
      handoffs().markOverdue(now),
      handoffs().markOverdue(now),
      handoffs().markOverdue(now),
    ])

    expect(results.flat()).toHaveLength(1)
    expect(slackMessage).toHaveBeenCalledTimes(1)
  })

  it('keeps the row flagged when Slack fails', async () => {
    const { row } = await handoff()
    slackMessage.mockRejectedValue(new Error('slack down'))

    await handoffs().markOverdue(minutesPastCutoff(30))

    expect((await reload(row.id)).needsHumanAt).toEqual(minutesPastCutoff(30))
  })
})

describe('needs_human alarm count', () => {
  it('counts a flagged row until its replies come in', async () => {
    const counter = vi.mocked(recordManagedPanelHandoffAlarm)
    counter.mockClear()
    const { row } = await handoff()

    await handoffs().markOverdue(minutesPastCutoff(30))
    expect(counter).toHaveBeenCalledWith('needs_human', 1)

    await service.prisma.outreachTextHandoff.update({
      where: { id: row.id },
      data: { status: OutreachHandoffStatus.replies_submitted },
    })
    counter.mockClear()
    await handoffs().markOverdue(minutesPastCutoff(60))
    expect(counter).toHaveBeenCalledWith('needs_human', 0)
  })

  it('stops counting a row once its wave closed without the replies', async () => {
    const counter = vi.mocked(recordManagedPanelHandoffAlarm)
    const enrollment = await service.prisma.managedCivicPanel.create({
      data: {
        organizationSlug: slug,
        inviteMessage: 'Reply JOIN to share your perspectives.',
        consentVersion: '2026-10-22',
        approvedAt: new Date(),
        goalMembers: 3,
      },
    })
    const wave = await service.prisma.managedPanelWave.create({
      data: { enrollmentId: enrollment.id, wave: 1 },
    })
    const { row } = await handoff()
    await service.prisma.outreach.update({
      where: { id: row.outreachId },
      data: { managedPanelWaveId: wave.id },
    })

    counter.mockClear()
    await handoffs().markOverdue(minutesPastCutoff(30))
    expect(counter).toHaveBeenCalledWith('needs_human', 1)

    await service.prisma.managedPanelWave.update({
      where: { id: wave.id },
      data: { closedAt: minutesPastCutoff(30) },
    })
    counter.mockClear()
    await handoffs().markOverdue(minutesPastCutoff(60))
    expect(counter).toHaveBeenCalledWith('needs_human', 0)
  })

  it('counts a flagged non-panel row for 7 days after sendAt, then drops it', async () => {
    const counter = vi.mocked(recordManagedPanelHandoffAlarm)
    await handoff()

    counter.mockClear()
    await handoffs().markOverdue(daysAfterSend(6))
    expect(counter).toHaveBeenCalledWith('needs_human', 1)

    counter.mockClear()
    await handoffs().markOverdue(daysAfterSend(8))
    expect(counter).toHaveBeenCalledWith('needs_human', 0)
  })

  it('still counts a stopped api row with a real failure reason', async () => {
    const counter = vi.mocked(recordManagedPanelHandoffAlarm)
    const stoppedAt = minutesPastCutoff(1)
    const { row } = await handoff({
      handler: OutreachHandoffHandler.api,
      mode: 'shadow',
      apiStep: OutreachHandoffApiStep.checked,
      apiCampaignId: 'campaign-stopped',
      needsHumanAt: stoppedAt,
      needsHumanReason: 'count_mismatch',
    })

    counter.mockClear()
    expect(await handoffs().markOverdue(minutesPastCutoff(30))).toEqual([])

    const after = await reload(row.id)
    expect(after.needsHumanAt).toEqual(stoppedAt)
    expect(after.needsHumanReason).toBe('count_mismatch')
    expect(counter).toHaveBeenCalledWith('needs_human', 1)
    expect(slackMessage).not.toHaveBeenCalled()
  })

  it('keeps counting a flagged panel-wave row past 7 days until its wave closes', async () => {
    const counter = vi.mocked(recordManagedPanelHandoffAlarm)
    const enrollment = await service.prisma.managedCivicPanel.create({
      data: {
        organizationSlug: slug,
        inviteMessage: 'Reply JOIN to share your perspectives.',
        consentVersion: '2026-10-22',
        approvedAt: new Date(),
        goalMembers: 3,
      },
    })
    const wave = await service.prisma.managedPanelWave.create({
      data: { enrollmentId: enrollment.id, wave: 1 },
    })
    const { row } = await handoff()
    await service.prisma.outreach.update({
      where: { id: row.outreachId },
      data: { managedPanelWaveId: wave.id },
    })

    counter.mockClear()
    await handoffs().markOverdue(daysAfterSend(8))
    expect(counter).toHaveBeenCalledWith('needs_human', 1)
  })
})

describe('an api row whose replies were ingested', () => {
  it('is never flagged overdue', async () => {
    const { outreach, row } = await handoff({
      handler: OutreachHandoffHandler.api,
      mode: 'auto',
      apiStep: OutreachHandoffApiStep.checked,
      apiCampaignId: 'campaign-ingested',
    })
    await service.prisma.outreach.update({
      where: { id: outreach.id },
      data: { status: OutreachStatus.in_progress },
    })
    await service.prisma.outreachTextRecipient.create({
      data: {
        outreachId: outreach.id,
        organizationSlug: slug,
        personId: 'person-1',
        phone: '+13035550101',
      },
    })

    await service.app.get(OutreachTextIngestService).ingestReplies({
      outreachId: outreach.id,
      sourceLabel: 'staff_upload',
      rows: [{ phone: '3035550101', content: 'A reply' }],
    })

    expect(await handoffs().markOverdue(minutesPastCutoff(30))).toEqual([])
    const after = await reload(row.id)
    expect(after.status).toBe(OutreachHandoffStatus.replies_submitted)
    expect(after.needsHumanAt).toBeNull()
    expect(slackMessage).not.toHaveBeenCalled()
  })
})

describe('outreachHandoffOverdueSweep', () => {
  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllEnvs()
  })

  it('does nothing on a preview stack', async () => {
    vi.stubEnv('OTEL_SERVICE_ENVIRONMENT', 'preview')
    vi.useFakeTimers({ toFake: ['Date'], now: minutesPastCutoff(1) })
    const { row } = await handoff()

    await service.jobs.runSchedule('outreachHandoffOverdueSweep')

    expect((await reload(row.id)).needsHumanAt).toBeNull()
    expect(slackMessage).not.toHaveBeenCalled()
  })

  it('flags an overdue row on dev and posts once across runs', async () => {
    vi.stubEnv('OTEL_SERVICE_ENVIRONMENT', 'dev')
    vi.useFakeTimers({ toFake: ['Date'], now: minutesPastCutoff(1) })
    const { row } = await handoff()

    await service.jobs.runSchedule('outreachHandoffOverdueSweep')
    await service.jobs.runSchedule('outreachHandoffOverdueSweep')

    expect((await reload(row.id)).needsHumanReason).toBe('overdue')
    expect(slackMessage).toHaveBeenCalledTimes(1)
  })
})
