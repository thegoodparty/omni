import { randomUUID } from 'node:crypto'
import { HttpStatus } from '@nestjs/common'
import { addBusinessDays, format } from 'date-fns'
import FormData from 'form-data'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { parsePriorityStatus, type Person } from '@goodparty_org/contracts'
import { PriorityFlowOutreachService } from '@/chats/general/priority-flow/services/priorityFlowOutreach.service'
import { ContactsService } from '@/contacts/services/contacts.service'
import { FeaturesService } from '@/features/services/features.service'
import { JobsService } from '@/jobs/jobs.service'
import { ASSET_DOMAIN } from '@/shared/util/appEnvironment.util'
import { useTestService } from '@/test-service'
import { S3Service } from '@/vendors/aws/services/s3.service'
import {
  OutreachStatus,
  OutreachType,
  PrioritySource,
} from '../../generated/prisma'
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

  it("refuses another office's draft", async () => {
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

    expect(send.status).toBe(HttpStatus.CONFLICT)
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

const PROPOSAL_KEY = '5d2e8f10-3a4b-4c6d-8e9f-0a1b2c3d4e5f'
const CARD_MESSAGE =
  'this is Bryan, your City Council Member. Is it the drains?\n\nReply STOP to opt out.'

// A chat card's text is saved as a draft under the card's key, so the card
// can reopen it and the assistants can read it. The draft holds the key until
// the send built from it is paid.
describe("a Serve card's text draft", () => {
  let slug: string
  let priorityId: string
  let filterId: number

  beforeEach(async () => {
    slug = `eo-card-${Date.now()}-${Math.random().toString(36).slice(2)}`
    await service.prisma.organization.create({
      data: { slug, ownerId: service.user.id },
    })
    const office = await service.prisma.electedOffice.create({
      data: { userId: service.user.id, organizationSlug: slug },
    })
    priorityId = (
      await service.prisma.priority.create({
        data: {
          electedOfficeId: office.id,
          title: 'Fix the flooding on Maple',
          description: 'The drains back up every storm.',
          source: PrioritySource.user_stated,
          status: {
            version: 3,
            steps: [
              {
                id: 'define',
                state: 'settled',
                summary: 'The drains are the problem.',
                check: {
                  state: 'asked',
                  who: 'Renters on the flood blocks',
                  question: 'Is it the drains?',
                  raised: 0,
                  offeredAt: '2026-09-30T12:00:00Z',
                },
              },
            ],
          },
        },
      })
    ).id
    filterId = (
      await service.prisma.voterFileFilter.create({
        data: { organizationSlug: slug, name: 'Flood block renters' },
      })
    ).id

    const s3 = service.app.get(S3Service)
    vi.spyOn(s3, 'uploadFile').mockResolvedValue(IMAGE_URL)
    vi.spyOn(s3, 'deleteObject').mockResolvedValue(undefined)
    vi.spyOn(
      service.app.get(FeaturesService),
      'isFeatureEnabled',
    ).mockResolvedValue(true)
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

  const headers = () => ({ headers: { 'x-organization-slug': slug } })

  const draftForm = (overrides: Record<string, string> = {}) => {
    const fields: Record<string, string> = {
      outreachType: 'text',
      name: 'Flood block renters',
      voterFileFilterId: String(filterId),
      script: CARD_MESSAGE,
      proposalKey: PROPOSAL_KEY,
      draftState: JSON.stringify({
        channel: 'text',
        priorityId,
        stepId: 'define',
        side: 'main',
      }),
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

  const saveDraft = (form = draftForm()) =>
    service.client.post('/v1/outreach/serve/drafts', form, {
      headers: { 'x-organization-slug': slug, ...form.getHeaders() },
    })

  const send = (sourceDraftOutreachId: number) =>
    service.client.post(
      '/v1/outreach/serve/sms',
      {
        name: 'Flood block renters',
        message: CARD_MESSAGE,
        imageUrl: 'https://assets.test/send.png',
        scheduledLocalDate: format(
          addBusinessDays(new Date(), 5),
          'yyyy-MM-dd',
        ),
        voterFileFilterId: filterId,
        sourceDraftOutreachId,
      },
      headers(),
    )

  it('saves under the key with the card context, and again in place', async () => {
    const first = await saveDraft()
    expect(first.status).toBe(HttpStatus.CREATED)
    const second = await saveDraft(draftForm({ name: 'Renamed' }))
    expect(second.status).toBe(HttpStatus.CREATED)
    expect(second.data.id).toBe(first.data.id)

    expect(
      await service.prisma.outreach.findUniqueOrThrow({
        where: { id: first.data.id },
      }),
    ).toMatchObject({
      name: 'Renamed',
      status: OutreachStatus.draft,
      outreachType: OutreachType.text,
      proposalKey: PROPOSAL_KEY,
      draftState: { channel: 'text', priorityId, stepId: 'define' },
    })
  })

  it('opens by key from the card while the card still reads unsent', async () => {
    const draft = await saveDraft()

    const opened = await service.client.get(
      `/v1/outreach/by-proposal-key/${PROPOSAL_KEY}/draft`,
      headers(),
    )
    expect(opened.status).toBe(HttpStatus.OK)
    expect(opened.data).toMatchObject({
      id: draft.data.id,
      proposalKey: PROPOSAL_KEY,
    })
    const sent = await service.client.get(
      `/v1/outreach/by-proposal-key/${PROPOSAL_KEY}`,
      headers(),
    )
    expect(sent.status).toBe(HttpStatus.NOT_FOUND)
  })

  it('refuses card context with no key', async () => {
    const form = new FormData()
    form.append('outreachType', 'text')
    form.append('name', 'Flood block renters')
    form.append('voterFileFilterId', String(filterId))
    form.append('script', CARD_MESSAGE)
    form.append('draftState', JSON.stringify({ channel: 'text', priorityId }))
    form.append('file', Buffer.from('fake-image-bytes'), {
      filename: 'image.png',
      contentType: 'image/png',
    })

    const res = await saveDraft(form)

    expect(res.status).toBe(HttpStatus.BAD_REQUEST)
  })

  it("links the send to the draft's priority and hands it the key once paid", async () => {
    const draft = await saveDraft()
    const created = await send(draft.data.id)
    expect(created.status).toBe(HttpStatus.CREATED)
    expect(
      await service.prisma.outreach.findUniqueOrThrow({
        where: { id: created.data.outreachId },
      }),
    ).toMatchObject({
      proposalKey: null,
      priorityId,
      priorityStepId: 'define',
      priorityCheckSide: 'main',
    })

    await service.app
      .get(OutreachServeSmsPurchaseHandlerService)
      .executePostPurchase('cs_test_card', {
        outreachId: String(created.data.outreachId),
        organizationSlug: slug,
      })

    expect(
      await service.prisma.outreach.findUnique({
        where: { id: draft.data.id },
      }),
    ).toBeNull()
    const paid = await service.client.get(
      `/v1/outreach/by-proposal-key/${PROPOSAL_KEY}`,
      headers(),
    )
    expect(paid.status).toBe(HttpStatus.OK)
    expect(paid.data.id).toBe(created.data.outreachId)
    const check = parsePriorityStatus(
      (
        await service.prisma.priority.findUniqueOrThrow({
          where: { id: priorityId },
        })
      ).status,
    ).steps.find((step) => step.id === 'define')?.check
    expect(check).toMatchObject({
      state: 'out',
      sentProposalKey: PROPOSAL_KEY,
    })
  })

  const pay = (outreachId: number) =>
    service.app
      .get(OutreachServeSmsPurchaseHandlerService)
      .executePostPurchase('cs_test_card', {
        outreachId: String(outreachId),
        organizationSlug: slug,
      })

  const sendKeyed = () =>
    service.client.post(
      '/v1/outreach/serve/sms',
      {
        name: 'Flood block renters',
        message: CARD_MESSAGE,
        imageUrl: 'https://assets.test/send.png',
        scheduledLocalDate: format(
          addBusinessDays(new Date(), 5),
          'yyyy-MM-dd',
        ),
        voterFileFilterId: filterId,
        proposalKey: PROPOSAL_KEY,
        priorityId,
        stepId: 'define',
        side: 'main',
      },
      headers(),
    )

  it('refuses a stale send once a keyed send replaced its draft and was paid', async () => {
    const draft = await saveDraft()
    const keyed = await sendKeyed()
    expect(keyed.status).toBe(HttpStatus.CREATED)
    await pay(keyed.data.outreachId)

    expect((await send(draft.data.id)).status).toBe(HttpStatus.CONFLICT)
  })

  it('keeps the card on a stale send made after the replace', async () => {
    const draft = await saveDraft()
    const keyed = await sendKeyed()
    const stale = await send(draft.data.id)
    expect(stale.status).toBe(HttpStatus.CREATED)
    expect(
      await service.prisma.outreach.findUniqueOrThrow({
        where: { id: stale.data.outreachId },
      }),
    ).toMatchObject({ cardProposalKey: PROPOSAL_KEY, priorityId })

    await pay(stale.data.outreachId)
    await expect(pay(keyed.data.outreachId)).rejects.toThrow('already went out')
    const card = await service.client.get(
      `/v1/outreach/by-proposal-key/${PROPOSAL_KEY}`,
      headers(),
    )
    expect(card.data.id).toBe(stale.data.outreachId)
  })

  it('sends a stale tab in two rounds with the card it inherits', async () => {
    vi.spyOn(service.app.get(ContactsService), 'countWithin').mockResolvedValue(
      30,
    )
    const draft = await saveDraft()
    await sendKeyed()

    const stale = await service.client.post(
      '/v1/outreach/serve/sms',
      {
        name: 'Flood block renters',
        message: CARD_MESSAGE,
        imageUrl: 'https://assets.test/send.png',
        scheduledLocalDate: format(
          addBusinessDays(new Date(), 5),
          'yyyy-MM-dd',
        ),
        voterFileFilterId: filterId,
        sourceDraftOutreachId: draft.data.id,
        roundTwoSize: 25,
      },
      headers(),
    )

    expect(stale.status).toBe(HttpStatus.CREATED)
  })

  describe('two sends of one card paid at once', () => {
    // The trigger holds each claim's write open, so the second payment
    // reaches its sibling check while the first is uncommitted. Without the
    // per-card lock both read no booked sibling and both go out.
    beforeEach(async () => {
      await service.prisma.$executeRawUnsafe(`
        CREATE OR REPLACE FUNCTION test_slow_outreach_claim() RETURNS trigger AS $$
        BEGIN PERFORM pg_sleep(0.3); RETURN NEW; END;
        $$ LANGUAGE plpgsql
      `)
      await service.prisma.$executeRawUnsafe(`
        CREATE TRIGGER test_slow_outreach_claim
        BEFORE UPDATE OF status ON outreach
        FOR EACH ROW EXECUTE FUNCTION test_slow_outreach_claim()
      `)
    })
    afterEach(async () => {
      await service.prisma.$executeRawUnsafe(
        'DROP TRIGGER IF EXISTS test_slow_outreach_claim ON outreach',
      )
    })

    it('sends one and cancels the other', async () => {
      const draft = await saveDraft()
      const keyed = await sendKeyed()
      const stale = await send(draft.data.id)
      const ids = [keyed.data.outreachId, stale.data.outreachId]

      const results = await Promise.allSettled(ids.map((id) => pay(id)))

      expect(results.filter((r) => r.status === 'rejected')).toHaveLength(1)
      const rows = await service.prisma.outreach.findMany({
        where: { id: { in: ids } },
      })
      const sent = rows.filter((r) => r.status === OutreachStatus.pending)
      expect(sent).toHaveLength(1)
      expect(
        rows.find((r) => r.status === OutreachStatus.canceled),
      ).toMatchObject({ canceledBy: 'source_draft_already_sent' })
      expect(sent[0]?.proposalKey).toBe(PROPOSAL_KEY)
    })
  })

  it('lists the card drafts for the assistants, by priority', async () => {
    const draft = await saveDraft()
    const outreach = service.app.get(PriorityFlowOutreachService)

    const mine = await outreach.cardDrafts(
      { organizationSlug: slug, priorityId },
      'America/Los_Angeles',
    )
    expect(mine).toEqual([
      expect.objectContaining({
        draftId: draft.data.id,
        name: 'Flood block renters',
      }),
    ])
    expect(
      await outreach.cardDrafts(
        { organizationSlug: slug, priorityId: randomUUID() },
        'America/Los_Angeles',
      ),
    ).toEqual([])
  })
})

describe('the civic panel invite draft', () => {
  const INVITE_BODY =
    'Hi {{firstName}}, this is Mayor Post. I want to hear from you.'
  const inviteForm = (overrides: Record<string, string> = {}) => {
    const fields: Record<string, string> = {
      outreachType: 'text',
      name: 'Civic panel invite',
      script: INVITE_BODY,
      draftState: JSON.stringify({ channel: 'managed_invite' }),
      ...overrides,
    }
    const form = new FormData()
    for (const [key, value] of Object.entries(fields)) form.append(key, value)
    return form
  }
  const readInvite = () =>
    service.client.get('/v1/outreach/serve/drafts/managed-invite', {
      headers: { 'x-organization-slug': slug },
    })

  it('reads null before anything is saved', async () => {
    const res = await readInvite()

    expect(res.status).toBe(HttpStatus.OK)
    expect(res.data).toEqual({ draft: null })
  })

  it('saves with no list or image, and saving again updates the one row', async () => {
    const first = await postDraft(inviteForm())
    const second = await postDraft(
      inviteForm({
        script: `${INVITE_BODY} Thanks.`,
        plannedSendAt: '2026-12-20T15:00:00.000Z',
      }),
    )

    expect(first.status).toBe(HttpStatus.CREATED)
    expect(second.data.id).toBe(first.data.id)
    expect(uploadFile).not.toHaveBeenCalled()
    const res = await readInvite()
    expect(res.data.draft).toMatchObject({
      id: first.data.id,
      status: OutreachStatus.draft,
      name: 'Civic panel invite',
      script: `${INVITE_BODY} Thanks.`,
      imageUrl: null,
      voterFileFilterId: null,
      draftState: { channel: 'managed_invite' },
    })
    expect(res.data.draft.plannedSendAt).toBe('2026-12-20T15:00:00.000Z')
  })

  it('keeps one row when first saves race', async () => {
    const results = await Promise.all(
      Array.from({ length: 4 }, () => postDraft(inviteForm())),
    )

    expect(results.map((r) => r.status)).toEqual(
      Array(4).fill(HttpStatus.CREATED),
    )
    expect(new Set(results.map((r) => r.data.id)).size).toBe(1)
    expect(
      await service.prisma.outreach.count({
        where: {
          organizationSlug: slug,
          draftState: { path: ['channel'], equals: 'managed_invite' },
        },
      }),
    ).toBe(1)
  })

  it('updates in place through its id', async () => {
    const created = await postDraft(inviteForm())
    const form = inviteForm({ script: 'New words' })

    const res = await service.client.put(
      `/v1/outreach/serve/drafts/${created.data.id}`,
      form,
      { headers: { 'x-organization-slug': slug, ...form.getHeaders() } },
    )

    expect(res.status).toBe(HttpStatus.OK)
    expect(res.data.script).toBe('New words')
    expect(res.data.draftState).toEqual({ channel: 'managed_invite' })
  })

  it.each<Record<string, string>>([
    { voterFileFilterId: '41' },
    { plannedRecipientCount: '5000' },
  ])('refuses a list or count on an update: %o', async (extra) => {
    const created = await postDraft(inviteForm())
    const form = inviteForm(extra)

    const res = await service.client.put(
      `/v1/outreach/serve/drafts/${created.data.id}`,
      form,
      {
        headers: { 'x-organization-slug': slug, ...form.getHeaders() },
        validateStatus: () => true,
      },
    )

    expect(res.status).toBe(HttpStatus.BAD_REQUEST)
  })

  it('never turns an ordinary text draft into the invite', async () => {
    const text = await postDraft(textForm())
    const form = inviteForm()

    const res = await service.client.put(
      `/v1/outreach/serve/drafts/${text.data.id}`,
      form,
      {
        headers: { 'x-organization-slug': slug, ...form.getHeaders() },
        validateStatus: () => true,
      },
    )

    expect(res.status).toBe(HttpStatus.NOT_FOUND)
  })

  it('is behind the civic panel rollout, not texting', async () => {
    isFeatureEnabled.mockImplementation(
      async ({ feature }: { feature: string }) =>
        feature === 'serve-citizen-panels',
    )

    const saved = await postDraft(inviteForm())
    expect(saved.status).toBe(HttpStatus.CREATED)

    isFeatureEnabled.mockResolvedValue(false)
    const res = await service.client.get(
      '/v1/outreach/serve/drafts/managed-invite',
      {
        headers: { 'x-organization-slug': slug },
        validateStatus: () => true,
      },
    )
    expect(res.status).toBe(HttpStatus.NOT_FOUND)
  })
})
