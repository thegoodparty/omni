import { addDays, format, subMinutes } from 'date-fns'
import Stripe from 'stripe'
import { StripeService } from '@/vendors/stripe/services/stripe.service'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useTestService } from '@/test-service'
import { AnalyticsService } from '@/analytics/analytics.service'
import { CrmCampaignsService } from '@/campaigns/services/crmCampaigns.service'
import { WebhookEventType } from '@/payments/payments.types'
import { JobsService } from '@/jobs/jobs.service'
import { EVENTS } from '@/vendors/segment/segment.types'
import { SlackService } from '@/vendors/slack/services/slack.service'
import { WebsitesService } from '@/websites/services/websites.service'
import {
  OfficeLevel,
  Prisma,
  TcrComplianceStatus,
} from '../../../generated/prisma'
import { CampaignTcrComplianceService } from '../services/campaignTcrCompliance.service'

const service = useTestService()

const CLOSED_DAYS_OUT = 10
const OPEN_DAYS_OUT = 60

const electionDateIn = (days: number) =>
  format(addDays(new Date(), days), 'yyyy-MM-dd')

let seq = 0

const seedCampaign = async (
  electionDate: string,
  overrides: Partial<Prisma.CampaignUncheckedCreateInput> = {},
) => {
  seq += 1
  const slug = `sms-cutoff-${seq}`
  await service.prisma.organization.create({
    data: { slug, ownerId: service.user.id },
  })
  return service.prisma.campaign.create({
    data: {
      slug,
      organizationSlug: slug,
      userId: service.user.id,
      details: { electionDate },
      ...overrides,
    },
  })
}

const seedRecord = (
  campaignId: number,
  data: Partial<Prisma.TcrComplianceUncheckedCreateInput> = {},
) =>
  service.prisma.tcrCompliance.create({
    data: {
      campaignId,
      ein: '12-3456789',
      postalAddress: '123 Main St',
      committeeName: 'Friends of Jane Doe',
      websiteDomain: 'example.org',
      filingUrl: 'https://sos.example.gov/filing',
      phone: '555-000-1234',
      email: `candidate-${campaignId}@example.com`,
      officeLevel: OfficeLevel.local,
      ...data,
    },
  })

const orgHeaders = (slug: string) => ({
  headers: { 'x-organization-slug': slug },
})

const submission = {
  ein: '12-3456789',
  candidateName: 'Jane Doe',
  placeId: 'place-123',
  formattedAddress: '123 Main St, Springfield, IL 62701',
  committeeName: 'Friends of Jane Doe',
  filingUrl: 'https://sos.example.gov/filing',
  email: 'jane@example.com',
  phone: '+12025550123',
  officeLevel: OfficeLevel.local,
}

const publishableContent = {
  about: {
    bio: `<p>${'a'.repeat(600)}</p>`,
    issues: [{ title: 'Roads', description: 'Fix the roads' }],
  },
}

const spyOnTrack = () =>
  vi
    .spyOn(service.app.get(AnalyticsService), 'track')
    .mockResolvedValue({ event: 'stub', userId: 'stub' })

const spyOnQueue = () => vi.spyOn(service.app.get(JobsService), 'send')

// Every job goes through JobsService.send, and a campaign write now also queues
// the CRM company sync (ENG-11842), so "nothing was queued" has to name the
// kickoff instead of asserting on the send call itself.
const kickoffCalls = (queue: ReturnType<typeof spyOnQueue>) =>
  queue.mock.calls.filter(([name]) => name === 'agenticComplianceKickoff')

beforeEach(() => {
  vi.spyOn(
    service.app.get(CrmCampaignsService),
    'trackCampaign',
  ).mockResolvedValue(undefined)
  vi.spyOn(service.app.get(SlackService), 'message').mockResolvedValue(
    undefined,
  )
})

