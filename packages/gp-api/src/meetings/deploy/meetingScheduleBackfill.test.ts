import { parseISO } from 'date-fns'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { useTestService } from '@/test-service'
import {
  AgentRunStatus,
  ExperimentRunStatus,
  type Prisma,
} from '@/generated/prisma'
import { runMeetingScheduleBackfill } from './meetingScheduleBackfill'

const service = useTestService()
const organizationSlug = 'schedule-backfill'
let electedOfficeId: string

const found = {
  status: 'found',
  rrule: 'FREQ=WEEKLY',
  meeting_name: 'City Council',
  time: '19:00',
  timezone: 'America/Chicago',
}
const invalid = { status: 'unexpected' }
const invalidRule = { ...found, rrule: 'FREQ=WEEKLY;BYDAY=INVALID' }

beforeEach(async () => {
  await service.prisma.organization.create({
    data: { slug: organizationSlug, ownerId: service.user.id },
  })
  const office = await service.prisma.electedOffice.create({
    data: { userId: service.user.id, organizationSlug },
  })
  electedOfficeId = office.id
})

const seedInvalidNativeRow = async (artifact: Prisma.InputJsonObject) => {
  const run = await service.prisma.agentRun.create({
    data: {
      organizationSlug,
      agentName: 'meeting_schedule',
      status: AgentRunStatus.completed,
      createdAt: parseISO('2026-12-02T00:00:00Z'),
      manifest: {},
      shapeHash: 'fixture',
      input: {},
      artifact,
    },
  })
  return service.prisma.meetingSchedule.create({
    data: {
      electedOfficeId,
      artifact,
      sourceRunId: run.id,
      sourceRunCreatedAt: run.createdAt,
    },
  })
}

const seedPmfCandidate = () =>
  service.prisma.experimentRun.create({
    data: {
      organizationSlug,
      experimentType: 'meeting_schedule',
      status: ExperimentRunStatus.COMPLETED,
      createdAt: parseISO('2026-12-01T00:00:00Z'),
      artifactBucket: 'pmf-artifacts',
      artifactKey: 'meeting_schedule/artifact.json',
    },
  })

describe('runMeetingScheduleBackfill', () => {
  it.each([invalid, invalidRule])(
    'replaces an invalid native product row (%j) with an older usable PMF schedule',
    async (artifact) => {
      const existing = await seedInvalidNativeRow(artifact)
      const pmf = await seedPmfCandidate()
      const read = vi.fn().mockResolvedValue(JSON.stringify(found))

      const report = await runMeetingScheduleBackfill(service.prisma, read)

      expect(report.written).toEqual([electedOfficeId])
      expect(report.upToDate).toEqual([])
      expect(report.unreadable).toEqual([])
      expect(read).toHaveBeenCalledWith(pmf.artifactBucket, pmf.artifactKey)
      expect(
        await service.prisma.meetingSchedule.findUniqueOrThrow({
          where: { electedOfficeId },
        }),
      ).toMatchObject({
        id: existing.id,
        sourceRunId: pmf.runId,
        sourceRunCreatedAt: pmf.createdAt,
        artifact: found,
      })
    },
  )

  it('preserves a newer valid live schedule published while the repair reads S3', async () => {
    const existing = await seedInvalidNativeRow(invalidRule)
    await seedPmfCandidate()
    const live = { ...found, meeting_name: 'Live native schedule' }
    const read = vi.fn(async () => {
      await service.prisma.meetingSchedule.update({
        where: { electedOfficeId },
        data: { artifact: live, updatedAt: existing.updatedAt },
      })
      return JSON.stringify(found)
    })

    const report = await runMeetingScheduleBackfill(service.prisma, read)

    expect(read).toHaveBeenCalledOnce()
    expect(report.written).toEqual([])
    expect(report.upToDate).toEqual([electedOfficeId])
    expect(report.unreadable).toEqual([])
    expect(
      await service.prisma.meetingSchedule.findUniqueOrThrow({
        where: { electedOfficeId },
      }),
    ).toMatchObject({ sourceRunId: existing.sourceRunId, artifact: live })
  })

  it.each([found, { status: 'not_found' }])(
    'leaves a valid product row (%j) current even without a run record',
    async (artifact) => {
      await service.prisma.meetingSchedule.create({
        data: {
          electedOfficeId,
          artifact,
          sourceRunId: 'pruned-run',
          sourceRunCreatedAt: parseISO('2026-12-03T00:00:00Z'),
        },
      })
      const read = vi.fn()

      const report = await runMeetingScheduleBackfill(service.prisma, read)

      expect(report.upToDate).toEqual([electedOfficeId])
      expect(report.noSchedule).toBe(0)
      expect(read).not.toHaveBeenCalled()
    },
  )

  it.each([invalid, invalidRule])(
    'never reports an unreadable stored row (%j) as already current',
    async (artifact) => {
      const existing = await seedInvalidNativeRow(artifact)
      const report = await runMeetingScheduleBackfill(
        service.prisma,
        async () => undefined,
      )

      expect(report.written).toEqual([])
      expect(report.upToDate).toEqual([])
      expect(report.unreadable).toEqual([
        { electedOfficeId, runId: existing.sourceRunId },
      ])
    },
  )
})
