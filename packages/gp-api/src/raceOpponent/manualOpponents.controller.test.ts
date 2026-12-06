import { SendMessageCommand, SQSClient } from '@aws-sdk/client-sqs'
import { mockClient } from 'aws-sdk-client-mock'
import { useTestService } from '@/test-service'
import { ExperimentRunsService } from '@/agentExperiments/services/experimentRuns.service'
import { ExperimentRunStatus } from '@/generated/prisma'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { RACE_OPPONENT_COLLECTION } from './raceOpponent.constants'

const service = useTestService()

const SLUG = 'campaign-koo'
const ORG_SLUG_HEADER = 'X-Organization-Slug'
const MANUAL_PATH = '/v1/campaigns/mine/race-opponent/opponents/manual'
const COLLECT_PATH = '/v1/campaigns/mine/race-opponent/collect'
const JANE = 'Jane Rival'

const seedCampaign = (opts: { isPro: boolean }) =>
  service.prisma.organization
    .create({ data: { slug: SLUG, ownerId: service.user.id } })
    .then(() =>
      service.prisma.campaign.create({
        data: {
          userId: service.user.id,
          slug: `${SLUG}-campaign`,
          organizationSlug: SLUG,
          isPro: opts.isPro,
        },
      }),
    )

const post = (body: unknown) =>
  service.client.post(MANUAL_PATH, body, {
    headers: { [ORG_SLUG_HEADER]: SLUG },
  })