describe('POST /v1/campaigns/tcr-compliance/agentic', () => {
  it('saves a free candidate submission past the cutoff without a kickoff', async () => {
    const campaign = await seedCampaign(electionDateIn(CLOSED_DAYS_OUT))
    const track = spyOnTrack()
    const queue = spyOnQueue()

    const res = await service.client.post(
      '/v1/campaigns/tcr-compliance/agentic',
      submission,
      orgHeaders(campaign.slug),
    )

    expect(res.status).toBe(202)
    const record = await service.prisma.tcrCompliance.findUniqueOrThrow({
      where: { campaignId: campaign.id },
    })
    expect(record.kickoffSentAt).toBeNull()
    const after = await service.prisma.campaign.findUniqueOrThrow({
      where: { id: campaign.id },
    })
    expect(after.details.einNumber).toBe(submission.ein)
    expect(kickoffCalls(queue)).toHaveLength(0)
    expect(track).not.toHaveBeenCalledWith(
      service.user.id,
      EVENTS.Outreach.ComplianceSubmissionBlocked,
      expect.anything(),
    )

    const state = await service.client.get(
      '/v1/campaigns/tcr-compliance/mine/compliance-state',
      orgHeaders(campaign.slug),
    )
    expect(state.data.smsCompliance).toBe('closed')
  })

  it('saves a Pro submission past the cutoff but skips the kickoff', async () => {
    const campaign = await seedCampaign(electionDateIn(CLOSED_DAYS_OUT), {
      isPro: true,
    })
    const track = spyOnTrack()
    const queue = spyOnQueue()

    const res = await service.client.post(
      '/v1/campaigns/tcr-compliance/agentic',
      submission,
      orgHeaders(campaign.slug),
    )

    expect(res.status).toBe(202)
    const record = await service.prisma.tcrCompliance.findUniqueOrThrow({
      where: { campaignId: campaign.id },
    })
    expect(record.kickoffSentAt).toBeNull()
    expect(record.status).not.toBe(TcrComplianceStatus.error)
    expect(kickoffCalls(queue)).toHaveLength(0)
    expect(track).toHaveBeenCalledWith(
      service.user.id,
      EVENTS.Outreach.ComplianceSubmissionBlocked,
      expect.objectContaining({ path: 'agentic', campaignId: campaign.id }),
    )
  })

  it('recreates a rejected record past the cutoff without a kickoff', async () => {
    const campaign = await seedCampaign(electionDateIn(CLOSED_DAYS_OUT), {
      isPro: true,
    })
    const record = await seedRecord(campaign.id, {
      status: TcrComplianceStatus.rejected,
    })
    const queue = spyOnQueue()

    const res = await service.client.post(
      '/v1/campaigns/tcr-compliance/agentic',
      submission,
      orgHeaders(campaign.slug),
    )

    expect(res.status).toBe(202)
    const recreated = await service.prisma.tcrCompliance.findUniqueOrThrow({
      where: { campaignId: campaign.id },
    })
    expect(recreated.id).not.toBe(record.id)
    expect(recreated.kickoffSentAt).toBeNull()
    expect(kickoffCalls(queue)).toHaveLength(0)
  })

  it('accepts a new submission while the window is open', async () => {
    const campaign = await seedCampaign(electionDateIn(OPEN_DAYS_OUT))

    const res = await service.client.post(
      '/v1/campaigns/tcr-compliance/agentic',
      submission,
      orgHeaders(campaign.slug),
    )

    expect(res.status).toBe(202)
    expect(
      await service.prisma.tcrCompliance.findUnique({
        where: { campaignId: campaign.id },
      }),
    ).not.toBeNull()
  })

  it('lets a candidate who made the cutoff recreate a rejected record', async () => {
    const campaign = await seedCampaign(electionDateIn(CLOSED_DAYS_OUT))
    const record = await seedRecord(campaign.id, {
      status: TcrComplianceStatus.rejected,
      kickoffSentAt: subMinutes(new Date(), 60 * 24 * 14),
    })

    const res = await service.client.post(
      '/v1/campaigns/tcr-compliance/agentic',
      submission,
      orgHeaders(campaign.slug),
    )

    expect(res.status).toBe(202)
    const recreated = await service.prisma.tcrCompliance.findUniqueOrThrow({
      where: { campaignId: campaign.id },
    })
    expect(recreated.id).not.toBe(record.id)
    expect(recreated.status).toBe(TcrComplianceStatus.submitted)
  })
})

