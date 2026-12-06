import { randomUUID } from 'node:crypto'
import { addDays, subDays } from 'date-fns'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { LanguageModelV3StreamPart } from '@ai-sdk/provider'
import { simulateReadableStream } from 'ai'
import { MockLanguageModelV3 } from 'ai/test'
import { z } from 'zod'
import {
  AgentMessageRole,
  AgentRunStatus,
  ElectedOfficeWinSource,
  ExperimentRunStatus,
  MeetingResourceLocationType,
  UserAgendaSource,
} from '../../generated/prisma'
import { useTestService } from '@/test-service'
import { AgentModels } from '@/agents/agentModels'
import { AGENTS } from '@/agents/agents.registry'
import { AgentsService } from '@/agents/agents.service'
import { defineAgent } from '@/agents/defineAgent'
import { AgentWebService } from '@/agents/tools/agentWeb.service'
import { ExperimentRunsService } from '@/agentExperiments/services/experimentRuns.service'
import { FeaturesService } from '@/features/services/features.service'
import { OrganizationsService } from '@/organizations/services/organizations.service'
import { PeopleDbxStatementClient } from '@/peopleDb/databricks/peopleDbxStatement.client'
import { ElectionDistrictService } from '@/peopleDb/services/electionDistrict.service'
import { S3Service } from '@/vendors/aws/services/s3.service'
import { parseIsoDateAsUTC } from '@/shared/util/date.util'
import { NO_MODELED_SENTIMENT } from '../meetingBriefingAgent/meetingBriefing.prompt'
// Imported after useTestService: analytics.service sits on a circular import
// chain (analytics -> users -> campaigns -> analytics) and must not be the
// first app-graph module evaluated, or Nest sees an undefined DI token.
import { MeetingBriefingsService } from './meetingBriefings.service'
import { UserAgendaUploadService } from './userAgendaUpload.service'

// The briefing's engine switch (docs/adr/2026-11-25-an-agent-migration-is-one-
// pr-judged-on-the-pr.md): every entry point forks on `runsOnGpApi`, and every
// gate that asks "which run does this office already have" reads BOTH engines'
// tables, so reverting the switch's list lines is a working rollback.
const service = useTestService({ jobs: true })

const BRIEFING = 'meeting_briefing'
const registeredBriefing = AGENTS[BRIEFING]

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

const mockServeContext = () =>
  vi
    .spyOn(service.app.get(OrganizationsService), 'resolveServeContext')
    .mockResolvedValue({ state: 'MN', positionName: 'City Council' })

const mockS3 = (files: Record<string, string> = {}) =>
  vi
    .spyOn(service.app.get(S3Service), 'getFile')
    .mockImplementation(async (_bucket, key) => files[key])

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

afterEach(() => {
  vi.unstubAllEnvs()
})

describe('briefing dispatch routes on runsOnGpApi', () => {
  it('starts a native AgentRun on gp-api’s engine', async () => {
    vi.stubEnv('AGENTS_ON_GP_API', BRIEFING)
    const orgSlug = `engine-native-${Date.now()}`
    await seedOrgAndOffice(orgSlug)
    mockServeContext()
    const pmfDispatch = vi.spyOn(
      service.app.get(ExperimentRunsService),
      'dispatchRun',
    )

    await me().dispatchBriefingWithUserAgenda({
      electedOfficeId: (
        await service.prisma.electedOffice.findFirstOrThrow({
          where: { organizationSlug: orgSlug },
        })
      ).id,
      meetingDate: '2026-07-15',
      agendaPacketUrl: 'https://city.gov/agenda.pdf',
    })

    const run = await service.prisma.agentRun.findFirstOrThrow({
      where: { organizationSlug: orgSlug, agentName: BRIEFING },
    })
    // The PMF Engine's params verbatim, plus the run's owner, and no storage
    // location of any kind.
    expect(run.input).toEqual({
      organizationSlug: orgSlug,
      officialName: 'Johnny Goodparty',
      state: 'MN',
      positionName: 'City Council',
      meetingDate: '2026-07-15',
      agendaPacketUrl: 'https://city.gov/agenda.pdf',
    })
    expect(pmfDispatch).not.toHaveBeenCalled()
  })

  it('keeps the PMF Engine path, params and priorities when the switch is off', async () => {
    vi.stubEnv('AGENTS_ON_GP_API', '')
    const orgSlug = `engine-pmf-${Date.now()}`
    const eo = await seedOrgAndOffice(orgSlug)
    mockServeContext()
    const pmfDispatch = vi
      .spyOn(service.app.get(ExperimentRunsService), 'dispatchRun')
      .mockImplementation(async (input) =>
        service.prisma.experimentRun.create({
          data: {
            runId: `pmf-${Date.now()}`,
            experimentType: input.type,
            organizationSlug: input.organizationSlug,
            status: ExperimentRunStatus.RUNNING,
            params: input.params,
          },
        }),
      )

    await me().dispatchBriefingWithUserAgenda({
      electedOfficeId: eo.id,
      meetingDate: '2026-07-15',
    })

    expect(pmfDispatch).toHaveBeenCalledWith(
      expect.objectContaining({
        type: BRIEFING,
        organizationSlug: orgSlug,
        priority: 'HIGH',
      }),
    )
    expect(
      await service.prisma.agentRun.count({ where: { agentName: BRIEFING } }),
    ).toBe(0)
  })
})

