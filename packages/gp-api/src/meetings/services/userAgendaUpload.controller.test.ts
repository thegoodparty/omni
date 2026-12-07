import { AgentsService } from '@/agents/agents.service'
import { randomUUID } from 'node:crypto'
import { addDays } from 'date-fns'
import { formatInTimeZone } from 'date-fns-tz'
import { parseIsoDateAsUTC } from '@/shared/util/date.util'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  AgentRunStatus,
  ExperimentRunStatus,
  Prisma,
  UserAgendaSource,
} from '../../generated/prisma'
import { useTestService } from '@/test-service'
import { S3Service } from '@/vendors/aws/services/s3.service'
import { OrganizationsService } from '@/organizations/services/organizations.service'

const service = useTestService()

const orgHeader = (slug: string) => ({
  headers: { 'x-organization-slug': slug },
})

const seedOrgAndElectedOffice = async (orgSlug: string) => {
  await service.prisma.organization.create({
    data: { slug: orgSlug, ownerId: service.user.id },
  })
  await service.prisma.campaign.create({
    data: {
      userId: service.user.id,
      slug: `test-campaign-${orgSlug}`,
      organizationSlug: orgSlug,
      details: {},
    },
  })
  return service.prisma.electedOffice.create({
    data: { organizationSlug: orgSlug, userId: service.user.id },
  })
}

const mockS3 = (opts?: {
  objectExists?: boolean
  contentLength?: number | null
}) => {
  const s3 = service.app.get(S3Service)
  const headResult: { contentLength: number | null } | null =
    opts?.objectExists === false
      ? null
      : { contentLength: opts?.contentLength ?? 1024 }
  return {
    upload: vi
      .spyOn(s3, 'getSignedUrlForUpload')
      .mockResolvedValue('https://s3.example/upload-url'),
    view: vi
      .spyOn(s3, 'getSignedUrlForViewing')
      .mockResolvedValue('https://s3.example/view-url'),
    exists: vi
      .spyOn(s3, 'objectExists')
      .mockResolvedValue(opts?.objectExists ?? true),
    head: vi.spyOn(s3, 'headObject').mockResolvedValue(headResult),
  }
}

const seedScheduleRow = async (orgSlug: string, electedOfficeId: string) => {
  const run = await service.prisma.experimentRun.create({
    data: {
      organizationSlug: orgSlug,
      experimentType: 'meeting_schedule',
      status: ExperimentRunStatus.COMPLETED,
      artifactBucket: 'schedule-bucket',
      artifactKey: 'schedule.json',
    },
  })
  await service.prisma.meetingSchedule.create({
    data: {
      electedOfficeId,
      artifact: {
        status: 'found',
        rrule: 'FREQ=DAILY',
        time: '19:00',
        timezone: 'America/Chicago',
        duration_minutes: 120,
        meeting_name: 'City Council',
        location: 'Council Chambers',
        sources: [],
        generated_at: new Date().toISOString(),
        human: 'Daily',
        discovered_schedule_location: null,
      },
      sourceRunId: run.runId,
      sourceRunCreatedAt: run.createdAt,
    },
  })
}

const mockResolveServeContext = () => {
  vi.spyOn(
    service.app.get(OrganizationsService),
    'resolveServeContext',
  ).mockResolvedValue({
    state: 'MN',
    positionName: 'City Council',
  })
}

const mockDispatchRun = () =>
  // `run` normally writes the AgentRun row and enqueues the job. We keep the
  // row creation (so the upload's agentRunId names a real run) but stub the
  // return, since SQS is not part of this suite.
  vi
    .spyOn(service.app.get(AgentsService), 'run')
    .mockImplementation(async (name, input) => {
      const run = await service.prisma.agentRun.create({
        data: {
          agentName: name,
          organizationSlug: (input as { organizationSlug: string })
            .organizationSlug,
          status: AgentRunStatus.queued,
          manifest: {},
          shapeHash: 'fixture',
          input: input as Prisma.InputJsonValue,
        },
      })
      return { runId: run.id }
    })

beforeEach(() => {
  vi.stubEnv('AGENT_RUN_INPUTS_BUCKET', 'gp-agent-run-inputs-test')
})

afterEach(() => {
  vi.unstubAllEnvs()
})

