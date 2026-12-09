import { randomUUID } from 'node:crypto'
import { HttpStatus } from '@nestjs/common'
import { addBusinessDays, format } from 'date-fns'
import FormData from 'form-data'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { Person } from '@goodparty_org/contracts'
import { ContactsService } from '@/contacts/services/contacts.service'
import { FeaturesService } from '@/features/services/features.service'
import { JobsService } from '@/jobs/jobs.service'
import { ASSET_DOMAIN } from '@/shared/util/appEnvironment.util'
import { useTestService } from '@/test-service'
import { S3Service } from '@/vendors/aws/services/s3.service'
import { OutreachStatus, OutreachType } from '../../generated/prisma'
import { OutreachServeSmsPurchaseHandlerService } from '../services/outreachServeSmsPurchase.service'

const service = useTestService()

const IMAGE_URL = `https://${ASSET_DOMAIN}/serve-text/office/draft/image.png`
const MESSAGE =
  'this is Bryan, your City Council Member. Join us Saturday.\n\nReply STOP to opt out.'

const uploadFile = vi.fn()
const deleteObject = vi.fn()
const isFeatureEnabled = vi.fn()

const person = (n: number): Person =>
  ({
    id: randomUUID(),
    firstName: 'Jane',
    lastName: `Neighbor ${n}`,
    cellPhone: `30755501${String(n).padStart(2, '0')}`,
    address: { line1: `${n} Main St` },
  }) as Person

let slug: string
let filterId: number

beforeEach(async () => {
  slug = `eo-text-${Date.now()}-${Math.random().toString(36).slice(2)}`
  await service.prisma.organization.create({
    data: { slug, ownerId: service.user.id },
  })
  await service.prisma.electedOffice.create({
    data: { userId: service.user.id, organizationSlug: slug },
  })
  filterId = (
    await service.prisma.voterFileFilter.create({
      data: { organizationSlug: slug, name: 'Main St neighbors' },
    })
  ).id

  const s3 = service.app.get(S3Service)
  uploadFile.mockResolvedValue(IMAGE_URL)
  deleteObject.mockResolvedValue(undefined)
  vi.spyOn(s3, 'uploadFile').mockImplementation(uploadFile)
  vi.spyOn(s3, 'deleteObject').mockImplementation(deleteObject)
  isFeatureEnabled.mockResolvedValue(true)
  vi.spyOn(
    service.app.get(FeaturesService),
    'isFeatureEnabled',
  ).mockImplementation(isFeatureEnabled)
  vi.spyOn(
    service.app.get(ContactsService),
    'findContactsForFilter',
  ).mockResolvedValue({
    people: Array.from({ length: 30 }, (_, n) => person(n)),
    pagination: {
      totalResults: 30,
      currentPage: 1,
      pageSize: 1000,
      totalPages: 1,
      hasNextPage: false,
      hasPreviousPage: false,
    },
  })
  vi.spyOn(service.app.get(JobsService), 'sendMany').mockResolvedValue([])
})

const textForm = (overrides: Record<string, string> = {}) => {
  const fields: Record<string, string> = {
    outreachType: 'text',
    name: 'Saturday cleanup',
    voterFileFilterId: String(filterId),
    script: MESSAGE,
    plannedRecipientCount: '30',
    ...overrides,
  }
  const form = new FormData()
  for (const [key, value] of Object.entries(fields)) form.append(key, value)
  form.append('file', Buffer.from('fake-image-bytes'), {
    filename: 'image.png',
    contentType: 'image/png',
  })
  return form
}

const postDraft = (form: FormData, path = '/v1/outreach/serve/drafts') =>
  service.client.post(path, form, {
    headers: { 'x-organization-slug': slug, ...form.getHeaders() },
  })

const createSend = (body: Record<string, unknown>) =>
  service.client.post(
    '/v1/outreach/serve/sms',
    {
      name: 'Saturday cleanup',
      message: MESSAGE,
      imageUrl: 'https://assets.test/send.png',
      scheduledLocalDate: format(addBusinessDays(new Date(), 5), 'yyyy-MM-dd'),
      voterFileFilterId: filterId,
      ...body,
    },
    { headers: { 'x-organization-slug': slug } },
  )

const pay = (outreachId: number) =>
  service.app
    .get(OutreachServeSmsPurchaseHandlerService)
    .executePostPurchase('cs_test_text', {
      outreachId: String(outreachId),
      organizationSlug: slug,
    })

