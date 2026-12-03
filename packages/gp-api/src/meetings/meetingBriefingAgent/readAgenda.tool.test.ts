import { describe, expect, it, vi } from 'vitest'
import PDFDocument from 'pdfkit'
import type { ToolContext } from '@/agents/tools/tool'
import { UserAgendaSource } from '@/generated/prisma'
import { PrismaService } from '@/prisma/prisma.service'
import { S3Service } from '@/vendors/aws/services/s3.service'
import { USER_AGENDA_MAX_BYTES } from '../schemas/userAgendaUpload.schema'
import { readAgenda, releaseAgendaCache } from './readAgenda.tool'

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

const meetingDate = new Date('2026-01-01T00:00:00.000Z')

const uploadOf = (overrides: Record<string, unknown> = {}) => ({
  source: UserAgendaSource.UPLOAD,
  uploadBucket: 'agenda-bucket',
  uploadKey: 'agendas/eo-1/2026-01-01/u1.pdf',
  meetingDate,
  electedOffice: { organizationSlug: 'eo-test' },
  ...overrides,
})

const runOf = (overrides: Record<string, unknown> = {}) => ({
  id: 'run-1',
  organizationSlug: 'eo-test',
  input: { meetingDate: '2026-01-01', submissionId: 'sub-1' },
  ...overrides,
})

type Harness = {
  ctx: (runId: string) => ToolContext
  findMany: ReturnType<typeof vi.fn>
  findFirst: ReturnType<typeof vi.fn>
  headObject: ReturnType<typeof vi.fn>
  getFileBytes: ReturnType<typeof vi.fn>
}

const harness = (
  upload: unknown,
  body: Buffer,
  run: unknown = runOf(),
): Harness => {
  const findFirst = vi.fn().mockResolvedValue(upload)
  const findUnique = vi.fn().mockResolvedValue(run)
  const headObject = vi.fn().mockResolvedValue({
    contentLength: body.byteLength,
    etag: null,
  })
  const getFileBytes = vi.fn().mockResolvedValue(body)
  const ctx = (runId: string): ToolContext => ({
    runId,
    stepKey: '0:readAgenda:0',
    // Deliberately not the run's own org: the tool must read the stored run,
    // never the context it was handed.
    organizationSlug: 'ctx-org',
    signal: new AbortController().signal,
    get: (<S>(type: new (...args: never[]) => S): S => {
      if (type === PrismaService) {
        return {
          agentRun: { findUnique },
          userAgendaUpload: { findFirst },
        } as unknown as S
      }
      if (type === S3Service) {
        return { headObject, getFileBytes } as unknown as S
      }
      throw new Error('unexpected provider')
    }) as ToolContext['get'],
  })
  return {
    ctx,
    findMany: findUnique,
    findFirst,
    headObject,
    getFileBytes,
  }
}

