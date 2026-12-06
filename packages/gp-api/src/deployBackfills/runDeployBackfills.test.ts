import { beforeEach, describe, expect, it, vi } from 'vitest'
import { ExperimentRunStatus } from '@/generated/prisma'
import { useTestService } from '@/test-service'
import {
  deployBackfillName,
  PMF_INBOX_ATTRIBUTES,
  runDeployBackfills,
} from './runDeployBackfills'

const emptyInbox = {
  ApproximateNumberOfMessages: '0',
  ApproximateNumberOfMessagesNotVisible: '0',
  ApproximateNumberOfMessagesDelayed: '0',
}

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
        'previousImageTag' | 'read' | 'readInboxAttributes' | 'requireComplete'
      >
    > = {},
  ) =>
    runDeployBackfills({
      prisma: service.prisma,
      read: async () => undefined,
      readInboxAttributes: async () => emptyInbox,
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

  it.each(['created', 'retry', 'active', 'failed'])(
    'blocks a %s PMF result job even if the run is terminal',
    async (state) => {
      await seedMarker(compatibilityTag, 'legacy')
      await seedPmfRun(ExperimentRunStatus.COMPLETED)
      const sql = vi
        .spyOn(service.prisma, '$queryRaw')
        .mockResolvedValueOnce([
          { id: 'result-job', name: 'agentExperimentResult', state },
        ])
      try {
        await expect(run()).rejects.toThrow(
          `pg-boss agentExperimentResult job result-job is ${state}`,
        )
        expect(sql).toHaveBeenCalledOnce()
        expect(migrate).not.toHaveBeenCalled()
        expect(await strictMarker()).toBeNull()
      } finally {
        sql.mockRestore()
      }
    },
  )

  it.each([
    ['agentExperimentResult-dlq', null, 'created'],
    ['agentExperimentResult-dlq', 'agentExperimentResult', 'retry'],
    ['legacy-pmf-result-dlq', 'agentExperimentResult', 'active'],
    ['legacy-pmf-result-dlq', 'agentExperimentResult', 'failed'],
  ])(
    'blocks %s with source %s in state %s until reconciled',
    async (queue, source, state) => {
      await seedMarker(compatibilityTag, 'legacy')
      await seedPmfRun(ExperimentRunStatus.COMPLETED)
      await service.prisma.$executeRaw`
        SELECT pgboss.create_queue(${queue}, '{"policy":"standard"}'::jsonb)
      `
      await service.prisma.$executeRaw`
        INSERT INTO pgboss.job (name, source_name, state)
        VALUES (${queue}, ${source}, ${state}::pgboss.job_state)
      `
      const readInboxAttributes = vi.fn(async () => emptyInbox)

      await expect(run({ readInboxAttributes })).rejects.toThrow(
        new RegExp(
          `${queue}.*is ${state}; reconcile PMF results before cutover`,
        ),
      )
      expect(readInboxAttributes).toHaveBeenCalledOnce()
      expect(migrate).not.toHaveBeenCalled()
      expect(await strictMarker()).toBeNull()

      await service.prisma.$executeRaw`
        UPDATE pgboss.job SET state = 'completed' WHERE name = ${queue}
      `
      await run({ readInboxAttributes })
      expect(await strictMarker()).not.toBeNull()
    },
  )

  it('rechecks result publication after migration and before reading the snapshot', async () => {
    await seedMarker(compatibilityTag, 'legacy')
    const { organizationSlug } = await seedPmfRun(ExperimentRunStatus.COMPLETED)
    await service.prisma.electedOffice.create({
      data: { organizationSlug, userId: service.user.id },
    })
    const read = vi.fn(async () => '{"status":"not_found"}')
    const sql = vi.spyOn(service.prisma, '$queryRaw')
    migrate.mockImplementationOnce(() => {
      sql.mockResolvedValueOnce([
        {
          id: 'late-result',
          name: 'agentExperimentResult-dlq',
          state: 'active',
        },
      ])
    })
    try {
      await expect(run({ read })).rejects.toThrow(
        'agentExperimentResult-dlq job late-result is active',
      )
      expect(read).not.toHaveBeenCalled()
      expect(await strictMarker()).toBeNull()
    } finally {
      sql.mockRestore()
    }
  })

  it.each(PMF_INBOX_ATTRIBUTES)(
    'blocks a nonempty SQS inbox (%s)',
    async (attribute) => {
      await seedMarker(compatibilityTag, 'legacy')
      await expect(
        run({
          readInboxAttributes: async () => ({
            ...emptyInbox,
            [attribute]: '1',
          }),
        }),
      ).rejects.toThrow(`SQS inbox reports ${attribute}=1`)
      expect(migrate).not.toHaveBeenCalled()
      expect(await strictMarker()).toBeNull()
    },
  )

  it('fails closed when SQS does not return inbox depth', async () => {
    await seedMarker(compatibilityTag, 'legacy')
    await expect(
      run({ readInboxAttributes: async () => ({}) }),
    ).rejects.toThrow(/SQS omitted ApproximateNumberOfMessages/)
    expect(migrate).not.toHaveBeenCalled()
    expect(await strictMarker()).toBeNull()
  })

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
