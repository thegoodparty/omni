import { addMilliseconds, parseISO, subDays } from 'date-fns'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  AgentRunStatus,
  CampaignStrategy,
  ExperimentRun,
  ExperimentRunStatus,
  OrdinanceConfidence,
  OrdinanceDataQuality,
  UserAgendaSource,
} from '@/generated/prisma'
import { AnalyticsService } from '@/analytics/analytics.service'
import { S3Service } from '@/vendors/aws/services/s3.service'
import { useTestService } from '@/test-service'
import {
  deployBackfillName,
  MEETING_SCHEDULE_BACKFILL,
  runDeployBackfills,
} from '@/deployBackfills/runDeployBackfills'
import { ArtifactReadError } from '@/meetings/deploy/meetingScheduleBackfill'
import { CampaignStrategyService } from './campaignStrategy.service'

const service = useTestService()

const SLUG = 'opposition-persist'
const RACE_ID = 'br-persist'
const ARTIFACT_BUCKET = 'agent-artifacts'
const ARTIFACT_KEY = 'opposition/artifact.json'

const spies: { mockRestore: () => void }[] = []
const stub = <T extends { mockRestore: () => void }>(spy: T): T => {
  spies.push(spy)
  return spy
}

const RIVAL = {
  full_name: 'Marlowe Quennell',
  party_affiliation: 'Nonpartisan',
  incumbent: true,
}

const seedCampaign = async () => {
  await service.prisma.organization.create({
    data: { slug: SLUG, ownerId: service.user.id },
  })
  return service.prisma.campaign.create({
    data: {
      organizationSlug: SLUG,
      userId: service.user.id,
      slug: SLUG,
      details: { raceId: RACE_ID },
    },
  })
}

const seedPlan = (
  campaignId: number,
  overrides: Record<string, unknown> = {},
): Promise<CampaignStrategy> =>
  service.prisma.campaignStrategy.create({
    data: { campaignId, raceId: RACE_ID, ...overrides },
  })

const planOf = (campaignId: number) =>
  service.prisma.campaignStrategy.findFirstOrThrow({ where: { campaignId } })

// A COMPLETED PMF Engine run carrying an artifact in S3, which is what the
// result consumer hands onExperimentRunCompleted.
const seedCompletedRun = (
  overrides: Record<string, unknown> = {},
): Promise<ExperimentRun> =>
  service.prisma.experimentRun.create({
    data: {
      organizationSlug: SLUG,
      experimentType: 'opposition_research',
      status: ExperimentRunStatus.COMPLETED,
      params: {
        race_id: RACE_ID,
        campaign_strategy_context: { candidate_count: 2 },
      },
      artifactBucket: ARTIFACT_BUCKET,
      artifactKey: ARTIFACT_KEY,
      ...overrides,
    },
  })

const stubArtifact = (artifact: unknown) =>
  stub(vi.spyOn(service.app.get(S3Service), 'getFile')).mockResolvedValue(
    JSON.stringify(artifact),
  )

afterEach(() => {
  spies.splice(0).forEach((spy) => spy.mockRestore())
  vi.unstubAllEnvs()
})

