import type { LanguageModelV3StreamPart } from '@ai-sdk/provider'
import { HttpStatus } from '@nestjs/common'
import { simulateReadableStream } from 'ai'
import { MockLanguageModelV3 } from 'ai/test'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ExperimentRunsService } from '@/agentExperiments/services/experimentRuns.service'
import { AgentModels } from '@/agents/agentModels'
import { AgentWebService } from '@/agents/tools/agentWeb.service'
import { RaceContextService } from '@/campaignStrategy/services/raceContext.service'
import {
  AgentRunStatus,
  ExperimentRunStatus,
  RaceOpponentFindingKind,
  RaceOpponentResearchStatus,
} from '@/generated/prisma'
import { JobsService } from '@/jobs/jobs.service'
import * as readCodePdfTool from '@/ordinances/findExistingOrdinancesAgent/readCodePdf.tool'
import { PeopleDataService } from '@/peopleDb/services/peopleData.service'
import { RaceOpponentResearchPersistService } from '@/raceOpponent/services/raceOpponentResearchPersist.service'
import { useTestService } from '@/test-service'

const service = useTestService({ jobs: true })
const SLUG = 'opponent-agent-test'
const OPPONENT = 'Jane Rival'
const headers = { 'X-Organization-Slug': SLUG }
const base = '/v1/campaigns/mine/race-opponent/opponents'
const mocks: { mockRestore: () => void }[] = []
const scopedMock = <T extends (typeof mocks)[number]>(mock: T): T => {
  mocks.push(mock)
  return mock
}

const page = 'https://example.org/council-minutes'
const finding = {
  claim: 'Voted yes on the 2021 levy',
  source_url: page,
  source_extract: 'Council member Jane Rival voted yes on the 2021 levy.',
  category: 'record',
}

const start = () =>
  service.client.post(
    `${base}/research`,
    { opponentName: OPPONENT },
    { headers },
  )

const profile = () =>
  service.client.get(`${base}/profile`, {
    headers,
    params: { opponentName: OPPONENT },
  })

const seedCampaign = async (raceId = 'race-1') => {
  await service.prisma.organization.create({
    data: { slug: SLUG, ownerId: service.user.id },
  })
  const campaign = await service.prisma.campaign.create({
    data: {
      userId: service.user.id,
      slug: `${SLUG}-campaign`,
      organizationSlug: SLUG,
      isPro: true,
      details: { raceId, city: 'Fayetteville' },
    },
  })
  await service.prisma.raceOpponentResearch.create({
    data: {
      campaignId: campaign.id,
      kind: RaceOpponentFindingKind.self,
      status: RaceOpponentResearchStatus.completed,
    },
  })
  return campaign
}

const mockAgent = ({
  failure,
  tryPeopleData = false,
}: { failure?: Error; tryPeopleData?: boolean } = {}) => {
  scopedMock(
    vi.spyOn(service.app.get(AgentWebService), 'request'),
  ).mockResolvedValue({
    status: 200,
    contentType: 'text/html',
    body: Buffer.from(`<p>${finding.source_extract}</p>`),
  })
  const model = new MockLanguageModelV3({
    doStream: async ({ prompt }) => {
      if (failure) throw failure
      const fetched = prompt.some(({ role }) => role === 'tool')
      return {
        stream: simulateReadableStream<LanguageModelV3StreamPart>({
          chunks: [
            { type: 'stream-start', warnings: [] },
            {
              type: 'tool-call',
              toolCallId: fetched ? 'submit' : 'fetch',
              toolName: fetched
                ? 'submitOutput'
                : tryPeopleData
                  ? 'describe_people_data'
                  : 'fetchPage',
              input: JSON.stringify(
                fetched
                  ? {
                      output: {
                        residency_data: 'unavailable',
                        findings: tryPeopleData ? [] : [finding],
                      },
                    }
                  : tryPeopleData
                    ? {}
                    : { url: page },
              ),
            },
            {
              type: 'finish',
              finishReason: { unified: 'tool-calls', raw: 'tool_use' },
              usage: {
                inputTokens: {
                  total: 2,
                  noCache: 2,
                  cacheRead: 0,
                  cacheWrite: 0,
                },
                outputTokens: { total: 1, text: 1, reasoning: undefined },
              },
            },
          ],
        }),
      }
    },
  })
  scopedMock(vi.spyOn(service.app.get(AgentModels), 'resolve')).mockReturnValue(
    {
      model,
      modelId: 'claude-sonnet-4-6',
      provider: 'anthropic',
    },
  )
}

