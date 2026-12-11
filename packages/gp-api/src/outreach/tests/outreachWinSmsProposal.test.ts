import { HttpStatus } from '@nestjs/common'
import FormData from 'form-data'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AreaCodeFromZipService } from '@/ai/util/areaCodeFromZip.util'
import { CampaignTcrComplianceService } from '@/campaigns/tcrCompliance/services/campaignTcrCompliance.service'
import { CrmCampaignsService } from '@/campaigns/services/crmCampaigns.service'
import { useTestService } from '@/test-service'
import { OutreachService } from '../services/outreach.service'
import { OutreachDraftService } from '../services/outreachDraft.service'
import { S3Service } from '@/vendors/aws/services/s3.service'
import { GooglePlacesService } from '@/vendors/google/services/google-places.service'
import { PeerlyP2pJobService } from '@/vendors/peerly/services/peerlyP2pJob.service'
import { SlackService } from '@/vendors/slack/services/slack.service'
import { Campaign, OutreachStatus, OutreachType } from '../../generated/prisma'
import { OutreachPeerlyAgentService } from '@/outreach/services/outreachPeerlyAgent.service'

const service = useTestService()

const PROPOSAL_KEY = '6f1d2c3b-8a4e-4b5f-9c7d-1e2f3a4b5c6d'

const SCRIPT =
  'Hello {first_name}, this is Johnny Goodparty. Vote for me. ' +
  'Paid for by Friends of Johnny. Reply STOP to opt out.'