it('backfills a legacy roster from S3 and recovers a late PMF tracker completion', async () => {
  vi.stubEnv('GIT_SHA', 'compat-image')
  const legacyMarker = deployBackfillName()
  expect(legacyMarker).toBe(`${MEETING_SCHEDULE_BACKFILL}:compat-image`)
  await service.prisma.deployBackfill.createMany({
    data: [{ name: legacyMarker }, { name: `${legacyMarker}:strict` }],
  })
  const campaign = await seedCampaign()
  const run = await seedCompletedRun()
  const persistedAt = subDays(new Date(), 2)
  const plan = await seedPlan(campaign.id, {
    oppositionRunId: run.runId,
    oppositionPersistedAt: persistedAt,
    oppositionProvenancePersistedAt: subDays(persistedAt, 1),
  })
  const rival = await service.prisma.campaignStrategyOpponent.create({
    data: {
      campaignStrategyId: plan.id,
      createdAt: persistedAt,
      fullName: RIVAL.full_name,
      partyAffiliation: RIVAL.party_affiliation,
      incumbent: RIVAL.incumbent,
      generated: false,
    },
  })
  const tracker = await seedCompletedRun({
    experimentType: 'campaign_tracker_tasks',
    createdAt: subDays(new Date(), 1),
  })

  const read = vi.fn().mockResolvedValue(JSON.stringify({ opponents: [RIVAL] }))
  const backfill = {
    prisma: service.prisma,
    read,
    lock: { acquire: vi.fn(), release: vi.fn() },
    requireComplete: true,
  }
  await runDeployBackfills(backfill)
  await runDeployBackfills(backfill)

  const name = deployBackfillName(MEETING_SCHEDULE_BACKFILL, 'compat')
  expect(name).toBe(`${legacyMarker}:compat`)
  await expect(
    service.prisma.deployBackfill.findUnique({ where: { name } }),
  ).resolves.not.toBeNull()

  expect(read).toHaveBeenCalledExactlyOnceWith(ARTIFACT_BUCKET, ARTIFACT_KEY)
  expect(await planOf(campaign.id)).toMatchObject({
    oppositionCandidateCount: 2,
    oppositionProvenancePersistedAt: persistedAt,
  })
  expect(
    await service.prisma.campaignStrategyOpponent.findUniqueOrThrow({
      where: { id: rival.id },
    }),
  ).toMatchObject({ generated: true })
  expect(
    await service.prisma.campaign.findUniqueOrThrow({
      where: { id: campaign.id },
    }),
  ).toMatchObject({ legacyTrackerRunCreatedAt: tracker.createdAt })
})

it('recovers a legacy row created just after the persist stamp, but not one outside the window', async () => {
  vi.stubEnv('GIT_SHA', 'compat-image')
  const lateRival = {
    fullName: 'Justine Halloran',
    partyAffiliation: 'Independent',
    incumbent: false,
  }
  const campaign = await seedCampaign()
  const run = await seedCompletedRun()
  const persistedAt = subDays(new Date(), 2)
  const plan = await seedPlan(campaign.id, {
    oppositionRunId: run.runId,
    oppositionPersistedAt: persistedAt,
  })
  const inside = await service.prisma.campaignStrategyOpponent.create({
    data: {
      campaignStrategyId: plan.id,
      createdAt: addMilliseconds(persistedAt, 250),
      fullName: RIVAL.full_name,
      partyAffiliation: RIVAL.party_affiliation,
      incumbent: RIVAL.incumbent,
      generated: false,
    },
  })
  const outside = await service.prisma.campaignStrategyOpponent.create({
    data: {
      campaignStrategyId: plan.id,
      createdAt: addMilliseconds(persistedAt, 5_001),
      fullName: lateRival.fullName,
      partyAffiliation: lateRival.partyAffiliation,
      incumbent: lateRival.incumbent,
      generated: false,
    },
  })

  await runDeployBackfills({
    prisma: service.prisma,
    read: vi.fn().mockResolvedValue(
      JSON.stringify({
        opponents: [
          {
            full_name: RIVAL.full_name,
            party_affiliation: RIVAL.party_affiliation,
            incumbent: RIVAL.incumbent,
          },
          {
            full_name: lateRival.fullName,
            party_affiliation: lateRival.partyAffiliation,
            incumbent: lateRival.incumbent,
          },
        ],
      }),
    ),
    lock: { acquire: vi.fn(), release: vi.fn() },
    requireComplete: true,
  })

  expect(
    await service.prisma.campaignStrategyOpponent.findUniqueOrThrow({
      where: { id: inside.id },
    }),
  ).toMatchObject({ generated: true })
  expect(
    await service.prisma.campaignStrategyOpponent.findUniqueOrThrow({
      where: { id: outside.id },
    }),
  ).toMatchObject({ generated: false })
})

