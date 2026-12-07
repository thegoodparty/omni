import type {
  LanguageModelV3CallOptions,
  LanguageModelV3StreamPart,
} from '@ai-sdk/provider'
import { HttpStatus } from '@nestjs/common'
import { simulateReadableStream } from 'ai'
import { MockLanguageModelV3 } from 'ai/test'
import { v7 as uuidv7 } from 'uuid'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ExperimentRunsService } from '@/agentExperiments/services/experimentRuns.service'
import { AgentModels } from '@/agents/agentModels'
import { AGENTS } from '@/agents/agents.registry'
import { agentManifest, manifestShapeHash } from '@/agents/manifest'
import { AgentWebService } from '@/agents/tools/agentWeb.service'
import { FeaturesService } from '@/features/services/features.service'
import { JobsService } from '@/jobs/jobs.service'
import {
  AgentRunStatus,
  CommunityIssueCategory,
  CommunityIssueList,
  CommunityIssuePriority,
  DashboardCardType,
  Prisma,
} from '@/generated/prisma'
import { OrganizationsService } from '@/organizations/services/organizations.service'
import { PeopleDbxStatementClient } from '@/peopleDb/databricks/peopleDbxStatement.client'
import { ElectionDistrictService } from '@/peopleDb/services/electionDistrict.service'
import { useTestService } from '@/test-service'
// Imported after useTestService: analytics.service sits on a circular import
// chain and must not be the first app-graph module evaluated.
import { AnalyticsService } from '@/analytics/analytics.service'
import { EVENTS } from '@/vendors/segment/segment.types'
import { CommunityIssueUpsertService } from '../services/communityIssueUpsert.service'
import { TopCommunityIssuesInputSchema } from './topCommunityIssues.schema'

const service = useTestService({ jobs: true })

const BASE = '/v1/community-issues'

const WARD_2_ID = uuidv7()
const WARD_3_ID = uuidv7()
const COUNCIL_POSITION_ID = uuidv7()
const OTHER_POSITION_ID = uuidv7()

const SERVE_CONTEXT = {
  districtId: WARD_2_ID,
  state: 'NC',
  positionName: 'City Council Member',
  l2DistrictType: 'City_Ward',
  l2DistrictName: 'FAYETTEVILLE CITY WARD 2',
}

let orgSlug: string
let officeId: string
let carriedId: string
let omittedId: string
const spies: { mockRestore: () => void }[] = []

const source = {
  id: 's1',
  name: 'Fayetteville Observer',
  source_type: 'news',
  url: 'https://www.fayobserver.com/story/news/2026/09/01/stormwater/',
  article_type: 'opinion',
  article_date: '2026-09-01',
  retrieved_at: '2026-11-15T10:00:00Z',
  retrieved_text_or_snapshot: 'Residents wrote in about flooding.',
}

const issue = (title: string, rank: number, existingId?: string) => ({
  ...(existingId && { existing_issue_id: existingId }),
  title,
  summary: `${title}, raised by residents.`,
  category: 'infrastructure_and_transportation',
  priority: 'medium',
  rank,
  detail: {
    sources: [source],
    overview: { summary: `${title} overview.`, source_ids: ['s1'] },
  },
})

const output = (issues: ReturnType<typeof issue>[]) => ({
  schema_version: 1,
  list: 'top_community',
  issues,
  sources_used: ['local_news', 'internal_voter_data'],
  data_quality: 'partial',
  data_quality_reason: 'No 311 feed found.',
})

const toolCall = (toolName: string, input: unknown) => ({
  type: 'tool-call' as const,
  toolCallId: `call-${uuidv7()}`,
  toolName,
  input: JSON.stringify(input),
})

