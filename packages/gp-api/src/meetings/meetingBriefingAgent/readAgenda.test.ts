import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AgentRunStatus, UserAgendaSource } from '../../generated/prisma'
import { useTestService } from '@/test-service'
import { S3Service } from '@/vendors/aws/services/s3.service'
import { AgentWebService } from '@/agents/tools/agentWeb.service'
import type { ToolContext } from '@/agents/tools/tool'
import { readAgenda } from './readAgenda.tool'
import { resetAgendaPacketCache } from './agendaPacketCache'

// The no-URL half of `readAgenda`, against real Postgres with S3 stubbed.
//
// Every other test of this tool passes a `url`, which skips the branch that
// resolves the packet this run was dispatched with: the run row's org check,
// the `submissionId` narrowing, `upload_pending`, `agenda_object_missing` and
// the `agendaPacketUrl` fallback. Those are the checks that decide whether a
// replaced run reads the document the official replaced, so they get a real
// database to run against rather than a fixture that returns `undefined`.
const service = useTestService()

// A one-page PDF with a text layer, so a successful read is provable from the
// text rather than from the absence of an error.
const pdfWith = (text: string): Uint8Array =>
  new Uint8Array(
    Buffer.from(
      `%PDF-1.4
1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj
2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj
3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 612 792]/Contents 4 0 R/Resources<</Font<</F1 5 0 R>>>>>>endobj
4 0 obj<</Length 74>>stream
BT /F1 12 Tf 72 720 Td (${text}) Tj ET
endstream
endobj
5 0 obj<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>endobj
trailer<</Root 1 0 R>>
%%EOF`,
      'latin1',
    ),
  )

const MEETING_DATE = '2026-07-15'