it('reconciles evidence left by pre-compat meeting and ordinance writers', async () => {
  vi.stubEnv('GIT_SHA', 'compat-image')
  await seedCampaign()
  const office = await service.prisma.electedOffice.create({
    data: { organizationSlug: SLUG, userId: service.user.id },
  })
  const briefingRun = await seedCompletedRun({
    experimentType: 'meeting_briefing',
  })
  const briefing = await service.prisma.meetingBriefing.create({
    data: {
      electedOfficeId: office.id,
      meetingDate: new Date('2026-12-08'),
      meetingTime: '19:00',
      meetingTimezone: 'America/New_York',
      experimentRunId: briefingRun.runId,
      artifactBucket: ARTIFACT_BUCKET,
      artifactKey: ARTIFACT_KEY,
      sourceRunCreatedAt: subDays(briefingRun.createdAt, 1),
    },
  })
  const upload = await service.prisma.userAgendaUpload.create({
    data: {
      electedOfficeId: office.id,
      uploadedByUserId: service.user.id,
      meetingDate: new Date('2026-12-07'),
      source: UserAgendaSource.URL,
      sourceUrl: 'https://example.test/agenda.pdf',
      experimentRunId: briefingRun.runId,
    },
  })
  const ordinanceRun = await seedCompletedRun({
    experimentType: 'find_existing_ordinances',
  })
  const ordinance = await service.prisma.ordinanceCodeRecord.create({
    data: {
      organizationSlug: SLUG,
      codeFound: true,
      dataQuality: OrdinanceDataQuality.OK,
      confidence: OrdinanceConfidence.HIGH,
      place: 'Salem',
      state: 'OR',
      verifiedEvidence: 'Code source verified',
      verifiedAt: ordinanceRun.createdAt,
      experimentRunId: ordinanceRun.runId,
    },
  })
  // Recreate an unstamped row from before the provenance trigger.
  await service.prisma.ordinanceCodeRecord.update({
    where: { id: ordinance.id },
    data: { sourceRunCreatedAt: null },
  })

  await runDeployBackfills({
    prisma: service.prisma,
    read: vi.fn(),
    lock: { acquire: vi.fn(), release: vi.fn() },
    requireComplete: true,
  })

  expect(
    await service.prisma.userAgendaUpload.findUniqueOrThrow({
      where: { id: upload.id },
    }),
  ).toMatchObject({
    publishedAt: briefing.updatedAt,
    publishedMeetingDate: briefing.meetingDate,
  })
  expect(
    await service.prisma.meetingBriefing.findUniqueOrThrow({
      where: { id: briefing.id },
    }),
  ).toMatchObject({ sourceRunCreatedAt: briefingRun.createdAt })
  expect(
    await service.prisma.ordinanceCodeRecord.findUniqueOrThrow({
      where: { id: ordinance.id },
    }),
  ).toMatchObject({ sourceRunCreatedAt: ordinanceRun.createdAt })
})