describe('POST /v1/meetings/:date/briefing/agenda/presign', () => {
  it('returns a signed PUT URL with uploadId and uploadKey', async () => {
    const orgSlug = `presign-ok-${Date.now()}`
    await seedOrgAndElectedOffice(orgSlug)
    const s3 = mockS3()

    const result = await service.client.post(
      '/v1/meetings/2026-07-15/briefing/agenda/presign',
      { contentType: 'application/pdf', byteSize: 1_048_576 },
      orgHeader(orgSlug),
    )

    expect(result.status).toBe(201)
    expect(result.data).toMatchObject({
      uploadUrl: 'https://s3.example/upload-url',
    })
    expect(typeof result.data.uploadId).toBe('string')
    expect(result.data.uploadKey).toContain(
      `agendas/${result.data.uploadKey.split('/')[1]}/2026-07-15/`,
    )
    expect(s3.upload).toHaveBeenCalledOnce()
  })

  it('rejects byteSize over the 75 MB cap', async () => {
    const orgSlug = `presign-too-big-${Date.now()}`
    await seedOrgAndElectedOffice(orgSlug)
    mockS3()

    const result = await service.client.post(
      '/v1/meetings/2026-07-15/briefing/agenda/presign',
      { contentType: 'application/pdf', byteSize: 80 * 1024 * 1024 },
      orgHeader(orgSlug),
    )

    expect(result.status).toBe(400)
  })

  it('rejects non-PDF content types', async () => {
    const orgSlug = `presign-bad-type-${Date.now()}`
    await seedOrgAndElectedOffice(orgSlug)
    mockS3()

    const result = await service.client.post(
      '/v1/meetings/2026-07-15/briefing/agenda/presign',
      { contentType: 'image/png', byteSize: 1024 },
      orgHeader(orgSlug),
    )

    expect(result.status).toBe(400)
  })

  it('does NOT create a UserAgendaUpload row at presign time', async () => {
    const orgSlug = `presign-no-row-${Date.now()}`
    const eo = await seedOrgAndElectedOffice(orgSlug)
    mockS3()

    await service.client.post(
      '/v1/meetings/2026-07-15/briefing/agenda/presign',
      { contentType: 'application/pdf', byteSize: 1024 },
      orgHeader(orgSlug),
    )

    const rows = await service.prisma.userAgendaUpload.findMany({
      where: { electedOfficeId: eo.id },
    })
    expect(rows).toHaveLength(0)
  })
})

