/**
 * Integration tests for the merged outreach flow.
 *
 * Contract under test:
 *   - A single `POST /v1/outreach` produces a Slack notification, an Outreach DB
 *     row, a Peerly job (for p2p), an incremented textCampaignCount, and a
 *     queued HubSpot campaign sync job.
 *   - Failures during create (invalid input, Peerly failure, etc.) ALSO fire a
 *     Slack notification — distinct template, no counter increment, no HubSpot.
 *   - Slack delivery itself failing must not change the HTTP response.
 *
 * Out of scope:
 *   - Stripe / promo / payment ordering — separate ticket.
 */

import { BadRequestException } from '@nestjs/common'
import FormData from 'form-data'
import { useTestService } from '@/test-service'
import { CrmCampaignsService } from '@/campaigns/services/crmCampaigns.service'
import { CampaignTcrComplianceService } from '@/campaigns/tcrCompliance/services/campaignTcrCompliance.service'
import { SlackService } from '@/vendors/slack/services/slack.service'
import { SlackChannel } from '@/vendors/slack/slackService.types'
import { PeerlyP2pJobService } from '@/vendors/peerly/services/peerlyP2pJob.service'
import { GooglePlacesService } from '@/vendors/google/services/google-places.service'
import { AreaCodeFromZipService } from '@/ai/util/areaCodeFromZip.util'
import { S3Service } from '@/vendors/aws/services/s3.service'
import { Campaign, OutreachStatus, OutreachType } from '../../generated/prisma'
import { OutreachDraftService } from '../services/outreachDraft.service'
import { OutreachService } from '../services/outreach.service'
import { OutreachPurchaseHandlerService } from '../services/outreachPurchase.service'
import { format, addDays, parseISO } from 'date-fns'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { FeaturesService } from '@/features/services/features.service'
import {
  WIN_SMS_AUTO_APPROVE_FLAG,
  WIN_SMS_AUTO_REVIEW_FLAG,
} from '@/shared/util/winSmsHold.util'
import { P2P_SCRIPT_MAX_LENGTH } from '@goodparty_org/contracts'
import { firstOrThrow } from 'src/shared/test-utils/arrays.util'
import { OutreachPeerlyAgentService } from '@/outreach/services/outreachPeerlyAgent.service'

// Mirror the production env gate. Tests don't set OTEL_SERVICE_ENVIRONMENT so
// this resolves to botDev; only the prod deploy resolves to botPolitics.
const EXPECTED_CHANNEL =
  process.env.OTEL_SERVICE_ENVIRONMENT === 'prod'
    ? SlackChannel.botPolitics
    : SlackChannel.botDev

const service = useTestService()

// -- Mocks for I/O boundaries (Slack, Peerly, HubSpot, Google Places, area codes, S3) ---

const slackMessage = vi.fn().mockResolvedValue('ok')
const peerlyCreatePeerlyP2pJob = vi.fn()
const tcrFindFirstOrThrow = vi.fn()
const crmScheduleCampaignTrack = vi.fn()
const crmGetCrmCompanyOwnerName = vi.fn().mockResolvedValue('Test PA')
const placesGetAddressByPlaceId = vi.fn().mockResolvedValue({ predictions: [] })
const areaCodeFromZip = vi.fn().mockResolvedValue(['512'])
const filesUploadFile = vi
  .fn()
  .mockResolvedValue('https://test-bucket.s3/fake-image.png')

let campaign: Campaign
let orgSlug: string

beforeEach(async () => {
  // -- Spy on services after the app is booted ------------------------------------------

  const slackSvc = service.app.get(SlackService)
  vi.spyOn(slackSvc, 'message').mockImplementation(slackMessage)

  const peerlySvc = service.app.get(PeerlyP2pJobService)
  vi.spyOn(peerlySvc, 'createPeerlyP2pJob').mockImplementation(
    peerlyCreatePeerlyP2pJob,
  )
  // Agent resolution is OutreachPeerlyAgentService's own test.
  vi.spyOn(
    service.app.get(OutreachPeerlyAgentService),
    'agentIdsForCampaign',
  ).mockResolvedValue([])

  const tcrSvc = service.app.get(CampaignTcrComplianceService)
  vi.spyOn(tcrSvc, 'findFirstOrThrow').mockImplementation(tcrFindFirstOrThrow)

  const crmSvc = service.app.get(CrmCampaignsService)
  vi.spyOn(crmSvc, 'scheduleCampaignTrack').mockImplementation(
    crmScheduleCampaignTrack,
  )
  vi.spyOn(crmSvc, 'getCrmCompanyOwnerName').mockImplementation(
    crmGetCrmCompanyOwnerName,
  )

  const placesSvc = service.app.get(GooglePlacesService)
  vi.spyOn(placesSvc, 'getAddressByPlaceId').mockImplementation(
    placesGetAddressByPlaceId,
  )

  const areaCodeSvc = service.app.get(AreaCodeFromZipService)
  vi.spyOn(areaCodeSvc, 'getAreaCodeFromZip').mockImplementation(
    areaCodeFromZip,
  )

  const s3Svc = service.app.get(S3Service)
  vi.spyOn(s3Svc, 'uploadFile').mockImplementation(filesUploadFile)

  // -- Default success-shaped mock returns. Override per-test as needed. --------------

  peerlyCreatePeerlyP2pJob.mockResolvedValue('peerly-job-abc-123')
  tcrFindFirstOrThrow.mockResolvedValue({
    id: 'tcr-1',
    campaignId: 999,
    peerlyIdentityId: '11538886',
    status: 'approved',
  })

  // -- DB fixtures: org + campaign --------------------------------------------------

  const campaignId = 999
  orgSlug = `campaign-${campaignId}`

  await service.prisma.organization.create({
    data: { slug: orgSlug, ownerId: service.user.id, positionId: 'pos-1' },
  })

  campaign = await service.prisma.campaign.create({
    data: {
      id: campaignId,
      organizationSlug: orgSlug,
      userId: service.user.id,
      slug: 'jane-doe',
      // Texting is Pro-only, so a campaign that can reach this route is Pro.
      isPro: true,
      details: { state: 'TX', zip: '78634' },
      data: { hubspotId: 'hub-1' },
    },
  })

  // Every p2p create names a Peerly list, and the create and the purchase
  // both resolve it against this campaign's own uploads.
  await service.prisma.peerlyPhoneList.create({
    data: {
      organizationSlug: orgSlug,
      campaignId,
      token: 'phone-list-token',
      peerlyListId: 3180213,
    },
  })
})