describe('POST /v1/campaigns/tcr-compliance/agentic restart', () => {
  // DDL outlives the row cleanup between tests.
  afterEach(async () => {
    await service.prisma.$executeRawUnsafe(
      'DROP TRIGGER IF EXISTS test_fail_tcr_insert ON tcr_compliance',
    )
  })

  it('keeps the failed record and the campaign details when the replacement insert fails', async () => {
    const campaign = await seedCampaign(electionDateIn(OPEN_DAYS_OUT), {
      isPro: true,
    })
    const failed = await seedRecord(campaign.id, {
      status: TcrComplianceStatus.error,
    })
    const queue = spyOnQueue()
    await service.prisma.$executeRawUnsafe(`
      CREATE OR REPLACE FUNCTION test_fail_tcr_insert() RETURNS trigger AS $$
      BEGIN RAISE EXCEPTION 'tcr insert failed'; END;
      $$ LANGUAGE plpgsql
    `)
    await service.prisma.$executeRawUnsafe(`
      CREATE TRIGGER test_fail_tcr_insert
      BEFORE INSERT ON tcr_compliance
      FOR EACH ROW EXECUTE FUNCTION test_fail_tcr_insert()
    `)

    const res = await service.client.post(
      '/v1/campaigns/tcr-compliance/agentic',
      submission,
      orgHeaders(campaign.slug),
    )

    expect(res.status).toBe(500)
    const kept = await service.prisma.tcrCompliance.findUniqueOrThrow({
      where: { campaignId: campaign.id },
    })
    expect(kept.id).toBe(failed.id)
    expect(kept.status).toBe(TcrComplianceStatus.error)
    const after = await service.prisma.campaign.findUniqueOrThrow({
      where: { id: campaign.id },
    })
    expect(after.details.einNumber).toBeUndefined()
    expect(kickoffCalls(queue)).toHaveLength(0)
  })
})

describe('agentic kickoff claim', () => {
  // Both callers pass the publish gate before either claims, so only the
  // kickoffSentAt compare-and-swap keeps a payment webhook replay from
  // enqueueing a second paid agent run.
  it('enqueues one kickoff when two deliveries race for the same record', async () => {
    const campaign = await seedCampaign(electionDateIn(OPEN_DAYS_OUT), {
      isPro: true,
    })
    await seedRecord(campaign.id)
    let arrived = 0
    let releaseBoth: () => void = () => undefined
    const bothArrived = new Promise<void>((resolve) => {
      releaseBoth = resolve
    })
    vi.spyOn(
      service.app.get(WebsitesService),
      'getContentForCampaign',
    ).mockImplementation(async () => {
      arrived += 1
      if (arrived === 2) releaseBoth()
      await bothArrived
      return publishableContent
    })
    const queue = spyOnQueue()
    const tcr = service.app.get(CampaignTcrComplianceService)

    await Promise.all([
      tcr.enqueueAgenticKickoffIfNeeded(campaign.id),
      tcr.enqueueAgenticKickoffIfNeeded(campaign.id),
    ])

    expect(kickoffCalls(queue)).toHaveLength(1)
    const record = await service.prisma.tcrCompliance.findUniqueOrThrow({
      where: { campaignId: campaign.id },
    })
    expect(record.kickoffSentAt).not.toBeNull()
  })
})

describe('POST /v1/campaigns/tcr-compliance', () => {
  it('rejects a legacy submission past the cutoff', async () => {
    const campaign = await seedCampaign(electionDateIn(CLOSED_DAYS_OUT))
    const track = spyOnTrack()

    const res = await service.client.post(
      '/v1/campaigns/tcr-compliance',
      { ...submission, websiteDomain: 'example.org' },
      orgHeaders(campaign.slug),
    )

    expect(res.status).toBe(409)
    expect(res.data.errorCode).toBe('SMS_COMPLIANCE_CUTOFF')
    expect(track).toHaveBeenCalledWith(
      service.user.id,
      EVENTS.Outreach.ComplianceSubmissionBlocked,
      expect.objectContaining({ path: 'legacy' }),
    )
  })
})

