import { beforeEach, describe, expect, it, vi } from 'vitest'
import { ExperimentRunStatus } from '@/generated/prisma'
import { useTestService } from '@/test-service'
import { deployBackfillName, runDeployBackfills } from './runDeployBackfills'

const compatibilityTag = 'a'.repeat(40)
const runtimeTag = 'b'.repeat(40)

it('names markers by image tag and mode and can address a legacy marker', () => {
  const legacy = `2026-12-05-meeting-schedule:${compatibilityTag}`
  expect(deployBackfillName(compatibilityTag, 'legacy')).toBe(legacy)
  expect(deployBackfillName(compatibilityTag, 'permissive')).toBe(
    `${legacy}:permissive`,
  )
  expect(deployBackfillName(compatibilityTag, 'strict')).toBe(
    `${legacy}:strict`,
  )
})

describe('strict deploy backfill', () => {
  const service = useTestService()
  const migrate = vi.fn()
  const run = (
    overrides: Partial<
      Pick<
        Parameters<typeof runDeployBackfills>[0],
        'previousImageTag' | 'read' | 'requireComplete'
      >
    > = {},
  ) =>
    runDeployBackfills({
      prisma: service.prisma,
      read: async () => undefined,
      lock: {
        acquire: async () => undefined,
        release: async () => undefined,
      },
      migrate,
      imageTag: runtimeTag,
      previousImageTag: compatibilityTag,
      requireComplete: true,
      ...overrides,
    })

  const seedMarker = (
    tag: string,
    mode: Parameters<typeof deployBackfillName>[1],
  ) =>
    service.prisma.deployBackfill.create({
      data: { name: deployBackfillName(tag, mode) },
    })
  const strictMarker = () =>
    service.prisma.deployBackfill.findUnique({
      where: { name: deployBackfillName(runtimeTag, 'strict') },
    })
  const seedPmfRun = async (status: ExperimentRunStatus) => {
    const { slug } = await service.prisma.organization.create({
      data: { slug: 'legacy-pmf-office', ownerId: service.user.id },
    })
    return service.prisma.experimentRun.create({
      data: {
        organizationSlug: slug,
        experimentType: 'meeting_schedule',
        status,
        artifactBucket: 'schedules',
        artifactKey: 'legacy.json',
      },
    })
  }

  beforeEach(() => {
    migrate.mockReset()
  })

  it('rejects a missing marker for the image that is actually serving', async () => {
    await seedMarker(compatibilityTag, 'permissive')
    await seedMarker('c'.repeat(40), 'legacy')
    await expect(run()).rejects.toThrow(compatibilityTag)
    expect(migrate).not.toHaveBeenCalled()
    expect(await strictMarker()).toBeNull()
  })

  it('accepts a legacy compatibility marker but does not skip strict work', async () => {
    await seedMarker(compatibilityTag, 'legacy')
    await seedMarker(runtimeTag, 'legacy')
    await seedMarker(runtimeTag, 'permissive')
    await run()
    expect(await strictMarker()).not.toBeNull()
  })

  it('does not count the runtime image itself as a legacy release', async () => {
    await seedMarker(runtimeTag, 'legacy')
    await expect(run({ previousImageTag: runtimeTag })).rejects.toThrow(
      runtimeTag,
    )
    expect(migrate).not.toHaveBeenCalled()
    expect(await strictMarker()).toBeNull()
  })

  it('accepts a previous strict marker and a same-image retry after rollout', async () => {
    await seedMarker(compatibilityTag, 'strict')
    await run()
    const applied = await strictMarker()
    expect(applied).not.toBeNull()
    await run({ previousImageTag: runtimeTag })
    expect(await strictMarker()).toEqual(applied)
  })

  it.each([
    ExperimentRunStatus.QUEUED,
    ExperimentRunStatus.RUNNING,
    ExperimentRunStatus.AWAITING_RESUME,
  ])(
    'blocks %s PMF runs before migration and allows a retry after drain',
    async (status) => {
      await seedMarker(compatibilityTag, 'legacy')
      const { runId } = await seedPmfRun(status)
      await expect(run()).rejects.toThrow(/PMF is not drained/)
      expect(migrate).not.toHaveBeenCalled()
      expect(await strictMarker()).toBeNull()

      await service.prisma.experimentRun.update({
        where: { runId },
        data: { status: ExperimentRunStatus.COMPLETED },
      })
      await run()
      expect(await strictMarker()).not.toBeNull()
    },
  )

  it('still checks drain on a retry with a strict marker', async () => {
    await seedMarker(runtimeTag, 'strict')
    await seedPmfRun(ExperimentRunStatus.RUNNING)
    await expect(run({ previousImageTag: runtimeTag })).rejects.toThrow(
      /PMF is not drained/,
    )
    expect(migrate).not.toHaveBeenCalled()
  })

  it('leaves no strict marker for an unreadable schedule and retries the same image', async () => {
    await seedMarker(compatibilityTag, 'legacy')
    const { organizationSlug } = await seedPmfRun(ExperimentRunStatus.COMPLETED)
    await service.prisma.electedOffice.create({
      data: { organizationSlug, userId: service.user.id },
    })
    await run({ requireComplete: false })
    await expect(run()).rejects.toThrow(/could not be read/)
    expect(await strictMarker()).toBeNull()

    await run({ read: async () => '{"status":"not_found"}' })
    expect(await strictMarker()).not.toBeNull()
  })
})