describe('Serve text drafts', () => {
  it('saves an office text as a draft with its image and nothing the send prices from', async () => {
    const res = await postDraft(textForm())

    expect(res.status).toBe(HttpStatus.CREATED)
    expect(uploadFile.mock.calls[0]?.[2]).toMatch(
      new RegExp(`^serve-text/${slug}/draft/`),
    )
    const row = await service.prisma.outreach.findUniqueOrThrow({
      where: { id: res.data.id },
    })
    expect(row).toMatchObject({
      campaignId: null,
      organizationSlug: slug,
      outreachType: OutreachType.text,
      status: OutreachStatus.draft,
      script: MESSAGE,
      message: MESSAGE,
      imageUrl: IMAGE_URL,
      voterFileFilterId: filterId,
      plannedRecipientCount: 30,
      textCount: null,
      scheduledLocalDate: null,
    })
  })

  it('updates the draft and keeps its image when none rides along', async () => {
    const created = await postDraft(textForm())
    const form = new FormData()
    form.append('outreachType', 'text')
    form.append('name', 'Renamed')
    form.append('voterFileFilterId', String(filterId))
    form.append('script', MESSAGE)

    const res = await service.client.put(
      `/v1/outreach/serve/drafts/${created.data.id}`,
      form,
      { headers: { 'x-organization-slug': slug, ...form.getHeaders() } },
    )

    expect(res.status).toBe(HttpStatus.OK)
    expect(
      await service.prisma.outreach.findUniqueOrThrow({
        where: { id: created.data.id },
      }),
    ).toMatchObject({ name: 'Renamed', imageUrl: IMAGE_URL })
  })

  it('swaps in a new image and deletes the one it replaced', async () => {
    const created = await postDraft(textForm())
    const newUrl = `https://${ASSET_DOMAIN}/serve-text/office/draft/new.png`
    uploadFile.mockResolvedValueOnce(newUrl)
    const form = textForm({ name: 'Renamed' })

    const res = await service.client.put(
      `/v1/outreach/serve/drafts/${created.data.id}`,
      form,
      { headers: { 'x-organization-slug': slug, ...form.getHeaders() } },
    )

    expect(res.status).toBe(HttpStatus.OK)
    expect(
      await service.prisma.outreach.findUniqueOrThrow({
        where: { id: created.data.id },
      }),
    ).toMatchObject({ imageUrl: newUrl })
    expect(deleteObject).toHaveBeenCalledWith(
      ASSET_DOMAIN,
      'serve-text/office/draft/image.png',
    )
  })

  it('deletes the new upload when the draft can no longer be saved', async () => {
    const created = await postDraft(textForm())
    await service.prisma.outreach.update({
      where: { id: created.data.id },
      data: { status: OutreachStatus.pending_payment },
    })
    const newUrl = `https://${ASSET_DOMAIN}/serve-text/office/draft/new.png`
    uploadFile.mockResolvedValueOnce(newUrl)
    deleteObject.mockClear()
    const form = textForm()

    const res = await service.client.put(
      `/v1/outreach/serve/drafts/${created.data.id}`,
      form,
      { headers: { 'x-organization-slug': slug, ...form.getHeaders() } },
    )

    expect(res.status).toBe(HttpStatus.CONFLICT)
    expect(deleteObject).toHaveBeenCalledWith(
      ASSET_DOMAIN,
      expect.stringMatching(new RegExp(`^serve-text/${slug}/draft/`)),
    )
  })

  it('is behind the Serve texting rollout', async () => {
    isFeatureEnabled.mockResolvedValue(false)

    const res = await postDraft(textForm())

    expect(res.status).toBe(HttpStatus.NOT_FOUND)
    expect(uploadFile).not.toHaveBeenCalled()
  })

  it('is refused on the campaign drafts route', async () => {
    await service.prisma.campaign.create({
      data: {
        organizationSlug: slug,
        userId: service.user.id,
        slug,
        isPro: true,
        details: {},
        data: {},
      },
    })

    const res = await postDraft(textForm(), '/v1/outreach/drafts')

    expect(res.status).toBe(HttpStatus.BAD_REQUEST)
    expect(JSON.stringify(res.data)).toContain('Texting drafts here are p2p')
    expect(
      await service.prisma.outreach.count({
        where: { outreachType: OutreachType.text, status: 'draft' },
      }),
    ).toBe(0)
  })

  it('deletes through the Serve route, image and all', async () => {
    const created = await postDraft(textForm())

    const res = await service.client.delete(
      `/v1/outreach/serve/drafts/${created.data.id}`,
      { headers: { 'x-organization-slug': slug } },
    )

    expect(res.status).toBe(HttpStatus.NO_CONTENT)
    expect(
      await service.prisma.outreach.findUnique({
        where: { id: created.data.id },
      }),
    ).toBeNull()
    expect(deleteObject).toHaveBeenCalledWith(
      ASSET_DOMAIN,
      'serve-text/office/draft/image.png',
    )
  })

  it('keeps the draft through an unpaid checkout and deletes it once paid', async () => {
    const draft = await postDraft(textForm())
    const send = await createSend({ sourceDraftOutreachId: draft.data.id })
    expect(send.status).toBe(HttpStatus.CREATED)
    expect(
      await service.prisma.outreach.findUniqueOrThrow({
        where: { id: send.data.outreachId },
      }),
    ).toMatchObject({ sourceDraftOutreachId: draft.data.id })
    expect(
      await service.prisma.outreach.findUnique({
        where: { id: draft.data.id },
      }),
    ).not.toBeNull()

    await pay(send.data.outreachId)

    expect(
      await service.prisma.outreach.findUnique({
        where: { id: draft.data.id },
      }),
    ).toBeNull()
  })

  it('refuses checkout for a second send from a draft already paid for', async () => {
    const draft = await postDraft(textForm())
    const first = await createSend({ sourceDraftOutreachId: draft.data.id })
    const second = await createSend({ sourceDraftOutreachId: draft.data.id })
    await pay(first.data.outreachId)

    await expect(
      service.app.get(OutreachServeSmsPurchaseHandlerService).validatePurchase({
        outreachId: String(second.data.outreachId),
        organizationSlug: slug,
      }),
    ).rejects.toThrow('already went out')
  })

  it('cancels a second send from one draft paid after the first', async () => {
    const draft = await postDraft(textForm())
    const first = await createSend({ sourceDraftOutreachId: draft.data.id })
    const second = await createSend({ sourceDraftOutreachId: draft.data.id })
    await pay(first.data.outreachId)

    await expect(pay(second.data.outreachId)).rejects.toThrow(
      'already went out',
    )
    expect(
      await service.prisma.outreach.findUniqueOrThrow({
        where: { id: second.data.outreachId },
      }),
    ).toMatchObject({
      status: OutreachStatus.canceled,
      canceledBy: 'source_draft_already_sent',
    })
    expect(
      await service.prisma.outreach.findUniqueOrThrow({
        where: { id: first.data.outreachId },
      }),
    ).toMatchObject({ status: OutreachStatus.pending })
  })

  it('refuses a send from a tab still naming the draft once it went out', async () => {
    const draft = await postDraft(textForm())
    const first = await createSend({ sourceDraftOutreachId: draft.data.id })
    await pay(first.data.outreachId)

    const stale = await createSend({ sourceDraftOutreachId: draft.data.id })

    expect(stale.status).toBe(HttpStatus.CONFLICT)
  })

  it('deletes the draft on a redelivered payment too', async () => {
    const draft = await postDraft(textForm())
    const send = await createSend({ sourceDraftOutreachId: draft.data.id })
    await service.prisma.outreach.update({
      where: { id: send.data.outreachId },
      data: { status: OutreachStatus.pending },
    })

    await pay(send.data.outreachId)

    expect(
      await service.prisma.outreach.findUnique({
        where: { id: draft.data.id },
      }),
    ).toBeNull()
  })

  it("links no other office's draft", async () => {
    const other = `eo-other-${Date.now()}`
    await service.prisma.organization.create({
      data: { slug: other, ownerId: service.user.id },
    })
    const foreign = await service.prisma.outreach.create({
      data: {
        campaignId: null,
        organizationSlug: other,
        outreachType: OutreachType.text,
        status: OutreachStatus.draft,
        name: 'Not yours',
      },
    })

    const send = await createSend({ sourceDraftOutreachId: foreign.id })
    await pay(send.data.outreachId)

    expect(
      await service.prisma.outreach.findUniqueOrThrow({
        where: { id: send.data.outreachId },
      }),
    ).toMatchObject({ sourceDraftOutreachId: null })
    expect(
      await service.prisma.outreach.findUnique({ where: { id: foreign.id } }),
    ).not.toBeNull()
  })

  it.each([
    ['a card', { proposalKey: '0b9f5c2e-6d1a-4c3b-8e7f-2a1d4c6b8e90' }],
    ['a report back', { reportBackForOutreachId: 2 }],
  ])('refuses a source draft on %s', async (_label, extra) => {
    const res = await createSend({ sourceDraftOutreachId: 1, ...extra })

    expect(res.status).toBe(HttpStatus.BAD_REQUEST)
    expect(JSON.stringify(res.data)).toContain(
      'sourceDraftOutreachId is not accepted',
    )
  })
})
