import { parseISO } from 'date-fns'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import {
  deployBackfillName,
  runDeployBackfills,
} from '@/deployBackfills/runDeployBackfills'
import { AgentRunStatus, ExperimentRunStatus } from '@/generated/prisma'
import { useTestService } from '@/test-service'
import { runMeetingScheduleBackfill } from './meetingScheduleBackfill'

const service = useTestService()
const organizationSlug = 'schedule-backfill'
const bucket = 'pmf-artifacts'
let electedOfficeId: string

const found = {
  status: 'found',
  rrule: 'FREQ=WEEKLY',
  meeting_name: 'City Council',
  time: '19:00',
  timezone: 'America/Chicago',
}
const invalid = { ...found, rrule: 'FREQ=WEEKLY;INTERVAL=0' }

const seedNative = (createdAt: string, artifact: typeof found) =>
  service.prisma.agentRun.create({
    data: {
      organizationSlug,
      agentName: 'meeting_schedule',
      status: AgentRunStatus.completed,
      createdAt: parseISO(createdAt),
      manifest: {},
      shapeHash: 'fixture',
      input: {},
      artifact,
    },
  })

const seedPmf = (createdAt: string, artifactKey: string) =>
  service.prisma.experimentRun.create({
    data: {
      organizationSlug,
      experimentType: 'meeting_schedule',
      status: ExperimentRunStatus.COMPLETED,
      createdAt: parseISO(createdAt),
      artifactBucket: bucket,
      artifactKey,
    },
  })

const seedInvalidRow = async () => {
  const run = await seedNative('2026-12-05', invalid)
  return service.prisma.meetingSchedule.create({
    data: {
      electedOfficeId,
      artifact: invalid,
      sourceRunId: run.id,
      sourceRunCreatedAt: run.createdAt,
    },
  })
}

beforeEach(async () => {
  await service.prisma.organization.create({
    data: { slug: organizationSlug, ownerId: service.user.id },
  })
  const office = await service.prisma.electedOffice.create({
    data: { userId: service.user.id, organizationSlug },
  })
  electedOfficeId = office.id
})

describe('strict schedule backfill', () => {
  const compatibilityTag = 'a'.repeat(40)
  const runtimeTag = 'b'.repeat(40)
  const strictMarker = deployBackfillName(runtimeTag, 'strict')

  beforeEach(async () => {
    await service.prisma.deployBackfill.create({
      data: { name: deployBackfillName(compatibilityTag, 'compat') },
    })
  })

  const run = (read: Parameters<typeof runDeployBackfills>[0]['read']) =>
    runDeployBackfills({
      prisma: service.prisma,
      read,
      readInboxAttributes: async () => ({
        ApproximateNumberOfMessages: '0',
        ApproximateNumberOfMessagesNotVisible: '0',
        ApproximateNumberOfMessagesDelayed: '0',
      }),
      lock: { acquire: vi.fn(), release: vi.fn() },
      migrate: vi.fn(),
      imageTag: runtimeTag,
      previousImageTag: compatibilityTag,
      requireComplete: true,
    })

  it('copies a legacy schedule with plain and ordinal monthly weekdays', async () => {
    const artifact = { ...found, rrule: 'FREQ=MONTHLY;BYDAY=TU,3TH' }
    const pmfRun = await seedPmf('2026-12-04', 'schedule.json')
    const read = vi.fn().mockResolvedValue(JSON.stringify(artifact))

    await run(read)

    expect(read).toHaveBeenCalledWith(bucket, 'schedule.json')
    await expect(
      service.prisma.meetingSchedule.findUniqueOrThrow({
        where: { electedOfficeId },
      }),
    ).resolves.toMatchObject({
      artifact,
      sourceRunId: pmfRun.runId,
      sourceRunCreatedAt: pmfRun.createdAt,
    })
    await expect(
      service.prisma.deployBackfill.findUniqueOrThrow({
        where: { name: strictMarker },
      }),
    ).resolves.toMatchObject({ name: strictMarker })
  })

  it.each(['FREQ=MONTHLY;BYDAY=TU,0TH', 'FREQ=YEARLY;BYMONTH=2;BYMONTHDAY=30'])(
    'stops the rollout for an unusable rule: %s',
    async (rrule) => {
      await seedPmf('2026-12-04', 'schedule.json')
      const read = vi
        .fn()
        .mockResolvedValue(JSON.stringify({ ...found, rrule }))

      await expect(run(read)).rejects.toThrow(
        'the rollout stops so no office loses its schedule',
      )

      await expect(service.prisma.meetingSchedule.count()).resolves.toBe(0)
      await expect(
        service.prisma.deployBackfill.findUnique({
          where: { name: strictMarker },
        }),
      ).resolves.toBeNull()
    },
  )
})

describe('runMeetingScheduleBackfill', () => {
  it.each(['native', 'PMF'] as const)(
    'skips invalid newer runs and repairs the row with the newest usable %s run',
    async (engine) => {
      const existing = await seedInvalidRow()
      await seedPmf('2026-12-04', 'invalid.json')
      const nativeWins = engine === 'native'
      const native = await seedNative(
        nativeWins ? '2026-12-03' : '2026-12-02',
        found,
      )
      const pmf = await seedPmf(
        nativeWins ? '2026-12-02' : '2026-12-03',
        'valid.json',
      )
      const read = vi.fn(async (artifactBucket: string, key: string) =>
        artifactBucket !== bucket
          ? undefined
          : JSON.stringify(
              key === 'invalid.json'
                ? { ...found, rrule: 'FREQ=WEEKLY;COUNT=0' }
                : found,
            ),
      )

      const report = await runMeetingScheduleBackfill(service.prisma, read)

      expect(report.written).toEqual([electedOfficeId])
      expect(report.unreadable).toEqual([])
      expect(read.mock.calls).toEqual(
        nativeWins
          ? [[bucket, 'invalid.json']]
          : [
              [bucket, 'invalid.json'],
              [bucket, 'valid.json'],
            ],
      )
      expect(
        await service.prisma.meetingSchedule.findUniqueOrThrow({
          where: { electedOfficeId },
        }),
      ).toMatchObject({
        id: existing.id,
        sourceRunId: nativeWins ? native.id : pmf.runId,
        sourceRunCreatedAt: nativeWins ? native.createdAt : pmf.createdAt,
        artifact: found,
      })
    },
  )

  it('preserves a valid live schedule written while repairing the row', async () => {
    const existing = await seedInvalidRow()
    await seedPmf('2026-12-04', 'valid.json')
    const live = { ...found, meeting_name: 'Live native schedule' }
    const read = async () => {
      await service.prisma.meetingSchedule.update({
        where: { electedOfficeId },
        data: { artifact: live, updatedAt: existing.updatedAt },
      })
      return JSON.stringify(found)
    }

    const report = await runMeetingScheduleBackfill(service.prisma, read)

    expect(report.upToDate).toEqual([electedOfficeId])
    expect(report.written).toEqual([])
    expect(report.unreadable).toEqual([])
    expect(
      await service.prisma.meetingSchedule.findUniqueOrThrow({
        where: { electedOfficeId },
      }),
    ).toMatchObject({ sourceRunId: existing.sourceRunId, artifact: live })
  })
})