// The Campaign Manager's card opens Win's text flow, whose draft carries the
// card's key from checkout on. Only a paid text reads as the card sent.
describe('a Win text carrying a proposal key', () => {
  let campaign: Campaign
  let orgSlug: string

  beforeEach(async () => {
    vi.spyOn(service.app.get(SlackService), 'message').mockImplementation(
      vi.fn().mockResolvedValue('ok'),
    )
    vi.spyOn(
      service.app.get(PeerlyP2pJobService),
      'createPeerlyP2pJob',
    ).mockResolvedValue('peerly-job-abc-123')
    // Agent resolution is OutreachPeerlyAgentService's own test.
    vi.spyOn(
      service.app.get(OutreachPeerlyAgentService),
      'agentIdsForCampaign',
    ).mockResolvedValue([])
    vi.spyOn(
      service.app.get(CampaignTcrComplianceService),
      'findFirstOrThrow',
    ).mockImplementation(
      vi.fn().mockResolvedValue({
        id: 'tcr-1',
        campaignId: 999,
        peerlyIdentityId: '11538886',
        status: 'approved',
      }),
    )
    vi.spyOn(
      service.app.get(CrmCampaignsService),
      'getCrmCompanyOwnerName',
    ).mockResolvedValue('Test PA')
    vi.spyOn(
      service.app.get(GooglePlacesService),
      'getAddressByPlaceId',
    ).mockImplementation(vi.fn().mockResolvedValue({ predictions: [] }))
    vi.spyOn(
      service.app.get(AreaCodeFromZipService),
      'getAreaCodeFromZip',
    ).mockResolvedValue(['512'])
    vi.spyOn(service.app.get(S3Service), 'uploadFile').mockResolvedValue(
      'https://test-bucket.s3/fake-image.png',
    )

    orgSlug = `campaign-proposal-${Date.now()}`
    await service.prisma.organization.create({
      data: { slug: orgSlug, ownerId: service.user.id, positionId: 'pos-1' },
    })
    campaign = await service.prisma.campaign.create({
      data: {
        id: 999,
        organizationSlug: orgSlug,
        userId: service.user.id,
        slug: 'jane-doe',
        isPro: true,
        details: { state: 'TX', zip: '78634' },
        data: { hubspotId: 'hub-1' },
      },
    })
    await service.prisma.peerlyPhoneList.create({
      data: {
        organizationSlug: orgSlug,
        campaignId: campaign.id,
        token: 'phone-list-token',
        peerlyListId: 3180213,
      },
    })
  })

  const headers = (slug = orgSlug) => ({ 'x-organization-slug': slug })

  const submitDraft = (
    overrides: {
      proposalKey?: string
      draftOutreachId?: number
      sourceDraftOutreachId?: number
      script?: string
    } = {},
  ) => {
    const form = new FormData()
    form.append('campaignId', String(campaign.id))
    form.append('outreachType', OutreachType.p2p)
    form.append('status', OutreachStatus.pending)
    form.append('script', overrides.script ?? SCRIPT)
    form.append('phoneListId', '3180213')
    form.append('date', new Date(Date.now() + 7 * 86400_000).toISOString())
    form.append('draft', 'true')
    form.append('textCount', '200')
    if (overrides.proposalKey) form.append('proposalKey', overrides.proposalKey)
    if (overrides.draftOutreachId) {
      form.append('draftOutreachId', String(overrides.draftOutreachId))
    }
    if (overrides.sourceDraftOutreachId) {
      form.append(
        'sourceDraftOutreachId',
        String(overrides.sourceDraftOutreachId),
      )
    }
    form.append('file', Buffer.from('fake-image-bytes'), {
      filename: 'image.png',
      contentType: 'image/png',
    })
    return service.client.post('/v1/outreach', form, {
      headers: { ...headers(), ...form.getHeaders() },
      validateStatus: () => true,
    })
  }

  const probe = (slug = orgSlug) =>
    service.client.get(`/v1/outreach/by-proposal-key/${PROPOSAL_KEY}`, {
      headers: headers(slug),
      validateStatus: () => true,
    })

  it('persists the key on the unpaid draft, which reads as not sent', async () => {
    const res = await submitDraft({ proposalKey: PROPOSAL_KEY })

    expect(res.status).toBe(HttpStatus.CREATED)
    const row = await service.prisma.outreach.findUniqueOrThrow({
      where: { proposalKey: PROPOSAL_KEY },
    })
    expect(row.campaignId).toBe(campaign.id)
    expect(row.status).toBe(OutreachStatus.pending_payment)
    expect((await probe()).status).toBe(HttpStatus.NOT_FOUND)
  })

  it('moves the key to a fresh draft when an unpaid one holds it', async () => {
    const first = await submitDraft({ proposalKey: PROPOSAL_KEY })
    const second = await submitDraft({ proposalKey: PROPOSAL_KEY })

    expect(second.status).toBe(HttpStatus.CREATED)
    const holder = await service.prisma.outreach.findUniqueOrThrow({
      where: { proposalKey: PROPOSAL_KEY },
    })
    expect(holder.id).not.toBe((first.data as { id: number }).id)
    expect(holder.id).toBe((second.data as { id: number }).id)
    expect(
      await service.prisma.outreach.count({
        where: { campaignId: campaign.id },
      }),
    ).toBe(2)
  })

  it('reads as sent once paid, and refuses the key again', async () => {
    await submitDraft({ proposalKey: PROPOSAL_KEY })
    await service.prisma.outreach.update({
      where: { proposalKey: PROPOSAL_KEY },
      data: { status: OutreachStatus.pending },
    })

    const found = await probe()
    expect(found.status).toBe(HttpStatus.OK)
    expect((found.data as { campaignId: number }).campaignId).toBe(campaign.id)

    const again = await submitDraft({ proposalKey: PROPOSAL_KEY })
    expect(again.status).toBe(HttpStatus.CONFLICT)
    expect(JSON.stringify(again.data)).toContain(
      'This proposal has already been sent',
    )
  })

  // A card's saved draft holds the key; the send built from it carries none,
  // and payment moves the key over before the draft is deleted.
  it("hands the key from the card's draft to the send it paid for", async () => {
    const saved = await service.prisma.outreach.create({
      data: {
        campaignId: campaign.id,
        organizationSlug: orgSlug,
        outreachType: OutreachType.p2p,
        status: OutreachStatus.draft,
        proposalKey: PROPOSAL_KEY,
      },
    })
    const send = await submitDraft({ sourceDraftOutreachId: saved.id })
    expect(send.status).toBe(HttpStatus.CREATED)
    const sendId = (send.data as { id: number }).id
    expect((await probe()).status).toBe(HttpStatus.NOT_FOUND)
    vi.spyOn(
      service.app.get(S3Service),
      'getFileBytesWithContentType',
    ).mockResolvedValue({
      bytes: Buffer.from('fake-image-bytes'),
      contentType: 'image/png',
    })

    await service.app
      .get(OutreachService)
      .finalizeOutreachPurchase(sendId, campaign.id)

    expect(
      await service.prisma.outreach.findUnique({ where: { id: saved.id } }),
    ).toBeNull()
    const found = await probe()
    expect(found.status).toBe(HttpStatus.OK)
    expect((found.data as { id: number }).id).toBe(sendId)
  })

  describe('two sends from one card draft', () => {
    const saveCardDraft = () =>
      service.prisma.outreach.create({
        data: {
          campaignId: campaign.id,
          organizationSlug: orgSlug,
          outreachType: OutreachType.p2p,
          status: OutreachStatus.draft,
          proposalKey: PROPOSAL_KEY,
        },
      })
    const finalize = (id: number) =>
      service.app.get(OutreachService).finalizeOutreachPurchase(id, campaign.id)

    beforeEach(() => {
      vi.spyOn(
        service.app.get(S3Service),
        'getFileBytesWithContentType',
      ).mockResolvedValue({
        bytes: Buffer.from('fake-image-bytes'),
        contentType: 'image/png',
      })
    })

    it('refuses the card draft converted in place once a send from it was paid', async () => {
      const saved = await saveCardDraft()
      const send = await submitDraft({ sourceDraftOutreachId: saved.id })
      const converted = await submitDraft({
        draftOutreachId: saved.id,
        script: `${SCRIPT} Edited in the other tab.`,
      })
      expect(converted.status).toBe(HttpStatus.CREATED)

      await finalize((send.data as { id: number }).id)

      expect(await finalize(saved.id)).toBe('duplicate_refused')
    })

    it('refuses a send from a tab on the card draft after it was converted and paid', async () => {
      const saved = await saveCardDraft()
      await submitDraft({ draftOutreachId: saved.id })
      await service.prisma.outreach.update({
        where: { id: saved.id },
        data: { status: OutreachStatus.pending },
      })

      const stale = await submitDraft({ sourceDraftOutreachId: saved.id })

      expect(stale.status).toBe(HttpStatus.CONFLICT)
    })

    it('refuses a send from a draft that is gone with nothing naming it', async () => {
      const saved = await saveCardDraft()
      await service.prisma.outreach.delete({ where: { id: saved.id } })

      const stale = await submitDraft({ sourceDraftOutreachId: saved.id })

      expect(stale.status).toBe(HttpStatus.CONFLICT)
    })

    it('leaves the card with the work after a send that later failed', async () => {
      const saved = await saveCardDraft()
      const send = await submitDraft({ sourceDraftOutreachId: saved.id })
      const sendId = (send.data as { id: number }).id
      await finalize(sendId)
      await service.prisma.outreach.update({
        where: { id: sendId },
        data: { status: OutreachStatus.failed, proposalKey: null },
      })
      const again = await saveCardDraft()

      await service.app.get(OutreachDraftService).takeCardKey(sendId)

      expect(
        await service.prisma.outreach.findUnique({ where: { id: again.id } }),
      ).toMatchObject({ proposalKey: PROPOSAL_KEY })
    })

    it('refuses a hub draft converted in place once a send from it was paid', async () => {
      const saved = await service.prisma.outreach.create({
        data: {
          campaignId: campaign.id,
          organizationSlug: orgSlug,
          outreachType: OutreachType.p2p,
          status: OutreachStatus.draft,
        },
      })
      const send = await submitDraft({ sourceDraftOutreachId: saved.id })
      await submitDraft({ draftOutreachId: saved.id })

      await finalize((send.data as { id: number }).id)

      expect(await finalize(saved.id)).toBe('duplicate_refused')
    })

    describe('paid at once', () => {
      // The trigger holds each claim's write open, so the second payment
      // reaches its sibling check while the first is uncommitted. Without
      // the per-card lock both read no booked sibling and both book.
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

      it('books one send of the card and refuses the other', async () => {
        const saved = await saveCardDraft()
        const ids = [
          await submitDraft({ proposalKey: PROPOSAL_KEY }),
          await submitDraft({
            sourceDraftOutreachId: saved.id,
            script: `${SCRIPT} Edited in the other tab.`,
          }),
        ].map((res) => (res.data as { id: number }).id)

        const results = await Promise.all(ids.map((id) => finalize(id)))

        expect(results.filter((r) => r === 'duplicate_refused')).toHaveLength(1)
        const rows = await service.prisma.outreach.findMany({
          where: { id: { in: ids } },
        })
        expect(
          rows.find((r) => r.status === OutreachStatus.canceled),
        ).toMatchObject({ projectId: null })
        expect(
          rows.filter((r) => r.status !== OutreachStatus.canceled),
        ).toHaveLength(1)
      })
    })

    it('refuses the second one paid, even with its words edited', async () => {
      const saved = await saveCardDraft()
      const first = await submitDraft({ sourceDraftOutreachId: saved.id })
      const second = await submitDraft({
        sourceDraftOutreachId: saved.id,
        script: `${SCRIPT} Edited in the other tab.`,
      })
      const secondId = (second.data as { id: number }).id

      await finalize((first.data as { id: number }).id)
      expect(await finalize(secondId)).toBe('duplicate_refused')

      expect(
        await service.prisma.outreach.findUniqueOrThrow({
          where: { id: secondId },
        }),
      ).toMatchObject({ status: OutreachStatus.canceled, projectId: null })
    })

    it('refuses a send from a tab still naming the draft once it went out', async () => {
      const saved = await saveCardDraft()
      const first = await submitDraft({ sourceDraftOutreachId: saved.id })
      await finalize((first.data as { id: number }).id)

      const stale = await submitDraft({ sourceDraftOutreachId: saved.id })

      expect(stale.status).toBe(HttpStatus.CONFLICT)
    })

    it('refuses a stale send once a keyed send replaced its draft and was paid', async () => {
      const saved = await saveCardDraft()
      const keyed = await submitDraft({ proposalKey: PROPOSAL_KEY })
      await finalize((keyed.data as { id: number }).id)

      const stale = await submitDraft({ sourceDraftOutreachId: saved.id })

      expect(stale.status).toBe(HttpStatus.CONFLICT)
    })

    describe('a stale tab and a keyed send that replaced its draft', () => {
      const createStale = (sourceDraftOutreachId: number) =>
        submitDraft({
          sourceDraftOutreachId,
          script: `${SCRIPT} Edited in the other tab.`,
        })
      const idOf = (res: { data: unknown }) => (res.data as { id: number }).id

      it('keeps the card on a stale send made after the replace', async () => {
        const saved = await saveCardDraft()
        const keyed = await submitDraft({ proposalKey: PROPOSAL_KEY })
        const stale = await createStale(saved.id)
        expect(stale.status).toBe(HttpStatus.CREATED)

        await finalize(idOf(keyed))
        expect(await finalize(idOf(stale))).toBe('duplicate_refused')
      })

      it('refuses the stale send paid second', async () => {
        const saved = await saveCardDraft()
        const stale = await createStale(saved.id)
        const keyed = await submitDraft({ proposalKey: PROPOSAL_KEY })

        await finalize(idOf(keyed))
        expect(await finalize(idOf(stale))).toBe('duplicate_refused')
      })

      it('hands the key to the stale send paid first', async () => {
        const saved = await saveCardDraft()
        const stale = await createStale(saved.id)
        const keyed = await submitDraft({ proposalKey: PROPOSAL_KEY })

        await finalize(idOf(stale))

        expect((await probe()).data).toMatchObject({ id: idOf(stale) })
        expect(await finalize(idOf(keyed))).toBe('duplicate_refused')
      })
    })

    it('finishes the key hand-off on a redelivery after it failed', async () => {
      const saved = await saveCardDraft()
      const send = await submitDraft({ sourceDraftOutreachId: saved.id })
      const sendId = (send.data as { id: number }).id
      vi.spyOn(
        service.app.get(OutreachDraftService),
        'takeCardKey',
      ).mockRejectedValueOnce(new Error('connection reset'))

      await expect(finalize(sendId)).rejects.toThrow('connection reset')
      await finalize(sendId)

      expect(
        await service.prisma.outreach.findUnique({ where: { id: saved.id } }),
      ).toBeNull()
      expect((await probe()).data).toMatchObject({ id: sendId })
    })
  })

  it('reads a build-mode draft under the key as not sent', async () => {
    await service.prisma.outreach.create({
      data: {
        campaignId: campaign.id,
        organizationSlug: orgSlug,
        outreachType: OutreachType.p2p,
        status: OutreachStatus.draft,
        proposalKey: PROPOSAL_KEY,
      },
    })

    expect((await probe()).status).toBe(HttpStatus.NOT_FOUND)
  })

  it("replaces the card's saved draft with the fresh draft, leaving no keyless draft behind", async () => {
    const saved = await service.prisma.outreach.create({
      data: {
        campaignId: campaign.id,
        organizationSlug: orgSlug,
        outreachType: OutreachType.p2p,
        status: OutreachStatus.draft,
        proposalKey: PROPOSAL_KEY,
      },
    })

    const res = await submitDraft({ proposalKey: PROPOSAL_KEY })

    expect(res.status).toBe(HttpStatus.CREATED)
    const rows = await service.prisma.outreach.findMany({
      where: { campaignId: campaign.id },
    })
    expect(rows.map((row) => row.id)).not.toContain(saved.id)
    expect(
      rows.filter((row) => row.status === OutreachStatus.draft),
    ).toHaveLength(0)
    const holder = await service.prisma.outreach.findUniqueOrThrow({
      where: { proposalKey: PROPOSAL_KEY },
    })
    expect(holder.id).toBe((res.data as { id: number }).id)
  })

  it('lets a text that never went out be started again from the card', async () => {
    await submitDraft({ proposalKey: PROPOSAL_KEY })
    await service.prisma.outreach.update({
      where: { proposalKey: PROPOSAL_KEY },
      data: { status: OutreachStatus.canceled },
    })

    expect((await probe()).status).toBe(HttpStatus.NOT_FOUND)

    const again = await submitDraft({ proposalKey: PROPOSAL_KEY })
    expect(again.status).toBe(HttpStatus.CREATED)
    const holder = await service.prisma.outreach.findUniqueOrThrow({
      where: { proposalKey: PROPOSAL_KEY },
    })
    expect(holder.id).toBe((again.data as { id: number }).id)
  })

  it("refuses a key another organization's outreach holds", async () => {
    const otherSlug = `eo-proposal-other-${Date.now()}`
    await service.prisma.organization.create({
      data: { slug: otherSlug, ownerId: service.user.id },
    })
    await service.prisma.outreach.create({
      data: {
        campaignId: null,
        organizationSlug: otherSlug,
        outreachType: OutreachType.text,
        status: OutreachStatus.pending_payment,
        proposalKey: PROPOSAL_KEY,
      },
    })

    const res = await submitDraft({ proposalKey: PROPOSAL_KEY })

    expect(res.status).toBe(HttpStatus.CONFLICT)
    expect(JSON.stringify(res.data)).toContain('Proposal key is already in use')
    expect(
      await service.prisma.outreach.count({
        where: { campaignId: campaign.id },
      }),
    ).toBe(0)
  })

  it('refuses a key on a resume', async () => {
    const res = await submitDraft({
      proposalKey: PROPOSAL_KEY,
      draftOutreachId: 1,
    })

    expect(res.status).toBe(HttpStatus.BAD_REQUEST)
  })
})