it.each([
  {
    scenario: 'by run id for an older upload',
    runSubmissionId: undefined,
    uploadSubmissionId: null,
  },
  {
    scenario: 'by submission id for a successor run',
    runSubmissionId: 'original-submission',
    uploadSubmissionId: 'original-submission',
  },
  {
    scenario: 'without restoring a replaced submission',
    runSubmissionId: 'original-submission',
    uploadSubmissionId: 'replaced-submission',
  },
])('reconciles native agenda publication $scenario', async (fixture) => {
  const { runSubmissionId, uploadSubmissionId } = fixture
  await seedCampaign()
  const office = await service.prisma.electedOffice.create({
    data: { organizationSlug: SLUG, userId: service.user.id },
  })
  const runData = {
    organizationSlug: SLUG,
    agentName: 'meeting_briefing',
    input: { ...(runSubmissionId && { submissionId: runSubmissionId }) },
    manifest: {},
    shapeHash: 'hash',
  }
  const matches = runSubmissionId === (uploadSubmissionId ?? undefined)
  const predecessor =
    runSubmissionId && matches
      ? await service.prisma.agentRun.create({
          data: { ...runData, status: AgentRunStatus.superseded },
        })
      : null
  const run = await service.prisma.agentRun.create({
    data: { ...runData, status: AgentRunStatus.completed },
  })
  const briefing = await service.prisma.meetingBriefing.create({
    data: {
      electedOfficeId: office.id,
      meetingDate: parseISO('2026-12-08T00:00:00Z'),
      meetingTime: '19:00',
      meetingTimezone: 'America/New_York',
      agentRunId: run.id,
    },
  })
  const upload = await service.prisma.userAgendaUpload.create({
    data: {
      electedOfficeId: office.id,
      uploadedByUserId: service.user.id,
      meetingDate: parseISO('2026-12-07T00:00:00Z'),
      source: UserAgendaSource.URL,
      sourceUrl: 'https://example.test/agenda.pdf',
      agentRunId: predecessor?.id ?? run.id,
      submissionId: uploadSubmissionId,
    },
  })

  await runDeployBackfills({
    prisma: service.prisma,
    read: vi.fn(),
    lock: { acquire: vi.fn(), release: vi.fn() },
    requireComplete: true,
  })

  await expect(
    service.prisma.userAgendaUpload.findUniqueOrThrow({
      where: { id: upload.id },
    }),
  ).resolves.toMatchObject({
    publishedAt: matches ? briefing.updatedAt : null,
    publishedMeetingDate: matches ? briefing.meetingDate : null,
  })
})

it('only allows a permissive marker after an opposition artifact read fails', async () => {
  vi.stubEnv('GIT_SHA', 'compat-image')
  const campaign = await seedCampaign()
  const run = await seedCompletedRun()
  await seedPlan(campaign.id, {
    oppositionRunId: run.runId,
    oppositionPersistedAt: subDays(new Date(), 2),
  })
  const error = new ArtifactReadError(
    ARTIFACT_BUCKET,
    ARTIFACT_KEY,
    new Error('artifact store unavailable'),
  )
  const backfill = {
    prisma: service.prisma,
    read: vi.fn().mockRejectedValue(error),
    lock: { acquire: vi.fn(), release: vi.fn() },
  }

  await expect(
    runDeployBackfills({ ...backfill, requireComplete: true }),
  ).rejects.toThrow(error)
  await expect(service.prisma.deployBackfill.count()).resolves.toBe(0)

  await runDeployBackfills(backfill)
  await expect(
    service.prisma.deployBackfill.findMany({ select: { name: true } }),
  ).resolves.toEqual([{ name: deployBackfillName() }])
  expect((await planOf(campaign.id)).oppositionProvenancePersistedAt).toBeNull()
})

it('does not record the compat marker when a referenced artifact is missing', async () => {
  vi.stubEnv('GIT_SHA', 'compat-image')
  const campaign = await seedCampaign()
  const run = await seedCompletedRun()
  await seedPlan(campaign.id, {
    oppositionRunId: run.runId,
    oppositionPersistedAt: subDays(new Date(), 2),
  })

  await expect(
    runDeployBackfills({
      prisma: service.prisma,
      read: vi.fn().mockResolvedValue(undefined),
      lock: { acquire: vi.fn(), release: vi.fn() },
      requireComplete: true,
    }),
  ).rejects.toThrow('Opposition artifact missing')
  await expect(service.prisma.deployBackfill.count()).resolves.toBe(0)
})

it('does not record the compat marker if the last backfill fails', async () => {
  vi.stubEnv('GIT_SHA', 'compat-image')
  await seedCampaign()
  await seedCompletedRun({ experimentType: 'campaign_tracker_tasks' })
  await service.prisma.campaign.updateMany({
    data: { legacyTrackerRunCreatedAt: null },
  })
  await service.prisma.$executeRaw`
    ALTER TABLE campaign ADD CONSTRAINT test_fail_compat_tracker_backfill
    CHECK (legacy_tracker_run_created_at IS NULL)`
  try {
    await expect(
      runDeployBackfills({
        prisma: service.prisma,
        read: vi.fn(),
        lock: { acquire: vi.fn(), release: vi.fn() },
        requireComplete: true,
      }),
    ).rejects.toThrow('test_fail_compat_tracker_backfill')
    const name = deployBackfillName(MEETING_SCHEDULE_BACKFILL, 'compat')
    await expect(
      service.prisma.deployBackfill.findUnique({ where: { name } }),
    ).resolves.toBeNull()
  } finally {
    await service.prisma.$executeRaw`
      ALTER TABLE campaign DROP CONSTRAINT test_fail_compat_tracker_backfill`
  }
})