const scriptedModel = (
  beforeStep?: (step: number) => Promise<void>,
  fallback = false,
) => {
  const prompts: string[] = []
  const reply = (options: LanguageModelV3CallOptions) => {
    prompts.push(JSON.stringify(options.prompt))
    const step = options.prompt.filter((m) => m.role === 'assistant').length
    if (step === 0)
      return toolCall('getCommunityIssues', { list: 'top_community' })
    if (step === 1) return toolCall('get_district_issue_signals', {})
    if (fallback)
      return toolCall('submitOutput', {
        output: {
          ...output([]),
          sources_used: [],
          data_quality: 'insufficient_signal',
          data_quality_reason: 'No district modeled data was available.',
        },
      })
    return toolCall('submitOutput', {
      output: output([
        issue('Stormwater flooding on Murchison Road', 1, carriedId),
        issue('Road repaving backlog', 2),
      ]),
    })
  }
  const model = new MockLanguageModelV3({
    doStream: async (options) => {
      await beforeStep?.(prompts.length)
      return {
        stream: simulateReadableStream<LanguageModelV3StreamPart>({
          chunks: [
            { type: 'stream-start', warnings: [] },
            reply(options),
            {
              type: 'finish',
              finishReason: { unified: 'tool-calls', raw: 'tool_use' },
              usage: {
                inputTokens: {
                  total: 2000,
                  noCache: 2000,
                  cacheRead: 0,
                  cacheWrite: 0,
                },
                outputTokens: { total: 200, text: 200, reasoning: undefined },
              },
            },
          ],
        }),
      }
    },
  })
  spies.push(
    vi.spyOn(service.app.get(AgentModels), 'resolve').mockReturnValue({
      model,
      modelId: 'claude-sonnet-4-6',
      provider: 'anthropic',
    }),
  )
  return prompts
}

const topRow = (title: string, rank: number) =>
  service.prisma.communityIssue.create({
    data: {
      organizationSlug: orgSlug,
      list: CommunityIssueList.top_community,
      category: CommunityIssueCategory.infrastructure_and_transportation,
      priority: CommunityIssuePriority.high,
      title,
      summary: `${title}.`,
      detail: { overview: { summary: 'ok', source_ids: [] }, sources: [] },
      rank,
    },
  })

const runInput = () => ({
  organizationSlug: orgSlug,
  state: 'NC',
  office: 'City Council Member',
  districtDescriptor: 'FAYETTEVILLE CITY WARD 2, NC',
  districtBinding: { districtId: WARD_2_ID, positionId: null },
  today: '2026-11-18',
})

const seedRun = (
  input: Prisma.InputJsonObject,
  artifact?: Prisma.InputJsonObject,
  manifest = agentManifest(AGENTS.top_community_issues!),
) =>
  service.prisma.agentRun.create({
    data: {
      agentName: 'top_community_issues',
      organizationSlug: orgSlug,
      status: artifact ? AgentRunStatus.running : AgentRunStatus.queued,
      manifest,
      shapeHash: manifestShapeHash(manifest),
      input,
      artifact,
    },
  })

const moveToWard3 = async () => {
  await service.prisma.organization.update({
    where: { slug: orgSlug },
    data: { overrideDistrictId: WARD_3_ID },
  })
}

const readFeed = () =>
  service.prisma.communityIssue.findMany({
    where: { organizationSlug: orgSlug },
    orderBy: { rank: 'asc' },
  })

beforeEach(async () => {
  orgSlug = `eo-top-${uuidv7()}`
  await service.prisma.organization.create({
    data: {
      slug: orgSlug,
      ownerId: service.user.id,
      overrideDistrictId: WARD_2_ID,
    },
  })
  const office = await service.prisma.electedOffice.create({
    data: { userId: service.user.id, organizationSlug: orgSlug },
  })
  officeId = office.id
  // A starter row the official prioritized, and one the run leaves out.
  carriedId = (await topRow('Flooding on Murchison Road', 1)).id
  omittedId = (await topRow('Downtown parking', 2)).id
  await service.prisma.priority.create({
    data: {
      electedOfficeId: officeId,
      title: 'Flooding',
      description: 'From the community issues list',
      source: 'community_issue',
      sourceCommunityIssueId: carriedId,
    },
  })
  spies.push(
    vi
      .spyOn(service.app.get(FeaturesService), 'isFeatureEnabled')
      .mockResolvedValue(false),
    vi
      .spyOn(service.app.get(OrganizationsService), 'resolveServeContext')
      .mockResolvedValue(SERVE_CONTEXT),
    vi
      .spyOn(service.app.get(ElectionDistrictService), 'findDistrictById')
      .mockImplementation(async (id) => ({
        id,
        state: SERVE_CONTEXT.state,
        type: SERVE_CONTEXT.l2DistrictType,
        name:
          id === WARD_2_ID
            ? SERVE_CONTEXT.l2DistrictName
            : 'FAYETTEVILLE CITY WARD 3',
      })),
  )
})

