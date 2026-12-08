import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import PDFDocument from 'pdfkit'
import { CHAT_ATTACHMENT_MAX_PAGES } from '@goodparty_org/contracts'
import {
  ChatAttachmentSource,
  ChatAttachmentStatus,
  ChatScope,
} from '../../generated/prisma'
import { S3Service } from '@/vendors/aws/services/s3.service'
import { JobsService } from '@/jobs/jobs.service'
import { useTestService } from '@/test-service'

const service = useTestService({ jobs: true })

const orgHeader = (slug: string) => ({
  headers: { 'x-organization-slug': slug },
})

const seedOrg = async () => {
  const slug = `att-${Math.random().toString(36).slice(2, 8)}`
  await service.prisma.organization.create({
    data: { slug, ownerId: service.user.id },
  })
  return slug
}

const seedConversation = async (
  organizationSlug: string | null,
  scope: ChatScope = ChatScope.chief_of_staff,
  ownerUserId: number = service.user.id,
) =>
  service.prisma.chatConversation.create({
    data: { ownerUserId, scope, organizationSlug },
  })

const seedAttachment = async (
  conversationId: string,
  userId: number,
  overrides?: Partial<{
    fileName: string
    createdAt: Date
  }>,
) =>
  service.prisma.chatAttachment.create({
    data: {
      conversationId,
      ownerUserId: userId,
      source: ChatAttachmentSource.UPLOAD,
      storageKey: `uploads/${conversationId}/${Math.random().toString(36).slice(2)}`,
      fileName: overrides?.fileName ?? 'doc.pdf',
      mimeType: 'application/pdf',
      sizeBytes: 1024,
      status: ChatAttachmentStatus.ready,
      createdAt: overrides?.createdAt,
    },
  })

// A real PDF past the page cap, so the rejection comes from the same
// page-count branch the prod incident took rather than a stubbed parser.
const manyPagePdf = async (pages: number): Promise<Buffer> => {
  const doc = new PDFDocument({ autoFirstPage: false })
  const chunks: Buffer[] = []
  doc.on('data', (chunk: Buffer) => chunks.push(chunk))
  const finished = new Promise<void>((resolve) => doc.on('end', resolve))
  for (let page = 1; page <= pages; page++) {
    doc.addPage()
    doc.text(`page ${page}`)
  }
  doc.end()
  await finished
  return Buffer.concat(chunks)
}

const mockS3 = () => {
  const s3 = service.app.get(S3Service)
  return {
    view: vi
      .spyOn(s3, 'getSignedUrlForViewing')
      .mockResolvedValue('https://s3.example/signed-url'),
    del: vi.spyOn(s3, 'deleteObject').mockResolvedValue(undefined),
  }
}

