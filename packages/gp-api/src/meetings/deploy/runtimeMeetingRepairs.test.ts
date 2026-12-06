import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { parseISO } from 'date-fns'
import { expect, it } from 'vitest'
import { useTestService } from '@/test-service'
import { AgentRunStatus, ExperimentRunStatus, Prisma } from '@/generated/prisma'
import { parseIsoDateAsUTC } from '@/shared/util/date.util'

const service = useTestService()

it('reconciles missing and stale briefing timestamps from their named runs', async () => {
  const organizationSlug = 'runtime-meeting-repairs'
  await service.prisma.organization.create({
    data: { slug: organizationSlug, ownerId: service.user.id },
  })
  const office = await service.prisma.electedOffice.create({
    data: { userId: service.user.id, organizationSlug },
  })
  const native = await service.prisma.agentRun.create({
    data: {
      organizationSlug,
      agentName: 'meeting_briefing',
      status: AgentRunStatus.completed,
      createdAt: parseISO('2026-12-01T00:00:00Z'),
      manifest: {},
      shapeHash: 'fixture',
      input: {},
    },
  })
  const pmf = await service.prisma.experimentRun.create({
    data: {
      organizationSlug,
      experimentType: 'meeting_briefing',
      status: ExperimentRunStatus.COMPLETED,
      createdAt: parseISO('2026-12-02T00:00:00Z'),
    },
  })
  const stale = parseISO('2026-12-03T00:00:00Z')
  const slot = {
    electedOfficeId: office.id,
    meetingTime: '19:00',
    meetingTimezone: 'America/Chicago',
  }
  await service.prisma.meetingBriefing.createMany({
    data: [
      {
        ...slot,
        meetingDate: parseIsoDateAsUTC('2026-12-10'),
        agentRunId: native.id,
        sourceRunCreatedAt: stale,
      },
      {
        ...slot,
        meetingDate: parseIsoDateAsUTC('2026-12-11'),
        experimentRunId: pmf.runId,
        sourceRunCreatedAt: native.createdAt,
      },
      {
        ...slot,
        meetingDate: parseIsoDateAsUTC('2026-12-12'),
        agentRunId: native.id,
        experimentRunId: pmf.runId,
        sourceRunCreatedAt: native.createdAt,
      },
      {
        ...slot,
        meetingDate: parseIsoDateAsUTC('2026-12-13'),
        agentRunId: native.id,
      },
      {
        ...slot,
        meetingDate: parseIsoDateAsUTC('2026-12-14'),
        sourceRunCreatedAt: stale,
      },
    ],
  })

  const migration = await readFile(
    join(
      __dirname,
      '../../../prisma/schema/migrations',
      '20261206120000_runtime_meeting_repairs/migration.sql',
    ),
    'utf8',
  )
  await service.prisma.$executeRawUnsafe(migration)

  const briefings = await service.prisma.meetingBriefing.findMany({
    where: { electedOfficeId: office.id },
    orderBy: { meetingDate: Prisma.SortOrder.asc },
    select: { sourceRunCreatedAt: true },
  })
  expect(briefings.map((row) => row.sourceRunCreatedAt)).toEqual([
    native.createdAt,
    pmf.createdAt,
    pmf.createdAt,
    native.createdAt,
    stale,
  ])
})