describe('POST /v1/meetings/:date/briefing/agenda — UPLOAD source', () => {
  it('creates the row, dispatches a briefing run, returns runId', async () => {
    const orgSlug = `finalize-upload-${Date.now()}`
    const eo = await seedOrgAndElectedOffice(orgSlug)
    mockResolveServeContext()
    mockS3({ objectExists: true })
    const dispatchSpy = mockDispatchRun()
    const uploadId = randomUUID()

    const result = await service.client.post(
      '/v1/meetings/2026-07-15/briefing/agenda',
      { source: 'UPLOAD', uploadId },
      orgHeader(orgSlug),
    )

    expect(result.status).toBe(201)
    expect(result.data).toMatchObject({ status: 'processing' })
    expect(typeof result.data.runId).toBe('string')

    const row = await service.prisma.userAgendaUpload.findUnique({
      where: {
        electedOfficeId_meetingDate: {
          electedOfficeId: eo.id,
          meetingDate: new Date('2026-07-15'),
        },
      },
    })
    expect(row).toMatchObject({
      source: UserAgendaSource.UPLOAD,
      // Server reconstructs the key from electedOffice.id + meetingDate +
      // uploadId — the client never supplies it.
      uploadKey: `agendas/${eo.id}/2026-07-15/${uploadId}.pdf`,
      agentRunId: result.data.runId,
    })
    // The native run's input names no file: the agent reads the object through
    // the upload row bound to its run, and `agendaPacketUrl` is the URL-paste
    // path's field only.
    expect(dispatchSpy.mock.calls[0]?.[0]).toBe('meeting_briefing')
    const input = dispatchSpy.mock.calls[0]?.[1] as Record<string, unknown>
    expect(input).toMatchObject({
      organizationSlug: orgSlug,
      meetingDate: '2026-07-15',
      submissionId: expect.any(String) as string,
    })
    expect(input).not.toHaveProperty('agendaPacketUrl')
    expect(input).not.toHaveProperty('_input_files')
  })

  it('rejects a non-UUID uploadId', async () => {
    const orgSlug = `finalize-bad-uuid-${Date.now()}`
    await seedOrgAndElectedOffice(orgSlug)
    mockS3()

    const result = await service.client.post(
      '/v1/meetings/2026-07-15/briefing/agenda',
      { source: 'UPLOAD', uploadId: 'not-a-uuid' },
      orgHeader(orgSlug),
    )

    expect(result.status).toBe(400)
  })

  it('rejects a client-supplied uploadKey (IDOR defense)', async () => {
    // additionalProperties on the discriminated union schema means any extra
    // fields the caller appends (including a cross-office uploadKey) are
    // rejected at the validation layer. Locks the contract: the server is
    // the only producer of the S3 key.
    const orgSlug = `finalize-extra-key-${Date.now()}`
    await seedOrgAndElectedOffice(orgSlug)
    mockS3()

    const result = await service.client.post(
      '/v1/meetings/2026-07-15/briefing/agenda',
      {
        source: 'UPLOAD',
        uploadId: randomUUID(),
        uploadKey: 'agendas/victim-office/2026-07-15/leaked.pdf',
      },
      orgHeader(orgSlug),
    )

    expect(result.status).toBe(400)
  })

  it('returns 400 when the S3 object does not exist', async () => {
    const orgSlug = `finalize-no-s3-${Date.now()}`
    await seedOrgAndElectedOffice(orgSlug)
    mockResolveServeContext()
    mockS3({ objectExists: false })
    mockDispatchRun()

    const result = await service.client.post(
      '/v1/meetings/2026-07-15/briefing/agenda',
      { source: 'UPLOAD', uploadId: randomUUID() },
      orgHeader(orgSlug),
    )

    expect(result.status).toBe(400)
  })

  it('returns 400 when the actual S3 object size exceeds the 75 MB cap', async () => {
    // Defense against a malformed client uploading a body larger than the
    // presigned byteSize. The presign-time Zod cap covers the REQUESTED
    // size; this finalize-time HEAD check covers the ACTUAL size.
    const orgSlug = `finalize-too-large-${Date.now()}`
    await seedOrgAndElectedOffice(orgSlug)
    mockResolveServeContext()
    mockS3({ objectExists: true, contentLength: 80 * 1024 * 1024 })
    const dispatchSpy = mockDispatchRun()

    const result = await service.client.post(
      '/v1/meetings/2026-07-15/briefing/agenda',
      { source: 'UPLOAD', uploadId: randomUUID() },
      orgHeader(orgSlug),
    )

    expect(result.status).toBe(400)
    // No dispatch — we rejected before reaching the dispatch step.
    expect(dispatchSpy).not.toHaveBeenCalled()
  })

  it('re-finalizing replaces the prior row and dispatches a new run', async () => {
    const orgSlug = `finalize-reupload-${Date.now()}`
    const eo = await seedOrgAndElectedOffice(orgSlug)
    mockResolveServeContext()
    mockS3({ objectExists: true })
    mockDispatchRun()
    const firstId = randomUUID()
    const secondId = randomUUID()

    const first = await service.client.post(
      '/v1/meetings/2026-07-15/briefing/agenda',
      { source: 'UPLOAD', uploadId: firstId },
      orgHeader(orgSlug),
    )
    expect(first.status).toBe(201)
    await service.prisma.userAgendaUpload.update({
      where: {
        electedOfficeId_meetingDate: {
          electedOfficeId: eo.id,
          meetingDate: parseIsoDateAsUTC('2026-07-15'),
        },
      },
      data: {
        publishedAt: new Date(),
        publishedMeetingDate: parseIsoDateAsUTC('2026-07-16'),
      },
    })

    const second = await service.client.post(
      '/v1/meetings/2026-07-15/briefing/agenda',
      { source: 'UPLOAD', uploadId: secondId },
      orgHeader(orgSlug),
    )
    expect(second.status).toBe(201)
    expect(second.data.runId).not.toBe(first.data.runId)

    const rows = await service.prisma.userAgendaUpload.findMany({
      where: { electedOfficeId: eo.id },
    })
    expect(rows).toHaveLength(1)
    expect(rows[0]?.uploadKey).toBe(
      `agendas/${eo.id}/2026-07-15/${secondId}.pdf`,
    )
    expect(rows[0]).toMatchObject({
      agentRunId: second.data.runId,
      experimentRunId: null,
      publishedAt: null,
      publishedMeetingDate: null,
    })
  })
})