describe('attachment scope gating', () => {
  let orgSlug: string
  let header: ReturnType<typeof orgHeader>

  beforeEach(async () => {
    orgSlug = await seedOrg()
    header = orgHeader(orgSlug)
  })

  const presignBody = {
    fileName: 'test.pdf',
    mimeType: 'application/pdf',
    sizeBytes: 1024,
  }

  const routesFor = (conversationId: string) =>
    [
      ['POST', `/v1/chats/${conversationId}/attachments/presign`, presignBody],
      [
        'POST',
        `/v1/chats/${conversationId}/attachments`,
        { storageKey: 'chat-attachments/123/att-stub' },
      ],
      ['POST', `/v1/chats/${conversationId}/attachments/link`, {}],
    ] as const

  describe('chief_of_staff conversation', () => {
    it('validates link url (400 when missing)', async () => {
      const conv = await seedConversation(orgSlug)
      const res = await service.client.post(
        `/v1/chats/${conv.id}/attachments/link`,
        {},
        header,
      )
      expect(res.status).toBe(400)
    })
  })

  describe('campaign_assistant conversation', () => {
    it('presign succeeds', async () => {
      const conv = await seedConversation(orgSlug, ChatScope.campaign_assistant)
      const presignSpy = vi
        .spyOn(service.app.get(S3Service), 'createPresignedUpload')
        .mockResolvedValue({
          url: 'https://s3.example.com/upload',
          fields: { 'Content-Type': 'image/jpeg' },
        })

      const res = await service.client.post(
        `/v1/chats/${conv.id}/attachments/presign`,
        { fileName: 'photo.jpg', mimeType: 'image/jpeg', sizeBytes: 1024 },
        header,
      )
      expect(res.status).toBe(201)
      presignSpy.mockRestore()
    })

    it('finalize produces a ready attachment, which the next turn can inject', async () => {
      const conv = await seedConversation(orgSlug, ChatScope.campaign_assistant)
      const key = `chat-attachments/${service.user.id}/att-win-jpeg`
      await service.prisma.chatAttachment.create({
        data: {
          conversationId: conv.id,
          ownerUserId: service.user.id,
          source: ChatAttachmentSource.UPLOAD,
          storageKey: key,
          fileName: 'photo.jpg',
          mimeType: 'image/jpeg',
          sizeBytes: 1024,
          status: ChatAttachmentStatus.pending,
        },
      })
      const s3 = service.app.get(S3Service)
      vi.spyOn(s3, 'headObject').mockResolvedValue({ contentLength: 1024 })
      vi.spyOn(s3, 'getRangeBytes').mockResolvedValue(
        Buffer.from([0xff, 0xd8, 0xff]),
      )

      const res = await service.client.post(
        `/v1/chats/${conv.id}/attachments`,
        { storageKey: key },
        header,
      )
      expect(res.status).toBe(201)
      expect(res.data.status).toBe(ChatAttachmentStatus.ready)
    })
  })

  describe('unmapped scope (briefing_annotation)', () => {
    it('presign/finalize/link all 404', async () => {
      const conv = await seedConversation(
        orgSlug,
        ChatScope.briefing_annotation,
      )
      // A valid body for each route, so the 404 comes from the scope check
      // rather than request validation.
      const validBodies = routesFor(conv.id).map(([, path, body]) =>
        path.endsWith('/link')
          ? ([path, { url: 'https://example.com/doc' }] as const)
          : ([path, body] as const),
      )
      for (const [path, body] of validBodies) {
        const res = await service.client.post(path, body, header)
        expect(res.status, path).toBe(404)
      }
    })
  })
})

