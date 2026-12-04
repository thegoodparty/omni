import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
} from 'vitest'
import PDFDocument from 'pdfkit'
import type { ToolContext } from '@/agents/tools/tool'
import {
  AgentRunStatus,
  type Prisma,
  UserAgendaSource,
} from '@/generated/prisma'
import { useTestService } from '@/test-service'
import { S3Service } from '@/vendors/aws/services/s3.service'
import { USER_AGENDA_MAX_BYTES } from '../schemas/userAgendaUpload.schema'
import { readAgenda, releaseAgendaCache } from './readAgenda.tool'

const service = useTestService()
const organizationSlug = 'eo-test'
const contextSlug = 'ctx-org'
const date = '2026-01-01'
const submissionId = 'sub-1'
const uploadBucket = 'agenda-bucket'
const uploadKey = 'agendas/eo-1/2026-01-01/u1.pdf'

const makePdf = async (texts: string[]): Promise<Buffer> => {
  const doc = new PDFDocument({ size: 'LETTER' })
  const chunks: Buffer[] = []
  doc.on('data', (chunk: Buffer) => chunks.push(chunk))
  const done = new Promise<void>((resolve) => doc.on('end', () => resolve()))
  texts.forEach((text, index) => {
    if (index > 0) doc.addPage()
    doc.text(text)
  })
  doc.end()
  await done
  return Buffer.concat(chunks)
}

const seedOffice = async (slug = organizationSlug) => {
  await service.prisma.organization.create({
    data: { slug, ownerId: service.user.id },
  })
  return service.prisma.electedOffice.create({
    data: { organizationSlug: slug, userId: service.user.id },
  })
}

const seedRun = (
  input: Prisma.InputJsonObject = { meetingDate: date, submissionId },
) =>
  service.prisma.agentRun.create({
    data: {
      agentName: 'meeting_briefing',
      organizationSlug,
      status: AgentRunStatus.running,
      manifest: {},
      shapeHash: 'test',
      input,
    },
  })

const seedUpload = (
  electedOfficeId: string,
  overrides: Partial<Prisma.UserAgendaUploadUncheckedCreateInput> = {},
) =>
  service.prisma.userAgendaUpload.create({
    data: {
      electedOfficeId,
      meetingDate: new Date('2026-01-01T00:00:00.000Z'),
      submissionId,
      source: UserAgendaSource.UPLOAD,
      uploadBucket,
      uploadKey,
      uploadedByUserId: service.user.id,
      ...overrides,
    },
  })

const ctx = (runId: string): ToolContext => {
  onTestFinished(() => releaseAgendaCache(runId))
  return {
    runId,
    stepKey: '0:readAgenda:0',
    // The tool must use the stored run's organization, not the context's.
    organizationSlug: contextSlug,
    signal: new AbortController().signal,
    get: (type) => service.app.get(type, { strict: false }),
  }
}

const stubS3 = () => {
  const s3 = service.app.get(S3Service)
  const headObject = vi.spyOn(s3, 'headObject').mockResolvedValue(null)
  const getFileBytes = vi.spyOn(s3, 'getFileBytes').mockResolvedValue(undefined)
  return { headObject, getFileBytes }
}