afterEach(() => {
  vi.unstubAllEnvs()
  spies.splice(0).forEach((spy) => spy.mockRestore())
})

describe('top_community_issues on gp-api agents', () => {
  it('runs on gp-api when switched on, keeps the carried id and fires the ready email', async () => {
    vi.stubEnv('AGENTS_ON_GP_API', 'top_community_issues')
    // The trending list has generated already, so this first top list
    // completes the pair and sends the "your issues are ready" event.
    await service.prisma.communityIssue.create({
      data: {
        organizationSlug: orgSlug,
        list: CommunityIssueList.trending,
        category: CommunityIssueCategory.public_safety,
        priority: CommunityIssuePriority.medium,
        title: 'Speeding on Raeford Road',
        summary: 'Residents report speeding.',
        detail: { overview: { summary: 'ok', source_ids: [] }, sources: [] },
        rank: 1,
        lastRefreshedRunId: 'an-earlier-run',
      },
    })
    const pmfDispatch = vi
      .spyOn(service.app.get(ExperimentRunsService), 'dispatchRun')
      .mockResolvedValue(undefined)
    const query = vi
      .spyOn(service.app.get(PeopleDbxStatementClient), 'query')
      .mockImplementation(async ({ sql }) => ({
        columns: [],
        rows: [
          [
            '31000',
            ...Array.from({
              length: (sql.match(/AVG\(/g) ?? []).length,
            }).flatMap(() => ['58.2', '30000', '19000', '9000']),
          ],
        ],
      }))
    const track = vi
      .spyOn(service.app.get(AnalyticsService), 'track')
      .mockResolvedValue({ event: 'stub', userId: 'stub' })
    spies.push(
      pmfDispatch,
      query,
      track,
      vi.spyOn(service.app.get(AgentWebService), 'request').mockResolvedValue({
        status: 200,
        contentType: 'text/html',
        body: Buffer.from(''),
      }),
    )
    const prompts = scriptedModel()

    const res = await service.client.post<{ dispatched: number }>(
      `${BASE}/self-dispatch`,
      { type: 'top_community_issues' },
      { headers: { 'x-organization-slug': orgSlug } },
    )
    expect(res.status).toBe(HttpStatus.OK)
    expect(res.data.dispatched).toBe(1)
    await service.jobs.settle()

    expect(pmfDispatch).not.toHaveBeenCalled()
    const run = await service.prisma.agentRun.findFirstOrThrow({
      where: { organizationSlug: orgSlug, agentName: 'top_community_issues' },
    })
    expect(run.status).toBe(AgentRunStatus.completed)
    expect(run.input).toMatchObject({
      organizationSlug: orgSlug,
      state: 'NC',
      office: 'City Council Member',
      districtDescriptor: 'FAYETTEVILLE CITY WARD 2, NC',
      districtBinding: { districtId: WARD_2_ID, positionId: null },
    })
    expect(run.input).not.toHaveProperty('l2DistrictType')
    expect(prompts[1]).toContain(carriedId)
    expect(query).toHaveBeenCalledTimes(1)
    expect(query.mock.calls[0]?.[0].sql).toContain('AVG(')

    const rows = await service.prisma.communityIssue.findMany({
      where: {
        organizationSlug: orgSlug,
        list: CommunityIssueList.top_community,
      },
      // The two seeded rows can share a millisecond; their ids are in
      // creation order, so they break the tie.
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    })
    expect(
      rows.map((row) => ({
        id: row.id,
        title: row.title,
        run: row.lastRefreshedRunId,
        archived: row.archivedAt !== null,
      })),
    ).toEqual([
      {
        id: carriedId,
        title: 'Stormwater flooding on Murchison Road',
        run: run.id,
        archived: false,
      },
      {
        id: omittedId,
        title: 'Downtown parking',
        run: null,
        archived: true,
      },
      {
        id: expect.any(String),
        title: 'Road repaving backlog',
        run: run.id,
        archived: false,
      },
    ])
    // The priority the official made from the carried issue stays on it.
    const priority = await service.prisma.priority.findFirstOrThrow({
      where: { electedOfficeId: officeId },
    })
    expect(priority.sourceCommunityIssueId).toBe(carriedId)

    expect(track.mock.calls.map((call) => call[1])).toEqual([
      EVENTS.CommunityIssues.InitialIssuesGenerated,
    ])
    expect(track.mock.calls[0]?.[2]).toMatchObject({
      topIssueCount: 2,
      trendingIssueCount: 1,
      topIssue1Title: 'Stormwater flooding on Murchison Road',
      trendingIssue1Title: 'Speeding on Raeford Road',
    })

    // onArtifact can run twice for one run; the second writes and sends
    // nothing.
    await AGENTS.top_community_issues?.onArtifact(
      output([issue('Something else entirely', 1)]),
      {
        runId: run.id,
        input: TopCommunityIssuesInputSchema.parse(run.input),
      },
      { get: (type) => service.app.get(type, { strict: false }) },
    )
    expect(
      await service.prisma.communityIssue.count({
        where: { organizationSlug: orgSlug, archivedAt: null },
      }),
    ).toBe(3)
    expect(track).toHaveBeenCalledTimes(1)
  })

  it('only accepts modeled claims after a successful fixed aggregate', async () => {
    vi.stubEnv('AGENTS_ON_GP_API', 'top_community_issues')
    const track = vi
      .spyOn(service.app.get(AnalyticsService), 'track')
      .mockResolvedValue({ event: 'stub', userId: 'stub' })
    let signalReads = 0
    const query = vi
      .spyOn(service.app.get(PeopleDbxStatementClient), 'query')
      .mockImplementation(async ({ sql, params }) => {
        if (sql.includes('information_schema'))
          return {
            columns: [],
            rows: params.slice(2).map(({ value }) => [value, 'STRING', null]),
          }
        if (!sql.includes('COUNT_IF(')) {
          return { columns: ['FirstName'], rows: [['Example']] }
        }
        signalReads++
        return {
          columns: [],
          rows:
            signalReads === 1
              ? []
              : [
                  [
                    '31000',
                    ...Array.from({
                      length: (sql.match(/AVG\(/g) ?? []).length,
                    }).flatMap(() => ['58.2', '30000', '19000', '9000']),
                  ],
                ],
        }
      })
    spies.push(track, query)
    const claim = () =>
      toolCall('submitOutput', {
        output: output([issue('Stormwater flooding on Murchison Road', 1)]),
      })
    const replies = [
      toolCall('describe_people_data', {}),
      claim(),
      toolCall('query_people_data', {
        sql: 'SELECT FirstName FROM people_data',
      }),
      claim(),
      toolCall('get_district_issue_signals', {}),
      claim(),
      toolCall('get_district_issue_signals', {}),
      claim(),
    ]
    const prompts: string[] = []
    spies.push(
      vi.spyOn(service.app.get(AgentModels), 'resolve').mockReturnValue({
        model: new MockLanguageModelV3({
          doStream: async (options) => {
            prompts.push(JSON.stringify(options.prompt))
            return {
              stream: simulateReadableStream<LanguageModelV3StreamPart>({
                chunks: [
                  { type: 'stream-start', warnings: [] },
                  replies[prompts.length - 1]!,
                  {
                    type: 'finish',
                    finishReason: { unified: 'tool-calls', raw: 'tool_use' },
                    usage: {
                      inputTokens: {
                        total: 2000,
                        noCache: 2000,
                        cacheRead: 0,
                        cacheWrite: 0,
                      },
                      outputTokens: {
                        total: 200,
                        text: 200,
                        reasoning: undefined,
                      },
                    },
                  },
                ],
              }),
            }
          },
        }),
        modelId: 'claude-sonnet-4-6',
        provider: 'anthropic',
      }),
    )

    await service.client.post(
      `${BASE}/self-dispatch`,
      { type: 'top_community_issues' },
      { headers: { 'x-organization-slug': orgSlug } },
    )
    await service.jobs.settle()

    const run = await service.prisma.agentRun.findFirstOrThrow({
      where: { organizationSlug: orgSlug, agentName: 'top_community_issues' },
    })
    expect(run.status).toBe(AgentRunStatus.completed)
    expect(prompts).toHaveLength(8)
    for (const refusal of [2, 4, 6]) {
      expect(prompts[refusal]).toContain('No warehouse query succeeded')
      expect(prompts[refusal]).toContain('Run get_district_issue_signals')
    }
    expect(query).toHaveBeenCalledTimes(4)
    expect(
      await service.prisma.communityIssue.count({
        where: { organizationSlug: orgSlug, lastRefreshedRunId: run.id },
      }),
    ).toBe(1)
  })

  it('accepts insufficient_signal with no query at all, as the manifest allows', async () => {
    vi.stubEnv('AGENTS_ON_GP_API', 'top_community_issues')
    spies.push(
      vi
        .spyOn(service.app.get(AnalyticsService), 'track')
        .mockResolvedValue({ event: 'stub', userId: 'stub' }),
      vi
        .spyOn(service.app.get(PeopleDbxStatementClient), 'query')
        .mockResolvedValue({ columns: [], rows: [] }),
    )
    const prompts: string[] = []
    spies.push(
      vi.spyOn(service.app.get(AgentModels), 'resolve').mockReturnValue({
        model: new MockLanguageModelV3({
          doStream: async (options) => {
            prompts.push(JSON.stringify(options.prompt))
            return {
              stream: simulateReadableStream<LanguageModelV3StreamPart>({
                chunks: [
                  { type: 'stream-start', warnings: [] },
                  {
                    type: 'tool-call',
                    toolCallId: `call-${uuidv7()}`,
                    toolName: 'submitOutput',
                    input: JSON.stringify({
                      output: {
                        ...output([]),
                        sources_used: [],
                        data_quality: 'insufficient_signal',
                        data_quality_reason: 'No such office in this state.',
                      },
                    }),
                  },
                  {
                    type: 'finish',
                    finishReason: { unified: 'tool-calls', raw: 'tool_use' },
                    usage: {
                      inputTokens: {
                        total: 2000,
                        noCache: 2000,
                        cacheRead: 0,
                        cacheWrite: 0,
                      },
                      outputTokens: {
                        total: 200,
                        text: 200,
                        reasoning: undefined,
                      },
                    },
                  },
                ],
              }),
            }
          },
        }),
        modelId: 'claude-sonnet-4-6',
        provider: 'anthropic',
      }),
    )

    await service.client.post(
      `${BASE}/self-dispatch`,
      { type: 'top_community_issues' },
      { headers: { 'x-organization-slug': orgSlug } },
    )
    await service.jobs.settle()

    const run = await service.prisma.agentRun.findFirstOrThrow({
      where: { organizationSlug: orgSlug, agentName: 'top_community_issues' },
    })
    expect(run.status).toBe(AgentRunStatus.completed)
    expect(prompts).toHaveLength(1)
    expect(prompts[0]).not.toContain('No warehouse query succeeded')
  })

  it('a refresh makes a task card for each new issue and sends Top Issues Refreshed', async () => {
    await service.prisma.communityIssue.updateMany({
      where: { organizationSlug: orgSlug },
      data: { lastRefreshedRunId: 'an-earlier-run' },
    })
    const track = vi
      .spyOn(service.app.get(AnalyticsService), 'track')
      .mockResolvedValue({ event: 'stub', userId: 'stub' })
    spies.push(track)
    const run = await seedRun(runInput())

    await AGENTS.top_community_issues?.onArtifact(
      output([
        issue('Stormwater flooding on Murchison Road', 1, carriedId),
        issue('Road repaving backlog', 2),
      ]),
      {
        runId: run.id,
        input: TopCommunityIssuesInputSchema.parse(run.input),
      },
      { get: (type) => service.app.get(type, { strict: false }) },
    )

    const created = await service.prisma.communityIssue.findFirstOrThrow({
      where: { organizationSlug: orgSlug, title: 'Road repaving backlog' },
    })
    const cards = await service.prisma.dashboardCard.findMany({
      where: {
        electedOfficeId: officeId,
        type: DashboardCardType.community_issue,
      },
    })
    expect(cards.map((card) => card.sourceExternalId)).toEqual([created.id])
    expect(track.mock.calls.map((call) => call[1])).toEqual([
      EVENTS.CommunityIssues.TopIssuesRefreshed,
    ])
  })

  it.each([false, true])(
    'rejects a stale same-state run (saved artifact: %s)',
    async (saved) => {
      const query = vi
        .spyOn(service.app.get(PeopleDbxStatementClient), 'query')
        .mockResolvedValue({ columns: [], rows: [] })
      spies.push(query)
      const prompts = scriptedModel()
      const prior = await readFeed()
      const run = await seedRun(runInput(), saved ? output([]) : undefined)
      await moveToWard3()

      await service.app.get(JobsService).send('agentRun', { runId: run.id })
      await service.jobs.settle({ allowDeadLetters: true })

      expect(query).not.toHaveBeenCalled()
      expect(prompts).toHaveLength(0)
      expect(
        await service.prisma.agentRun.findUniqueOrThrow({
          where: { id: run.id },
        }),
      ).toMatchObject({
        status: AgentRunStatus.failed,
        error: 'The run district is no longer authorized',
      })
      expect(await readFeed()).toEqual(prior)
    },
  )

  it.each([1, 2])(
    'checks the current district at tool calls and before publishing (change at model step %s)',
    async (changeStep) => {
      vi.stubEnv('AGENTS_ON_GP_API', 'top_community_issues')
      const query = vi
        .spyOn(service.app.get(PeopleDbxStatementClient), 'query')
        .mockResolvedValue({ columns: [], rows: [] })
      spies.push(query)
      scriptedModel(async (step) => {
        if (step === changeStep) await moveToWard3()
      }, true)
      const prior = await readFeed()

      await service.client.post(
        `${BASE}/self-dispatch`,
        { type: 'top_community_issues' },
        { headers: { 'x-organization-slug': orgSlug } },
      )
      await service.jobs.settle({ allowDeadLetters: true })

      expect(query).toHaveBeenCalledTimes(changeStep - 1)
      expect(
        await service.prisma.agentRun.findFirstOrThrow({
          where: { organizationSlug: orgSlug },
        }),
      ).toMatchObject({
        status: AgentRunStatus.failed,
        artifact: null,
        error: 'The run district is no longer authorized',
      })
      expect(await readFeed()).toEqual(prior)
    },
  )

  it.each(['district', 'office'] as const)(
    'preserves the feed when the %s changes before writing a settled artifact',
    async (change) => {
      await service.prisma.organization.update({
        where: { slug: orgSlug },
        data: { positionId: COUNCIL_POSITION_ID },
      })
      const upsert = service.app.get(CommunityIssueUpsertService)
      const write = upsert.upsertFromArtifact.bind(upsert)
      const attemptWrite = vi
        .spyOn(upsert, 'upsertFromArtifact')
        .mockImplementationOnce(async (run, artifact) => {
          await service.prisma.organization.update({
            where: { slug: orgSlug },
            data:
              change === 'district'
                ? { overrideDistrictId: WARD_3_ID }
                : { positionId: OTHER_POSITION_ID },
          })
          return write(run, artifact)
        })
      spies.push(attemptWrite)
      const prompts = scriptedModel()
      const prior = await readFeed()
      const artifact = output([
        issue('Stormwater flooding on Murchison Road', 1, carriedId),
        issue('Road repaving backlog', 2),
      ])
      const run = await seedRun(
        {
          ...runInput(),
          districtBinding: {
            districtId: WARD_2_ID,
            positionId: COUNCIL_POSITION_ID,
          },
        },
        artifact,
      )

      await service.app.get(JobsService).send('agentRun', { runId: run.id })
      await service.jobs.settle({ allowDeadLetters: true })

      expect(attemptWrite).toHaveBeenCalledTimes(1)
      expect(prompts).toHaveLength(0)
      expect(
        await service.prisma.agentRun.findUniqueOrThrow({
          where: { id: run.id },
        }),
      ).toMatchObject({
        status: AgentRunStatus.failed,
        error: 'The run district is no longer authorized',
        artifact,
      })
      expect(await readFeed()).toEqual(prior)
    },
  )

  it('retires pre-binding runs without blocking dispatch', async () => {
    vi.stubEnv('AGENTS_ON_GP_API', 'top_community_issues')
    const query = vi
      .spyOn(service.app.get(PeopleDbxStatementClient), 'query')
      .mockResolvedValue({ columns: [], rows: [] })
    spies.push(
      query,
      vi
        .spyOn(service.app.get(AnalyticsService), 'track')
        .mockResolvedValue({ event: 'stub', userId: 'stub' }),
    )
    const prompts = scriptedModel(undefined, true)
    await service.prisma.organization.update({
      where: { slug: orgSlug },
      data: { positionId: COUNCIL_POSITION_ID },
    })
    const legacySchema = TopCommunityIssuesInputSchema.omit({
      districtBinding: true,
    })
    const input = legacySchema.parse({
      ...runInput(),
      districtDescriptor: 'FAYETTEVILLE CITY WARD 3, NC',
    })
    const artifact = output([issue('Old district finding', 1)])
    const manifest = agentManifest({
      ...AGENTS.top_community_issues!,
      input: legacySchema,
    })
    const run = await seedRun(input, artifact, manifest)
    const prior = await readFeed()

    await service.app.get(JobsService).send('agentRun', { runId: run.id })
    await service.jobs.settle()

    expect(
      await service.prisma.agentRun.findMany({
        where: { organizationSlug: orgSlug },
      }),
    ).toMatchObject([
      {
        id: run.id,
        status: AgentRunStatus.failed,
        error: 'Stored run input is incompatible with the current agent',
        finishedAt: expect.any(Date),
        shapeHash: run.shapeHash,
        input,
        artifact,
      },
    ])
    expect(prompts).toHaveLength(0)
    expect(query).not.toHaveBeenCalled()
    expect(await readFeed()).toEqual(prior)

    const res = await service.client.post(
      `${BASE}/self-dispatch`,
      { type: 'top_community_issues' },
      { headers: { 'x-organization-slug': orgSlug } },
    )
    expect(res.data).toEqual({ dispatched: 1, skipped: 0 })
    await service.jobs.settle()

    const fresh = await service.prisma.agentRun.findFirstOrThrow({
      where: { organizationSlug: orgSlug, id: { not: run.id } },
    })
    expect(fresh).toMatchObject({
      status: AgentRunStatus.completed,
      input: {
        districtDescriptor: runInput().districtDescriptor,
        districtBinding: {
          districtId: WARD_2_ID,
          positionId: COUNCIL_POSITION_ID,
        },
      },
      artifact: { data_quality: 'insufficient_signal' },
    })
    expect(prompts[0]).not.toContain('Old district finding')
    expect(query).toHaveBeenCalledTimes(1)
  })

  it('lets an unchanged district disclose an empty people-data read', async () => {
    vi.stubEnv('AGENTS_ON_GP_API', 'top_community_issues')
    const query = vi
      .spyOn(service.app.get(PeopleDbxStatementClient), 'query')
      .mockResolvedValue({ columns: [], rows: [] })
    spies.push(query)
    scriptedModel(undefined, true)

    await service.client.post(
      `${BASE}/self-dispatch`,
      { type: 'top_community_issues' },
      { headers: { 'x-organization-slug': orgSlug } },
    )
    await service.jobs.settle()

    expect(query).toHaveBeenCalledTimes(1)
    expect(query.mock.calls[0]?.[0].params.map(({ value }) => value)).toContain(
      SERVE_CONTEXT.l2DistrictName,
    )
    expect(
      await service.prisma.agentRun.findFirstOrThrow({
        where: { organizationSlug: orgSlug },
      }),
    ).toMatchObject({
      status: AgentRunStatus.completed,
      artifact: { data_quality: 'insufficient_signal', sources_used: [] },
    })
  })

  it('starts no run for an organization in test mode', async () => {
    vi.stubEnv('AGENTS_ON_GP_API', 'top_community_issues')
    await service.prisma.organization.update({
      where: { slug: orgSlug },
      data: { testModeCreatedAt: new Date() },
    })

    await service.client.post(
      `${BASE}/self-dispatch`,
      { type: 'top_community_issues' },
      { headers: { 'x-organization-slug': orgSlug } },
    )

    expect(
      await service.prisma.agentRun.count({
        where: { organizationSlug: orgSlug },
      }),
    ).toBe(0)
  })

  it('dispatches to the PMF Engine when the switch is off', async () => {
    const pmfDispatch = vi
      .spyOn(service.app.get(ExperimentRunsService), 'dispatchRun')
      .mockResolvedValue(undefined)
    spies.push(pmfDispatch)

    const res = await service.client.post<{ dispatched: number }>(
      `${BASE}/self-dispatch`,
      { type: 'top_community_issues' },
      { headers: { 'x-organization-slug': orgSlug } },
    )
    expect(res.data).toEqual({ dispatched: 1, skipped: 0 })
    expect(pmfDispatch.mock.calls.map((call) => call[0].type)).toEqual([
      'top_community_issues',
    ])
    expect(
      await service.prisma.agentRun.count({
        where: { organizationSlug: orgSlug },
      }),
    ).toBe(0)
  })
})
