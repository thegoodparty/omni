import { parseISO } from 'date-fns'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { AgentRunStatus, ExperimentRunStatus } from '@/generated/prisma'
import { useTestService } from '@/test-service'
import {
  deployBackfillName,
  MEETING_SCHEDULE_BACKFILL,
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
const nextTag = 'c'.repeat(40)

it('names markers by image tag and mode', () => {
  const prefix = `${MEETING_SCHEDULE_BACKFILL}:${compatibilityTag}`
  expect(deployBackfillName(compatibilityTag, 'compat')).toBe(
    `${prefix}:compat`,
  )
  expect(deployBackfillName(compatibilityTag, 'permissive')).toBe(
    `${prefix}:permissive`,
  )
  expect(deployBackfillName(compatibilityTag, 'strict')).toBe(
    `${prefix}:strict`,
  )
})

describe('strict deploy backfill', () => {
  const service = useTestService()
  const migrate = vi.fn()
  const run = (
    overrides: Partial<
      Pick<
        Parameters<typeof runDeployBackfills>[0],
        | 'imageTag'
        | 'previousImageTag'
        | 'read'
        | 'readInboxAttributes'
        | 'requireComplete'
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
  const seedLegacyMarker = (tag: string) =>
    service.prisma.deployBackfill.create({
      data: { name: `${MEETING_SCHEDULE_BACKFILL}:${tag}` },
    })
  const strictMarker = (tag = runtimeTag) =>
    service.prisma.deployBackfill.findUnique({
      where: { name: deployBackfillName(tag, 'strict') },
    })
  const preservationMarker = () =>
    service.prisma.deployBackfill.findUnique({
      where: { name: '2026-12-07-legacy-run-preservation' },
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
    await seedMarker(nextTag, 'compat')
    await seedMarker(nextTag, 'strict')
    await seedLegacyMarker(compatibilityTag)
    await expect(run()).rejects.toThrow(compatibilityTag)
    expect(migrate).not.toHaveBeenCalled()
    expect(await strictMarker()).toBeNull()
  })

  it('requires the serving tag even when the incoming image is marked', async () => {
    await seedMarker(runtimeTag, 'strict')
    await expect(run({ previousImageTag: undefined })).rejects.toThrow(
      'Strict backfill requires the currently serving image tag',
    )
    expect(migrate).not.toHaveBeenCalled()
  })

  it('accepts an explicit compatibility marker but does not skip strict work', async () => {
    await seedMarker(compatibilityTag, 'compat')
    await seedLegacyMarker(runtimeTag)
    await seedMarker(runtimeTag, 'permissive')
    await run()
    expect(await strictMarker()).not.toBeNull()
    expect(await preservationMarker()).toBeNull()
  })

  it('requires a strict marker to retry the currently serving runtime image', async () => {
    await seedLegacyMarker(runtimeTag)
    await seedMarker(runtimeTag, 'permissive')
    await seedMarker(runtimeTag, 'compat')
    await expect(run({ previousImageTag: runtimeTag })).rejects.toThrow(
      runtimeTag,
    )
    expect(migrate).not.toHaveBeenCalled()
    expect(await strictMarker()).toBeNull()
  })

  it.each([runtimeTag, nextTag])(
    'preserves history without rerunning cutover work (%s)',
    async (imageTag) => {
      const applied = await seedMarker(runtimeTag, 'strict')
      const { organizationSlug, runId } = await seedPmfRun(
        ExperimentRunStatus.COMPLETED,
      )
      await service.prisma.electedOffice.create({
        data: { organizationSlug, userId: service.user.id },
      })
      const readInboxAttributes = vi.fn(async () => ({
        ...emptyInbox,
        ApproximateNumberOfMessages: '1',
      }))
      const read = vi.fn(async () => undefined)

      await run({
        imageTag,
        previousImageTag: runtimeTag,
        read,
        readInboxAttributes,
      })

      expect(migrate).toHaveBeenCalledOnce()
      expect(readInboxAttributes).not.toHaveBeenCalled()
      expect(read).not.toHaveBeenCalled()
      expect(await strictMarker(imageTag)).not.toBeNull()
      expect(await strictMarker()).toEqual(applied)
      const preserved = await preservationMarker()
      expect(preserved).not.toBeNull()
      const archived = await service.prisma.$queryRaw<
        Array<{ run_id: string }>
      >`
        SELECT run_id FROM staff_agent_history.archived_run
      `
      expect(archived).toEqual([{ run_id: runId }])

      await run({ imageTag, previousImageTag: runtimeTag })
      expect(await preservationMarker()).toEqual(preserved)
    },
  )

  it('does not preserve history if a legacy run is still active', async () => {
    await seedMarker(runtimeTag, 'strict')
    await seedPmfRun(ExperimentRunStatus.AWAITING_RESUME)

    await expect(
      run({ imageTag: nextTag, previousImageTag: runtimeTag }),
    ).rejects.toThrow('Cannot preserve legacy run history')
    expect(await strictMarker(nextTag)).toBeNull()
    expect(await preservationMarker()).toBeNull()
  })

  it('does not mark a later image when migration fails', async () => {
    await seedMarker(runtimeTag, 'strict')
    migrate.mockImplementationOnce(() => {
      throw new Error('migration failed')
    })

    await expect(
      run({ imageTag: nextTag, previousImageTag: runtimeTag }),
    ).rejects.toThrow('migration failed')
    expect(await strictMarker(nextTag)).toBeNull()
  })

  it.each([
    ExperimentRunStatus.QUEUED,
    ExperimentRunStatus.RUNNING,
    ExperimentRunStatus.AWAITING_RESUME,
  ])(
    'blocks %s PMF runs before migration and allows a retry after drain',
    async (status) => {
      await seedMarker(compatibilityTag, 'compat')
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
      await seedMarker(compatibilityTag, 'compat')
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
      await seedMarker(compatibilityTag, 'compat')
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
    await seedMarker(compatibilityTag, 'compat')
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

  it.each(['insert', 'update'])(
    'reconciles retired research through %s only after the final strict drain check',
    async (operation) => {
      await seedMarker(compatibilityTag, 'compat')
      const { organizationSlug } = await seedPmfRun(
        ExperimentRunStatus.COMPLETED,
      )
      const { id: campaignId } = await service.prisma.campaign.create({
        data: {
          slug: 'legacy-research',
          userId: service.user.id,
          organizationSlug,
        },
      })
      const latestStart = parseISO('2026-12-06T12:00:00Z')
      const earlierStart = parseISO('2026-12-05T12:00:00Z')
      const runData = {
        organizationSlug,
        status: ExperimentRunStatus.COMPLETED,
      }
      const discovery = await service.prisma.experimentRun.create({
        data: { ...runData, experimentType: 'opposition_research' },
      })
      const earlier = await service.prisma.experimentRun.create({
        data: {
          ...runData,
          experimentType: 'race_opponent_collection',
          status: ExperimentRunStatus.RUNNING,
          createdAt: earlierStart,
        },
      })
      await service.prisma.experimentRun.update({
        where: { runId: earlier.runId },
        data: { status: ExperimentRunStatus.FAILED },
      })
      const collection = await service.prisma.experimentRun.create({
        data: {
          ...runData,
          experimentType: 'race_opponent_collection',
          createdAt: latestStart,
        },
      })
      await service.prisma.campaignStrategy.create({
        data: {
          campaignId,
          oppositionRunId: discovery.runId,
          oppositionPersistedAt: latestStart,
        },
      })
      const snapshot =
        operation === 'update'
          ? await service.prisma.raceOpponentRetiredOutcome.create({
              data: {
                campaignId,
                discoveryRunId: 'old-discovery',
                discoveryStatus: 'failed',
                collectionStartedAt: earlierStart,
                collectionStatus: 'failed',
              },
            })
          : null
      const lookUpOutcome = () =>
        service.prisma.raceOpponentRetiredOutcome.findUnique({
          where: { campaignId },
        })
      const pendingResearch = [
        'queued',
        'running',
        'completed',
        'running',
      ] as const
      const researchRuns = [
        discovery.runId,
        collection.runId,
        discovery.runId,
        'native-run',
      ]
      await service.prisma.raceOpponentResearch.createMany({
        data: researchRuns.map((runId, i) => ({
          campaignId,
          kind: 'opponent',
          opponentName: `Opponent ${i}`,
          runId,
          status: pendingResearch[i],
        })),
      })
      const researchStatuses = async () =>
        (
          await service.prisma.raceOpponentResearch.findMany({
            where: { campaignId },
            orderBy: { opponentName: 'asc' },
            select: { status: true },
          })
        ).map(({ status }) => status)
      const readInboxAttributes = vi
        .fn(async () => emptyInbox)
        .mockResolvedValueOnce(emptyInbox)
        .mockResolvedValueOnce(emptyInbox)
        .mockResolvedValueOnce({
          ...emptyInbox,
          ApproximateNumberOfMessages: '1',
        })

      await run({ requireComplete: false })
      expect(await lookUpOutcome()).toEqual(snapshot)
      expect(await researchStatuses()).toEqual(pendingResearch)
      await expect(run({ readInboxAttributes })).rejects.toThrow(/not drained/)
      expect(readInboxAttributes).toHaveBeenCalledTimes(3)
      expect(await lookUpOutcome()).toEqual(snapshot)
      expect(await researchStatuses()).toEqual(pendingResearch)
      expect(await strictMarker()).toBeNull()

      await run()
      expect(await lookUpOutcome()).toMatchObject({
        discoveryRunId: discovery.runId,
        discoveryStatus: 'completed',
        collectionStartedAt: latestStart,
        collectionStatus: 'completed',
      })
      expect(await researchStatuses()).toEqual([
        'failed',
        'failed',
        'completed',
        'running',
      ])
      expect(await strictMarker()).not.toBeNull()
    },
  )

  it('reconciles late product evidence again while compat still serves', async () => {
    await seedMarker(compatibilityTag, 'compat')
    await run()
    const staged = await strictMarker()
    expect(staged).not.toBeNull()

    const organizationSlug = 'late-pmf-publication'
    const runStart = parseISO('2026-12-06T12:00:00Z')
    const targetDate = parseISO('2026-12-10T00:00:00Z')
    const publishedDate = parseISO('2026-12-11T00:00:00Z')
    await service.prisma.organization.create({
      data: { slug: organizationSlug, ownerId: service.user.id },
    })
    const office = await service.prisma.electedOffice.create({
      data: { organizationSlug, userId: service.user.id },
    })
    const campaign = await service.prisma.campaign.create({
      data: {
        organizationSlug,
        userId: service.user.id,
        slug: organizationSlug,
      },
    })
    const legacyRun = (experimentType: string) =>
      service.prisma.experimentRun.create({
        data: {
          organizationSlug,
          experimentType,
          status: ExperimentRunStatus.COMPLETED,
          createdAt: runStart,
        },
      })
    const briefingRun = await legacyRun('meeting_briefing')
    const ordinanceRun = await legacyRun('find_existing_ordinances')
    await legacyRun('campaign_tracker_tasks')
    await service.prisma.campaign.update({
      where: { id: campaign.id },
      data: { legacyTrackerRunCreatedAt: null },
    })
    const briefing = await service.prisma.meetingBriefing.create({
      data: {
        electedOfficeId: office.id,
        experimentRunId: briefingRun.runId,
        meetingDate: publishedDate,
        meetingTime: '19:00',
        meetingTimezone: 'America/Chicago',
        sourceRunCreatedAt: targetDate,
      },
    })
    const upload = await service.prisma.userAgendaUpload.create({
      data: {
        electedOfficeId: office.id,
        experimentRunId: briefingRun.runId,
        meetingDate: targetDate,
        source: 'URL',
        uploadedByUserId: service.user.id,
      },
    })
    const nativeDate = parseISO('2026-12-12T00:00:00Z')
    const submissionId = 'native-submission'
    const nativeRun = await service.prisma.agentRun.create({
      data: {
        organizationSlug,
        agentName: 'meeting_briefing',
        status: AgentRunStatus.completed,
        input: { submissionId },
        manifest: {},
        shapeHash: 'fixture',
      },
    })
    const nativeBriefing = await service.prisma.meetingBriefing.create({
      data: {
        electedOfficeId: office.id,
        agentRunId: nativeRun.id,
        meetingDate: nativeDate,
        meetingTime: '19:00',
        meetingTimezone: 'America/Chicago',
      },
    })
    const nativeUpload = await service.prisma.userAgendaUpload.create({
      data: {
        electedOfficeId: office.id,
        meetingDate: nativeDate,
        submissionId,
        source: 'URL',
        uploadedByUserId: service.user.id,
      },
    })
    const ordinance = await service.prisma.ordinanceCodeRecord.create({
      data: {
        organizationSlug,
        experimentRunId: ordinanceRun.runId,
        codeFound: false,
        dataQuality: 'NOT_FOUND',
        confidence: 'LOW',
        place: 'Fixture',
        state: 'NC',
        verifiedEvidence: 'Fixture evidence',
        verifiedAt: runStart,
      },
    })
    await service.prisma.ordinanceCodeRecord.update({
      where: { id: ordinance.id },
      data: { sourceRunCreatedAt: null },
    })

    const readInboxAttributes = vi
      .fn(async () => emptyInbox)
      .mockResolvedValueOnce(emptyInbox)
      .mockResolvedValueOnce(emptyInbox)
      .mockResolvedValueOnce({
        ...emptyInbox,
        ApproximateNumberOfMessages: '1',
      })
    await expect(run({ readInboxAttributes })).rejects.toThrow(/not drained/)
    expect(readInboxAttributes).toHaveBeenCalledTimes(3)
    expect(
      await service.prisma.userAgendaUpload.findUnique({
        where: { id: upload.id },
      }),
    ).toMatchObject({ publishedAt: null })

    await run()

    expect(await strictMarker()).toEqual(staged)
    expect(
      await service.prisma.userAgendaUpload.findUnique({
        where: { id: upload.id },
      }),
    ).toMatchObject({
      publishedAt: briefing.updatedAt,
      publishedMeetingDate: publishedDate,
    })
    expect(
      await service.prisma.userAgendaUpload.findUnique({
        where: { id: nativeUpload.id },
      }),
    ).toMatchObject({
      publishedAt: nativeBriefing.updatedAt,
      publishedMeetingDate: nativeDate,
    })
    expect(
      await service.prisma.meetingBriefing.findUnique({
        where: { id: briefing.id },
      }),
    ).toMatchObject({ sourceRunCreatedAt: runStart })
    expect(
      await service.prisma.ordinanceCodeRecord.findUnique({
        where: { id: ordinance.id },
      }),
    ).toMatchObject({ sourceRunCreatedAt: runStart })
    expect(
      await service.prisma.campaign.findUnique({ where: { id: campaign.id } }),
    ).toMatchObject({ legacyTrackerRunCreatedAt: runStart })
  })

  it.each(PMF_INBOX_ATTRIBUTES)(
    'blocks a nonempty SQS inbox (%s)',
    async (attribute) => {
      await seedMarker(compatibilityTag, 'compat')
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
    await seedMarker(compatibilityTag, 'compat')
    await expect(
      run({ readInboxAttributes: async () => ({}) }),
    ).rejects.toThrow(/SQS omitted ApproximateNumberOfMessages/)
    expect(migrate).not.toHaveBeenCalled()
    expect(await strictMarker()).toBeNull()
  })

  it('reopens the drain gate after rollback to the compatibility image', async () => {
    await seedMarker(compatibilityTag, 'compat')
    await seedMarker(runtimeTag, 'strict')
    await seedMarker(nextTag, 'strict')
    const { runId } = await seedPmfRun(ExperimentRunStatus.RUNNING)

    await expect(run({ imageTag: nextTag })).rejects.toThrow(
      `PMF is not drained: experiment_run ${runId}`,
    )
    expect(migrate).not.toHaveBeenCalled()
  })

  it('leaves no strict marker when a referenced opposition artifact is missing', async () => {
    await seedMarker(compatibilityTag, 'compat')
    const organizationSlug = 'missing-opposition-artifact'
    await service.prisma.organization.create({
      data: { slug: organizationSlug, ownerId: service.user.id },
    })
    const campaign = await service.prisma.campaign.create({
      data: {
        slug: organizationSlug,
        organizationSlug,
        userId: service.user.id,
      },
    })
    const opposition = await service.prisma.experimentRun.create({
      data: {
        organizationSlug,
        experimentType: 'opposition_research',
        status: ExperimentRunStatus.COMPLETED,
        params: { campaign_strategy_context: { candidate_count: 2 } },
        artifactBucket: 'opposition-archive',
        artifactKey: 'missing.json',
      },
    })
    await service.prisma.campaignStrategy.create({
      data: {
        campaignId: campaign.id,
        oppositionRunId: opposition.runId,
        oppositionPersistedAt: new Date(),
      },
    })

    await run({ requireComplete: false })
    await expect(run()).rejects.toThrow('Opposition artifact missing')
    expect(await strictMarker()).toBeNull()
  })

  it('leaves no strict marker for an unreadable schedule and retries the same image', async () => {
    await seedMarker(compatibilityTag, 'compat')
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