const seedOrg = async (orgSlug: string) => {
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

const seedRun = async (
  orgSlug: string,
  overrides: {
    meetingDate?: string
    submissionId?: string
    agendaPacketUrl?: string
  } = {},
) =>
  service.prisma.agentRun.create({
    data: {
      agentName: 'meeting_briefing',
      organizationSlug: orgSlug,
      status: AgentRunStatus.running,
      manifest: {},
      shapeHash: 'hash',
      input: {
        organizationSlug: orgSlug,
        officialName: 'Rowan Ledbetter',
        state: 'MN',
        meetingDate: overrides.meetingDate ?? MEETING_DATE,
        positionName: 'City Council',
        ...(overrides.submissionId
          ? { submissionId: overrides.submissionId }
          : {}),
        ...(overrides.agendaPacketUrl
          ? { agendaPacketUrl: overrides.agendaPacketUrl }
          : {}),
      },
    },
  })

const seedUpload = async (
  electedOfficeId: string,
  overrides: {
    meetingDate?: string
    submissionId?: string
    agentRunId?: string | null
  } = {},
) =>
  service.prisma.userAgendaUpload.create({
    data: {
      electedOfficeId,
      meetingDate: new Date(
        `${overrides.meetingDate ?? MEETING_DATE}T00:00:00.000Z`,
      ),
      source: UserAgendaSource.UPLOAD,
      uploadBucket: 'gp-agent-run-inputs-test',
      uploadKey: `agendas/${electedOfficeId}/${MEETING_DATE}/packet.pdf`,
      uploadedByUserId: service.user.id,
      agentRunId: overrides.agentRunId ?? null,
      submissionId: overrides.submissionId ?? null,
    },
  })

const ctxFor = (runId: string, organizationSlug: string): ToolContext => ({
  runId,
  stepKey: '0:readAgenda:0',
  organizationSlug,
  signal: new AbortController().signal,
  // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion
  get: ((token: unknown) =>
    service.app.get(token as never)) as ToolContext['get'],
})

const stubS3Object = (bytes: Uint8Array | undefined) =>
  vi
    .spyOn(service.app.get(S3Service), 'getFileBytes')
    .mockResolvedValue(bytes === undefined ? undefined : Buffer.from(bytes))

beforeEach(() => {
  resetAgendaPacketCache()
})

afterEach(() => {
  vi.restoreAllMocks()
  resetAgendaPacketCache()
})

describe('readAgenda with no url', () => {
  it('reads the file this run was dispatched with', async () => {
    const orgSlug = `readagenda-own-${Date.now()}`
    const eo = await seedOrg(orgSlug)
    const run = await seedRun(orgSlug, { submissionId: 'submission-a' })
    await seedUpload(eo.id, {
      submissionId: 'submission-a',
      agentRunId: run.id,
    })
    stubS3Object(pdfWith('Ordinance 26-D appropriates $100'))

    const result = await readAgenda.execute({}, ctxFor(run.id, orgSlug))

    expect(result).toMatchObject({ ok: true, source: 'upload', totalPages: 1 })
    const pages = (result as { pages: { text: string }[] }).pages
    expect(pages[0]?.text).toContain('Ordinance 26-D')
  })

  it('refuses to read the replacement when its own submission was replaced', async () => {
    // The review's case: a run bound to submission-a, whose slot now stands for
    // submission-b. Reading b would brief the official on a document they
    // replaced, so the marker narrows the lookup and nothing matches.
    const orgSlug = `readagenda-replaced-${Date.now()}`
    const eo = await seedOrg(orgSlug)
    const run = await seedRun(orgSlug, { submissionId: 'submission-a' })
    // The replacement is claimed by the run that superseded this one — the
    // state a completed re-finalize leaves behind, and the one where reading
    // the wrong row would brief the official on a document they replaced.
    const owner = await service.prisma.agentRun.create({
      data: {
        agentName: 'meeting_briefing',
        organizationSlug: orgSlug,
        status: AgentRunStatus.running,
        manifest: {},
        shapeHash: 'hash',
        input: {
          organizationSlug: orgSlug,
          officialName: 'Rowan Ledbetter',
          state: 'MN',
          meetingDate: MEETING_DATE,
          positionName: 'City Council',
          submissionId: 'submission-b',
        },
      },
    })
    await seedUpload(eo.id, {
      submissionId: 'submission-b',
      agentRunId: owner.id,
    })
    const s3 = stubS3Object(pdfWith('The replacement packet'))

    const result = await readAgenda.execute({}, ctxFor(run.id, orgSlug))

    expect(result).toMatchObject({ ok: false, reason: 'no_agenda_attached' })
    expect(s3).not.toHaveBeenCalled()
  })

  it('refuses a run from another organization', async () => {
    const orgSlug = `readagenda-org-a-${Date.now()}`
    const otherSlug = `readagenda-org-b-${Date.now()}`
    const eo = await seedOrg(orgSlug)
    await seedOrg(otherSlug)
    const run = await seedRun(otherSlug, { submissionId: 'submission-other' })
    await seedUpload(eo.id, {
      submissionId: 'submission-other',
      agentRunId: run.id,
    })
    const s3 = stubS3Object(pdfWith('Another office packet'))

    // The run belongs to the other org, so this org's ctx must not read it.
    const result = await readAgenda.execute({}, ctxFor(run.id, orgSlug))

    expect(result).toMatchObject({ ok: false, reason: 'no_agenda_attached' })
    expect(s3).not.toHaveBeenCalled()
  })

  it('reports a missing object rather than a missing agenda', async () => {
    const orgSlug = `readagenda-missing-${Date.now()}`
    const eo = await seedOrg(orgSlug)
    const run = await seedRun(orgSlug, { submissionId: 'submission-a' })
    await seedUpload(eo.id, {
      submissionId: 'submission-a',
      agentRunId: run.id,
    })
    stubS3Object(undefined)

    const result = await readAgenda.execute({}, ctxFor(run.id, orgSlug))

    // The row promises an object; its absence is an S3 problem, not a dispatch
    // one, and the two read differently to the model.
    expect(result).toMatchObject({ ok: false, reason: 'agenda_object_missing' })
  })

  it('falls back to the packet URL the run carries', async () => {
    const orgSlug = `readagenda-url-${Date.now()}`
    await seedOrg(orgSlug)
    const run = await seedRun(orgSlug, {
      agendaPacketUrl: 'https://city.gov/packet.pdf',
    })
    const web = service.app.get(AgentWebService)
    vi.spyOn(web, 'request').mockResolvedValue({
      status: 200,
      contentType: 'application/pdf',
      body: Buffer.from(pdfWith('Pasted packet text')),
    })

    const result = await readAgenda.execute({}, ctxFor(run.id, orgSlug))

    expect(result).toMatchObject({ ok: true, source: 'url', totalPages: 1 })
  })

  it('waits for an unclaimed row on its own slot', async () => {
    const orgSlug = `readagenda-pending-${Date.now()}`
    const eo = await seedOrg(orgSlug)
    const run = await seedRun(orgSlug, { submissionId: 'submission-a' })
    // The finalize's claim has not landed yet: the row exists, no run names it.
    await seedUpload(eo.id, { submissionId: 'submission-a', agentRunId: null })

    const result = await readAgenda.execute({}, ctxFor(run.id, orgSlug))

    // A retry, not a fallback to discovery: the document is here, it is just
    // not bound yet.
    expect(result).toMatchObject({ ok: false, reason: 'upload_pending' })
  })

  it('is not blocked by an unclaimed row on another date', async () => {
    // The org-wide version of the pending check made every automatic run in an
    // office wait for a claim that never comes. The check is per slot now.
    const orgSlug = `readagenda-other-date-${Date.now()}`
    const eo = await seedOrg(orgSlug)
    const run = await seedRun(orgSlug)
    await seedUpload(eo.id, {
      meetingDate: '2026-08-20',
      submissionId: 'submission-elsewhere',
      agentRunId: null,
    })

    const result = await readAgenda.execute({}, ctxFor(run.id, orgSlug))

    expect(result).toMatchObject({ ok: false, reason: 'no_agenda_attached' })
  })
})
