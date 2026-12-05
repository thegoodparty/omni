import { describe, expect, it, vi } from 'vitest'
import { ExperimentRunStatus } from '@/generated/prisma'
import { useTestService } from '@/test-service'
import {
  deployBackfillName,
  runDeployBackfills,
  type DeployBackfillLock,
} from './runDeployBackfills'

const service = useTestService()

const SCHEDULE = {
  status: 'found',
  generated_at: '2026-11-23T00:00:00Z',
  meeting_name: 'City Council',
  location: 'City Hall',
  rrule: 'FREQ=MONTHLY;BYDAY=2MO',
  human: 'Second Monday of every month',
  time: '19:00',
  timezone: 'America/Chicago',
  duration_minutes: 120,
  sources: [{ url: 'https://city.gov/agendas', note: 'States the rule.' }],
  discovered_schedule_location: 'https://city.gov/agendas',
}

const lock = (): DeployBackfillLock & {
  acquire: ReturnType<typeof vi.fn>
  release: ReturnType<typeof vi.fn>
} => ({
  acquire: vi.fn(() => Promise.resolve()),
  release: vi.fn(() => Promise.resolve()),
})

const seedOffice = async () => {
  const slug = `deploy-backfill-${Date.now()}-${Math.random()}`
  await service.prisma.organization.create({
    data: { slug, ownerId: service.user.id },
  })
  return service.prisma.electedOffice.create({
    data: { organizationSlug: slug, userId: service.user.id },
  })
}

const seedPmfRun = (organizationSlug: string, artifactKey: string) =>
  service.prisma.experimentRun.create({
    data: {
      organizationSlug,
      experimentType: 'meeting_schedule',
      status: ExperimentRunStatus.COMPLETED,
      artifactBucket: 'schedule-bucket',
      artifactKey,
    },
  })

describe('runDeployBackfills', () => {
  it('writes the schedule, records the marker, and releases the lock', async () => {
    const office = await seedOffice()
    const run = await seedPmfRun(office.organizationSlug, 'pmf.json')
    const deployLock = lock()

    await runDeployBackfills({
      prisma: service.prisma,
      read: async () => JSON.stringify(SCHEDULE),
      lock: deployLock,
    })

    const row = await service.prisma.meetingSchedule.findUniqueOrThrow({
      where: { electedOfficeId: office.id },
    })
    expect(row.sourceRunId).toBe(run.runId)
    expect(
      await service.prisma.deployBackfill.findUnique({
        where: { name: deployBackfillName() },
      }),
    ).not.toBeNull()
    expect(deployLock.acquire).toHaveBeenCalledOnce()
    expect(deployLock.release).toHaveBeenCalledOnce()
  })

  it('skips the backfill once the marker exists', async () => {
    const office = await seedOffice()
    await seedPmfRun(office.organizationSlug, 'pmf.json')
    await service.prisma.deployBackfill.create({
      data: { name: deployBackfillName() },
    })
    const deployLock = lock()

    await runDeployBackfills({
      prisma: service.prisma,
      read: async () => {
        throw new Error('should not read S3')
      },
      lock: deployLock,
    })

    expect(
      await service.prisma.meetingSchedule.findUnique({
        where: { electedOfficeId: office.id },
      }),
    ).toBeNull()
    expect(deployLock.release).toHaveBeenCalledOnce()
  })

  it('leaves no marker and releases the lock when an artifact is unreadable', async () => {
    const office = await seedOffice()
    await seedPmfRun(office.organizationSlug, 'missing.json')
    const deployLock = lock()

    await expect(
      runDeployBackfills({
        prisma: service.prisma,
        read: async () => undefined,
        lock: deployLock,
      }),
    ).rejects.toThrow('could not be read')

    expect(
      await service.prisma.deployBackfill.findUnique({
        where: { name: deployBackfillName() },
      }),
    ).toBeNull()
    expect(deployLock.release).toHaveBeenCalledOnce()
  })
})