// -- Helpers --------------------------------------------------------------------------

const orgHeaders = () => ({ headers: { 'x-organization-slug': orgSlug } })

interface SubmitOpts {
  outreachType: OutreachType
  status?: OutreachStatus
  script?: string
  date?: string
  scheduledLocalTime?: string
  imageMime?: string
  phoneListId?: number
  voterFileFilterId?: number
  audienceRequest?: string
  draft?: boolean
  draftOutreachId?: number
  sourceDraftOutreachId?: number
  textCount?: number
  billableTextCount?: number
  campaignPlanDueDate?: string
  aiDraft?: string
}

/**
 * Submit an outreach via the API. Today this calls two endpoints; after the refactor
 * it calls one. UPDATE THIS HELPER as part of the refactor — the assertions below
 * stay unchanged.
 */
async function submitOutreach(opts: SubmitOpts) {
  const form = new FormData()
  form.append('campaignId', String(campaign.id))
  form.append('outreachType', opts.outreachType)
  form.append('status', opts.status ?? OutreachStatus.pending)
  if (opts.date) form.append('date', opts.date)
  if (opts.scheduledLocalTime) {
    form.append('scheduledLocalTime', opts.scheduledLocalTime)
  }
  if (opts.script) form.append('script', opts.script)
  if (opts.phoneListId) form.append('phoneListId', String(opts.phoneListId))
  if (opts.voterFileFilterId) {
    form.append('voterFileFilterId', String(opts.voterFileFilterId))
  }
  if (opts.audienceRequest) form.append('audienceRequest', opts.audienceRequest)
  if (opts.draft !== undefined) form.append('draft', String(opts.draft))
  if (opts.draftOutreachId !== undefined) {
    form.append('draftOutreachId', String(opts.draftOutreachId))
  }
  if (opts.sourceDraftOutreachId !== undefined) {
    form.append('sourceDraftOutreachId', String(opts.sourceDraftOutreachId))
  }
  if (opts.textCount !== undefined) {
    form.append('textCount', String(opts.textCount))
  }
  if (opts.billableTextCount !== undefined) {
    form.append('billableTextCount', String(opts.billableTextCount))
  }
  if (opts.campaignPlanDueDate) {
    form.append('campaignPlanDueDate', opts.campaignPlanDueDate)
  }
  if (opts.aiDraft) form.append('aiDraft', opts.aiDraft)

  // Required image for p2p / text per controller validation.
  if (
    opts.outreachType === OutreachType.p2p ||
    opts.outreachType === OutreachType.text
  ) {
    form.append('file', Buffer.from('fake-image-bytes'), {
      filename: 'image.png',
      contentType: opts.imageMime ?? 'image/png',
    })
  }

  return service.client.post('/v1/outreach', form, {
    ...orgHeaders(),
    headers: {
      ...orgHeaders().headers,
      ...form.getHeaders(),
    },
  })
}

// -- Outcome assertions ---------------------------------------------------------------

interface SuccessOutcomeOpts {
  outreachType: OutreachType
  expectPeerlyJobLink: boolean
  expectedTextCountAfter: number
}

async function assertSuccessfulOutreach(opts: SuccessOutcomeOpts) {
  // Exactly one Slack message, on the right channel, with the success template.
  expect(slackMessage).toHaveBeenCalledTimes(1)
  const [blocks, channel] = firstOrThrow(slackMessage.mock.calls)
  expect(channel).toBe(EXPECTED_CHANNEL)

  const blob = JSON.stringify(blocks)
  expect(blob).toContain('Campaign Schedule Request')
  if (opts.expectPeerlyJobLink) {
    expect(blob).toContain('peerly.com')
  } else {
    expect(blob).not.toContain('peerly.com')
  }

  // Outreach row committed to DB.
  const outreachRows = await service.prisma.outreach.findMany({
    where: { campaignId: campaign.id },
  })
  expect(outreachRows.length).toBe(1)
  expect(outreachRows[0]?.outreachType).toBe(opts.outreachType)
  expect(outreachRows[0]?.organizationSlug).toBe(orgSlug)
  if (opts.outreachType === OutreachType.p2p) {
    expect(outreachRows[0]?.projectId).toBeTruthy()
  }

  // textCampaignCount incremented.
  const refreshed = await service.prisma.campaign.findUniqueOrThrow({
    where: { id: campaign.id },
  })

  expect(
    (refreshed.data as { textCampaignCount?: number })?.textCampaignCount,
  ).toBe(opts.expectedTextCountAfter)

  // HubSpot sync queued (the campaign save never waits on the CRM, ENG-11842).
  expect(crmScheduleCampaignTrack).toHaveBeenCalledWith(campaign.id)

  // Segment-derived VoterOutreachActivity writes are retired (ENG-10731):
  // a successful launch must not write to the deprecated model.
  const activityRows = await service.prisma.voterOutreachActivity.findMany({
    where: { campaignId: campaign.id },
  })
  expect(activityRows).toHaveLength(0)
}