const mockReachability = () =>
  scopedMock(
    vi.spyOn(
      service.app.get(RaceOpponentResearchPersistService) as unknown as {
        checkReachable(url: string): Promise<Date | null>
      },
      'checkReachable',
    ),
  ).mockResolvedValue(new Date())

beforeEach(() => {
  vi.stubEnv('AGENTS_ON_GP_API', 'opponent_research')
  scopedMock(
    vi.spyOn(service.app.get(RaceContextService), 'getRaceContext'),
  ).mockResolvedValue({
    state: 'NC',
    officialOfficeName: 'Fayetteville City Council',
    candidates: [],
  } as never)
})

afterEach(() => {
  vi.unstubAllEnvs()
  mocks.splice(0).forEach((mock) => mock.mockRestore())
})

describe('opponent_research on gp-api agents', () => {
  it('dispatches and persists the bound run, then releases its PDF cache', async () => {
    const campaign = await seedCampaign()
    mockAgent()
    mockReachability()
    const release = scopedMock(vi.spyOn(readCodePdfTool, 'releaseCodePdfCache'))

    expect((await start()).status).toBe(HttpStatus.CREATED)
    await service.jobs.settle()

    const run = await service.prisma.agentRun.findFirstOrThrow({
      where: { organizationSlug: SLUG, agentName: 'opponent_research' },
    })
    expect(run.status).toBe(AgentRunStatus.completed)
    expect(run.input).toMatchObject({
      organizationSlug: SLUG,
      opponent: { fullName: OPPONENT },
      raceContext: { officeName: 'Fayetteville City Council', state: 'NC' },
    })
    expect(run.artifact).toEqual({
      generated_at: expect.stringMatching(/^\d{4}-\d{2}-\d{2}T/),
      residency_data: 'unavailable',
      findings: [finding],
    })
    const research = await service.prisma.raceOpponentResearch.findFirstOrThrow(
      {
        where: { campaignId: campaign.id, opponentName: OPPONENT },
        include: { findings: true },
      },
    )
    expect(research).toMatchObject({
      runId: run.id,
      status: RaceOpponentResearchStatus.completed,
      findings: [{ claim: finding.claim, draftedResponse: null }],
    })
    expect(release).toHaveBeenCalledWith(run.id)
  })

  it('serves the same stamped artifact to the judge without claiming a product row', async () => {
    await seedCampaign()
    mockAgent()
    const started = await service.client.post<{ runId: string }>(
      '/v1/agents/opponent_research/runs',
      {
        input: {
          organization_slug: SLUG,
          opponent: { full_name: OPPONENT },
          race_context: { office_name: 'City Council', state: 'NC' },
        },
      },
    )
    expect(started.status).toBe(HttpStatus.CREATED)
    await service.jobs.settle()
    const result = await service.client.get(
      `/v1/agents/runs/${started.data.runId}`,
    )
    expect(result.data).toMatchObject({
      status: 'completed',
      artifact: {
        generated_at: expect.stringMatching(/^\d{4}-\d{2}-\d{2}T/),
        residency_data: 'unavailable',
        findings: [finding],
      },
    })
    expect(await service.prisma.raceOpponentFinding.count()).toBe(0)
  })

  it.each([
    { electionDate: null, testMode: false, expectedRead: false },
    { electionDate: '1978-11-07', testMode: false, expectedRead: false },
    { electionDate: '2099-11-03', testMode: true, expectedRead: false },
    { electionDate: '2099-11-03', testMode: false, expectedRead: true },
  ])(
    'checks people-data scope only for upcoming non-test races: %j',
    async ({ electionDate, testMode, expectedRead }) => {
      await seedCampaign()
      if (testMode) {
        await service.prisma.organization.update({
          where: { slug: SLUG },
          data: { testModeCreatedAt: new Date() },
        })
      }
      const scope = scopedMock(
        vi.spyOn(service.app.get(PeopleDataService), 'scope'),
      ).mockResolvedValue(null)
      mockAgent({ tryPeopleData: true })

      const result = await service.client.post<{ runId: string }>(
        '/v1/agents/opponent_research/runs',
        {
          input: {
            organization_slug: SLUG,
            opponent: { full_name: OPPONENT },
            race_context: {
              office_name: 'City Council',
              state: 'NC',
              election_date: electionDate,
            },
          },
        },
      )
      expect(result.status).toBe(HttpStatus.CREATED)
      await service.jobs.settle()
      expect(scope.mock.calls).toEqual(expectedRead ? [[SLUG, 'win']] : [])
      expect(
        await service.prisma.agentRun.findUniqueOrThrow({
          where: { id: result.data.runId },
        }),
      ).toMatchObject({
        status: AgentRunStatus.completed,
        artifact: { residency_data: 'unavailable', findings: [] },
      })
    },
  )

  it('dispatches only once when two starts claim the same failed pass', async () => {
    vi.stubEnv('AGENTS_ON_GP_API', '')
    const campaign = await seedCampaign()
    const failed = await service.prisma.raceOpponentResearch.create({
      data: {
        campaignId: campaign.id,
        kind: RaceOpponentFindingKind.opponent,
        opponentName: OPPONENT,
        status: RaceOpponentResearchStatus.failed,
        attempts: 1,
      },
    })
    const ready = Promise.withResolvers<void>()
    let arrived = 0
    const context = service.app.get(RaceContextService)
    vi.mocked(context.getRaceContext).mockImplementation(async () => {
      if (++arrived === 2) ready.resolve()
      await ready.promise
      return { state: 'NC', candidates: [] } as never
    })
    const dispatch = scopedMock(
      vi.spyOn(service.app.get(ExperimentRunsService), 'dispatchRun'),
    ).mockResolvedValue({ runId: 'winning-run' } as never)

    const responses = await Promise.all([start(), start()])
    expect(responses.map(({ status }) => status)).toEqual([
      HttpStatus.CREATED,
      HttpStatus.CREATED,
    ])
    expect(responses.map(({ data }) => data.research.id)).toEqual([
      failed.id,
      failed.id,
    ])
    expect(dispatch).toHaveBeenCalledTimes(1)
    expect(
      await service.prisma.raceOpponentResearch.findUniqueOrThrow({
        where: { id: failed.id },
      }),
    ).toMatchObject({ runId: 'winning-run', attempts: 2 })
  })

  it('leaves a bound run alone when an earlier dispatch fails late', async () => {
    vi.stubEnv('AGENTS_ON_GP_API', '')
    const campaign = await seedCampaign()
    scopedMock(
      vi.spyOn(service.app.get(ExperimentRunsService), 'dispatchRun'),
    ).mockImplementationOnce(async () => {
      await service.prisma.raceOpponentResearch.updateMany({
        where: { campaignId: campaign.id, opponentName: OPPONENT },
        data: { runId: 'already-bound' },
      })
      throw new Error('late dispatch failure')
    })

    expect((await start()).status).toBe(HttpStatus.INTERNAL_SERVER_ERROR)
    expect(
      await service.prisma.raceOpponentResearch.findFirstOrThrow({
        where: { campaignId: campaign.id, opponentName: OPPONENT },
      }),
    ).toMatchObject({
      runId: 'already-bound',
      status: RaceOpponentResearchStatus.queued,
      attempts: 1,
    })
  })

  it('rebinds only the active row when its run is superseded', async () => {
    const campaign = await seedCampaign()
    mockAgent()
    mockReachability()
    const old = await service.prisma.agentRun.create({
      data: {
        agentName: 'opponent_research',
        organizationSlug: SLUG,
        status: AgentRunStatus.queued,
        manifest: {},
        shapeHash: 'old-shape',
        input: {
          organizationSlug: SLUG,
          opponent: { fullName: OPPONENT },
          raceContext: { officeName: 'City Council', state: 'NC' },
        },
      },
    })
    const research = await service.prisma.raceOpponentResearch.create({
      data: {
        campaignId: campaign.id,
        kind: RaceOpponentFindingKind.opponent,
        opponentName: OPPONENT,
        runId: old.id,
        status: RaceOpponentResearchStatus.queued,
      },
    })
    const completed = await service.prisma.raceOpponentResearch.create({
      data: {
        campaignId: campaign.id,
        kind: RaceOpponentFindingKind.opponent,
        opponentName: 'Another Opponent',
        runId: old.id,
        status: RaceOpponentResearchStatus.completed,
      },
    })
    await service.app.get(JobsService).send('agentRun', { runId: old.id })
    await service.jobs.settle()

    const replacement = await service.prisma.agentRun.findFirstOrThrow({
      where: { organizationSlug: SLUG, id: { not: old.id } },
    })
    expect(replacement.status).toBe(AgentRunStatus.completed)
    expect((await profile()).data.research).toMatchObject({
      id: research.id,
      runId: replacement.id,
      status: RaceOpponentResearchStatus.completed,
      findings: [{ claim: finding.claim }],
    })
    expect(
      await service.prisma.raceOpponentResearch.findUniqueOrThrow({
        where: { id: completed.id },
      }),
    ).toMatchObject({
      runId: old.id,
      status: RaceOpponentResearchStatus.completed,
    })
  })

  it('drops a native artifact that lost its row while checking the URL', async () => {
    const campaign = await seedCampaign()
    mockAgent()
    mockReachability().mockImplementationOnce(async () => {
      await service.prisma.raceOpponentResearch.updateMany({
        where: { campaignId: campaign.id, opponentName: OPPONENT },
        data: { runId: 'fresh-run', status: RaceOpponentResearchStatus.queued },
      })
      return new Date()
    })

    expect((await start()).status).toBe(HttpStatus.CREATED)
    await service.jobs.settle()
    expect((await profile()).data.research).toMatchObject({
      runId: 'fresh-run',
      status: RaceOpponentResearchStatus.queued,
      findings: [],
    })
  })

  it('fails its bound pass and releases the PDF cache after terminal failure', async () => {
    const campaign = await seedCampaign()
    mockAgent({ failure: new Error('mock model failure') })
    const release = scopedMock(vi.spyOn(readCodePdfTool, 'releaseCodePdfCache'))

    expect((await start()).status).toBe(HttpStatus.CREATED)
    await service.jobs.settle({ allowDeadLetters: true })
    const research = await service.prisma.raceOpponentResearch.findFirstOrThrow(
      {
        where: { campaignId: campaign.id, opponentName: OPPONENT },
      },
    )
    expect(research.status).toBe(RaceOpponentResearchStatus.failed)
    expect(release).toHaveBeenCalledWith(research.runId)
  })

  it('dispatches PMF when switched off and binds its run', async () => {
    vi.stubEnv('AGENTS_ON_GP_API', '')
    await seedCampaign()
    const dispatch = scopedMock(
      vi.spyOn(service.app.get(ExperimentRunsService), 'dispatchRun'),
    ).mockResolvedValue({ runId: 'pmf-run' } as never)

    expect((await start()).status).toBe(HttpStatus.CREATED)
    expect((await profile()).data.research.runId).toBe('pmf-run')
    expect(dispatch).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'opponent_research',
        params: expect.objectContaining({
          opponent: expect.objectContaining({ full_name: OPPONENT }),
        }),
      }),
    )
    expect(await service.prisma.agentRun.count()).toBe(0)
  })

  it.each(['native', 'PMF'] as const)(
    'reconciles a failed %s run across a switch flip',
    async (engine) => {
      const campaign = await seedCampaign()
      vi.stubEnv(
        'AGENTS_ON_GP_API',
        engine === 'native' ? '' : 'opponent_research',
      )
      const runId =
        engine === 'native'
          ? (
              await service.prisma.agentRun.create({
                data: {
                  agentName: 'opponent_research',
                  organizationSlug: SLUG,
                  status: AgentRunStatus.failed,
                  manifest: {},
                  shapeHash: 'shape',
                  input: {},
                },
              })
            ).id
          : (
              await service.prisma.experimentRun.create({
                data: {
                  experimentType: 'opponent_research',
                  organizationSlug: SLUG,
                  status: ExperimentRunStatus.FAILED,
                  runId: 'pmf-failed',
                },
              })
            ).runId
      await service.prisma.raceOpponentResearch.create({
        data: {
          campaignId: campaign.id,
          kind: RaceOpponentFindingKind.opponent,
          opponentName: OPPONENT,
          runId,
          status: RaceOpponentResearchStatus.running,
        },
      })

      expect((await profile()).data.research.status).toBe(
        RaceOpponentResearchStatus.failed,
      )
    },
  )

  it.each(['missing race context', 'test mode'] as const)(
    'does not spend an attempt for %s',
    async (caseName) => {
      await seedCampaign(caseName === 'missing race context' ? '' : 'race-1')
      if (caseName === 'test mode') {
        await service.prisma.organization.update({
          where: { slug: SLUG },
          data: { testModeCreatedAt: new Date() },
        })
      }
      expect((await start()).status).toBe(HttpStatus.BAD_REQUEST)
      expect(await service.prisma.agentRun.count()).toBe(0)
      expect((await profile()).data.research).toMatchObject({
        status: RaceOpponentResearchStatus.failed,
        attempts: 0,
      })
    },
  )
})