describe('in-flight dedupe consults both run tables', () => {
  it('reports an in-flight native run as inFlight with its meeting date', async () => {
    const orgSlug = `inflight-native-${Date.now()}`
    const eo = await seedOrgAndOffice(orgSlug)
    await service.prisma.agentRun.create({
      data: {
        agentName: BRIEFING,
        organizationSlug: orgSlug,
        status: AgentRunStatus.running,
        manifest: { input: {}, output: {} },
        shapeHash: 'hash',
        input: { organizationSlug: orgSlug, meetingDate: '2026-07-15' },
      },
    })

    const outcome = await me().dispatchBriefingIfDue(eo)

    expect(outcome).toEqual({
      dispatched: false,
      inFlight: true,
      meetingDate: '2026-07-15',
    })
  })

  it('reports an in-flight PMF Engine run, which is what a revert leaves behind', async () => {
    const orgSlug = `inflight-pmf-${Date.now()}`
    const eo = await seedOrgAndOffice(orgSlug)
    await service.prisma.experimentRun.create({
      data: {
        organizationSlug: orgSlug,
        experimentType: BRIEFING,
        status: ExperimentRunStatus.AWAITING_RESUME,
        params: { meetingDate: '2026-08-01' },
      },
    })

    const outcome = await me().dispatchBriefingIfDue(eo)

    expect(outcome).toEqual({
      dispatched: false,
      inFlight: true,
      meetingDate: '2026-08-01',
    })
  })
})