describe('POST /v1/meetings/:date/briefing/agenda — URL source', () => {
  // Note: this endpoint deliberately does NOT HEAD-check the user-supplied
  // URL. SSRF defense lives at the broker's egress-restricted network where
  // the agent actually fetches the URL at run-time, not at gp-api's network
  // position. Bad URLs (404, non-PDF, oversize) surface as a FAILED agent
  // run rather than an immediate 400, which getStatusForMeetings reports as
  // `status='failed'` so the user can retry.

  it('dispatches with sourceUrl as agendaPacketUrl; no HEAD check', async () => {
    const orgSlug = `finalize-url-${Date.now()}`
    const eo = await seedOrgAndElectedOffice(orgSlug)
    mockResolveServeContext()
    mockS3()
    const dispatchSpy = mockDispatchRun()
    const fetchSpy = vi.spyOn(global, 'fetch')

    const result = await service.client.post(
      '/v1/meetings/2026-07-15/briefing/agenda',
      {
        source: 'URL',
        sourceUrl: 'https://example.gov/agendas/2026-07-15-packet.pdf',
      },
      orgHeader(orgSlug),
    )

    expect(result.status).toBe(201)
    // Critical: gp-api must NOT fetch the user-supplied URL itself. SSRF
    // defense lives at the broker. fetchSpy catches background calls
    // (Clerk, etc.), so filter by URL to assert only the user URL wasn't hit.
    const calledWithUserUrl = fetchSpy.mock.calls.some((call) => {
      const arg0 = call[0]
      const requestUrl =
        typeof arg0 === 'string'
          ? arg0
          : arg0 instanceof URL
            ? arg0.toString()
            : ''
      return requestUrl.startsWith('https://example.gov/')
    })
    expect(calledWithUserUrl).toBe(false)

    const row = await service.prisma.userAgendaUpload.findUnique({
      where: {
        electedOfficeId_meetingDate: {
          electedOfficeId: eo.id,
          meetingDate: new Date('2026-07-15'),
        },
      },
    })
    expect(row).toMatchObject({
      source: UserAgendaSource.URL,
      sourceUrl: 'https://example.gov/agendas/2026-07-15-packet.pdf',
      // contentType/byteSize stay null for URL source — without HEADing the
      // URL we don't know them, and we intentionally don't fetch.
      contentType: null,
      byteSize: null,
    })
    expect(dispatchSpy.mock.calls[0]?.[0]).toBe('meeting_briefing')
    expect(dispatchSpy.mock.calls[0]?.[1]).toMatchObject({
      agendaPacketUrl: 'https://example.gov/agendas/2026-07-15-packet.pdf',
    })
  })

  it('rejects a non-URL string at the Zod boundary', async () => {
    const orgSlug = `finalize-url-malformed-${Date.now()}`
    await seedOrgAndElectedOffice(orgSlug)

    const result = await service.client.post(
      '/v1/meetings/2026-07-15/briefing/agenda',
      { source: 'URL', sourceUrl: 'not-a-url' },
      orgHeader(orgSlug),
    )

    expect(result.status).toBe(400)
  })

  it('rejects an oversized URL at the Zod boundary', async () => {
    const orgSlug = `finalize-url-toolong-${Date.now()}`
    await seedOrgAndElectedOffice(orgSlug)

    const result = await service.client.post(
      '/v1/meetings/2026-07-15/briefing/agenda',
      {
        source: 'URL',
        sourceUrl: 'https://example.gov/' + 'a'.repeat(2100),
      },
      orgHeader(orgSlug),
    )

    expect(result.status).toBe(400)
  })
})