describe('POST /v1/campaigns/tcr-compliance/submit-to-peerly', () => {
  it('rejects a Peerly submission for a record that never got a kickoff past the cutoff', async () => {
    const campaign = await seedCampaign(electionDateIn(CLOSED_DAYS_OUT))
    await seedRecord(campaign.id)
    const track = spyOnTrack()

    const res = await service.client.post(
      '/v1/campaigns/tcr-compliance/submit-to-peerly',
      {},
      orgHeaders(campaign.slug),
    )

    expect(res.status).toBe(409)
    expect(res.data.errorCode).toBe('SMS_COMPLIANCE_CUTOFF')
    expect(track).toHaveBeenCalledWith(
      service.user.id,
      EVENTS.Outreach.ComplianceSubmissionBlocked,
      expect.objectContaining({
        path: 'submit_to_peerly',
        campaignId: campaign.id,
      }),
    )
  })
})

describe('Pro payment webhook', () => {
  // Signing-only client; generateTestHeaderString is a local HMAC.
  const signer = new Stripe('sk_test_signing_only')

  const deliverPaidProInvoice = (campaignId: number) => {
    const subscription = 'sub_test_sms_cutoff'
    const stripe = service.app.get(StripeService)
    vi.mocked(vi.spyOn(stripe, 'retrieveSubscription'), {
      partial: true,
    }).mockResolvedValue({
      id: subscription,
      status: 'active',
      metadata: {
        userId: String(service.user.id),
        campaignId: String(campaignId),
      },
    })
    vi.spyOn(stripe, 'isProSubscription').mockReturnValue(true)
    const payload = JSON.stringify({
      id: `evt_test_sms_cutoff_${seq}`,
      object: 'event',
      api_version: '2025-03-31.basil',
      created: Math.floor(Date.now() / 1000),
      livemode: false,
      pending_webhooks: 0,
      request: { id: null, idempotency_key: null },
      type: WebhookEventType.InvoicePaid,
      data: {
        object: {
          id: `in_test_sms_cutoff_${seq}`,
          object: 'invoice',
          status: 'paid',
          parent: { subscription_details: { subscription } },
        },
      },
    })
    return service.client.post('/v1/payments/events', payload, {
      headers: {
        'content-type': 'application/json',
        'stripe-signature': signer.webhooks.generateTestHeaderString({
          payload,
          secret: process.env.STRIPE_WEBSOCKET_SECRET as string,
        }),
      },
    })
  }

  it.each([
    ['pending', () => ({ status: TcrComplianceStatus.pending })],
    ['submitted to Peerly', () => ({ peerlyIdentityId: 'peerly-identity' })],
    ['internal testing', () => ({ internalTestingAt: new Date() })],
    ['held', () => ({ cvValidationFailedAt: new Date() })],
    ['submitting to Peerly', () => ({ peerlySubmissionStartedAt: new Date() })],
  ] as const)(
    'does not claim a filing that becomes %s during the payment webhook',
    async (_label, filingChange) => {
      const campaign = await seedCampaign(electionDateIn(OPEN_DAYS_OUT))
      const record = await seedRecord(campaign.id)
      const change = filingChange()
      const queue = spyOnQueue()
      const getContent = vi
        .spyOn(service.app.get(WebsitesService), 'getContentForCampaign')
        .mockImplementationOnce(async () => {
          await service.prisma.tcrCompliance.update({
            where: { id: record.id },
            data: change,
          })
          return publishableContent
        })

      expect((await deliverPaidProInvoice(campaign.id)).status).toBe(200)

      expect(getContent).toHaveBeenCalledWith(campaign.id)
      expect(
        await service.prisma.campaign.findUnique({
          where: { id: campaign.id },
        }),
      ).toMatchObject({ isPro: true })
      expect(
        await service.prisma.tcrCompliance.findUnique({
          where: { id: record.id },
        }),
      ).toMatchObject({ ...change, kickoffSentAt: null })
      expect(queue).not.toHaveBeenCalledWith(
        'agenticComplianceKickoff',
        expect.anything(),
        expect.anything(),
      )
    },
  )

  it('does not kick off compliance for a record filed but unpaid past the cutoff', async () => {
    const campaign = await seedCampaign(electionDateIn(CLOSED_DAYS_OUT))
    await seedRecord(campaign.id)
    const track = spyOnTrack()
    const queue = spyOnQueue()

    const res = await deliverPaidProInvoice(campaign.id)

    expect(res.status).toBe(200)
    const after = await service.prisma.campaign.findUniqueOrThrow({
      where: { id: campaign.id },
    })
    expect(after.isPro).toBe(true)
    const record = await service.prisma.tcrCompliance.findUniqueOrThrow({
      where: { campaignId: campaign.id },
    })
    expect(record.kickoffSentAt).toBeNull()
    expect(kickoffCalls(queue)).toHaveLength(0)
    expect(track).toHaveBeenCalledWith(
      service.user.id,
      EVENTS.Outreach.ComplianceSubmissionBlocked,
      expect.objectContaining({
        path: 'kickoff',
        days_to_election: expect.any(Number),
      }),
    )
  })
})