describe('onBriefingArtifact publishes a native run to the same row a PMF run writes', () => {
  const seedNativeRun = async (orgSlug: string, meetingDate: string) =>
    service.prisma.agentRun.create({
      data: {
        agentName: BRIEFING,
        organizationSlug: orgSlug,
        status: AgentRunStatus.running,
        manifest: { input: {}, output: {} },
        shapeHash: 'hash',
        input: { organizationSlug: orgSlug, meetingDate },
      },
    })

  it('writes the JSONB artifact and names agentRunId, with no S3 pointers', async () => {
    const orgSlug = `artifact-native-${Date.now()}`
    const eo = await seedOrgAndOffice(orgSlug)
    const meetingDate = '2026-07-15'
    const run = await seedNativeRun(orgSlug, meetingDate)
    mockS3()

    await me().onBriefingArtifact(
      { runId: run.id, organizationSlug: orgSlug },
      READY_ARTIFACT(meetingDate),
    )

    const row = await service.prisma.meetingBriefing.findFirstOrThrow({
      where: { electedOfficeId: eo.id },
    })
    expect(row.agentRunId).toBe(run.id)
    expect(row.experimentRunId).toBeNull()
    expect(row.artifactBucket).toBeNull()
    expect(row.artifactKey).toBeNull()
    expect(row.artifact).toMatchObject({
      briefing_status: 'briefing_ready',
      meeting_date: meetingDate,
    })
    // The location hint names the run that found it, on its own column.
    const hint = await service.prisma.meetingResourceLocation.findFirstOrThrow({
      where: {
        electedOfficeId: eo.id,
        type: MeetingResourceLocationType.AGENDA,
      },
    })
    expect(hint.agentRunId).toBe(run.id)
    expect(hint.experimentRunId).toBeNull()
  })

  it('is safe to run twice for one run, which onArtifact can', async () => {
    const orgSlug = `artifact-native-twice-${Date.now()}`
    const eo = await seedOrgAndOffice(orgSlug)
    const meetingDate = '2026-07-16'
    const run = await seedNativeRun(orgSlug, meetingDate)
    mockS3()

    await me().onBriefingArtifact(
      { runId: run.id, organizationSlug: orgSlug },
      READY_ARTIFACT(meetingDate),
    )
    await me().onBriefingArtifact(
      { runId: run.id, organizationSlug: orgSlug },
      READY_ARTIFACT(meetingDate),
    )

    expect(
      await service.prisma.meetingBriefing.count({
        where: { electedOfficeId: eo.id },
      }),
    ).toBe(1)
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
    mockS3()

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

  it.each(['compat', 'old SQL writer'] as const)(
    'keeps a PMF upload completed after a native refresh (%s)',
    async (writer) => {
      const orgSlug = 'fence-native-takeover'
      const eo = await seedOrgAndOffice(orgSlug)
      const uploadDate = isoDate(addDays(new Date(), 1))
      const meetingDate = isoDate(addDays(new Date(), 2))
      const artifactKey = 'meeting_briefing/artifact.json'
      const previous = await service.prisma.experimentRun.create({
        data: {
          organizationSlug: orgSlug,
          experimentType: BRIEFING,
          status: ExperimentRunStatus.COMPLETED,
          createdAt: subDays(new Date(), 1),
          params: { meetingDate: uploadDate },
          artifactBucket: 'legacy-artifacts',
          artifactKey,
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
          ...(writer === 'compat' && {
            refusalReason: 'no_briefing:awaiting_agenda',
          }),
        },
      })
      if (writer === 'compat') {
        mockS3({
          [artifactKey]: JSON.stringify({
            ...READY_ARTIFACT(meetingDate),
            briefing_status: 'agenda_provided_by_user',
          }),
        })
        await me().onExperimentRunCompleted(previous)
      } else {
        await service.prisma.$executeRaw`
          INSERT INTO meeting_briefing (
            id, elected_office_id, meeting_date, meeting_time, meeting_timezone,
            experiment_run_id, artifact_bucket, artifact_key, updated_at
          ) VALUES (
            ${randomUUID()}, ${eo.id}, ${meetingDate}::date, '19:00',
            'America/Chicago', ${previous.runId}, ${previous.artifactBucket},
            ${artifactKey}, now()
          )
        `
      }

      const before = await service.prisma.userAgendaUpload.findUniqueOrThrow({
        where: { id: upload.id },
      })
      expect(before.publishedAt).toBeInstanceOf(Date)
      expect(before.publishedMeetingDate).toEqual(
        parseIsoDateAsUTC(meetingDate),
      )

      const run = await seedRun(orgSlug, meetingDate)
      const artifact = READY_ARTIFACT(meetingDate)
      await me().onBriefingArtifact(
        { runId: run.id, organizationSlug: orgSlug },
        artifact,
      )

      const held = await service.prisma.meetingBriefing.findFirstOrThrow({
        where: { electedOfficeId: eo.id },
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
        publishedAt: before.publishedAt,
        publishedMeetingDate: before.publishedMeetingDate,
        refusalReason: null,
      })
    },
  )

  it('publishes a run that arrives first even though a newer one exists', async () => {
    // The fence is against a briefing already on screen, not against a run id:
    // an empty slot is filled by whichever run gets there, because the newer
    // run's own artifact will then be compared against what is there.
    const orgSlug = `fence-open-slot-${Date.now()}`
    const eo = await seedOrgAndOffice(orgSlug)
    const meetingDate = '2026-07-21'
    mockS3()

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

describe('a user agenda upload binds its row to the native run in one transaction', () => {
  const mockServe = () =>
    vi
      .spyOn(service.app.get(OrganizationsService), 'resolveServeContext')
      .mockResolvedValue({ state: 'MN', positionName: 'City Council' })

  const mockHead = (contentLength = 1024) =>
    vi
      .spyOn(service.app.get(S3Service), 'headObject')
      .mockResolvedValue({ contentLength })

  it('writes agentRunId and no experimentRunId, and the run’s input names no file', async () => {
    vi.stubEnv('AGENTS_ON_GP_API', BRIEFING)
    vi.stubEnv('AGENT_RUN_INPUTS_BUCKET', 'gp-agent-run-inputs-test')
    const orgSlug = `finalize-native-${Date.now()}`
    const eo = await seedOrgAndOffice(orgSlug)
    mockServe()
    mockHead()

    const result = await service.app
      .get(UserAgendaUploadService)
      .finalizeAndDispatch(eo, service.user.id, '2026-07-15', {
        source: 'UPLOAD',
        uploadId: '0190a5a0-0000-7000-8000-000000000000',
      })

    const row = await service.prisma.userAgendaUpload.findFirstOrThrow({
      where: { electedOfficeId: eo.id },
    })
    expect(row.agentRunId).toBe(result.experimentRunId)
    expect(row.experimentRunId).toBeNull()

    const run = await service.prisma.agentRun.findFirstOrThrow({
      where: { id: result.experimentRunId },
    })
    const input = run.input as Record<string, unknown>
    expect(input).toMatchObject({
      organizationSlug: orgSlug,
      meetingDate: '2026-07-15',
    })
    expect(JSON.stringify(input)).not.toContain('_input_files')
  })

  it('clears a previous PMF run and its outcome on native re-submission', async () => {
    vi.stubEnv('AGENTS_ON_GP_API', BRIEFING)
    vi.stubEnv('AGENT_RUN_INPUTS_BUCKET', 'gp-agent-run-inputs-test')
    const orgSlug = `finalize-native-resubmit-${Date.now()}`
    const eo = await seedOrgAndOffice(orgSlug)
    mockServe()
    mockHead()
    const previous = await service.prisma.experimentRun.create({
      data: {
        organizationSlug: orgSlug,
        experimentType: BRIEFING,
        status: ExperimentRunStatus.COMPLETED,
      },
    })
    const meetingDate = parseIsoDateAsUTC('2026-07-15')
    await service.prisma.userAgendaUpload.create({
      data: {
        electedOfficeId: eo.id,
        meetingDate,
        source: UserAgendaSource.URL,
        sourceUrl: 'https://city.gov/agenda.pdf',
        uploadedByUserId: service.user.id,
        experimentRunId: previous.runId,
        refusalReason: 'no_briefing:awaiting_agenda',
        publishedAt: new Date(),
        publishedMeetingDate: meetingDate,
      },
    })

    const result = await service.app
      .get(UserAgendaUploadService)
      .finalizeAndDispatch(eo, service.user.id, '2026-07-15', {
        source: 'UPLOAD',
        uploadId: '0190a5a0-0000-7000-8000-000000000002',
      })

    const row = await service.prisma.userAgendaUpload.findFirstOrThrow({
      where: { electedOfficeId: eo.id },
    })
    expect(row).toMatchObject({
      agentRunId: result.experimentRunId,
      experimentRunId: null,
      refusalReason: null,
      publishedAt: null,
      publishedMeetingDate: null,
    })
  })

  it('does not let a late PMF dispatch claim a native replacement', async () => {
    vi.stubEnv('AGENTS_ON_GP_API', '')
    const orgSlug = 'finalize-native-takeover'
    const eo = await seedOrgAndOffice(orgSlug)
    mockServe()
    const meetingDate = '2026-07-15'
    const run = await service.prisma.experimentRun.create({
      data: {
        organizationSlug: orgSlug,
        experimentType: BRIEFING,
        status: ExperimentRunStatus.RUNNING,
      },
    })
    const entered = Promise.withResolvers<void>()
    const release = Promise.withResolvers<void>()
    const dispatch = vi
      .spyOn(me(), 'dispatchBriefingWithUserAgenda')
      .mockImplementation(async () => {
        entered.resolve()
        await release.promise
        return { runId: run.runId }
      })
    const uploads = service.app.get(UserAgendaUploadService)
    const pmf = uploads.finalizeAndDispatch(eo, service.user.id, meetingDate, {
      source: 'URL',
      sourceUrl: 'https://city.gov/older-agenda.pdf',
    })

    try {
      await Promise.race([entered.promise, pmf])
      vi.stubEnv('AGENTS_ON_GP_API', BRIEFING)
      const native = await uploads.finalizeAndDispatch(
        eo,
        service.user.id,
        meetingDate,
        { source: 'URL', sourceUrl: 'https://city.gov/new-agenda.pdf' },
      )
      release.resolve()
      await expect(pmf).resolves.toEqual(native)
      expect(
        await service.prisma.userAgendaUpload.findFirstOrThrow({
          where: { electedOfficeId: eo.id },
        }),
      ).toMatchObject({
        agentRunId: native.experimentRunId,
        experimentRunId: null,
        sourceUrl: 'https://city.gov/new-agenda.pdf',
      })
    } finally {
      release.resolve()
      dispatch.mockRestore()
      await pmf
    }
  })

  it.each(['native', 'PMF'] as const)(
    'drops a replaced %s upload without publishing or refusing its replacement',
    async (engine) => {
      const orgSlug = `replaced-submission-${engine}`
      const eo = await seedOrgAndOffice(orgSlug)
      const meetingDate = '2026-07-17'
      const submissionId = engine === 'native' ? randomUUID() : null
      const artifactKey = 'meeting_briefing/artifact.json'
      const artifact = {
        ...READY_ARTIFACT(meetingDate),
        briefing_status: 'agenda_provided_by_user',
      } satisfies PrismaJson.MeetingBriefingArtifact
      const run =
        engine === 'native'
          ? await service.prisma.agentRun.create({
              data: {
                agentName: BRIEFING,
                organizationSlug: orgSlug,
                status: AgentRunStatus.running,
                manifest: { input: {}, output: {} },
                shapeHash: 'hash',
                input: { organizationSlug: orgSlug, meetingDate, submissionId },
              },
            })
          : await service.prisma.experimentRun.create({
              data: {
                experimentType: BRIEFING,
                organizationSlug: orgSlug,
                status: ExperimentRunStatus.COMPLETED,
                params: { meetingDate },
                artifactBucket: 'legacy-artifacts',
                artifactKey,
              },
            })
      mockS3({ [artifactKey]: JSON.stringify(artifact) })
      const replacementId = randomUUID()
      const upload = await service.prisma.userAgendaUpload.create({
        data: {
          electedOfficeId: eo.id,
          meetingDate: parseIsoDateAsUTC(meetingDate),
          source: UserAgendaSource.URL,
          sourceUrl: 'https://city.gov/agenda.pdf',
          uploadedByUserId: service.user.id,
          agentRunId: 'agentName' in run ? run.id : null,
          experimentRunId: 'experimentType' in run ? run.runId : null,
          submissionId,
        },
      })

      const updated = Promise.withResolvers<number>()
      const release = Promise.withResolvers<void>()
      const replace = service.prisma.$transaction(async (tx) => {
        await tx.userAgendaUpload.update({
          where: { id: upload.id },
          data: {
            submissionId: replacementId,
            agentRunId: null,
            experimentRunId: null,
          },
        })
        const [backend] = await tx.$queryRaw<[{ pid: number }]>`
          SELECT pg_backend_pid() AS pid
        `
        updated.resolve(backend.pid)
        await release.promise
        return backend.pid
      })
      const pid = await Promise.race([updated.promise, replace])
      const publish =
        'experimentType' in run
          ? me().onExperimentRunCompleted(run)
          : me().onBriefingArtifact(
              { runId: run.id, organizationSlug: orgSlug },
              artifact,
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
      ).toMatchObject({
        submissionId: replacementId,
        refusalReason: null,
        publishedAt: null,
        publishedMeetingDate: null,
      })
    },
  )

  it('lets a successor publish an artifact dated one day after the upload slot', async () => {
    // A manifest change retires a run and starts a successor from the same
    // input. The row can only name one id, so ownership is keyed on the
    // submission, which the successor inherits.
    const orgSlug = `successor-${Date.now()}`
    const eo = await seedOrgAndOffice(orgSlug)
    const meetingDate = '2026-07-17'
    mockS3()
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
    await service.prisma.userAgendaUpload.create({
      data: {
        electedOfficeId: eo.id,
        meetingDate: new Date(`${meetingDate}T00:00:00.000Z`),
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
    const upload = await service.prisma.userAgendaUpload.findFirstOrThrow({
      where: { electedOfficeId: eo.id },
    })
    expect(upload.agentRunId).toBe(retired.id)
    expect(upload.publishedAt).toBeInstanceOf(Date)
    expect(upload.publishedMeetingDate).toEqual(row.meetingDate)
  })

  it('reports the terminal status of the successor to a superseded run', async () => {
    vi.stubEnv('AGENTS_ON_GP_API', BRIEFING)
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

    const statuses = await service.app
      .get(UserAgendaUploadService)
      .getStatusForMeetings(eo.id, {
        from: subDays(new Date(), 1),
        to: addDays(new Date(), 5),
      })

    expect(statuses.get(meetingDate)).toEqual({
      status: 'completed',
      reason: null,
    })
  })

  it('surfaces a native run’s status on GET /meetings', async () => {
    vi.stubEnv('AGENTS_ON_GP_API', BRIEFING)
    const orgSlug = `status-native-${Date.now()}`
    const eo = await seedOrgAndOffice(orgSlug)
    const meetingDate = isoDate(addDays(new Date(), 1))
    const run = await service.prisma.agentRun.create({
      data: {
        agentName: BRIEFING,
        organizationSlug: orgSlug,
        status: AgentRunStatus.completed,
        manifest: { input: {}, output: {} },
        shapeHash: 'hash',
        input: { organizationSlug: orgSlug, meetingDate },
      },
    })
    await service.prisma.userAgendaUpload.create({
      data: {
        electedOfficeId: eo.id,
        meetingDate: new Date(`${meetingDate}T00:00:00.000Z`),
        source: UserAgendaSource.UPLOAD,
        uploadBucket: 'gp-agent-run-inputs-test',
        uploadKey: `agendas/${eo.id}/2026-07-15/x.pdf`,
        uploadedByUserId: service.user.id,
        agentRunId: run.id,
        refusalReason: 'packet_date_mismatch:2026-07-01:2026-07-15',
      },
    })

    const statuses = await service.app
      .get(UserAgendaUploadService)
      .getStatusForMeetings(eo.id, {
        from: subDays(new Date(), 1),
        to: addDays(new Date(), 5),
      })

    expect(statuses.get(meetingDate)).toEqual({
      status: 'rejected',
      reason: 'packet_date_mismatch:2026-07-01:2026-07-15',
    })
  })
})

describe('the native engine’s run reaches the row through onArtifact', () => {
  // A stand-in for the briefing agent: the product's half is what this suite
  // proves, and the definition itself lands with the agent. Registered for this
  // file only, the way agents.service.test.ts registers its own.
  const definition = defineAgent({
    input: z.object({
      organizationSlug: z.string(),
      meetingDate: z.string(),
    }),
    output: z.object({
      briefing_status: z.literal('briefing_ready'),
      meeting_date: z.string(),
      meeting_time: z.string(),
      meeting_timezone: z.string(),
    }),
    model: 'claude-sonnet-4-6',
    prompt: 'Submit the briefing.',
    tools: {},
    onArtifact: (output, run, { get }) =>
      get(MeetingBriefingsService).onBriefingArtifact(
        { runId: run.runId, organizationSlug: run.input.organizationSlug },
        output,
      ),
  })

  beforeEach(() => {
    vi.spyOn(service.app.get(AgentModels), 'resolve').mockReturnValue({
      modelId: 'claude-sonnet-4-6',
      provider: 'anthropic',
      model: new MockLanguageModelV3({
        doStream: async () => ({
          stream: simulateReadableStream<LanguageModelV3StreamPart>({
            chunks: [
              { type: 'stream-start', warnings: [] },
              {
                type: 'tool-call',
                toolCallId: 'call-1',
                toolName: 'submitOutput',
                input: JSON.stringify({
                  output: {
                    briefing_status: 'briefing_ready',
                    meeting_date: '2026-07-15',
                    meeting_time: '19:00',
                    meeting_timezone: 'America/Chicago',
                  },
                }),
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
        }),
      }),
    })
    AGENTS[BRIEFING] = definition
  })

  afterEach(() => {
    if (registeredBriefing) AGENTS[BRIEFING] = registeredBriefing
    else delete AGENTS[BRIEFING]
  })

  it('writes the briefing row during onArtifact, before the run is completed', async () => {
    const orgSlug = `agent-loop-${Date.now()}`
    const eo = await seedOrgAndOffice(orgSlug)
    mockS3()

    const { runId } = await service.app.get(AgentsService).run(BRIEFING, {
      organizationSlug: orgSlug,
      meetingDate: '2026-07-15',
    })
    await service.jobs.settle()

    const run = await service.prisma.agentRun.findUniqueOrThrow({
      where: { id: runId },
    })
    expect(run.status).toBe(AgentRunStatus.completed)

    const row = await service.prisma.meetingBriefing.findFirstOrThrow({
      where: { electedOfficeId: eo.id },
    })
    expect(row.agentRunId).toBe(runId)
    expect(row.experimentRunId).toBeNull()
    expect(row.meetingTime).toBe('19:00')
    expect(row.meetingTimezone).toBe('America/Chicago')
    expect(row.artifact).toMatchObject({
      briefing_status: 'briefing_ready',
      meeting_date: '2026-07-15',
    })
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