describe('GET /v1/meetings userAgendaStatus derivation', () => {
  it('returns null userAgendaStatus when no upload exists', async () => {
    const orgSlug = `gm-no-upload-${Date.now()}`
    const eo = await seedOrgAndElectedOffice(orgSlug)
    // Seed a schedule so the date appears in the meetings list at all.
    await seedScheduleRow(orgSlug, eo.id)

    const result = await service.client.get('/v1/meetings', orgHeader(orgSlug))
    expect(result.status).toBe(200)
    for (const meeting of result.data.meetings) {
      expect(meeting.userAgendaStatus).toBeNull()
    }
  })

  it('surfaces processing/failed/completed from the linked AgentRun', async () => {
    const orgSlug = `gm-statuses-${Date.now()}`
    const eo = await seedOrgAndElectedOffice(orgSlug)
    // Schedule (FREQ=DAILY so several dates are projected)
    await seedScheduleRow(orgSlug, eo.id)

    // Three upload rows linked to runs at three different statuses.
    const today = new Date()
    const inDays = (n: number) => {
      const d = new Date(today)
      d.setUTCDate(d.getUTCDate() + n)
      d.setUTCHours(0, 0, 0, 0)
      return d
    }
    const seedUpload = async (date: Date, runStatus: AgentRunStatus) => {
      const run = await service.prisma.agentRun.create({
        data: {
          manifest: {},
          shapeHash: 'fixture',
          input: {},
          organizationSlug: orgSlug,
          agentName: 'meeting_briefing',
          status: runStatus,
        },
      })
      await service.prisma.userAgendaUpload.create({
        data: {
          electedOfficeId: eo.id,
          meetingDate: date,
          source: UserAgendaSource.UPLOAD,
          uploadBucket: 'gp-agent-run-inputs-test',
          uploadKey: `agendas/${eo.id}/x.pdf`,
          uploadedByUserId: service.user.id,
          agentRunId: run.id,
        },
      })
      return run.id
    }
    await seedUpload(inDays(1), AgentRunStatus.running)
    await seedUpload(inDays(2), AgentRunStatus.failed)
    await seedUpload(inDays(3), AgentRunStatus.completed)

    const result = await service.client.get('/v1/meetings', orgHeader(orgSlug))
    expect(result.status).toBe(200)

    const byDate = new Map<string, string | null>()
    for (const m of result.data.meetings) {
      byDate.set(m.meetingDate, m.userAgendaStatus)
    }
    const iso = (d: Date) => d.toISOString().slice(0, 10)
    expect(byDate.get(iso(inDays(1)))).toBe('processing')
    expect(byDate.get(iso(inDays(2)))).toBe('failed')
    expect(byDate.get(iso(inDays(3)))).toBe('completed')
  })

  it.each([
    {
      scenario: 'an upload with only an older briefing in its slot',
      published: false,
      refusalReason: null,
      status: 'unknown',
    },
    {
      scenario: 'a legacy upload with no briefing left to backfill',
      hasBriefing: false,
      published: false,
      refusalReason: null,
      status: 'unknown',
    },
    {
      scenario: 'a linked legacy briefing run that failed',
      hasBriefing: false,
      failedEvidence: true,
      published: false,
      refusalReason: null,
      status: 'failed',
    },
    {
      scenario: 'a stale failure stamp for an older upload link',
      hasBriefing: false,
      failedEvidence: true,
      staleEvidence: true,
      published: false,
      refusalReason: null,
      status: 'unknown',
    },
    {
      scenario: 'no link and no product outcome',
      hasBriefing: false,
      failedEvidence: true,
      clearRunPointer: true,
      published: false,
      refusalReason: null,
      status: 'failed',
    },
    {
      scenario:
        'a publication with a shifted artifact date despite a failure stamp',
      published: true,
      failedEvidence: true,
      refusalReason: null,
      status: 'completed',
    },
    {
      scenario: 'a refusal even when publication evidence exists',
      published: true,
      failedEvidence: true,
      refusalReason: 'no_briefing:awaiting_agenda',
      status: 'rejected',
    },
    {
      scenario: 'a publication with a cleared run pointer',
      clearRunPointer: true,
      published: true,
      refusalReason: null,
      status: 'completed',
    },
    {
      scenario: 'a refusal with a cleared run pointer',
      clearRunPointer: true,
      hasBriefing: false,
      published: false,
      refusalReason: 'no_briefing:awaiting_agenda',
      status: 'rejected',
    },
  ])('reports $status for $scenario', async (testCase) => {
    const {
      clearRunPointer = false,
      hasBriefing = true,
      published,
      refusalReason,
      failedEvidence = false,
      staleEvidence = false,
      status,
    } = testCase
    const orgSlug = 'gm-legacy-provenance'
    const eo = await seedOrgAndElectedOffice(orgSlug)
    const selectedDate = formatInTimeZone(
      addDays(new Date(), 1),
      'UTC',
      'yyyy-MM-dd',
    )
    const meetingDate = parseIsoDateAsUTC(selectedDate)
    const oldRun = await service.prisma.experimentRun.create({
      data: {
        organizationSlug: orgSlug,
        experimentType: 'meeting_briefing',
        status: ExperimentRunStatus.COMPLETED,
      },
    })
    const replacement = await service.prisma.experimentRun.create({
      data: {
        organizationSlug: orgSlug,
        experimentType: 'meeting_briefing',
        status: ExperimentRunStatus.COMPLETED,
      },
    })
    const briefing = hasBriefing
      ? await service.prisma.meetingBriefing.create({
          data: {
            electedOfficeId: eo.id,
            meetingDate: published ? addDays(meetingDate, 1) : meetingDate,
            meetingTime: '19:00',
            meetingTimezone: 'America/Chicago',
            experimentRunId: published ? replacement.runId : oldRun.runId,
          },
        })
      : null
    const publication = published ? briefing : null
    const upload = await service.prisma.userAgendaUpload.create({
      data: {
        electedOfficeId: eo.id,
        meetingDate,
        source: UserAgendaSource.URL,
        sourceUrl: 'https://example.gov/agendas/replacement.pdf',
        uploadedByUserId: service.user.id,
        experimentRunId: replacement.runId,
        publishedAt: publication?.updatedAt ?? null,
        publishedMeetingDate: publication?.meetingDate ?? null,
        refusalReason,
      },
    })
    await service.prisma.userAgendaUploadLegacyBriefingRun.create({
      data: {
        uploadId: upload.id,
        runId: staleEvidence ? oldRun.runId : replacement.runId,
        failed: failedEvidence,
      },
    })
    if (clearRunPointer) {
      await service.prisma.userAgendaUpload.update({
        where: { id: upload.id },
        data: { experimentRunId: null },
      })
    }

    const result = await service.client.get('/v1/meetings', orgHeader(orgSlug))
    expect(result.status).toBe(200)
    const meeting = result.data.meetings.find(
      (m: { meetingDate: string }) => m.meetingDate === selectedDate,
    )
    expect(meeting).toMatchObject({
      userAgendaStatus: status,
      userAgendaReason: refusalReason,
    })
  })

  it('surfaces rejected with the reason when gp-api declined the finished run', async () => {
    const orgSlug = `gm-rejected-${Date.now()}`
    const eo = await seedOrgAndElectedOffice(orgSlug)
    await seedScheduleRow(orgSlug, eo.id)
    vi.spyOn(service.app.get(S3Service), 'getFile').mockResolvedValue(
      JSON.stringify({
        status: 'found',
        rrule: 'FREQ=DAILY',
        time: '19:00',
        timezone: 'America/Chicago',
        duration_minutes: 120,
        meeting_name: 'City Council',
        location: 'Council Chambers',
        sources: [],
        generated_at: new Date().toISOString(),
        human: 'Daily',
      }),
    )
    const date = new Date()
    date.setUTCDate(date.getUTCDate() + 1)
    date.setUTCHours(0, 0, 0, 0)
    const run = await service.prisma.agentRun.create({
      data: {
        manifest: {},
        shapeHash: 'fixture',
        input: {},
        organizationSlug: orgSlug,
        agentName: 'meeting_briefing',
        status: AgentRunStatus.completed,
      },
    })
    await service.prisma.userAgendaUpload.create({
      data: {
        electedOfficeId: eo.id,
        meetingDate: date,
        source: UserAgendaSource.URL,
        sourceUrl: 'https://example.gov/other-meeting.pdf',
        uploadedByUserId: service.user.id,
        agentRunId: run.id,
        refusalReason: `packet_date_mismatch:2026-05-25:${date.toISOString().slice(0, 10)}`,
      },
    })

    const result = await service.client.get('/v1/meetings', orgHeader(orgSlug))
    expect(result.status).toBe(200)
    const iso = date.toISOString().slice(0, 10)
    const meeting = result.data.meetings.find(
      (m: { meetingDate: string }) => m.meetingDate === iso,
    )
    expect(meeting?.userAgendaStatus).toBe('rejected')
    expect(meeting?.userAgendaReason).toBe(
      `packet_date_mismatch:2026-05-25:${iso}`,
    )
  })
})