describe('presign endpoint', () => {
  let orgSlug: string
  let header: ReturnType<typeof orgHeader>
  let presignSpy: ReturnType<typeof vi.spyOn>

  beforeEach(async () => {
    orgSlug = await seedOrg()
    header = orgHeader(orgSlug)
    presignSpy = vi
      .spyOn(service.app.get(S3Service), 'createPresignedUpload')
      .mockResolvedValue({
        url: 'https://s3.example.com/upload',
        fields: { 'Content-Type': 'application/pdf' },
      })
  })

  afterEach(() => {
    presignSpy.mockRestore()
  })

  it('returns 404 when conversation does not belong to user', async () => {
    const res = await service.client.post(
      '/v1/chats/nonexistent-conv/attachments/presign',
      {
        fileName: 'test.pdf',
        mimeType: 'application/pdf',
        sizeBytes: 1024,
      },
      header,
    )
    expect(res.status).toBe(404)
  })

  it('returns 400 attachment_limit_reached when at cap', async () => {
    const conv = await seedConversation(orgSlug)
    for (let i = 0; i < 10; i++) {
      await service.prisma.chatAttachment.create({
        data: {
          conversationId: conv.id,
          ownerUserId: service.user.id,
          source: ChatAttachmentSource.UPLOAD,
          storageKey: `key-${i}`,
          fileName: `file-${i}.pdf`,
          mimeType: 'application/pdf',
          sizeBytes: 1024,
          status: ChatAttachmentStatus.ready,
        },
      })
    }
    const res = await service.client.post(
      `/v1/chats/${conv.id}/attachments/presign`,
      {
        fileName: 'new.pdf',
        mimeType: 'application/pdf',
        sizeBytes: 1024,
      },
      header,
    )
    expect(res.status).toBe(400)
    expect(JSON.stringify(res.data)).toContain('attachment_limit_reached')
  })

  it('returns presign response with uploadUrl, uploadFields, storageKey, attachmentId', async () => {
    const conv = await seedConversation(orgSlug)
    const res = await service.client.post(
      `/v1/chats/${conv.id}/attachments/presign`,
      {
        fileName: 'test.pdf',
        mimeType: 'application/pdf',
        sizeBytes: 1024,
      },
      header,
    )
    expect(res.status).toBe(201)
    expect(res.data).toMatchObject({
      uploadUrl: 'https://s3.example.com/upload',
      uploadFields: expect.objectContaining({
        'Content-Type': 'application/pdf',
      }),
      storageKey: expect.stringMatching(/^chat-attachments\//),
      attachmentId: expect.any(String),
    })
  })
})

describe('concurrent presign (serializable transaction)', () => {
  it('only one of two concurrent presigns at count=9 succeeds', async () => {
    const orgSlug = await seedOrg()
    const header = orgHeader(orgSlug)
    const conv = await seedConversation(orgSlug)
    const s3 = service.app.get(S3Service)
    const presignSpy = vi
      .spyOn(s3, 'createPresignedUpload')
      .mockResolvedValue({ url: 'https://s3.example.com/upload', fields: {} })

    for (let i = 0; i < 9; i++) {
      await service.prisma.chatAttachment.create({
        data: {
          conversationId: conv.id,
          ownerUserId: service.user.id,
          source: ChatAttachmentSource.UPLOAD,
          storageKey: `key-${i}`,
          fileName: `file-${i}.pdf`,
          mimeType: 'application/pdf',
          sizeBytes: 1024,
          status: ChatAttachmentStatus.ready,
        },
      })
    }

    const body = {
      fileName: 'race.pdf',
      mimeType: 'application/pdf',
      sizeBytes: 1024,
    }

    const [r1, r2] = await Promise.all([
      service.client.post(
        `/v1/chats/${conv.id}/attachments/presign`,
        body,
        header,
      ),
      service.client.post(
        `/v1/chats/${conv.id}/attachments/presign`,
        body,
        header,
      ),
    ])

    const statuses = [r1.status, r2.status].sort()
    expect(statuses).toEqual([201, 400])

    presignSpy.mockRestore()
  })
})

describe('finalize endpoint', () => {
  let orgSlug: string
  let header: ReturnType<typeof orgHeader>
  let s3: S3Service
  let headSpy: ReturnType<typeof vi.spyOn>
  let rangeBytesSpy: ReturnType<typeof vi.spyOn>
  let fileBytesSpy: ReturnType<typeof vi.spyOn>

  beforeEach(async () => {
    orgSlug = await seedOrg()
    header = orgHeader(orgSlug)
    s3 = service.app.get(S3Service)
    headSpy = vi
      .spyOn(s3, 'headObject')
      .mockResolvedValue({ contentLength: 1024 })
    rangeBytesSpy = vi
      .spyOn(s3, 'getRangeBytes')
      .mockResolvedValue(Buffer.from('%PDF-'))
    fileBytesSpy = vi
      .spyOn(s3, 'getFileBytes')
      .mockResolvedValue(Buffer.from('%PDF-'))
  })

  afterEach(() => {
    headSpy.mockRestore()
    rangeBytesSpy.mockRestore()
    fileBytesSpy.mockRestore()
  })

  it('returns 404 when storageKey not found', async () => {
    const conv = await seedConversation(orgSlug)
    const res = await service.client.post(
      `/v1/chats/${conv.id}/attachments`,
      { storageKey: 'nonexistent-key' },
      header,
    )
    expect(res.status).toBe(404)
  })

  it('returns 400 upload_not_received when head returns null', async () => {
    const conv = await seedConversation(orgSlug)
    const key = `chat-attachments/${service.user.id}/att-no-upload`
    await service.prisma.chatAttachment.create({
      data: {
        conversationId: conv.id,
        ownerUserId: service.user.id,
        source: ChatAttachmentSource.UPLOAD,
        storageKey: key,
        fileName: 'test.pdf',
        mimeType: 'application/pdf',
        sizeBytes: 1024,
        status: ChatAttachmentStatus.pending,
      },
    })
    headSpy.mockResolvedValue(null)
    const res = await service.client.post(
      `/v1/chats/${conv.id}/attachments`,
      { storageKey: key },
      header,
    )
    expect(res.status).toBe(400)
    expect(JSON.stringify(res.data)).toContain('upload_not_received')
  })

  it('returns 400 content_type_mismatch when magic bytes mismatch', async () => {
    const conv = await seedConversation(orgSlug)
    const key = `chat-attachments/${service.user.id}/att-mismatch`
    await service.prisma.chatAttachment.create({
      data: {
        conversationId: conv.id,
        ownerUserId: service.user.id,
        source: ChatAttachmentSource.UPLOAD,
        storageKey: key,
        fileName: 'fake.pdf',
        mimeType: 'application/pdf',
        sizeBytes: 1024,
        status: ChatAttachmentStatus.pending,
      },
    })
    rangeBytesSpy.mockResolvedValue(Buffer.from([0xff, 0xd8, 0xff]))

    const res = await service.client.post(
      `/v1/chats/${conv.id}/attachments`,
      { storageKey: key },
      header,
    )
    expect(res.status).toBe(400)
    expect(JSON.stringify(res.data)).toContain('content_type_mismatch')

    const row = await service.prisma.chatAttachment.findFirst({
      where: { storageKey: key },
    })
    expect(row?.status).toBe(ChatAttachmentStatus.failed)
    expect(row?.failureReason).toBe('content_type_mismatch')
  })

  it('returns 400 unreadable_pdf when a %PDF- file fails to parse', async () => {
    const conv = await seedConversation(orgSlug)
    const key = `chat-attachments/${service.user.id}/att-corrupt-pdf`
    await service.prisma.chatAttachment.create({
      data: {
        conversationId: conv.id,
        ownerUserId: service.user.id,
        source: ChatAttachmentSource.UPLOAD,
        storageKey: key,
        fileName: 'corrupt.pdf',
        mimeType: 'application/pdf',
        sizeBytes: 1024,
        status: ChatAttachmentStatus.pending,
      },
    })
    fileBytesSpy.mockResolvedValue(Buffer.from('%PDF-1.4 not really a pdf'))

    const res = await service.client.post(
      `/v1/chats/${conv.id}/attachments`,
      { storageKey: key },
      header,
    )
    expect(res.status).toBe(400)
    expect(JSON.stringify(res.data)).toContain('unreadable_pdf')

    const row = await service.prisma.chatAttachment.findFirst({
      where: { storageKey: key },
    })
    expect(row?.status).toBe(ChatAttachmentStatus.failed)
    expect(row?.failureReason).toBe('unreadable_pdf')
  })

  it('sets status ready for JPEG with matching magic bytes', async () => {
    const conv = await seedConversation(orgSlug)
    const key = `chat-attachments/${service.user.id}/att-jpeg`
    await service.prisma.chatAttachment.create({
      data: {
        conversationId: conv.id,
        ownerUserId: service.user.id,
        source: ChatAttachmentSource.UPLOAD,
        storageKey: key,
        fileName: 'photo.jpg',
        mimeType: 'image/jpeg',
        sizeBytes: 1024,
        status: ChatAttachmentStatus.pending,
      },
    })
    rangeBytesSpy.mockResolvedValue(Buffer.from([0xff, 0xd8, 0xff]))

    const res = await service.client.post(
      `/v1/chats/${conv.id}/attachments`,
      { storageKey: key },
      header,
    )
    expect(res.status).toBe(201)
    expect(res.data.status).toBe(ChatAttachmentStatus.ready)
  })

  // The composer offers a remove button for an attachment that is still
  // pending, and deleteAttachment takes it in any state. The delete can land
  // while finalize is still downloading and counting pages (8 s for this file
  // in prod), which used to make finalize's failure write throw P2025 and turn
  // the coded 400 into a 404 (ENG-11838).
  it('keeps the coded 400 when the row is deleted while its pages are counted', async () => {
    const conv = await seedConversation(orgSlug)
    const key = `chat-attachments/${service.user.id}/att-deleted-mid-check`
    const attachment = await service.prisma.chatAttachment.create({
      data: {
        conversationId: conv.id,
        ownerUserId: service.user.id,
        source: ChatAttachmentSource.UPLOAD,
        storageKey: key,
        fileName: 'oversize.pdf',
        mimeType: 'application/pdf',
        sizeBytes: 1024,
        status: ChatAttachmentStatus.pending,
      },
    })
    fileBytesSpy.mockImplementation(async () => {
      await service.prisma.chatAttachment.delete({
        where: { id: attachment.id },
      })
      return manyPagePdf(CHAT_ATTACHMENT_MAX_PAGES + 1)
    })

    const res = await service.client.post(
      `/v1/chats/${conv.id}/attachments`,
      { storageKey: key },
      header,
    )
    expect(res.status).toBe(400)
    expect(JSON.stringify(res.data)).toContain('too_many_pages')
  })

  it('answers 400, not a P2025 404, when the row is deleted before a ready transition', async () => {
    const conv = await seedConversation(orgSlug)
    const key = `chat-attachments/${service.user.id}/att-deleted-before-ready`
    const attachment = await service.prisma.chatAttachment.create({
      data: {
        conversationId: conv.id,
        ownerUserId: service.user.id,
        source: ChatAttachmentSource.UPLOAD,
        storageKey: key,
        fileName: 'photo.jpg',
        mimeType: 'image/jpeg',
        sizeBytes: 1024,
        status: ChatAttachmentStatus.pending,
      },
    })
    rangeBytesSpy.mockImplementation(async () => {
      await service.prisma.chatAttachment.delete({
        where: { id: attachment.id },
      })
      return Buffer.from([0xff, 0xd8, 0xff])
    })

    const res = await service.client.post(
      `/v1/chats/${conv.id}/attachments`,
      { storageKey: key },
      header,
    )
    expect(res.status).toBe(400)
    expect(JSON.stringify(res.data)).toContain('attachment_already_processed')
  })

  it('extracts a DOCX on the job, which fails one that is not a zip', async () => {
    const conv = await seedConversation(orgSlug)
    const key = `chat-attachments/${service.user.id}/att-docx`
    await service.prisma.chatAttachment.create({
      data: {
        conversationId: conv.id,
        ownerUserId: service.user.id,
        source: ChatAttachmentSource.UPLOAD,
        storageKey: key,
        fileName: 'doc.docx',
        mimeType:
          'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
        sizeBytes: 1024,
        status: ChatAttachmentStatus.pending,
      },
    })
    rangeBytesSpy.mockResolvedValue(Buffer.from('PK'))
    fileBytesSpy.mockResolvedValue(Buffer.from('PK but not a zip'))

    const res = await service.client.post(
      `/v1/chats/${conv.id}/attachments`,
      { storageKey: key },
      header,
    )
    expect(res.status).toBe(201)
    await service.jobs.settle()

    const row = await service.prisma.chatAttachment.findFirstOrThrow({
      where: { storageKey: key },
    })
    expect(row.status).toBe(ChatAttachmentStatus.failed)
    expect(row.failureReason).toBe('docx_invalid_zip_structure')
  })

  const finalizeText = async (contents: string | Error | undefined) => {
    const conv = await seedConversation(orgSlug)
    const key = `chat-attachments/${service.user.id}/att-txt`
    await service.prisma.chatAttachment.create({
      data: {
        conversationId: conv.id,
        ownerUserId: service.user.id,
        source: ChatAttachmentSource.UPLOAD,
        storageKey: key,
        fileName: 'notes.txt',
        mimeType: 'text/plain',
        sizeBytes: 12,
        status: ChatAttachmentStatus.pending,
      },
    })
    rangeBytesSpy.mockResolvedValue(Buffer.from('hello world!'))
    if (contents instanceof Error) fileBytesSpy.mockRejectedValue(contents)
    else
      fileBytesSpy.mockResolvedValue(
        contents === undefined ? undefined : Buffer.from(contents, 'utf-8'),
      )

    const res = await service.client.post(
      `/v1/chats/${conv.id}/attachments`,
      { storageKey: key },
      header,
    )
    return { res, key }
  }

  it('extracts plaintext on the job and marks the attachment ready', async () => {
    const { res, key } = await finalizeText('hello world!')
    expect(res.status).toBe(201)
    await service.jobs.settle()

    const row = await service.prisma.chatAttachment.findFirstOrThrow({
      where: { storageKey: key },
    })
    expect(row.status).toBe(ChatAttachmentStatus.ready)
    expect(row.extractedText).toBe('hello world!')
  })

  it('truncates extractedText at 200_000 bytes', async () => {
    const { key } = await finalizeText('a'.repeat(210_000))
    await service.jobs.settle()

    const row = await service.prisma.chatAttachment.findFirstOrThrow({
      where: { storageKey: key },
    })
    expect(row.status).toBe(ChatAttachmentStatus.ready)
    expect(
      Buffer.byteLength(row.extractedText ?? '', 'utf-8'),
    ).toBeLessThanOrEqual(200_000)
  })

  it('marks failed when the object is missing, without retrying', async () => {
    const { key } = await finalizeText(undefined)
    await service.jobs.settle()

    const row = await service.prisma.chatAttachment.findFirstOrThrow({
      where: { storageKey: key },
    })
    expect(row.status).toBe(ChatAttachmentStatus.failed)
    expect(row.failureReason).toBe('object_missing')
  })

  it('marks failed with extraction_failed on an unexpected error, without retrying', async () => {
    const { key } = await finalizeText(new Error('network error'))
    await service.jobs.settle()

    const row = await service.prisma.chatAttachment.findFirstOrThrow({
      where: { storageKey: key },
    })
    expect(row.status).toBe(ChatAttachmentStatus.failed)
    expect(row.failureReason).toBe('extraction_failed')
    expect(fileBytesSpy).toHaveBeenCalledOnce()
  })

  it('marks the attachment failed when the job cannot be sent', async () => {
    vi.spyOn(service.app.get(JobsService), 'send').mockRejectedValueOnce(
      new Error('pg-boss down'),
    )
    const { res, key } = await finalizeText('hello world!')
    expect(res.status).toBe(500)

    const row = await service.prisma.chatAttachment.findFirstOrThrow({
      where: { storageKey: key },
    })
    expect(row.status).toBe(ChatAttachmentStatus.failed)
    expect(row.failureReason).toBe('enqueue_failed')
  })

  it('extracts once when two finalizes race, even if the second send would fail', async () => {
    const conv = await seedConversation(orgSlug)
    const key = `chat-attachments/${service.user.id}/att-race`
    await service.prisma.chatAttachment.create({
      data: {
        conversationId: conv.id,
        ownerUserId: service.user.id,
        source: ChatAttachmentSource.UPLOAD,
        storageKey: key,
        fileName: 'notes.txt',
        mimeType: 'text/plain',
        sizeBytes: 12,
        status: ChatAttachmentStatus.pending,
      },
    })
    rangeBytesSpy.mockResolvedValue(Buffer.from('hello world!'))
    fileBytesSpy.mockResolvedValue(Buffer.from('hello world!', 'utf-8'))
    // Both requests read the row as pending before either goes on.
    let arrived = 0
    const { promise: bothArrived, resolve: release } =
      Promise.withResolvers<void>()
    headSpy.mockImplementation(async () => {
      arrived += 1
      if (arrived === 2) release()
      await bothArrived
      return { contentLength: 12 }
    })
    const jobs = service.app.get(JobsService)
    // The prototype's send, not jobs.send, which an earlier test may have
    // left spied.
    const send = JobsService.prototype.send.bind(jobs)
    let sends = 0
    const sendSpy = vi
      .spyOn(jobs, 'send')
      .mockImplementation(async (...args) => {
        sends += 1
        if (sends > 1) throw new Error('pg-boss down')
        return send(...args)
      })

    const [first, second] = await Promise.all([
      service.client.post(
        `/v1/chats/${conv.id}/attachments`,
        { storageKey: key },
        header,
      ),
      service.client.post(
        `/v1/chats/${conv.id}/attachments`,
        { storageKey: key },
        header,
      ),
    ])
    sendSpy.mockRestore()
    expect([first.status, second.status].sort()).toEqual([201, 400])
    expect(sends).toBe(1)
    await service.jobs.settle()

    const row = await service.prisma.chatAttachment.findFirstOrThrow({
      where: { storageKey: key },
    })
    expect(row.status).toBe(ChatAttachmentStatus.ready)
    expect(row.extractedText).toBe('hello world!')
    expect(fileBytesSpy).toHaveBeenCalledOnce()
  })

  it('skips an attachment that is no longer processing', async () => {
    const conv = await seedConversation(null)
    const row = await service.prisma.chatAttachment.create({
      data: {
        conversationId: conv.id,
        ownerUserId: service.user.id,
        source: ChatAttachmentSource.UPLOAD,
        storageKey: `chat-attachments/${service.user.id}/att-ready`,
        fileName: 'test.txt',
        mimeType: 'text/plain',
        sizeBytes: 10,
        status: ChatAttachmentStatus.ready,
      },
    })

    await service.app
      .get(JobsService)
      .send('extractChatAttachment', { attachmentId: row.id })
    await service.jobs.settle()

    expect(fileBytesSpy).not.toHaveBeenCalled()
  })
})

describe('GET /v1/chats/:conversationId/attachments', () => {
  let orgSlug: string
  let header: ReturnType<typeof orgHeader>

  beforeEach(async () => {
    orgSlug = await seedOrg()
    header = orgHeader(orgSlug)
  })

  it('returns attachments in createdAt order', async () => {
    const conv = await seedConversation(orgSlug)
    const t1 = new Date('2024-01-01T00:00:00Z')
    const t2 = new Date('2024-01-02T00:00:00Z')
    await seedAttachment(conv.id, service.user.id, {
      fileName: 'second.pdf',
      createdAt: t2,
    })
    await seedAttachment(conv.id, service.user.id, {
      fileName: 'first.pdf',
      createdAt: t1,
    })

    const res = await service.client.get(
      `/v1/chats/${conv.id}/attachments`,
      header,
    )

    expect(res.status).toBe(200)
    expect(res.data.attachments).toHaveLength(2)
    expect(res.data.attachments[0].fileName).toBe('first.pdf')
    expect(res.data.attachments[1].fileName).toBe('second.pdf')
  })

  it('never exposes storageKey or extractedText', async () => {
    const conv = await seedConversation(orgSlug)
    await seedAttachment(conv.id, service.user.id)

    const res = await service.client.get(
      `/v1/chats/${conv.id}/attachments`,
      header,
    )

    expect(res.status).toBe(200)
    const att = res.data.attachments[0]
    expect(att).not.toHaveProperty('storageKey')
    expect(att).not.toHaveProperty('extractedText')
  })

  it('lists attachments on a campaign_assistant conversation', async () => {
    const conv = await seedConversation(orgSlug, ChatScope.campaign_assistant)
    await seedAttachment(conv.id, service.user.id)

    const res = await service.client.get(
      `/v1/chats/${conv.id}/attachments`,
      header,
    )

    expect(res.status).toBe(200)
    expect(res.data.attachments).toHaveLength(1)
  })

  it('returns 404 for an unmapped scope (briefing_annotation)', async () => {
    const conv = await seedConversation(orgSlug, ChatScope.briefing_annotation)

    const res = await service.client.get(
      `/v1/chats/${conv.id}/attachments`,
      header,
    )

    expect(res.status).toBe(404)
  })

  it('returns 404 when the conversation belongs to a different user', async () => {
    const otherUser = await service.prisma.user.create({
      data: {
        clerkId: `other-${Math.random().toString(36).slice(2)}`,
        email: 'other-list@test.com',
      },
    })
    const conv = await seedConversation(
      orgSlug,
      ChatScope.chief_of_staff,
      otherUser.id,
    )

    const res = await service.client.get(
      `/v1/chats/${conv.id}/attachments`,
      header,
    )

    expect(res.status).toBe(404)
  })

  it('returns 404 when the conversation belongs to a different org', async () => {
    const otherOrgSlug = await seedOrg()
    const conv = await seedConversation(otherOrgSlug)
    await seedAttachment(conv.id, service.user.id)

    const res = await service.client.get(
      `/v1/chats/${conv.id}/attachments`,
      header,
    )

    expect(res.status).toBe(404)
  })
})

describe('GET /v1/chats/:conversationId/attachments/:id/download', () => {
  let orgSlug: string
  let header: ReturnType<typeof orgHeader>

  beforeEach(async () => {
    orgSlug = await seedOrg()
    header = orgHeader(orgSlug)
  })

  it('returns a presigned URL with expiry', async () => {
    const s3 = mockS3()
    const conv = await seedConversation(orgSlug)
    const att = await seedAttachment(conv.id, service.user.id)

    const res = await service.client.get(
      `/v1/chats/${conv.id}/attachments/${att.id}/download`,
      header,
    )

    expect(res.status).toBe(200)
    expect(res.data.url).toBe('https://s3.example/signed-url')
    expect(typeof res.data.expiresAt).toBe('string')
    expect(s3.view).toHaveBeenCalledWith(
      'goodparty-chat-attachments-test',
      att.storageKey,
      { expiresIn: 900 },
    )
  })

  it('returns 404 for an unknown attachment', async () => {
    const conv = await seedConversation(orgSlug)

    const res = await service.client.get(
      `/v1/chats/${conv.id}/attachments/no-such-id/download`,
      header,
    )

    expect(res.status).toBe(404)
  })

  it('returns 404 when conversation belongs to a different user', async () => {
    const otherUser = await service.prisma.user.create({
      data: {
        clerkId: `other-${Math.random().toString(36).slice(2)}`,
        email: 'other-dl@test.com',
      },
    })
    const conv = await seedConversation(
      orgSlug,
      ChatScope.chief_of_staff,
      otherUser.id,
    )
    const att = await seedAttachment(conv.id, otherUser.id)

    const res = await service.client.get(
      `/v1/chats/${conv.id}/attachments/${att.id}/download`,
      header,
    )

    expect(res.status).toBe(404)
  })
})

describe('DELETE /v1/chats/:conversationId/attachments/:id', () => {
  let orgSlug: string
  let header: ReturnType<typeof orgHeader>

  beforeEach(async () => {
    orgSlug = await seedOrg()
    header = orgHeader(orgSlug)
  })

  it('deletes the S3 object and the row, returns 204', async () => {
    const s3 = mockS3()
    const conv = await seedConversation(orgSlug)
    const att = await seedAttachment(conv.id, service.user.id)

    const res = await service.client.delete(
      `/v1/chats/${conv.id}/attachments/${att.id}`,
      header,
    )

    expect(res.status).toBe(204)
    expect(s3.del).toHaveBeenCalledWith(
      'goodparty-chat-attachments-test',
      att.storageKey,
    )
    const row = await service.prisma.chatAttachment.findUnique({
      where: { id: att.id },
    })
    expect(row).toBeNull()
  })

  it('returns 404 on a repeat delete', async () => {
    mockS3()
    const conv = await seedConversation(orgSlug)
    const att = await seedAttachment(conv.id, service.user.id)

    await service.client.delete(
      `/v1/chats/${conv.id}/attachments/${att.id}`,
      header,
    )
    const second = await service.client.delete(
      `/v1/chats/${conv.id}/attachments/${att.id}`,
      header,
    )

    expect(second.status).toBe(404)
  })

  it('still deletes the row (204) when the best-effort S3 delete fails', async () => {
    const s3 = service.app.get(S3Service)
    vi.spyOn(s3, 'deleteObject').mockRejectedValue(new Error('S3 failure'))
    const conv = await seedConversation(orgSlug)
    const att = await seedAttachment(conv.id, service.user.id)

    const res = await service.client.delete(
      `/v1/chats/${conv.id}/attachments/${att.id}`,
      header,
    )

    expect(res.status).toBe(204)
    const row = await service.prisma.chatAttachment.findUnique({
      where: { id: att.id },
    })
    expect(row).toBeNull()
  })

  it('returns 404 when conversation belongs to a different user', async () => {
    const otherUser = await service.prisma.user.create({
      data: {
        clerkId: `other-${Math.random().toString(36).slice(2)}`,
        email: 'other-del@test.com',
      },
    })
    const conv = await seedConversation(
      orgSlug,
      ChatScope.chief_of_staff,
      otherUser.id,
    )
    const att = await seedAttachment(conv.id, otherUser.id)

    const res = await service.client.delete(
      `/v1/chats/${conv.id}/attachments/${att.id}`,
      header,
    )

    expect(res.status).toBe(404)
  })
})
