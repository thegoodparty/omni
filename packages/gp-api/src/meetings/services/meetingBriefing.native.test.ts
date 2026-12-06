import { randomUUID } from 'node:crypto'
import { addDays, subDays } from 'date-fns'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { LanguageModelV3StreamPart } from '@ai-sdk/provider'
import { simulateReadableStream } from 'ai'
import { MockLanguageModelV3 } from 'ai/test'
import {
  AgentMessageRole,
  AgentRunStatus,
  ElectedOfficeWinSource,
  ExperimentRunStatus,
  UserAgendaSource,
} from '../../generated/prisma'
import { useTestService } from '@/test-service'
import { parseIsoDateAsUTC } from '@/shared/util/date.util'
import { AgentModels } from '@/agents/agentModels'
import { AgentsService } from '@/agents/agents.service'
import { AgentWebService } from '@/agents/tools/agentWeb.service'
import { FeaturesService } from '@/features/services/features.service'
import { PeopleDbxStatementClient } from '@/peopleDb/databricks/peopleDbxStatement.client'
import { ElectionDistrictService } from '@/peopleDb/services/electionDistrict.service'
import { NO_MODELED_SENTIMENT } from '../meetingBriefingAgent/meetingBriefing.prompt'
// Imported after useTestService: analytics.service sits on a circular import
// chain (analytics -> users -> campaigns -> analytics) and must not be the
// first app-graph module evaluated, or Nest sees an undefined DI token.
import { MeetingBriefingsService } from './meetingBriefings.service'

const service = useTestService({ jobs: true })

const BRIEFING = 'meeting_briefing'

const seedOrgAndOffice = async (orgSlug: string) => {
  await service.prisma.organization.create({
    data: { slug: orgSlug, ownerId: service.user.id },
  })
  await service.prisma.campaign.create({
    data: {
      userId: service.user.id,
      slug: `campaign-${orgSlug}`,
      organizationSlug: orgSlug,
      details: {},
    },
  })
  return service.prisma.electedOffice.create({
    data: { organizationSlug: orgSlug, userId: service.user.id },
  })
}

const isoDate = (date: Date) => date.toISOString().slice(0, 10)

const me = () => service.app.get(MeetingBriefingsService)

const READY_ARTIFACT = (meetingDate: string) =>
  ({
    briefing_status: 'briefing_ready',
    meeting_date: meetingDate,
    meeting_time: '19:00',
    meeting_timezone: 'America/Chicago',
    meeting_name: 'City Council',
    location: 'City Hall',
    executive_summary: { lead_in: 'One item.', items: [] },
    run_metadata: {
      agenda_availability: 'full_packet',
      packet_stated_meeting_date: meetingDate,
      packet_date_verification: 'matched',
      discovered_agenda_location: 'https://city.gov/agendas',
    },
    items: [],
  }) satisfies PrismaJson.MeetingBriefingArtifact

beforeEach(async () => {
  await service.prisma.user.update({
    where: { id: service.user.id },
    data: { metaData: { lastVisited: Date.now() } },
  })
})