const completionEventOf = (
  track: { mock: { calls: unknown[][] } },
  event: string,
) =>
  track.mock.calls.find((call) => call[1] === event)?.[2] as
    | { generationEngine: string }
    | undefined

describe('CampaignStrategyService.onExperimentRunCompleted', () => {
  it('persists the section the completed run generated', async () => {
    const campaign = await seedCampaign()
    const run = await seedCompletedRun()
    const plan = await seedPlan(campaign.id, { oppositionRunId: run.runId })
    await service.prisma.campaignStrategyOpponent.createMany({
      data: [
        {
          campaignStrategyId: plan.id,
          fullName: 'Manual rival',
          partyAffiliation: 'Unknown',
          websiteUrl: 'https://manual.example',
          generated: false,
        },
        {
          campaignStrategyId: plan.id,
          fullName: 'Stale generated rival',
          partyAffiliation: 'Nonpartisan',
          generated: true,
          sourceRunId: 'previous-run',
        },
      ],
    })
    stubArtifact({
      opponents: [RIVAL, { ...RIVAL, full_name: ' manual rival ' }],
    })

    await service.app.get(CampaignStrategyService).onExperimentRunCompleted(run)

    expect(
      await service.prisma.campaignStrategyOpponent.findMany({
        where: { campaignStrategyId: plan.id },
        orderBy: { id: 'asc' },
      }),
    ).toEqual([
      expect.objectContaining({
        fullName: 'Manual rival',
        generated: false,
        websiteUrl: 'https://manual.example',
      }),
      expect.objectContaining({
        fullName: RIVAL.full_name,
        generated: true,
        sourceRunId: run.runId,
      }),
    ])
    const saved = await planOf(campaign.id)
    expect(saved.oppositionPersistedAt).not.toBeNull()
    expect(saved.oppositionProvenancePersistedAt).toEqual(
      saved.oppositionPersistedAt,
    )
    expect(saved.oppositionCandidateCount).toBe(2)
  })

  // The event's user lookup and the bootstrap's reads run after the rows
  // commit. A transient fault there must not report a section that already
  // landed as failed: marking the run FAILED is the lie, not a retry.
  it('leaves a run COMPLETED when a read after the commit faults', async () => {
    const campaign = await seedCampaign()
    const run = await seedCompletedRun()
    const plan = await seedPlan(campaign.id, {
      oppositionRunId: run.runId,
      opportunitiesPersistedAt: new Date(),
    })
    stubArtifact({ opponents: [RIVAL] })
    stub(vi.spyOn(service.prisma.campaign, 'findUnique')).mockRejectedValue(
      new Error('db down'),
    )

    await service.app.get(CampaignStrategyService).onExperimentRunCompleted(run)

    expect(
      (
        await service.prisma.experimentRun.findUniqueOrThrow({
          where: { runId: run.runId },
        })
      ).status,
    ).toBe(ExperimentRunStatus.COMPLETED)
    expect(
      await service.prisma.campaignStrategyOpponent.count({
        where: { campaignStrategyId: plan.id },
      }),
    ).toBe(1)
    expect((await planOf(campaign.id)).trackerBootstrapped).toBe(false)
  })

  it('drops a result after its plan links a different run on the same race', async () => {
    const campaign = await seedCampaign()
    const run = await seedCompletedRun()
    const plan = await seedPlan(campaign.id, { oppositionRunId: run.runId })
    const reading = Promise.withResolvers<void>()
    const artifact = Promise.withResolvers<string>()
    stub(vi.spyOn(service.app.get(S3Service), 'getFile')).mockImplementation(
      () => {
        reading.resolve()
        return artifact.promise
      },
    )

    const completion = service.app
      .get(CampaignStrategyService)
      .onExperimentRunCompleted(run)
    await Promise.race([
      reading.promise,
      completion.then(() => {
        throw new Error('completion returned before reading the artifact')
      }),
    ])
    try {
      await service.prisma.campaignStrategy.update({
        where: { id: plan.id },
        data: { oppositionRunId: 'new-id' },
      })
    } finally {
      artifact.resolve(JSON.stringify({ opponents: [RIVAL] }))
      await completion
    }

    expect(await planOf(campaign.id)).toMatchObject({
      oppositionRunId: 'new-id',
      oppositionPersistedAt: null,
    })
    expect(
      await service.prisma.campaignStrategyOpponent.count({
        where: { campaignStrategyId: plan.id },
      }),
    ).toBe(0)
  })

  it('drops a completion rejected by the compatibility update guard', async () => {
    const campaign = await seedCampaign()
    const run = await seedCompletedRun({ dispatchGeneration: 'compat' })
    const plan = await seedPlan(campaign.id, { oppositionRunId: run.runId })
    stubArtifact({ opponents: [RIVAL] })
    await service.prisma.$executeRaw`
      CREATE FUNCTION force_legacy_publication() RETURNS trigger
      LANGUAGE plpgsql AS $$ BEGIN
        PERFORM set_config('app.compat_dispatch', 'off', true);
        RETURN NEW;
      END; $$
    `
    try {
      await service.prisma.$executeRaw`
        CREATE TRIGGER aa_force_legacy_publication
        BEFORE UPDATE OF opposition_persisted_at ON campaign_strategy
        FOR EACH ROW EXECUTE FUNCTION force_legacy_publication()
      `
      await service.app
        .get(CampaignStrategyService)
        .onExperimentRunCompleted(run)
      expect(await planOf(campaign.id)).toMatchObject({
        oppositionRunId: run.runId,
        oppositionPersistedAt: null,
      })
      expect(
        await service.prisma.campaignStrategyOpponent.count({
          where: { campaignStrategyId: plan.id },
        }),
      ).toBe(0)
      expect(
        await service.prisma.experimentRun.findUniqueOrThrow({
          where: { runId: run.runId },
        }),
      ).toMatchObject({ status: ExperimentRunStatus.COMPLETED })
    } finally {
      await service.prisma
        .$executeRaw`DROP FUNCTION force_legacy_publication() CASCADE`
    }
  })

  it('marks the run FAILED when its artifact is empty', async () => {
    const campaign = await seedCampaign()
    const run = await seedCompletedRun()
    await seedPlan(campaign.id, { oppositionRunId: run.runId })
    stub(vi.spyOn(service.app.get(S3Service), 'getFile')).mockResolvedValue(
      undefined,
    )

    await expect(
      service.app.get(CampaignStrategyService).onExperimentRunCompleted(run),
    ).rejects.toThrow('artifact is missing or empty')

    expect(
      (
        await service.prisma.experimentRun.findUniqueOrThrow({
          where: { runId: run.runId },
        })
      ).status,
    ).toBe(ExperimentRunStatus.FAILED)
  })

  // The label names the engine that ran the section, so a funnel joining
  // Started to Completed does not split one run in two. This run was dispatched
  // to the PMF Engine; a deploy that turns the switch on mid-run must not
  // relabel its completion as gp-api's.
  it('labels the completion with the engine that ran it, not the live switch', async () => {
    vi.stubEnv('AGENTS_ON_GP_API', 'opposition_research')
    const campaign = await seedCampaign()
    const run = await seedCompletedRun()
    await seedPlan(campaign.id, {
      oppositionRunId: run.runId,
      opportunitiesPersistedAt: new Date(),
    })
    stubArtifact({ opponents: [RIVAL] })
    const track = stub(
      vi.spyOn(service.app.get(AnalyticsService), 'track'),
    ).mockResolvedValue({} as never)

    await service.app.get(CampaignStrategyService).onExperimentRunCompleted(run)

    expect(
      completionEventOf(
        track,
        'Campaign Plan V2 - Opposition Research Generation Completed',
      ),
    ).toMatchObject({ generationEngine: 'cap' })
  })
})