describe('readAgenda', () => {
  let officeId: string
  let s3: ReturnType<typeof stubS3>

  beforeEach(async () => {
    officeId = (await seedOffice()).id
    s3 = stubS3()
  })

  afterEach(() => {
    s3?.headObject.mockRestore()
    s3?.getFileBytes.mockRestore()
  })

  const servePdf = async (texts: string[]) => {
    const body = await makePdf(texts)
    s3.headObject.mockResolvedValue({ contentLength: body.byteLength })
    s3.getFileBytes.mockResolvedValue(body)
  }

  it('reads the packet by submission id, with its page count', async () => {
    const run = await seedRun()
    await seedUpload(officeId)
    await servePdf(['CITY COUNCIL AGENDA', 'Item 1: Ordinance 2026-12'])

    const result = await readAgenda.execute({}, ctx(run.id))

    expect(s3.getFileBytes).toHaveBeenCalledWith(uploadBucket, uploadKey)
    expect(result).toMatchObject({
      ok: true,
      meetingDate: date,
      pages: 2,
      pagesTruncated: false,
      offset: 0,
      truncated: false,
      content: expect.stringContaining('CITY COUNCIL AGENDA'),
    })
  })

  it('matches an older row on its run id when the run carries no submission', async () => {
    const run = await seedRun({ meetingDate: date })
    const unlinkedRun = await seedRun({ meetingDate: date })
    await seedUpload(officeId, { submissionId: null, agentRunId: run.id })
    await servePdf(['Legacy agenda'])

    await expect(readAgenda.execute({}, ctx(run.id))).resolves.toMatchObject({
      ok: true,
      content: expect.stringContaining('Legacy agenda'),
    })
    await expect(readAgenda.execute({}, ctx(unlinkedRun.id))).resolves.toEqual({
      ok: false,
      reason: 'no_agenda_upload',
    })
    expect(s3.headObject).toHaveBeenCalledTimes(1)
  })

  it('pages through one held document without reading the object twice', async () => {
    const run = await seedRun()
    await seedUpload(officeId)
    await servePdf(['Item 1 ' + 'A'.repeat(12_000)])
    const tool = ctx(run.id)

    const first = await readAgenda.execute({}, tool)
    const second = await readAgenda.execute({ offset: 10_000 }, tool)

    expect(s3.headObject).toHaveBeenCalledTimes(1)
    expect(s3.getFileBytes).toHaveBeenCalledTimes(1)
    expect(first).toMatchObject({ ok: true, truncated: true })
    expect(second).toMatchObject({ ok: true, offset: 10_000, truncated: false })
  })

  it('retries an uploaded packet read after S3 throws', async () => {
    const run = await seedRun()
    await seedUpload(officeId)
    await servePdf(['Agenda'])
    s3.getFileBytes.mockRejectedValueOnce(new Error('S3 unavailable'))
    const tool = ctx(run.id)

    await expect(readAgenda.execute({}, tool)).rejects.toThrow('S3 unavailable')
    await expect(readAgenda.execute({}, tool)).resolves.toMatchObject({
      ok: true,
      content: expect.stringContaining('Agenda'),
    })
    expect(s3.getFileBytes).toHaveBeenCalledTimes(2)
  })

  it('refuses an object past the packet cap before downloading it', async () => {
    const run = await seedRun()
    await seedUpload(officeId)
    s3.headObject.mockResolvedValue({
      contentLength: USER_AGENDA_MAX_BYTES + 1,
    })

    const result = await readAgenda.execute({}, ctx(run.id))

    expect(result).toEqual({ ok: false, reason: 'too_large' })
    expect(s3.getFileBytes).not.toHaveBeenCalled()
  })

  it('fails closed when no row names this run', async () => {
    const run = await seedRun()

    const result = await readAgenda.execute({}, ctx(run.id))

    expect(result).toEqual({ ok: false, reason: 'no_agenda_upload' })
    expect(s3.headObject).not.toHaveBeenCalled()
  })

  it('fails closed when the run itself is gone', async () => {
    await seedUpload(officeId)

    const result = await readAgenda.execute({}, ctx('missing-run'))

    expect(result).toEqual({ ok: false, reason: 'no_agenda_upload' })
    expect(s3.headObject).not.toHaveBeenCalled()
  })

  it('refuses a cached packet after its submission id is replaced', async () => {
    const run = await seedRun()
    const upload = await seedUpload(officeId, { agentRunId: run.id })
    await servePdf(['Agenda packet'])
    const tool = ctx(run.id)

    await expect(readAgenda.execute({}, tool)).resolves.toMatchObject({
      ok: true,
    })
    // Leave the object and run id unchanged to isolate the submission check.
    await service.prisma.userAgendaUpload.update({
      where: { id: upload.id },
      data: { submissionId: 'replacement-submission' },
    })

    expect(await readAgenda.execute({ offset: 10 }, tool)).toEqual({
      ok: false,
      reason: 'no_agenda_upload',
    })
    expect(s3.getFileBytes).toHaveBeenCalledTimes(1)
  })

  it('refuses a matching submission for another office', async () => {
    const run = await seedRun()
    const otherOffice = await seedOffice(contextSlug)
    await seedUpload(otherOffice.id)

    const result = await readAgenda.execute({}, ctx(run.id))

    expect(result).toEqual({ ok: false, reason: 'no_agenda_upload' })
    expect(s3.headObject).not.toHaveBeenCalled()
  })

  it('refuses a matching submission for another meeting date', async () => {
    const run = await seedRun()
    await seedUpload(officeId, {
      meetingDate: new Date('2026-02-01T00:00:00.000Z'),
    })

    const result = await readAgenda.execute({}, ctx(run.id))

    expect(result).toEqual({ ok: false, reason: 'no_agenda_upload' })
    expect(s3.headObject).not.toHaveBeenCalled()
  })

  it('says a pasted link is not in the bucket rather than reading nothing', async () => {
    const run = await seedRun()
    await seedUpload(officeId, {
      source: UserAgendaSource.URL,
      sourceUrl: 'https://example.com/agenda.pdf',
      uploadBucket: null,
      uploadKey: null,
    })

    const result = await readAgenda.execute({}, ctx(run.id))

    expect(result).toEqual({ ok: false, reason: 'agenda_is_a_url' })
    expect(s3.headObject).not.toHaveBeenCalled()
  })

  it('reports a scanned packet as no_text rather than inventing one', async () => {
    const run = await seedRun()
    await seedUpload(officeId)
    await servePdf([''])

    const result = await readAgenda.execute({}, ctx(run.id))

    expect(result).toEqual({ ok: false, reason: 'no_text' })
  })
})