describe('POST /v1/campaigns/mine/race-opponent/opponents/manual', () => {
  afterEach(() => {
    const dispatchRun = service.app.get(ExperimentRunsService).dispatchRun
    if (vi.isMockFunction(dispatchRun)) dispatchRun.mockRestore()
    vi.unstubAllEnvs()
  })

  it('dispatches race_opponent_collection with names + URL hints in params', async () => {
    await seedCampaign({ isPro: true })
    const dispatchRun = vi
      .spyOn(service.app.get(ExperimentRunsService), 'dispatchRun')
      .mockResolvedValue({ runId: 'run-manual' } as never)

    const result = await post({
      opponents: [
        {
          name: JANE,
          ballotpediaUrl: 'https://ballotpedia.org/Jane_Rival',
          website: 'https://www.janerival.com/about',
        },
        { name: 'John Foe' },
      ],
    })

    expect(result.status).toBe(201)
    expect(result.data).toEqual({ runId: 'run-manual', status: 'running' })
    expect(dispatchRun).toHaveBeenCalledTimes(1)
    expect(dispatchRun).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'race_opponent_collection',
        organizationSlug: SLUG,
        params: expect.objectContaining({
          opponents: [
            {
              full_name: JANE,
              ballotpedia_url: 'https://ballotpedia.org/Jane_Rival',
              // website is reduced to its apex domain (scheme + www. stripped).
              website_url: 'janerival.com',
            },
            { full_name: 'John Foe' },
          ],
        }),
      }),
    )
  })

  it.each(['pmf', 'native'])(
    'settles a retired empty collection unless manually retried on %s',
    async (engine) => {
      const campaign = await seedCampaign({ isPro: true })
      const native = engine === 'native'
      vi.stubEnv('AGENTS_ON_GP_API', native ? RACE_OPPONENT_COLLECTION : '')
      vi.stubEnv('AGENT_DISPATCH_QUEUE_NAME', 'agent-dispatch.fifo')
      const sqs = mockClient(SQSClient)
      sqs.onAnyCommand().resolves({
        QueueUrl: 'https://sqs.us-west-2.amazonaws.com/123/agent-dispatch.fifo',
        MessageId: 'manual-retry',
      })
      try {
        await service.prisma.raceOpponentRetiredOutcome.create({
          data: {
            campaignId: campaign.id,
            collectionStartedAt: new Date('2026-01-01T00:00:00Z'),
            collectionStatus: 'completed',
          },
        })
        const ordinary = await service.client.post(
          COLLECT_PATH,
          {},
          {
            headers: { [ORG_SLUG_HEADER]: SLUG },
          },
        )
        expect(ordinary.data).toEqual({ runId: null, status: 'completed' })
        expect(await service.prisma.agentRun.count()).toBe(0)
        expect(await service.prisma.experimentRun.count()).toBe(0)

        await service.prisma.$executeRaw`
          CREATE FUNCTION require_manual_collection_recheck() RETURNS trigger
          LANGUAGE plpgsql AS $$ BEGIN
            IF current_setting('app.allow_retired_collection_recheck', true)
                IS DISTINCT FROM 'on' THEN
              RAISE EXCEPTION 'Missing manual collection recheck setting';
            END IF;
            RETURN NEW;
          END; $$
        `
        await service.prisma.$executeRaw`
          CREATE TRIGGER require_manual_collection_recheck
          BEFORE INSERT ON agent_run
          FOR EACH ROW EXECUTE FUNCTION require_manual_collection_recheck()
        `
        await service.prisma.$executeRaw`
          CREATE TRIGGER require_manual_collection_recheck
          BEFORE INSERT ON experiment_run
          FOR EACH ROW EXECUTE FUNCTION require_manual_collection_recheck()
        `
        const result = await post({ opponents: [{ name: JANE }] })
        expect(result.status).toBe(201)
        const run = native
          ? await service.prisma.agentRun.findFirstOrThrow({
              where: { agentName: RACE_OPPONENT_COLLECTION },
            })
          : await service.prisma.experimentRun.findFirstOrThrow({
              where: { experimentType: RACE_OPPONENT_COLLECTION },
            })
        const runId = 'runId' in run ? run.runId : run.id
        expect(result.data).toEqual({ runId, status: 'running' })
        expect(run.dispatchGeneration).toBe('compat')
        expect(sqs.commandCalls(SendMessageCommand)).toHaveLength(
          native ? 0 : 1,
        )
      } finally {
        sqs.restore()
        await service.prisma.$executeRaw`
          DROP FUNCTION IF EXISTS require_manual_collection_recheck() CASCADE
        `
      }
    },
  )

  it('persists manual opponents so a later read resolves the same roster', async () => {
    const campaign = await seedCampaign({ isPro: true })
    vi.spyOn(
      service.app.get(ExperimentRunsService),
      'dispatchRun',
    ).mockResolvedValue({ runId: 'run-manual' } as never)

    await post({
      opponents: [
        {
          name: JANE,
          ballotpediaUrl: 'https://ballotpedia.org/Jane_Rival',
          website: 'https://www.janerival.com/about',
        },
        { name: 'John Foe' },
      ],
    })

    const plan = await service.prisma.campaignStrategy.findUnique({
      where: { campaignId: campaign.id },
      include: { opponents: true },
    })
    expect(plan?.oppositionPersistedAt).not.toBeNull()
    expect(plan?.opponents.map((opponent) => opponent.fullName).sort()).toEqual(
      [JANE, 'John Foe'].sort(),
    )
    // URL hints persist (website apex-normalized, ballotpedia path intact); an
    // opponent with no hints stores null.
    const jane = plan?.opponents.find((opponent) => opponent.fullName === JANE)
    expect(jane?.ballotpediaUrl).toBe('https://ballotpedia.org/Jane_Rival')
    expect(jane?.websiteUrl).toBe('janerival.com')
    const john = plan?.opponents.find(
      (opponent) => opponent.fullName === 'John Foe',
    )
    expect(john?.ballotpediaUrl).toBeNull()
    expect(john?.websiteUrl).toBeNull()
  })

  it('round-trips persisted URL hints into a later collect() re-dispatch', async () => {
    const campaign = await seedCampaign({ isPro: true })
    const dispatchRun = vi
      .spyOn(service.app.get(ExperimentRunsService), 'dispatchRun')
      .mockResolvedValue({ runId: 'run-manual' } as never)

    await post({
      opponents: [
        {
          name: JANE,
          ballotpediaUrl: 'https://ballotpedia.org/Jane_Rival',
          website: 'https://www.janerival.com/about',
        },
      ],
    })
    dispatchRun.mockClear()
    await service.prisma.campaign.update({
      where: { id: campaign.id },
      data: { raceOpponentCollectionClaimedAt: null },
    })

    // A retry after a FAILED run hits collect(), which reads the persisted
    // roster via loadOpposition() — the URL hints must survive the round-trip.
    const result = await service.client.post(
      COLLECT_PATH,
      {},
      { headers: { [ORG_SLUG_HEADER]: SLUG } },
    )

    expect(result.status).toBe(201)
    expect(dispatchRun).toHaveBeenCalledTimes(1)
    expect(dispatchRun).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'race_opponent_collection',
        params: expect.objectContaining({
          opponents: [
            {
              full_name: JANE,
              ballotpedia_url: 'https://ballotpedia.org/Jane_Rival',
              website_url: 'janerival.com',
            },
          ],
        }),
      }),
    )
  })

  it('adds only new names to an existing roster (no duplicate, no clobber)', async () => {
    const campaign = await seedCampaign({ isPro: true })
    const plan = await service.prisma.campaignStrategy.create({
      data: { campaignId: campaign.id },
    })
    await service.prisma.campaignStrategyOpponent.create({
      data: {
        campaignStrategyId: plan.id,
        // Different case + whitespace: the normalized match must dedup it.
        fullName: ` ${JANE.toUpperCase()} `,
        partyAffiliation: 'Democratic',
      },
    })
    vi.spyOn(
      service.app.get(ExperimentRunsService),
      'dispatchRun',
    ).mockResolvedValue({ runId: 'run-manual' } as never)

    await post({ opponents: [{ name: JANE }, { name: 'John Foe' }] })

    const after = await service.prisma.campaignStrategyOpponent.findMany({
      where: { campaignStrategyId: plan.id },
    })
    expect(after).toHaveLength(2)
    // The pre-existing discovered row keeps its party, not the 'Unknown' sentinel.
    const existing = after.find((o) => o.fullName.trim() === JANE.toUpperCase())
    expect(existing?.partyAffiliation).toBe('Democratic')
  })

  it('reuses an in-flight collection run instead of dispatching a duplicate', async () => {
    await seedCampaign({ isPro: true })
    await service.prisma.experimentRun.create({
      data: {
        runId: 'run-inflight',
        organizationSlug: SLUG,
        experimentType: 'race_opponent_collection',
        status: ExperimentRunStatus.RUNNING,
      },
    })
    const dispatchRun = vi.spyOn(
      service.app.get(ExperimentRunsService),
      'dispatchRun',
    )

    const result = await post({ opponents: [{ name: JANE }] })

    expect(result.status).toBe(201)
    expect(result.data).toEqual({ runId: 'run-inflight', status: 'running' })
    expect(dispatchRun).not.toHaveBeenCalled()
  })

  it('403s when the campaign is not Pro', async () => {
    await seedCampaign({ isPro: false })
    const dispatchRun = vi.spyOn(
      service.app.get(ExperimentRunsService),
      'dispatchRun',
    )

    const result = await post({ opponents: [{ name: JANE }] })

    expect(result.status).toBe(403)
    expect(dispatchRun).not.toHaveBeenCalled()
  })

  it('400s an empty opponents list', async () => {
    await seedCampaign({ isPro: true })
    const dispatchRun = vi.spyOn(
      service.app.get(ExperimentRunsService),
      'dispatchRun',
    )

    const result = await post({ opponents: [] })

    expect(result.status).toBe(400)
    expect(dispatchRun).not.toHaveBeenCalled()
  })

  it('400s a blank name', async () => {
    await seedCampaign({ isPro: true })
    const dispatchRun = vi.spyOn(
      service.app.get(ExperimentRunsService),
      'dispatchRun',
    )

    const result = await post({ opponents: [{ name: '   ' }] })

    expect(result.status).toBe(400)
    expect(dispatchRun).not.toHaveBeenCalled()
  })

  it('400s a non-https URL', async () => {
    await seedCampaign({ isPro: true })
    const dispatchRun = vi.spyOn(
      service.app.get(ExperimentRunsService),
      'dispatchRun',
    )

    const result = await post({
      opponents: [{ name: JANE, website: 'http://janerival.com' }],
    })

    expect(result.status).toBe(400)
    expect(dispatchRun).not.toHaveBeenCalled()
  })
})