// onArtifact runs before a gp-api run is stamped finished and can run again
// after a crash. The persister writes the rows and sets the section's marker in
// one transaction, so a set marker means the rows are already there — but the
// tracker bootstrap comes after it, so the marker must not skip the bootstrap.
describe('CampaignStrategyService.onOppositionResearchArtifact', () => {
  it('still bootstraps the tracker on a retry whose rows are already persisted', async () => {
    const campaign = await seedCampaign()
    const plan = await seedPlan(campaign.id, {
      oppositionRunId: 'a-run-whose-rows-are-in',
      oppositionPersistedAt: new Date(),
      opportunitiesPersistedAt: new Date(),
    })

    await service.app
      .get(CampaignStrategyService)
      .onOppositionResearchArtifact({
        runId: 'a-run-whose-rows-are-in',
        raceId: RACE_ID,
        candidateCount: 2,
        artifact: { opponents: [RIVAL] },
      })

    // Nothing rewritten: the marker says the rows are already in.
    expect(
      await service.prisma.campaignStrategyOpponent.count({
        where: { campaignStrategyId: plan.id },
      }),
    ).toBe(0)
    expect((await planOf(campaign.id)).trackerBootstrapped).toBe(true)
  })

  it('persists a native artifact alongside opponents added manually during the run', async () => {
    const campaign = await seedCampaign()
    const plan = await seedPlan(campaign.id, {
      oppositionRunId: 'a-fresh-run',
      opportunitiesPersistedAt: new Date(),
    })
    const retained = await service.prisma.campaignStrategyOpponent.create({
      data: {
        campaignStrategyId: plan.id,
        fullName: 'Manual rival',
        partyAffiliation: 'Unknown',
        websiteUrl: 'https://manual.example',
        generated: false,
      },
    })

    await service.app
      .get(CampaignStrategyService)
      .onOppositionResearchArtifact({
        runId: 'a-fresh-run',
        raceId: RACE_ID,
        candidateCount: 2,
        artifact: { opponents: [RIVAL] },
      })

    expect(
      await service.prisma.campaignStrategyOpponent.findMany({
        where: { campaignStrategyId: plan.id },
        orderBy: { id: 'asc' },
      }),
    ).toEqual([
      retained,
      expect.objectContaining({
        fullName: RIVAL.full_name,
        incumbent: true,
        generated: true,
      }),
    ])
    const read = await planOf(campaign.id)
    expect(read.oppositionPersistedAt).not.toBeNull()
    expect(read.oppositionProvenancePersistedAt).toEqual(
      read.oppositionPersistedAt,
    )
    expect(read.oppositionCandidateCount).toBe(2)
    expect(read.trackerBootstrapped).toBe(true)
  })

  // The mirror of the PMF Engine case: gp-api's agent wrote this section, so its
  // completion is gp-api's even if the switch flips off before the event fires.
  it('labels the completion gp-api even with the switch already off', async () => {
    vi.stubEnv('AGENTS_ON_GP_API', '')
    const campaign = await seedCampaign()
    const plan = await seedPlan(campaign.id, {
      oppositionRunId: 'a-gp-api-run',
      opportunitiesPersistedAt: new Date(),
    })
    const track = stub(
      vi.spyOn(service.app.get(AnalyticsService), 'track'),
    ).mockResolvedValue({} as never)

    await service.app
      .get(CampaignStrategyService)
      .onOppositionResearchArtifact({
        runId: 'a-gp-api-run',
        raceId: RACE_ID,
        candidateCount: 2,
        artifact: { opponents: [RIVAL] },
      })

    expect(
      completionEventOf(
        track,
        'Campaign Plan V2 - Opposition Research Generation Completed',
      ),
    ).toMatchObject({ generationEngine: 'gp-api' })
    expect((await planOf(campaign.id)).oppositionPersistedAt).not.toBeNull()
    expect(plan.oppositionPersistedAt).toBeNull()
  })
})