describe('an older run cannot replace a newer one’s briefing', () => {
  const seedRun = async (
    orgSlug: string,
    meetingDate: string,
    submissionId?: string,
  ) =>
    service.prisma.agentRun.create({
      data: {
        agentName: BRIEFING,
        organizationSlug: orgSlug,
        status: AgentRunStatus.running,
        manifest: { input: {}, output: {} },
        shapeHash: 'hash',
        input: {
          organizationSlug: orgSlug,
          meetingDate,
          ...(submissionId ? { submissionId } : {}),
        },
      },
    })

  it('serializes concurrent publishes and keeps the newer briefing', async () => {
    const orgSlug = `fence-${Date.now()}`
    const eo = await seedOrgAndOffice(orgSlug)
    const meetingDate = '2026-07-20'

    const submissionId = randomUUID()
    const older = await seedRun(orgSlug, meetingDate, submissionId)
    await service.prisma.agentRun.update({
      where: { id: older.id },
      data: { createdAt: subDays(new Date(), 2) },
    })
    const newer = await seedRun(orgSlug, meetingDate)
    const upload = await service.prisma.userAgendaUpload.create({
      data: {
        electedOfficeId: eo.id,
        meetingDate: new Date(`${meetingDate}T00:00:00.000Z`),
        source: UserAgendaSource.URL,
        sourceUrl: 'https://city.gov/agenda.pdf',
        uploadedByUserId: service.user.id,
        agentRunId: older.id,
        submissionId,
      },
    })

    const locked = Promise.withResolvers<void>()
    const release = Promise.withResolvers<void>()
    const slot = `briefing-slot:${eo.id}:${meetingDate}`
    const hold = service.prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${slot}))`
      locked.resolve()
      await release.promise
    })
    await Promise.race([locked.promise, hold])
    const publishes = [
      me().onBriefingArtifact(
        { runId: newer.id, organizationSlug: orgSlug },
        { ...READY_ARTIFACT(meetingDate), meeting_name: 'Newer briefing' },
      ),
    ]
    const countWaiters = async () => {
      const [result] = await service.prisma.$queryRaw<[{ waiting: number }]>`
        SELECT count(*)::int AS waiting FROM pg_locks
        WHERE locktype = 'advisory' AND NOT granted
          AND objsubid = 1
          AND ((classid::bigint << 32) | objid::bigint) = hashtext(${slot})
      `
      return result.waiting
    }

    try {
      await expect.poll(countWaiters).toBe(1)
      publishes.push(
        me().onBriefingArtifact(
          { runId: older.id, organizationSlug: orgSlug },
          {
            ...READY_ARTIFACT(meetingDate),
            meeting_name: 'Stale briefing',
            briefing_status: 'agenda_provided_by_user',
          },
        ),
      )
      await expect.poll(countWaiters).toBe(2)
    } finally {
      release.resolve()
      await Promise.all([hold, ...publishes])
    }

    const rows = await service.prisma.meetingBriefing.findMany({
      where: { electedOfficeId: eo.id },
    })
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({
      agentRunId: newer.id,
      artifact: { meeting_name: 'Newer briefing' },
    })
    expect(
      await service.prisma.userAgendaUpload.findUniqueOrThrow({
        where: { id: upload.id },
      }),
    ).toMatchObject({
      refusalReason: `superseded_by_newer_run:${meetingDate}`,
      publishedAt: null,
      publishedMeetingDate: null,
    })
  })

  it('keeps a legacy upload completed after a native refresh', async () => {
    const orgSlug = 'fence-native-takeover'
    const eo = await seedOrgAndOffice(orgSlug)
    const uploadDate = isoDate(addDays(new Date(), 1))
    const briefingDate = addDays(parseIsoDateAsUTC(uploadDate), 1)
    const meetingDate = isoDate(briefingDate)
    const previous = await service.prisma.experimentRun.create({
      data: {
        organizationSlug: orgSlug,
        experimentType: BRIEFING,
        status: ExperimentRunStatus.COMPLETED,
        createdAt: subDays(new Date(), 1),
      },
    })
    const slot = await service.prisma.meetingBriefing.create({
      data: {
        electedOfficeId: eo.id,
        meetingDate: briefingDate,
        meetingTime: '19:00',
        meetingTimezone: 'America/Chicago',
        experimentRunId: previous.runId,
        sourceRunCreatedAt: previous.createdAt,
        artifactBucket: 'legacy-artifacts',
        artifactKey: 'meeting_briefing/artifact.json',
      },
    })
    const upload = await service.prisma.userAgendaUpload.create({
      data: {
        electedOfficeId: eo.id,
        meetingDate: parseIsoDateAsUTC(uploadDate),
        source: UserAgendaSource.URL,
        sourceUrl: 'https://city.gov/agenda.pdf',
        uploadedByUserId: service.user.id,
        experimentRunId: previous.runId,
        publishedAt: slot.updatedAt,
        publishedMeetingDate: slot.meetingDate,
      },
    })
    const run = await seedRun(orgSlug, meetingDate)
    const artifact = READY_ARTIFACT(meetingDate)

    await me().onBriefingArtifact(
      { runId: run.id, organizationSlug: orgSlug },
      artifact,
    )

    const held = await service.prisma.meetingBriefing.findUniqueOrThrow({
      where: { id: slot.id },
    })
    expect(held).toMatchObject({
      agentRunId: run.id,
      sourceRunCreatedAt: run.createdAt,
      experimentRunId: null,
      artifactBucket: null,
      artifactKey: null,
      artifact,
    })
    const result = await service.client.get('/v1/meetings', {
      headers: { 'x-organization-slug': orgSlug },
    })
    expect(result.status).toBe(200)
    expect(
      result.data.meetings.find(
        (meeting: { meetingDate: string }) =>
          meeting.meetingDate === uploadDate,
      ),
    ).toMatchObject({ userAgendaStatus: 'completed', userAgendaReason: null })
    expect(
      await service.prisma.userAgendaUpload.findUniqueOrThrow({
        where: { id: upload.id },
      }),
    ).toMatchObject({
      publishedAt: slot.updatedAt,
      publishedMeetingDate: slot.meetingDate,
    })
  })

  it('publishes a run that arrives first even though a newer one exists', async () => {
    // The fence is against a briefing already on screen, not against a run id:
    // an empty slot is filled by whichever run gets there, because the newer
    // run's own artifact will then be compared against what is there.
    const orgSlug = `fence-open-slot-${Date.now()}`
    const eo = await seedOrgAndOffice(orgSlug)
    const meetingDate = '2026-07-21'

    const older = await seedRun(orgSlug, meetingDate)
    await service.prisma.agentRun.update({
      where: { id: older.id },
      data: { createdAt: subDays(new Date(), 1) },
    })
    const newer = await seedRun(orgSlug, meetingDate)

    await me().onBriefingArtifact(
      { runId: older.id, organizationSlug: orgSlug },
      { ...READY_ARTIFACT(meetingDate), meeting_name: 'Only briefing' },
    )

    const row = await service.prisma.meetingBriefing.findFirstOrThrow({
      where: { electedOfficeId: eo.id },
    })
    expect(row.agentRunId).toBe(older.id)

    // The newer run then lands and replaces it, because it is newer.
    await me().onBriefingArtifact(
      { runId: newer.id, organizationSlug: orgSlug },
      { ...READY_ARTIFACT(meetingDate), meeting_name: 'Replacement' },
    )
    const replaced = await service.prisma.meetingBriefing.findFirstOrThrow({
      where: { electedOfficeId: eo.id },
    })
    expect(replaced.agentRunId).toBe(newer.id)
    expect(replaced.artifact?.meeting_name).toBe('Replacement')
  })
})

describe('native agenda submission ownership', () => {
  it('drops a replaced submission without writing a refusal on its replacement', async () => {
    const orgSlug = `replaced-submission-${Date.now()}`
    const eo = await seedOrgAndOffice(orgSlug)
    const meetingDate = '2026-07-17'
    const submissionId = randomUUID()
    const run = await service.prisma.agentRun.create({
      data: {
        agentName: BRIEFING,
        organizationSlug: orgSlug,
        status: AgentRunStatus.running,
        manifest: { input: {}, output: {} },
        shapeHash: 'hash',
        input: { organizationSlug: orgSlug, meetingDate, submissionId },
      },
    })
    const replacementId = randomUUID()
    const upload = await service.prisma.userAgendaUpload.create({
      data: {
        electedOfficeId: eo.id,
        meetingDate: new Date(`${meetingDate}T00:00:00.000Z`),
        source: UserAgendaSource.URL,
        sourceUrl: 'https://city.gov/agenda.pdf',
        uploadedByUserId: service.user.id,
        agentRunId: run.id,
        submissionId,
      },
    })

    const updated = Promise.withResolvers<number>()
    const release = Promise.withResolvers<void>()
    const replace = service.prisma.$transaction(async (tx) => {
      await tx.userAgendaUpload.update({
        where: { id: upload.id },
        data: { submissionId: replacementId, agentRunId: null },
      })
      const [backend] = await tx.$queryRaw<[{ pid: number }]>`
        SELECT pg_backend_pid() AS pid
      `
      updated.resolve(backend.pid)
      await release.promise
      return backend.pid
    })
    const pid = await Promise.race([updated.promise, replace])
    const publish = me().onBriefingArtifact(
      { runId: run.id, organizationSlug: orgSlug },
      {
        ...READY_ARTIFACT(meetingDate),
        briefing_status: 'agenda_provided_by_user',
      },
    )

    try {
      await expect
        .poll(async () => {
          const [result] = await service.prisma.$queryRaw<
            [{ waiting: boolean }]
          >`
            SELECT EXISTS (
              SELECT FROM pg_locks
              WHERE NOT granted AND locktype = 'transactionid'
                AND ${pid}::int = ANY(pg_blocking_pids(pg_locks.pid))
            ) AS waiting
          `
          return result.waiting
        })
        .toBe(true)
    } finally {
      release.resolve()
      await Promise.all([replace, publish])
    }

    expect(
      await service.prisma.meetingBriefing.count({
        where: { electedOfficeId: eo.id },
      }),
    ).toBe(0)
    expect(
      await service.prisma.userAgendaUpload.findUniqueOrThrow({
        where: { id: upload.id },
      }),
    ).toMatchObject({ submissionId: replacementId, refusalReason: null })
  })

  it('lets a successor publish an artifact dated one day after the upload slot', async () => {
    // A manifest change retires a run and starts a successor from the same
    // input. The row can only name one id, so ownership is keyed on the
    // submission, which the successor inherits.
    const orgSlug = `successor-${Date.now()}`
    const eo = await seedOrgAndOffice(orgSlug)
    const meetingDate = '2026-07-17'
    const submissionId = randomUUID()

    const retired = await service.prisma.agentRun.create({
      data: {
        agentName: BRIEFING,
        organizationSlug: orgSlug,
        status: AgentRunStatus.superseded,
        manifest: { input: {}, output: {} },
        shapeHash: 'old-shape',
        input: { organizationSlug: orgSlug, meetingDate, submissionId },
      },
    })
    const upload = await service.prisma.userAgendaUpload.create({
      data: {
        electedOfficeId: eo.id,
        meetingDate: parseIsoDateAsUTC(meetingDate),
        source: UserAgendaSource.UPLOAD,
        uploadBucket: 'gp-agent-run-inputs-test',
        uploadKey: `agendas/${eo.id}/${meetingDate}/x.pdf`,
        uploadedByUserId: service.user.id,
        submissionId,
        agentRunId: retired.id,
      },
    })
    const successor = await service.prisma.agentRun.create({
      data: {
        agentName: BRIEFING,
        organizationSlug: orgSlug,
        status: AgentRunStatus.running,
        manifest: { input: {}, output: {} },
        shapeHash: 'new-shape',
        input: { organizationSlug: orgSlug, meetingDate, submissionId },
      },
    })

    await me().onBriefingArtifact(
      { runId: successor.id, organizationSlug: orgSlug },
      {
        ...READY_ARTIFACT('2026-07-18'),
        briefing_status: 'agenda_provided_by_user',
      },
    )

    const row = await service.prisma.meetingBriefing.findFirstOrThrow({
      where: { electedOfficeId: eo.id },
    })
    expect(row.agentRunId).toBe(successor.id)
    expect(isoDate(row.meetingDate)).toBe('2026-07-18')
    const published = await service.prisma.userAgendaUpload.findUniqueOrThrow({
      where: { id: upload.id },
    })
    expect(published.publishedAt).toBeInstanceOf(Date)
    expect(published.publishedMeetingDate).toEqual(row.meetingDate)
  })

  it('reports the terminal status of the successor to a superseded run', async () => {
    const orgSlug = `status-superseded-${Date.now()}`
    const eo = await seedOrgAndOffice(orgSlug)
    const meetingDate = isoDate(addDays(new Date(), 2))
    const submissionId = randomUUID()
    const runData = {
      agentName: BRIEFING,
      organizationSlug: orgSlug,
      manifest: { input: {}, output: {} },
      shapeHash: 'hash',
      input: { organizationSlug: orgSlug, meetingDate, submissionId },
    }
    const run = await service.prisma.agentRun.create({
      data: { ...runData, status: AgentRunStatus.superseded },
    })
    await service.prisma.agentRun.create({
      data: { ...runData, status: AgentRunStatus.completed },
    })
    await service.prisma.userAgendaUpload.create({
      data: {
        electedOfficeId: eo.id,
        meetingDate: new Date(`${meetingDate}T00:00:00.000Z`),
        source: UserAgendaSource.UPLOAD,
        uploadBucket: 'gp-agent-run-inputs-test',
        uploadKey: `agendas/${eo.id}/${meetingDate}/x.pdf`,
        uploadedByUserId: service.user.id,
        agentRunId: run.id,
        submissionId,
      },
    })

    const result = await service.client.get('/v1/meetings', {
      headers: { 'x-organization-slug': orgSlug },
    })
    expect(result.status).toBe(200)
    expect(
      result.data.meetings.find(
        (meeting: { meetingDate: string }) =>
          meeting.meetingDate === meetingDate,
      ),
    ).toMatchObject({ userAgendaStatus: 'completed', userAgendaReason: null })
  })
})

describe('native briefing people evidence', () => {
  afterEach(() => vi.restoreAllMocks())

  it.each([
    'covered',
    'below floor',
    'stale district with saved tool results',
    'stale district with a settled artifact',
    'unread settled artifact',
    'district changed at publish',
    'state only',
    'missing district pair',
  ])('handles briefing evidence when scope is %s', async (scenario) => {
    const orgSlug = 'eo-briefing-evidence'
    const eo = await seedOrgAndOffice(orgSlug)
    const districtId = randomUUID()
    await service.prisma.organization.update({
      where: { slug: orgSlug },
      data: { overrideDistrictId: districtId },
    })
    await service.prisma.electedOffice.update({
      where: { id: eo.id },
      data: { winSource: ElectedOfficeWinSource.self_reported },
    })
    const stale = scenario.startsWith('stale district')
    const settledWithoutRead = scenario === 'unread settled artifact'
    const changedDuringPublish = scenario === 'district changed at publish'
    const nextDistrictId = randomUUID()
    const stateOnly = scenario === 'state only'
    const districtType = stateOnly ? 'State' : 'City'
    const districtName = stateOnly ? 'MN' : 'EXAMPLE CITY'
    vi.spyOn(
      service.app.get(ElectionDistrictService),
      'findDistrictById',
    ).mockImplementation(async (id) => ({
      id,
      state: 'MN',
      type: districtType,
      name: stale || id === nextDistrictId ? 'ANOTHER CITY' : districtName,
    }))
    vi.spyOn(
      service.app.get(FeaturesService),
      'isFeatureEnabled',
    ).mockResolvedValue(false)
    const covered = scenario === 'covered' || changedDuringPublish
    if (changedDuringPublish) {
      const briefings = me()
      const publish = briefings.onBriefingArtifact.bind(briefings)
      vi.spyOn(briefings, 'onBriefingArtifact').mockImplementationOnce(
        (run, artifact) => {
          let changed = false
          return publish(
            {
              ...run,
              assertDistrict: async () => {
                await run.assertDistrict?.()
                if (changed) return
                changed = true
                await service.prisma.organization.update({
                  where: { slug: orgSlug },
                  data: { overrideDistrictId: nextDistrictId },
                })
              },
            },
            artifact,
          )
        },
      )
    }
    const warehouse = vi
      .spyOn(service.app.get(PeopleDbxStatementClient), 'query')
      .mockImplementation(async ({ sql, params }) => {
        if (sql.includes('information_schema.columns')) {
          return {
            columns: [],
            rows: params.slice(2).map(({ value }) => [value, 'STRING', null]),
          }
        }
        if (!sql.includes('AVG(')) {
          return { columns: ['people_count'], rows: [['125']] }
        }
        const row = (sql.match(/AVG\(/g) ?? []).flatMap((_, i) =>
          i === 0
            ? ['62.5', covered ? '120' : '99', '75', '15']
            : [null, '0', '0', '0'],
        )
        return { columns: [], rows: [[covered ? '125' : '99', ...row]] }
      })

    const date = '2026-07-15'
    const timestamp = `${date}T00:00:00.000Z`
    const text = 'The council will vote on the affordable housing fund.'
    const agendaUrl = 'https://city.gov/meetings/2026-07-15'
    vi.spyOn(service.app.get(AgentWebService), 'get').mockResolvedValue({
      ok: true,
      via: 'http',
      status: 200,
      contentType: 'text/html',
      finalUrl: agendaUrl,
      body: Buffer.from(text),
    })
    const item = {
      id: 'item_001',
      item_number: '1',
      title: 'Affordable housing fund',
      tier: 'queued',
      vote_required: true,
      tier_reason: ['vote_required'],
      display: { summary: text, constituent_sentiment: null },
      research: {
        raw_context: [
          {
            chunk_id: 'item_001_p001',
            item_id: 'item_001',
            item_title: 'Affordable housing fund',
            tier: 'queued',
            source_id: 'src-1',
            pages: [1],
            text,
          },
        ],
        full_treatment: {
          haystaq_detail: null,
          news_articles: null,
          budget_detail: null,
        },
      },
    }
    const agendaSource = {
      id: 'src-1',
      name: 'City Council agenda',
      source_type: 'agenda_packet',
      url: agendaUrl,
      retrieved_at: timestamp,
      retrieved_text_or_snapshot: text,
    }
    const artifact = {
      ...READY_ARTIFACT(date),
      experiment_id: BRIEFING,
      briefing_type: 'city_council_meeting',
      generated_at: timestamp,
      official_name: 'Example Official',
      estimated_read_minutes: 1,
      executive_summary: { lead_in: NO_MODELED_SENTIMENT, items: [] },
      run_metadata: {
        agenda_packet_url: agendaUrl,
        discovered_agenda_location: 'https://city.gov/agendas',
        agenda_availability: 'html_agenda',
        source_bundle_retrieved_at: timestamp,
        run_decisions: [
          {
            timestamp,
            decision: 'modeled_sentiment_omitted',
            reason: 'No reportable local coverage.',
          },
        ],
      },
      items: [item],
      claims: [],
      sources: [agendaSource],
      required_data_points: [],
      disclosure: 'This briefing was generated with AI assistance.',
    }
    const withSentiment = (mean: number) => ({
      ...artifact,
      executive_summary: { lead_in: 'One vote.', items: [] },
      run_metadata: { ...artifact.run_metadata, run_decisions: [] },
      items: [
        {
          ...item,
          display: {
            ...item.display,
            constituent_sentiment: {
              summary: 'GoodParty.org modeled a lean toward housing support.',
              haystaq_column: 'hs_affordable_housing_gov_has_role',
              mean_score: mean,
              score_direction: 'Government has a role in affordable housing',
              voter_count: 120,
              haystaq_status: 'ok',
              source_ids: ['src-2'],
            },
          },
        },
      ],
      sources: [
        agendaSource,
        {
          id: 'src-2',
          name: 'GoodParty.org modeled constituent sentiment',
          source_type: 'haystaq',
          retrieved_at: timestamp,
          retrieved_text_or_snapshot: `Modeled mean ${mean} on 120 records.`,
          haystaq_column: 'hs_affordable_housing_gov_has_role',
          score_value: mean,
          district_voters_n: 120,
        },
      ],
    })
    const calls = [
      { toolName: 'describe_people_data', input: {} },
      {
        toolName: 'query_people_data',
        input: { sql: 'SELECT COUNT(*) FROM people_data' },
      },
      { toolName: 'get_district_issue_signals', input: {} },
      { toolName: 'submitOutput', input: { output: withSentiment(91) } },
      ...(covered
        ? [
            {
              toolName: 'submitOutput',
              input: { output: withSentiment(62.5) },
            },
          ]
        : [
            { toolName: 'submitOutput', input: { output: artifact } },
            { toolName: 'fetchPage', input: { url: agendaUrl } },
            {
              toolName: 'submitOutput',
              input: {
                output: {
                  ...artifact,
                  sources: [{ ...agendaSource, url: `${agendaUrl}-fake` }],
                },
              },
            },
            { toolName: 'submitOutput', input: { output: artifact } },
          ]),
    ]
    const prompts: string[] = []
    vi.spyOn(service.app.get(AgentModels), 'resolve').mockReturnValue({
      modelId: 'claude-sonnet-4-6',
      provider: 'anthropic',
      model: new MockLanguageModelV3({
        doStream: async ({ prompt }) => {
          const call = calls[prompts.length]
          if (!call) throw new Error('unexpected model step')
          prompts.push(JSON.stringify(prompt))
          return {
            stream: simulateReadableStream<LanguageModelV3StreamPart>({
              chunks: [
                { type: 'stream-start', warnings: [] },
                {
                  type: 'tool-call',
                  toolCallId: String(prompts.length),
                  toolName: call.toolName,
                  input: JSON.stringify(call.input),
                },
                {
                  type: 'finish',
                  finishReason: { unified: 'tool-calls', raw: 'tool_use' },
                  usage: {
                    inputTokens: {
                      total: 1,
                      noCache: 1,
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
      }),
    })

    const agents = service.app.get(AgentsService)
    const input = {
      organizationSlug: orgSlug,
      officialName: 'Example Official',
      state: 'MN',
      meetingDate: date,
      ...(scenario !== 'missing district pair' && {
        l2DistrictType: districtType,
        l2DistrictName: districtName,
      }),
    }
    const { runId } = await service.prisma.$transaction(async (tx) => {
      const run = await agents.run(BRIEFING, input, { tx })
      if (stale) {
        await tx.agentMessage.createMany({
          data: [
            {
              agentRunId: run.runId,
              index: 1,
              role: AgentMessageRole.assistant,
              parts: [
                {
                  type: 'tool-call',
                  toolCallId: 'saved-query',
                  toolName: 'query_people_data',
                  input: { sql: 'SELECT id FROM people_data' },
                },
              ],
            },
            {
              agentRunId: run.runId,
              index: 2,
              role: AgentMessageRole.tool,
              parts: [
                {
                  type: 'tool-result',
                  toolCallId: 'saved-query',
                  toolName: 'query_people_data',
                  output: {
                    type: 'json',
                    value: { ok: true, rows: [['old']] },
                  },
                },
              ],
            },
          ],
        })
      }
      if (
        settledWithoutRead ||
        scenario === 'stale district with a settled artifact'
      ) {
        await tx.agentRun.update({
          where: { id: run.runId },
          data: {
            artifact: settledWithoutRead ? artifact : withSentiment(62.5),
          },
        })
      }
      return run
    })
    const shouldFail = stale || changedDuringPublish || settledWithoutRead
    await service.jobs.settle({ allowDeadLetters: shouldFail })

    if (shouldFail) {
      const run = await service.prisma.agentRun.findUniqueOrThrow({
        where: { id: runId },
      })
      expect(run.status).toBe(AgentRunStatus.failed)
      expect(run.error).toContain(
        settledWithoutRead
          ? 'Agenda-only briefings need a recorded agenda read'
          : 'The briefing district is no longer authorized',
      )
      expect(prompts).toHaveLength(changedDuringPublish ? 5 : 0)
      if (!changedDuringPublish) expect(warehouse).not.toHaveBeenCalled()
      expect(
        await service.prisma.meetingBriefing.count({
          where: { electedOfficeId: eo.id },
        }),
      ).toBe(0)
      expect(
        await service.prisma.meetingResourceLocation.count({
          where: { electedOfficeId: eo.id },
        }),
      ).toBe(0)
      return
    }

    const published = await service.prisma.meetingBriefing.findFirstOrThrow({
      where: { electedOfficeId: eo.id },
    })
    expect(published.agentRunId).toBe(runId)
    expect(published.artifact).toEqual(covered ? withSentiment(62.5) : artifact)
    expect(prompts).toHaveLength(covered ? 5 : 8)
    const rows = await service.prisma.agentMessage.findMany({
      where: { agentRunId: runId, role: AgentMessageRole.tool },
    })
    const recorded = JSON.stringify(rows.map(({ parts }) => parts))
    expect(recorded).toContain('Modeled sentiment must match a recorded')
    if (!covered) {
      expect(
        recorded.match(/Agenda-only briefings need a recorded agenda read/g),
      ).toHaveLength(2)
    }
    if (covered || scenario === 'below floor') {
      expect(prompts[3]).toContain(
        '"columns":["people_count"],"rows":[["125"]]',
      )
      expect(warehouse).toHaveBeenCalledTimes(3)
      expect(warehouse).toHaveBeenLastCalledWith(
        expect.objectContaining({
          sql: expect.stringContaining('AND `City` ='),
          params: expect.arrayContaining([
            expect.objectContaining({ value: 'EXAMPLE CITY' }),
          ]),
        }),
        expect.objectContaining({ rowLimit: 1, agentRead: true }),
      )
    } else {
      expect(warehouse).not.toHaveBeenCalled()
    }
  })
})
