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

const PROPOSAL_KEY = '5d2e8f10-3a4b-4c6d-8e9f-0a1b2c3d4e5f'
const IMAGE_URL = `https://${ASSET_DOMAIN}/serve-text/office/draft/image.png`
const MESSAGE =
  'this is Bryan, your City Council Member. Is it the drains?\n\nReply STOP to opt out.'

const person = (n: number): Person =>
  ({
    id: randomUUID(),
    firstName: 'Jane',
    lastName: `Renter ${n}`,
    cellPhone: `30755502${String(n).padStart(2, '0')}`,
    address: { line1: `${n} Main St` },
  }) as Person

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
      script: MESSAGE,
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
        message: MESSAGE,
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
    form.append('script', MESSAGE)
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
        message: MESSAGE,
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
        message: MESSAGE,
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