describe('readAgenda', () => {
  it('reads the packet the run is bound to, with its page count', async () => {
    const body = await makePdf([
      'CITY COUNCIL AGENDA',
      'Item 1: Ordinance 2026-12',
    ])
    const { ctx, findMany, findFirst, getFileBytes } = harness(uploadOf(), body)

    const result = await readAgenda.execute({}, ctx('run-1'))

    expect(findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: 'run-1' } }),
    )
    expect(findFirst).toHaveBeenCalledWith(
      expect.objectContaining({ where: { submissionId: 'sub-1' } }),
    )
    expect(getFileBytes).toHaveBeenCalledWith(
      'agenda-bucket',
      'agendas/eo-1/2026-01-01/u1.pdf',
    )
    expect(result).toMatchObject({
      ok: true,
      meetingDate: '2026-01-01',
      pages: 2,
      pagesTruncated: false,
      offset: 0,
      truncated: false,
    })
    expect(result).toHaveProperty(
      'content',
      expect.stringContaining('CITY COUNCIL AGENDA'),
    )
    releaseAgendaCache('run-1')
  })

  it('matches an older row on its run id when the run carries no submission', async () => {
    const body = await makePdf(['Agenda'])
    const { ctx, findFirst } = harness(
      uploadOf(),
      body,
      runOf({ input: { meetingDate: '2026-01-01' } }),
    )

    await readAgenda.execute({}, ctx('run-1'))

    expect(findFirst).toHaveBeenCalledWith(
      expect.objectContaining({ where: { agentRunId: 'run-1' } }),
    )
    releaseAgendaCache('run-1')
  })

  it('pages through one held document without reading the object twice', async () => {
    const body = await makePdf(['Item 1 ' + 'A'.repeat(12_000)])
    const { ctx, headObject, getFileBytes } = harness(uploadOf(), body)

    const first = await readAgenda.execute({}, ctx('run-1'))
    const second = await readAgenda.execute({ offset: 10_000 }, ctx('run-1'))

    expect(headObject).toHaveBeenCalledTimes(1)
    expect(getFileBytes).toHaveBeenCalledTimes(1)
    expect(first).toMatchObject({ ok: true, truncated: true })
    expect(second).toMatchObject({ ok: true, offset: 10_000, truncated: false })
    releaseAgendaCache('run-1')
  })

  it('refuses an object past the packet cap before downloading it', async () => {
    const body = await makePdf(['Agenda'])
    const { ctx, headObject, getFileBytes } = harness(uploadOf(), body)
    headObject.mockResolvedValue({
      contentLength: USER_AGENDA_MAX_BYTES + 1,
      etag: null,
    })

    const result = await readAgenda.execute({}, ctx('run-1'))

    expect(result).toEqual({ ok: false, reason: 'too_large' })
    expect(getFileBytes).not.toHaveBeenCalled()
    releaseAgendaCache('run-1')
  })

  it('fails closed when no row names this run', async () => {
    const body = await makePdf(['Agenda'])
    const { ctx, getFileBytes } = harness(null, body)

    const result = await readAgenda.execute({}, ctx('run-1'))

    expect(result).toEqual({ ok: false, reason: 'no_agenda_upload' })
    expect(getFileBytes).not.toHaveBeenCalled()
    releaseAgendaCache('run-1')
  })

  it('fails closed when the run itself is gone', async () => {
    const body = await makePdf(['Agenda'])
    const { ctx, getFileBytes } = harness(uploadOf(), body, null)

    const result = await readAgenda.execute({}, ctx('run-1'))

    expect(result).toEqual({ ok: false, reason: 'no_agenda_upload' })
    expect(getFileBytes).not.toHaveBeenCalled()
    releaseAgendaCache('run-1')
  })

  it('re-checks ownership on every read, so a replaced row reads nothing', async () => {
    // A re-submission rewrites the row underneath a run still in flight. The
    // first read holds a document; the second must not serve it once the row
    // names another submission.
    const body = await makePdf(['Agenda'])
    const { ctx, findFirst } = harness(uploadOf(), body)
    const tool = ctx('run-1')

    await readAgenda.execute({}, tool)
    findFirst.mockResolvedValue(uploadOf({ source: UserAgendaSource.URL }))
    const afterReplace = await readAgenda.execute({ offset: 10 }, tool)

    expect(afterReplace).toEqual({ ok: false, reason: 'agenda_is_a_url' })
    releaseAgendaCache('run-1')
  })

  it('refuses a row whose office is not the run\u2019s office', async () => {
    const body = await makePdf(['Agenda'])
    const { ctx, getFileBytes } = harness(
      uploadOf({ electedOffice: { organizationSlug: 'someone-else' } }),
      body,
    )

    const result = await readAgenda.execute({}, ctx('run-1'))

    expect(result).toEqual({ ok: false, reason: 'no_agenda_upload' })
    expect(getFileBytes).not.toHaveBeenCalled()
    releaseAgendaCache('run-1')
  })

  it('refuses a row for another meeting date, which the dispatch fixed', async () => {
    const body = await makePdf(['Agenda'])
    const { ctx, getFileBytes } = harness(
      uploadOf({ meetingDate: new Date('2026-02-01T00:00:00.000Z') }),
      body,
    )

    const result = await readAgenda.execute({}, ctx('run-1'))

    expect(result).toEqual({ ok: false, reason: 'no_agenda_upload' })
    expect(getFileBytes).not.toHaveBeenCalled()
    releaseAgendaCache('run-1')
  })

  it('says a pasted link is not in the bucket rather than reading nothing', async () => {
    const body = await makePdf(['Agenda'])
    const { ctx } = harness(
      uploadOf({
        source: UserAgendaSource.URL,
        uploadBucket: null,
        uploadKey: null,
      }),
      body,
    )

    const result = await readAgenda.execute({}, ctx('run-1'))

    expect(result).toEqual({ ok: false, reason: 'agenda_is_a_url' })
    releaseAgendaCache('run-1')
  })

  it('reports a scanned packet as no_text rather than inventing one', async () => {
    const body = await makePdf([''])
    const { ctx } = harness(uploadOf(), body)

    const result = await readAgenda.execute({}, ctx('run-1'))

    expect(result).toEqual({ ok: false, reason: 'no_text' })
    releaseAgendaCache('run-1')
  })
})