interface FailureOutcomeOpts {
  expectedFailureStepLabel: string
  expectNoOutreachRow: boolean
}

async function assertFailedOutreach(opts: FailureOutcomeOpts) {
  // Exactly one Slack message, on the same channel, with the FAILURE template.
  expect(slackMessage).toHaveBeenCalledTimes(1)
  const [blocks, channel] = firstOrThrow(slackMessage.mock.calls)
  expect(channel).toBe(EXPECTED_CHANNEL)

  const blob = JSON.stringify(blocks)
  expect(blob).toContain('FAILED')
  expect(blob).toContain(opts.expectedFailureStepLabel)

  // No outreach row (or rolled back).
  if (opts.expectNoOutreachRow) {
    const outreachRows = await service.prisma.outreach.findMany({
      where: { campaignId: campaign.id },
    })
    expect(outreachRows.length).toBe(0)
  }

  // Counter unchanged, HubSpot not called.
  const refreshed = await service.prisma.campaign.findUniqueOrThrow({
    where: { id: campaign.id },
  })

  expect(
    (refreshed.data as { textCampaignCount?: number })?.textCampaignCount ?? 0,
  ).toBe(0)
  expect(crmScheduleCampaignTrack).not.toHaveBeenCalled()
}

// -- Tests ----------------------------------------------------------------------------