describe('SMS compliance window on reads', () => {
  it('returns the window on GET /v1/campaigns/mine', async () => {
    const campaign = await seedCampaign(electionDateIn(CLOSED_DAYS_OUT))

    const res = await service.client.get(
      '/v1/campaigns/mine',
      orgHeaders(campaign.slug),
    )

    expect(res.status).toBe(200)
    expect(res.data).toMatchObject({
      smsCompliance: 'closed',
      smsCutoffDate: electionDateIn(CLOSED_DAYS_OUT - 19),
      generalElectionDate: electionDateIn(CLOSED_DAYS_OUT),
    })
    expect(res.data).not.toHaveProperty('tcrCompliance')
  })

  it('returns the window on PUT /v1/campaigns/mine', async () => {
    const campaign = await seedCampaign(electionDateIn(CLOSED_DAYS_OUT))

    const res = await service.client.put(
      '/v1/campaigns/mine',
      { details: { einNumber: '12-3456789' } },
      orgHeaders(campaign.slug),
    )

    expect(res.status).toBe(200)
    expect(res.data).toMatchObject({
      details: { einNumber: '12-3456789' },
      smsCompliance: 'closed',
      smsCutoffDate: electionDateIn(CLOSED_DAYS_OUT - 19),
      generalElectionDate: electionDateIn(CLOSED_DAYS_OUT),
    })
  })

  it('returns not_applicable on PUT /v1/campaigns/mine once the kickoff was sent', async () => {
    const campaign = await seedCampaign(electionDateIn(CLOSED_DAYS_OUT))
    await seedRecord(campaign.id, { kickoffSentAt: new Date() })

    const res = await service.client.put(
      '/v1/campaigns/mine',
      { details: { einNumber: '12-3456789' } },
      orgHeaders(campaign.slug),
    )

    expect(res.status).toBe(200)
    expect(res.data.smsCompliance).toBe('not_applicable')
  })

  it('returns not_applicable on compliance-state once the kickoff was sent', async () => {
    const campaign = await seedCampaign(electionDateIn(CLOSED_DAYS_OUT))
    await seedRecord(campaign.id, { kickoffSentAt: new Date() })

    const res = await service.client.get(
      '/v1/campaigns/tcr-compliance/mine/compliance-state',
      orgHeaders(campaign.slug),
    )

    expect(res.status).toBe(200)
    expect(res.data).toMatchObject({
      smsCompliance: 'not_applicable',
      generalElectionDate: electionDateIn(CLOSED_DAYS_OUT),
    })
  })

  it('returns closed on compliance-state for a record without a kickoff', async () => {
    const campaign = await seedCampaign(electionDateIn(CLOSED_DAYS_OUT))
    await seedRecord(campaign.id)

    const res = await service.client.get(
      '/v1/campaigns/tcr-compliance/mine/compliance-state',
      orgHeaders(campaign.slug),
    )

    expect(res.status).toBe(200)
    expect(res.data.smsCompliance).toBe('closed')
  })

  // ENG-11328: legacy TCR records (approved before the kickoffSentAt column
  // shipped on 2026-05-16) have kickoffSentAt NULL forever but a live Peerly
  // identity; they must read as not_applicable at the cutoff — otherwise the
  // audience picker shows "Not available for this race" even though the
  // candidate is actively texting.
  it('returns not_applicable on compliance-state for a legacy record with a Peerly identity', async () => {
    const campaign = await seedCampaign(electionDateIn(CLOSED_DAYS_OUT))
    await seedRecord(campaign.id, { peerlyIdentityId: '11539648' })

    const res = await service.client.get(
      '/v1/campaigns/tcr-compliance/mine/compliance-state',
      orgHeaders(campaign.slug),
    )

    expect(res.status).toBe(200)
    expect(res.data.smsCompliance).toBe('not_applicable')
  })
})