describe('Outreach submission flow — single API call contract', () => {
  describe('success cases', () => {
    it('text submission produces 1 success Slack WITHOUT peerly link', async () => {
      const res = await submitOutreach({
        outreachType: OutreachType.text,
        script:
          'Hello {first_name}, this is Johnny Goodparty. Vote for me. Paid for by Friends of Johnny. Reply STOP to opt out.',
        date: new Date(Date.now() + 7 * 86400_000).toISOString(),
      })

      expect(res.status).toBe(201)
      await assertSuccessfulOutreach({
        outreachType: OutreachType.text,
        expectPeerlyJobLink: false,
        expectedTextCountAfter: 1,
      })
    })

    it('robocall submission produces 1 success Slack WITHOUT peerly link', async () => {
      const res = await submitOutreach({
        outreachType: OutreachType.robocall,
        script: 'Vote for me.',
        date: new Date(Date.now() + 7 * 86400_000).toISOString(),
      })

      expect(res.status).toBe(201)
      await assertSuccessfulOutreach({
        outreachType: OutreachType.robocall,
        expectPeerlyJobLink: false,
        expectedTextCountAfter: 1,
      })
    })
  })

  describe('failure cases — Slack still fires', () => {
    it('a non-compliant script is rejected at scheduling', async () => {
      const res = await submitOutreach({
        outreachType: OutreachType.p2p,
        script: 'Vote for me. Reply STOP to opt out.',
        phoneListId: 3180213,
        date: new Date(Date.now() + 7 * 86400_000).toISOString(),
        draft: true,
      })
      expect(res.status).toBe(400)
      expect(JSON.stringify(res.data)).toContain(
        'does not meet texting compliance standards',
      )
      const outreachRows = await service.prisma.outreach.findMany({
        where: { campaignId: campaign.id },
      })
      expect(outreachRows.length).toBe(0)
    })

    // Peerly refuses this word only at job creation, which runs after
    // payment (ENG-11310). The draft must not be created, so no checkout can
    // start for it.
    it('a script with a word Peerly refuses is rejected before checkout', async () => {
      const res = await submitOutreach({
        outreachType: OutreachType.p2p,
        script:
          'Hello {first_name}, this is Johnny Goodparty. I fought for survivors of sexual assault. Paid for by Friends of Johnny. Reply STOP to opt out.',
        phoneListId: 3180213,
        date: new Date(Date.now() + 7 * 86400_000).toISOString(),
        draft: true,
      })
      expect(res.status).toBe(400)
      expect(JSON.stringify(res.data)).toContain('remove \\"sexual\\"')
      const outreachRows = await service.prisma.outreach.findMany({
        where: { campaignId: campaign.id },
      })
      expect(outreachRows.length).toBe(0)
    })

    it('invalid image MIME (HEIC) → 400, no DB row, FAILURE Slack with step=validation', async () => {
      const res = await submitOutreach({
        outreachType: OutreachType.p2p,
        script:
          'Hello {first_name}, this is Johnny Goodparty. Vote for me. Paid for by Friends of Johnny. Reply STOP to opt out.',
        phoneListId: 3180213,
        date: new Date(Date.now() + 7 * 86400_000).toISOString(),
        imageMime: 'image/heic',
        draft: true,
      })

      expect(res.status).toBe(400)
      await assertFailedOutreach({
        expectedFailureStepLabel: 'validation',
        expectNoOutreachRow: true,
      })
    })

    it('p2p script over the MMS limit → 400, no Peerly call, no DB row', async () => {
      const res = await submitOutreach({
        outreachType: OutreachType.p2p,
        script: 'x'.repeat(P2P_SCRIPT_MAX_LENGTH + 1),
        phoneListId: 3180213,
        date: new Date(Date.now() + 7 * 86400_000).toISOString(),
        draft: true,
      })

      expect(res.status).toBe(400)
      expect(peerlyCreatePeerlyP2pJob).not.toHaveBeenCalled()
      const outreachRows = await service.prisma.outreach.findMany({
        where: { campaignId: campaign.id },
      })
      expect(outreachRows.length).toBe(0)
    })

    it('TCR compliance lookup fails → FAILURE Slack with step=tcrLookup', async () => {
      tcrFindFirstOrThrow.mockRejectedValueOnce(
        new Error('TCR record not found'),
      )

      const res = await submitOutreach({
        outreachType: OutreachType.p2p,
        script:
          'Hello {first_name}, this is Johnny Goodparty. Vote for me. Paid for by Friends of Johnny. Reply STOP to opt out.',
        phoneListId: 3180213,
        date: new Date(Date.now() + 7 * 86400_000).toISOString(),
        draft: true,
      })

      expect([400, 500, 502]).toContain(res.status)
      await assertFailedOutreach({
        expectedFailureStepLabel: 'tcrLookup',
        expectNoOutreachRow: true,
      })
    })
  })

  describe('resilience', () => {
    it('Slack webhook itself fails → response is unaffected, server logs error', async () => {
      slackMessage.mockRejectedValueOnce(new Error('slack 5xx'))

      const res = await submitOutreach({
        outreachType: OutreachType.text,
        script:
          'Hello {first_name}, this is Johnny Goodparty. Vote for me. Paid for by Friends of Johnny. Reply STOP to opt out.',
        date: new Date(Date.now() + 7 * 86400_000).toISOString(),
      })

      // Even though Slack failed, the outreach itself succeeded.
      expect(res.status).toBe(201)

      // The DB row should still be committed.
      const rows = await service.prisma.outreach.findMany({
        where: { campaignId: campaign.id },
      })
      expect(rows.length).toBe(1)
    })
  })

  describe('draft-first purchase flow', () => {
    const draftScript =
      'Hello {first_name}, this is Johnny Goodparty. Vote for me. ' +
      'Paid for by Friends of Johnny. Reply STOP to opt out.'

    const submitDraft = () =>
      submitOutreach({
        outreachType: OutreachType.p2p,
        script: draftScript,
        phoneListId: 3180213,
        date: new Date(Date.now() + 7 * 86400_000).toISOString(),
        draft: true,
        textCount: 5200,
        billableTextCount: 200,
        campaignPlanDueDate: '2026-04-19',
      })

    const createDraftRow = async () => {
      const res = await submitDraft()
      expect(res.status).toBe(201)
      return firstOrThrow(
        await service.prisma.outreach.findMany({
          where: { campaignId: campaign.id },
        }),
      )
    }

    const mockDraftImageInS3 = () => {
      const s3Svc = service.app.get(S3Service)
      vi.spyOn(s3Svc, 'getFileBytesWithContentType').mockResolvedValue({
        bytes: Buffer.from('fake-image-bytes'),
        contentType: 'image/png',
      })
    }

    it('draft create persists a pending_payment row with no Peerly job or Slack', async () => {
      const res = await submitOutreach({
        outreachType: OutreachType.p2p,
        script:
          'Hello {first_name}, this is Johnny Goodparty. ' +
          'Paid for by Friends of Johnny. Reply STOP to opt out.',
        phoneListId: 3180213,
        date: new Date(Date.now() + 7 * 86400_000).toISOString(),
        draft: true,
        textCount: 5200,
        billableTextCount: 200,
        campaignPlanDueDate: '2026-04-19',
      })
      expect(res.status).toBe(201)

      const row = firstOrThrow(
        await service.prisma.outreach.findMany({
          where: { campaignId: campaign.id },
        }),
      )
      expect(row.status).toBe(OutreachStatus.pending_payment)
      // Stamped at the initial insert, not deferred to finalize.
      expect(row.organizationSlug).toBe(orgSlug)
      expect(row.identityId).toBe('11538886')
      expect(row.script).toBe(
        'Hello {first_name}, this is Johnny Goodparty. ' +
          'Paid for by Friends of Johnny. Reply STOP to opt out.',
      )
      expect(row.textCount).toBe(5200)
      expect(row.billableTextCount).toBe(200)
      expect(row.campaignPlanDueDate).toBe('2026-04-19')
      expect(row.projectId).toBeNull()

      expect(peerlyCreatePeerlyP2pJob).not.toHaveBeenCalled()
      expect(slackMessage).not.toHaveBeenCalled()

      // Unpaid drafts are hidden from the listing; the draft is the only row.
      const list = await service.client.get('/v1/outreach', orgHeaders())
      expect(list.status).toBe(404)
    })

    it('persists the chosen wall-clock send time on the draft row', async () => {
      const res = await submitOutreach({
        outreachType: OutreachType.p2p,
        script: draftScript,
        phoneListId: 3180213,
        date: new Date(Date.now() + 7 * 86400_000).toISOString(),
        scheduledLocalTime: '18:00',
        draft: true,
      })
      expect(res.status).toBe(201)

      const row = firstOrThrow(
        await service.prisma.outreach.findMany({
          where: { campaignId: campaign.id },
        }),
      )
      expect(row.scheduledLocalTime).toBe('18:00')
    })

    it('stores the AI draft beside the message it was edited into', async () => {
      const aiDraft = 'Hi {first_name}, the AI wrote this.\r\nLine two.'
      const res = await submitOutreach({
        outreachType: OutreachType.p2p,
        script: draftScript,
        phoneListId: 3180213,
        date: new Date(Date.now() + 7 * 86400_000).toISOString(),
        aiDraft,
        draft: true,
      })
      expect(res.status).toBe(201)

      const row = firstOrThrow(
        await service.prisma.outreach.findMany({
          where: { campaignId: campaign.id },
        }),
      )
      expect(row.aiDraft).toBe('Hi {first_name}, the AI wrote this.\nLine two.')
    })

    // An evening Pacific send is already the next day in UTC; the name
    // (Peerly's job title, gp-admin's Campaign column) must carry the day
    // the candidate picked, not the server's (Danielle Mead, 2026-10-05:
    // titled 10/06 for an Oct 5 7 PM PDT text).
    const sendDay = format(addDays(new Date(), 10), 'yyyy-MM-dd')

    it('names the row for the candidate-local send day, not the UTC day', async () => {
      const res = await submitOutreach({
        outreachType: OutreachType.p2p,
        script: draftScript,
        phoneListId: 3180213,
        date: `${sendDay}T19:00:00-07:00`,
        scheduledLocalTime: '19:00',
        draft: true,
      })
      expect(res.status).toBe(201)

      const row = firstOrThrow(
        await service.prisma.outreach.findMany({
          where: { campaignId: campaign.id },
        }),
      )
      expect(row.name).toBe(
        `jane-doe - ${format(parseISO(sendDay), 'MM/dd/yyyy')}`,
      )
      expect(row.scheduledLocalDate).toBe(sendDay)
    })

    describe('lead time floor', () => {
      const hoursOut = (hours: number) =>
        new Date(Date.now() + hours * 3600_000).toISOString()
      const submitAt = (hours: number) =>
        submitOutreach({
          outreachType: OutreachType.p2p,
          script: draftScript,
          phoneListId: 3180213,
          date: hoursOut(hours),
          draft: true,
        })
      const setFlags = (
        { review, approve }: { review: boolean; approve: boolean },
        ownerId?: number,
      ) =>
        vi
          .spyOn(service.app.get(FeaturesService), 'isFeatureEnabled')
          .mockImplementation(async ({ feature, user }) => {
            if (ownerId !== undefined && user !== ownerId) return false
            return (
              (review && feature === WIN_SMS_AUTO_REVIEW_FLAG) ||
              (approve && feature === WIN_SMS_AUTO_APPROVE_FLAG)
            )
          })

      it('both flags on: 23h out is a 400 and 25h out is created', async () => {
        setFlags({ review: true, approve: true })

        expect((await submitAt(23)).status).toBe(400)
        expect((await submitAt(25)).status).toBe(201)
      })

      it('both flags off: 30h out is a 400 and 49h out is created', async () => {
        setFlags({ review: false, approve: false })

        expect((await submitAt(30)).status).toBe(400)
        expect((await submitAt(49)).status).toBe(201)
      })

      it.each([
        { review: true, approve: false },
        { review: false, approve: true },
      ])('only one flag on (%o): 30h out is a 400', async (flags) => {
        setFlags(flags)

        expect((await submitAt(30)).status).toBe(400)
      })

      it('reads the flags for the campaign owner, not the requester', async () => {
        const owner = await service.prisma.user.create({
          data: { email: 'owner@example.com', clerkId: 'clerk-owner' },
        })
        await service.prisma.campaign.update({
          where: { id: campaign.id },
          data: { userId: owner.id },
        })
        setFlags({ review: true, approve: true }, owner.id)
        filesUploadFile.mockClear()

        expect((await submitAt(25)).status).toBe(201)

        setFlags({ review: true, approve: true }, service.user.id)
        expect((await submitAt(25)).status).toBe(400)
        expect(filesUploadFile).toHaveBeenCalledTimes(1)
      })
    })

    it.each(['08:00', '20:30', '21:00', '6pm', '19:99'])(
      'rejects a send time outside the 09:00-20:00 window (%s)',
      async (scheduledLocalTime) => {
        const res = await submitOutreach({
          outreachType: OutreachType.p2p,
          script: draftScript,
          phoneListId: 3180213,
          date: new Date(Date.now() + 7 * 86400_000).toISOString(),
          scheduledLocalTime,
          draft: true,
        })
        expect(res.status).toBe(400)
        const rows = await service.prisma.outreach.findMany({
          where: { campaignId: campaign.id },
        })
        expect(rows).toHaveLength(0)
      },
    )

    it('finalize submits to Peerly, fires success Slack, and no-ops on repeat', async () => {
      const draft = await createDraftRow()
      mockDraftImageInS3()

      const outreachSvc = service.app.get(OutreachService)
      await outreachSvc.finalizeOutreachPurchase(draft.id, campaign.id)

      const finalized = await service.prisma.outreach.findUniqueOrThrow({
        where: { id: draft.id },
      })
      expect(finalized.status).toBe(OutreachStatus.pending)
      expect(finalized.projectId).toBe('peerly-job-abc-123')

      expect(peerlyCreatePeerlyP2pJob).toHaveBeenCalledTimes(1)
      expect(peerlyCreatePeerlyP2pJob).toHaveBeenCalledWith(
        expect.objectContaining({
          campaignId: campaign.id,
          listId: 3180213,
          identityId: '11538886',
          scriptText: draftScript,
        }),
      )

      expect(slackMessage).toHaveBeenCalledTimes(1)
      const [blocks, channel] = firstOrThrow(slackMessage.mock.calls)
      expect(channel).toBe(EXPECTED_CHANNEL)
      const blob = JSON.stringify(blocks)
      expect(blob).toContain('Campaign Schedule Request')
      expect(blob).toContain('peerly.com')

      await outreachSvc.finalizeOutreachPurchase(draft.id, campaign.id)
      expect(peerlyCreatePeerlyP2pJob).toHaveBeenCalledTimes(1)
    })

    describe('a send built from a saved draft', () => {
      const saveDraft = (campaignId = campaign.id) =>
        service.prisma.outreach.create({
          data: {
            campaignId,
            organizationSlug: campaign.organizationSlug,
            outreachType: OutreachType.p2p,
            status: OutreachStatus.draft,
            name: 'Saved text',
          },
        })

      const sendFrom = async (sourceDraftOutreachId: number) => {
        const res = await submitOutreach({
          outreachType: OutreachType.p2p,
          script: draftScript,
          phoneListId: 3180213,
          date: new Date(Date.now() + 7 * 86400_000).toISOString(),
          draft: true,
          sourceDraftOutreachId,
        })
        expect(res.status).toBe(201)
        return service.prisma.outreach.findFirstOrThrow({
          where: {
            campaignId: campaign.id,
            status: OutreachStatus.pending_payment,
          },
        })
      }

      it('keeps the draft until the send is paid, then deletes it', async () => {
        const saved = await saveDraft()
        const send = await sendFrom(saved.id)
        expect(send.sourceDraftOutreachId).toBe(saved.id)
        expect(
          await service.prisma.outreach.findUnique({ where: { id: saved.id } }),
        ).not.toBeNull()

        mockDraftImageInS3()
        await service.app
          .get(OutreachService)
          .finalizeOutreachPurchase(send.id, campaign.id)

        expect(
          await service.prisma.outreach.findUnique({ where: { id: saved.id } }),
        ).toBeNull()
      })

      it('books the send even when the draft cannot be deleted', async () => {
        const saved = await saveDraft()
        const send = await sendFrom(saved.id)
        vi.spyOn(
          service.app.get(OutreachDraftService),
          'deleteDraftRow',
        ).mockRejectedValueOnce(new Error('db down'))

        mockDraftImageInS3()
        await expect(
          service.app
            .get(OutreachService)
            .finalizeOutreachPurchase(send.id, campaign.id),
        ).resolves.toBe('finalized')

        const booked = await service.prisma.outreach.findUniqueOrThrow({
          where: { id: send.id },
        })
        expect(booked.projectId).toBe('peerly-job-abc-123')
        expect(
          await service.prisma.outreach.findUnique({ where: { id: saved.id } }),
        ).not.toBeNull()
      })

      it('leaves the source alone once it is no longer a draft', async () => {
        const saved = await saveDraft()
        const send = await sendFrom(saved.id)
        await service.prisma.outreach.update({
          where: { id: saved.id },
          data: { status: OutreachStatus.pending_payment },
        })

        mockDraftImageInS3()
        await service.app
          .get(OutreachService)
          .finalizeOutreachPurchase(send.id, campaign.id)

        expect(
          await service.prisma.outreach.findUnique({ where: { id: saved.id } }),
        ).not.toBeNull()
      })

      it("refuses a draft that isn't this campaign's", async () => {
        const slug = `other-${campaign.id}`
        await service.prisma.organization.create({
          data: { slug, ownerId: service.user.id },
        })
        const other = await service.prisma.campaign.create({
          data: { slug, organizationSlug: slug, userId: service.user.id },
        })
        const foreign = await saveDraft(other.id)

        const res = await submitOutreach({
          outreachType: OutreachType.p2p,
          script: draftScript,
          phoneListId: 3180213,
          date: new Date(Date.now() + 7 * 86400_000).toISOString(),
          draft: true,
          sourceDraftOutreachId: foreign.id,
        })

        expect(res.status).toBe(409)
        expect(
          await service.prisma.outreach.findUnique({
            where: { id: foreign.id },
          }),
        ).not.toBeNull()
      })

      it('refuses the link on a resume', async () => {
        const saved = await saveDraft()
        const res = await submitOutreach({
          outreachType: OutreachType.p2p,
          script: draftScript,
          phoneListId: 3180213,
          date: new Date(Date.now() + 7 * 86400_000).toISOString(),
          draftOutreachId: saved.id,
          sourceDraftOutreachId: saved.id,
        })

        expect(res.status).toBe(400)
      })
    })

    it('finalize hands the stored send time to the Peerly job schedule', async () => {
      const res = await submitOutreach({
        outreachType: OutreachType.p2p,
        script: draftScript,
        phoneListId: 3180213,
        date: new Date(Date.now() + 7 * 86400_000).toISOString(),
        scheduledLocalTime: '18:00',
        draft: true,
      })
      expect(res.status).toBe(201)
      const draft = firstOrThrow(
        await service.prisma.outreach.findMany({
          where: { campaignId: campaign.id },
        }),
      )
      mockDraftImageInS3()

      const outreachSvc = service.app.get(OutreachService)
      await outreachSvc.finalizeOutreachPurchase(draft.id, campaign.id)

      expect(peerlyCreatePeerlyP2pJob).toHaveBeenCalledWith(
        expect.objectContaining({ scheduledStartTime: '18:00' }),
      )
    })

    describe('duplicate-send guard on the post-payment webhook', () => {
      const payFor = (outreachId: number, sessionId: string) =>
        service.app
          .get(OutreachPurchaseHandlerService)
          .executePostPurchase(sessionId, {
            outreachType: 'p2p',
            campaignId: String(campaign.id),
            outreachId: String(outreachId),
          })

      const seedLiveSendAndRetryDraft = async () => {
        // The first send redeemed the free-texts offer; its retry is the
        // draft the guard refuses.
        await service.prisma.campaign.update({
          where: { id: campaign.id },
          data: {
            hasFreeTextsOffer: false,
            freeTextsOfferRedeemedAt: new Date(),
          },
        })
        const first = await submitDraft()
        const second = await submitDraft()
        expect([first.status, second.status]).toEqual([201, 201])
        const rows = await service.prisma.outreach.findMany({
          where: { campaignId: campaign.id },
          orderBy: { id: 'asc' },
        })
        const liveId = firstOrThrow(rows).id
        const retryId = firstOrThrow(rows.slice(1)).id
        // submitDraft stamps date from Date.now(), so the two drafts differ by
        // a few ms; a real retry resends the same date the guard matches on.
        await service.prisma.outreach.update({
          where: { id: retryId },
          data: { date: firstOrThrow(rows).date },
        })
        mockDraftImageInS3()
        await service.app
          .get(OutreachService)
          .finalizeOutreachPurchase(liveId, campaign.id)
        return { liveId, retryId }
      }

      it('cancels the retry without re-granting the free-texts offer, and a redelivery is a no-op', async () => {
        const { liveId, retryId } = await seedLiveSendAndRetryDraft()

        await payFor(retryId, 'free_confirmed_retry')

        const retry = await service.prisma.outreach.findUniqueOrThrow({
          where: { id: retryId },
        })
        expect(retry.status).toBe(OutreachStatus.canceled)
        expect(retry.projectId).toBeNull()
        expect(peerlyCreatePeerlyP2pJob).toHaveBeenCalledTimes(1)
        const live = await service.prisma.outreach.findUniqueOrThrow({
          where: { id: liveId },
        })
        expect(live.status).toBe(OutreachStatus.pending)
        const afterCancel = await service.prisma.campaign.findUniqueOrThrow({
          where: { id: campaign.id },
        })
        expect(afterCancel.hasFreeTextsOffer).toBe(false)
        expect(afterCancel.freeTextsOfferRedeemedAt).not.toBeNull()

        // Stripe redelivers: the canceled draft is terminal, so this returns
        // at once instead of polling for the 30s window and throwing.
        const started = Date.now()
        await payFor(retryId, 'free_confirmed_retry')
        expect(Date.now() - started).toBeLessThan(5_000)
        expect(peerlyCreatePeerlyP2pJob).toHaveBeenCalledTimes(1)
      })
    })

    it('concurrent finalize calls create exactly one Peerly job', async () => {
      const draft = await createDraftRow()
      mockDraftImageInS3()

      const outreachSvc = service.app.get(OutreachService)
      const results = await Promise.allSettled([
        outreachSvc.finalizeOutreachPurchase(draft.id, campaign.id),
        outreachSvc.finalizeOutreachPurchase(draft.id, campaign.id),
      ])

      expect(results.every((r) => r.status === 'fulfilled')).toBe(true)
      expect(peerlyCreatePeerlyP2pJob).toHaveBeenCalledTimes(1)
    })

    it('Peerly failure reverts to pending_payment, fires failure Slack, and a retry succeeds', async () => {
      const draft = await createDraftRow()
      mockDraftImageInS3()
      peerlyCreatePeerlyP2pJob.mockRejectedValueOnce(
        new Error('Peerly API ERROR: account_id required'),
      )

      const outreachSvc = service.app.get(OutreachService)
      await expect(
        outreachSvc.finalizeOutreachPurchase(draft.id, campaign.id),
      ).rejects.toThrow()

      const reverted = await service.prisma.outreach.findUniqueOrThrow({
        where: { id: draft.id },
      })
      expect(reverted.status).toBe(OutreachStatus.pending_payment)
      expect(reverted.projectId).toBeNull()

      expect(slackMessage).toHaveBeenCalledTimes(1)
      const [blocks, channel] = firstOrThrow(slackMessage.mock.calls)
      expect(channel).toBe(EXPECTED_CHANNEL)
      expect(JSON.stringify(blocks)).toContain('FAILED')

      await outreachSvc.finalizeOutreachPurchase(draft.id, campaign.id)

      const finalized = await service.prisma.outreach.findUniqueOrThrow({
        where: { id: draft.id },
      })
      expect(finalized.status).toBe(OutreachStatus.pending)
      expect(finalized.projectId).toBe('peerly-job-abc-123')
      expect(peerlyCreatePeerlyP2pJob).toHaveBeenCalledTimes(2)
    })

    it('finalize propagates a Peerly content rejection as a 400 and reverts the draft', async () => {
      const draft = await createDraftRow()
      mockDraftImageInS3()
      const rejectionMessage =
        'Message cannot contain tinyurl.com links. Please correct your message.'
      peerlyCreatePeerlyP2pJob.mockRejectedValueOnce(
        new BadRequestException(rejectionMessage),
      )

      const outreachSvc = service.app.get(OutreachService)
      const promise = outreachSvc.finalizeOutreachPurchase(
        draft.id,
        campaign.id,
      )
      await expect(promise).rejects.toThrow(BadRequestException)
      await expect(promise).rejects.toThrow(rejectionMessage)

      const reverted = await service.prisma.outreach.findUniqueOrThrow({
        where: { id: draft.id },
      })
      expect(reverted.status).toBe(OutreachStatus.pending_payment)
      expect(reverted.projectId).toBeNull()

      // CAS is still told (a paid purchase failed to schedule) but the step
      // reads validation — a user-content problem, not a vendor failure.
      expect(slackMessage).toHaveBeenCalledTimes(1)
      const blob = JSON.stringify(firstOrThrow(slackMessage.mock.calls))
      expect(blob).toContain('FAILED')
      expect(blob).toContain('validation')
      expect(blob).not.toContain('peerlyJobCreation')
    })

    it('finalize rejects a missing draft or one owned by another campaign', async () => {
      const draft = await createDraftRow()
      mockDraftImageInS3()

      const outreachSvc = service.app.get(OutreachService)
      await expect(
        outreachSvc.finalizeOutreachPurchase(draft.id, campaign.id + 1),
      ).rejects.toThrow()
      await expect(
        outreachSvc.finalizeOutreachPurchase(draft.id + 999_999, campaign.id),
      ).rejects.toThrow()

      const untouched = await service.prisma.outreach.findUniqueOrThrow({
        where: { id: draft.id },
      })
      expect(untouched.status).toBe(OutreachStatus.pending_payment)
      expect(peerlyCreatePeerlyP2pJob).not.toHaveBeenCalled()
    })

    it('a draftOutreachId with no such draft 404s and writes nothing', async () => {
      const res = await submitOutreach({
        outreachType: OutreachType.p2p,
        script: draftScript,
        phoneListId: 3180213,
        date: new Date(Date.now() + 7 * 86400_000).toISOString(),
        draft: true,
        draftOutreachId: 4242,
      })
      expect(res.status).toBe(404)

      expect(
        await service.prisma.outreach.count({
          where: { campaignId: campaign.id },
        }),
      ).toBe(0)
    })

    // The Pro gate on p2p is what stands between a free candidate and a paid
    // send; the resume path carries no voterFileFilterId, so filterAccessCheck
    // cannot be the thing enforcing it.
    it('a fresh p2p create from a non-Pro campaign 403s and writes nothing', async () => {
      await service.prisma.campaign.update({
        where: { id: campaign.id },
        data: { isPro: false },
      })

      const res = await submitOutreach({
        outreachType: OutreachType.p2p,
        script: draftScript,
        phoneListId: 3180213,
        date: new Date(Date.now() + 7 * 86400_000).toISOString(),
        draft: true,
      })

      expect(res.status).toBe(403)
      expect(
        await service.prisma.outreach.count({
          where: { campaignId: campaign.id },
        }),
      ).toBe(0)
      expect(peerlyCreatePeerlyP2pJob).not.toHaveBeenCalled()
    })

    // The list id names the audience the send goes to and the purchase is
    // priced from, so it has to be one this campaign uploaded.
    it('a draft naming a phone list this campaign never uploaded → 400, no row', async () => {
      const res = await submitOutreach({
        outreachType: OutreachType.p2p,
        script: draftScript,
        phoneListId: 999999,
        date: new Date(Date.now() + 7 * 86400_000).toISOString(),
        draft: true,
      })

      expect(res.status).toBe(400)
      expect(JSON.stringify(res.data)).toContain('Phone list not found')
      expect(
        await service.prisma.outreach.count({
          where: { campaignId: campaign.id },
        }),
      ).toBe(0)
    })

    it("a draft naming another campaign's phone list → 400, no row", async () => {
      const otherOrgSlug = 'campaign-1001'
      await service.prisma.organization.create({
        data: {
          slug: otherOrgSlug,
          ownerId: service.user.id,
          positionId: 'pos-2',
        },
      })
      await service.prisma.campaign.create({
        data: {
          id: 1001,
          organizationSlug: otherOrgSlug,
          userId: service.user.id,
          slug: 'someone-else',
          details: {},
          data: {},
        },
      })
      await service.prisma.peerlyPhoneList.create({
        data: {
          organizationSlug: otherOrgSlug,
          campaignId: 1001,
          token: 'other-token',
          peerlyListId: 4200000,
        },
      })

      const res = await submitOutreach({
        outreachType: OutreachType.p2p,
        script: draftScript,
        phoneListId: 4200000,
        date: new Date(Date.now() + 7 * 86400_000).toISOString(),
        draft: true,
      })

      expect(res.status).toBe(400)
      expect(
        await service.prisma.outreach.count({
          where: { campaignId: campaign.id },
        }),
      ).toBe(0)
    })

    // The draft-first flow is the only way a p2p send is created: the row is
    // written unpaid and handed to Peerly only once the purchase settles.
    const draftOmissions: [string, boolean | undefined][] = [
      ['no draft field', undefined],
      ['draft: false', false],
    ]
    it.each(draftOmissions)(
      'a p2p create with %s → 400, no Peerly call, no row',
      async (_label, draft) => {
        const res = await submitOutreach({
          outreachType: OutreachType.p2p,
          script: draftScript,
          phoneListId: 3180213,
          date: new Date(Date.now() + 7 * 86400_000).toISOString(),
          draft,
        })

        expect(res.status).toBe(400)
        expect(JSON.stringify(res.data)).toContain('draft: true')
        expect(peerlyCreatePeerlyP2pJob).not.toHaveBeenCalled()
        expect(
          await service.prisma.outreach.count({
            where: { campaignId: campaign.id },
          }),
        ).toBe(0)
      },
    )

    it('a draft create writes a pending_payment row and calls no vendor', async () => {
      const res = await submitDraft()

      expect(res.status).toBe(201)
      const row = firstOrThrow(
        await service.prisma.outreach.findMany({
          where: { campaignId: campaign.id },
        }),
      )
      expect(row.status).toBe(OutreachStatus.pending_payment)
      expect(row.projectId).toBeNull()
      expect(row.stripeCheckoutSessionId).toBeNull()
      expect(row.freePurchaseSessionId).toBeNull()
      expect(peerlyCreatePeerlyP2pJob).not.toHaveBeenCalled()
    })

    it('a client-set status of draft → 400, no DB row', async () => {
      const res = await submitOutreach({
        outreachType: OutreachType.p2p,
        status: OutreachStatus.draft,
        script: draftScript,
        phoneListId: 3180213,
        date: new Date(Date.now() + 7 * 86400_000).toISOString(),
      })

      expect(res.status).toBe(400)
      expect(JSON.stringify(res.data)).toContain(
        'draft is set by POST /outreach/drafts, not the client',
      )
      const rows = await service.prisma.outreach.findMany({
        where: { campaignId: campaign.id },
      })
      expect(rows.length).toBe(0)
    })

    it('draft with a non-p2p outreachType → 400, no DB row', async () => {
      const res = await submitOutreach({
        outreachType: OutreachType.text,
        script:
          'Hello {first_name}, this is Johnny Goodparty. Vote for me. Paid for by Friends of Johnny. Reply STOP to opt out.',
        date: new Date(Date.now() + 7 * 86400_000).toISOString(),
        draft: true,
      })

      expect(res.status).toBe(400)
      const rows = await service.prisma.outreach.findMany({
        where: { campaignId: campaign.id },
      })
      expect(rows.length).toBe(0)
    })
  })
})
