import { HttpStatus } from '@nestjs/common'
import { addDays } from 'date-fns'
import { formatInTimeZone } from 'date-fns-tz'
import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import { useTestService } from '@/test-service'
import { AnalyticsService } from '@/analytics/analytics.service'
import { CampaignTcrComplianceService } from '@/campaigns/tcrCompliance/services/campaignTcrCompliance.service'
import { EmailService } from '@/email/email.service'
import { CrmCampaignsService } from '@/campaigns/services/crmCampaigns.service'
import { FeaturesService } from '@/features/services/features.service'
import { JobsService } from '@/jobs/jobs.service'
import { LlmService } from '@/llm/services/llm.service'
import { PeerlyP2pJobService } from '@/vendors/peerly/services/peerlyP2pJob.service'
import { SlackService } from '@/vendors/slack/services/slack.service'
import { S3Service } from 'src/vendors/aws/services/s3.service'
import { EASTERN_TIMEZONE } from 'src/shared/util/date.util'
import {
  WIN_SMS_AUTO_APPROVE_FLAG,
  WIN_SMS_AUTO_REVIEW_FLAG,
} from 'src/shared/util/winSmsHold.util'
import { WIN_SMS_PREVIEW_EDIT_FLAG } from '@/shared/util/winSmsPreviewEditFlag.util'
import { EVENTS } from '@/vendors/segment/segment.types'
import {
  OutreachReviewTrigger,
  P2pSmsSettleState,
  OutreachStatus,
  OutreachType,
} from '../../generated/prisma'
import {
  AUTH_PROVIDER_TOKEN,
  AuthProvider,
} from '@/authentication/interfaces/auth-provider.interface'
import { OutreachService } from '../services/outreach.service'
import { hashSmsMessage } from '../services/outreachSmsReviewJob.service'
import { OutreachPeerlyAgentService } from '@/outreach/services/outreachPeerlyAgent.service'

const service = useTestService({ jobs: true })

const SEND_AT = addDays(new Date(), 5)
const OLD_SCRIPT =
  'Hello {first_name}, this is Jane, candidate for City Council.\n\n' +
  'Paid for by Friends of Jane.\nReply STOP to opt out.'
const CLEAN_SCRIPT = [
  'Hi {first_name}, this is Jane Doe, candidate for City Council.',
  'Early voting starts Monday. Can I count on your vote?',
  'Reply STOP to opt out.',
  'Paid for by Friends of Jane Doe.',
].join('\n')
const NEW_SCRIPT =
  'Hi {first_name}, Jane here. I would love your vote on Nov 3.\n\n' +
  'Paid for by Friends of Jane.\nReply STOP to opt out.'
const NEWER_SCRIPT =
  'Hi {first_name}, Jane here. Early voting starts Monday.\n\n' +
  'Paid for by Friends of Jane.\nReply STOP to opt out.'

const passVerdicts = {
  jurisdiction_disclaimer: { verdict: 'pass' },
  prohibited_content_context: { verdict: 'pass' },
  voice_and_voting_claims: { verdict: 'pass' },
  engagement_prompt: { verdict: 'pass' },
}

const enabledFlags = new Set<string>()
const track = vi.fn()
const requestCanvassers = vi.fn()
let jsonCompletion: ReturnType<typeof vi.spyOn>
const slackMessage = vi.fn()
const sendEmail = vi.fn()

let campaignId: number
let orgSlug: string

beforeEach(async () => {
  // The route is M2M-only, so this suite calls as a machine.
  vi.spyOn(
    service.app.get<AuthProvider>(AUTH_PROVIDER_TOKEN),
    'verifyM2MToken',
  ).mockResolvedValue({ id: 'mt_test', subject: 'mch_gp_admin' })
  enabledFlags.clear()
  enabledFlags.add(WIN_SMS_AUTO_REVIEW_FLAG)
  enabledFlags.add(WIN_SMS_PREVIEW_EDIT_FLAG)
  vi.spyOn(
    service.app.get(FeaturesService),
    'isFeatureEnabled',
  ).mockImplementation(async ({ feature }) => enabledFlags.has(feature))
  track.mockReset().mockResolvedValue(undefined)
  vi.spyOn(service.app.get(AnalyticsService), 'track').mockImplementation(track)
  jsonCompletion = vi
    .spyOn(service.app.get(LlmService), 'jsonCompletion')
    .mockResolvedValue({
      object: passVerdicts,
      tokens: 30,
      inputTokens: 20,
      outputTokens: 10,
      model: 'claude-sonnet-4-6',
    })

  const peerly = service.app.get(PeerlyP2pJobService)
  vi.spyOn(peerly, 'updatePeerlyP2pJob').mockResolvedValue(undefined)
  vi.spyOn(peerly, 'createPeerlyP2pJob').mockResolvedValue('peerly-job-new')
  // Agent resolution is OutreachPeerlyAgentService's own test.
  vi.spyOn(
    service.app.get(OutreachPeerlyAgentService),
    'agentIdsForCampaign',
  ).mockResolvedValue([])
  slackMessage.mockReset().mockResolvedValue('ok')
  sendEmail.mockReset().mockResolvedValue(undefined)
  vi.spyOn(service.app.get(SlackService), 'message').mockImplementation(
    slackMessage,
  )
  vi.spyOn(service.app.get(EmailService), 'sendEmail').mockImplementation(
    sendEmail,
  )
  requestCanvassers.mockReset().mockResolvedValue(undefined)
  vi.spyOn(peerly, 'requestCanvassers').mockImplementation(requestCanvassers)
  vi.spyOn(peerly, 'activateJob').mockResolvedValue(undefined)
  vi.spyOn(
    service.app.get(CrmCampaignsService),
    'scheduleCampaignTrack',
  ).mockResolvedValue(undefined)
  vi.spyOn(
    service.app.get(CampaignTcrComplianceService),
    'findFirstOrThrow',
  ).mockResolvedValue({
    id: 'tcr-1',
    campaignId: 995,
    peerlyIdentityId: 'identity-1',
    status: 'approved',
  } as never)
  vi.spyOn(
    service.app.get(S3Service),
    'getFileBytesWithContentType',
  ).mockResolvedValue({ bytes: Buffer.from('img'), contentType: 'image/png' })

  // The queue's candidateName and the approval trail read these.
  await service.prisma.user.update({
    where: { id: service.user.id },
    data: { firstName: 'Jane', lastName: 'Doe' },
  })
  campaignId = 995
  orgSlug = `campaign-${campaignId}`
  await service.prisma.organization.create({
    data: { slug: orgSlug, ownerId: service.user.id, positionId: 'pos-1' },
  })
  await service.prisma.campaign.create({
    data: {
      id: campaignId,
      organizationSlug: orgSlug,
      userId: service.user.id,
      slug: 'jane-doe-review-job',
      isPro: true,
      details: { state: 'TX', zip: '78634' },
      data: {},
    },
  })
  await service.prisma.peerlyPhoneList.create({
    data: {
      organizationSlug: orgSlug,
      campaignId,
      token: 'phone-list-token',
      peerlyListId: 3180213,
    },
  })
})

const seedOutreach = (
  overrides: Partial<{
    status: OutreachStatus
    projectId: string | null
    approvedAt: Date | null
    script: string
    message: string
    scheduledLocalDate: string
  }> = {},
) =>
  service.prisma.outreach.create({
    data: {
      campaignId,
      organizationSlug: orgSlug,
      outreachType: OutreachType.p2p,
      name: 'Likely voters — SMS',
      status: OutreachStatus.pending,
      projectId: 'peerly-job-1',
      identityId: 'identity-1',
      imageUrl: 'https://assets.goodparty.org/scheduled-campaign/j/p2p/i.png',
      script: OLD_SCRIPT,
      message: OLD_SCRIPT,
      date: SEND_AT,
      scheduledLocalDate: formatInTimeZone(
        SEND_AT,
        EASTERN_TIMEZONE,
        'yyyy-MM-dd',
      ),
      phoneListId: 3180213,
      textCount: 1200,
      billableTextCount: 1200,
      stripeCheckoutSessionId: 'cs_test_123',
      ...overrides,
    },
  })

const reviewsOf = (outreachId: number) =>
  service.prisma.outreachReview.findMany({
    where: { outreachId },
    orderBy: { id: 'asc' },
  })

const candidateEdit = (id: number, script: string) =>
  service.client.patch(
    `/v1/outreach/${id}/sms/script`,
    { script },
    { headers: { 'x-organization-slug': orgSlug } },
  )

const MACHINE = { headers: { Authorization: 'Bearer mt_test' } }

const staffEdit = (id: number, script: string) =>
  service.client.patch(
    `/v1/outreach/admin/sms/${id}`,
    { script, editedBy: 'cas@goodparty.org' },
    MACHINE,
  )

describe('outreachSmsReview job', () => {
  describe('finalize', () => {
    const finalizeDraft = async () => {
      const draft = await seedOutreach({
        status: OutreachStatus.pending_payment,
        projectId: null,
        script: CLEAN_SCRIPT,
        message: CLEAN_SCRIPT,
      })
      await service.app
        .get(OutreachService)
        .finalizeOutreachPurchase(draft.id, campaignId)
      await service.jobs.settle()
      return draft
    }

    it('records one shadow review once the projectId is stamped', async () => {
      const draft = await finalizeDraft()

      const row = await service.prisma.outreach.findUniqueOrThrow({
        where: { id: draft.id },
      })
      expect(row.projectId).toBe('peerly-job-new')
      const reviews = await reviewsOf(draft.id)
      expect(reviews).toHaveLength(1)
      expect(reviews[0]).toMatchObject({
        trigger: OutreachReviewTrigger.finalize,
        verdict: 'pass',
        shadow: true,
        autoApproved: false,
        messageHash: hashSmsMessage(CLEAN_SCRIPT),
        model: 'claude-sonnet-4-6',
        inputTokens: 20,
        outputTokens: 10,
      })
      expect(row.approvedAt).toBeNull()
      expect(track).toHaveBeenCalledWith(
        service.user.id,
        EVENTS.Outreach.CampaignReviewCompleted,
        {
          channel: 'sms',
          stage: 'submitted',
          verdict: 'pass',
          reason: null,
          shadow: true,
        },
        undefined,
        `outreach_review:${reviews[0]?.id}`,
      )
    })

    it('reports the first non-pass rule as the reason, like the compose route', async () => {
      jsonCompletion.mockResolvedValue({
        object: {
          ...passVerdicts,
          jurisdiction_disclaimer: { verdict: 'unsure' },
          voice_and_voting_claims: { verdict: 'fail' },
        },
        tokens: 30,
        inputTokens: 20,
        outputTokens: 10,
        model: 'claude-sonnet-4-6',
      })

      await finalizeDraft()

      expect(track).toHaveBeenCalledWith(
        service.user.id,
        EVENTS.Outreach.CampaignReviewCompleted,
        expect.objectContaining({
          verdict: 'fail',
          reason: 'jurisdiction_disclaimer',
        }),
        undefined,
        expect.any(String),
      )
    })

    it('does not enqueue a review with the flag off', async () => {
      enabledFlags.clear()

      const draft = await finalizeDraft()

      expect(await reviewsOf(draft.id)).toHaveLength(0)
      expect(jsonCompletion).not.toHaveBeenCalled()
    })

    it('reviews nothing when a refused duplicate never gets a projectId', async () => {
      await seedOutreach()
      const duplicate = await seedOutreach({
        status: OutreachStatus.pending_payment,
        projectId: null,
      })
      vi.spyOn(
        service.app.get(OutreachService),
        'cancelOutreach',
      ).mockResolvedValue(undefined as never)

      await service.app
        .get(OutreachService)
        .finalizeOutreachPurchase(duplicate.id, campaignId)
      await service.jobs.settle()

      expect(await reviewsOf(duplicate.id)).toHaveLength(0)
    })
  })

  describe('auto-approve', () => {
    const queueReview = (outreachId: number) =>
      service.app
        .get(JobsService)
        .send('outreachSmsReview', {
          outreachId,
          messageHash: hashSmsMessage(CLEAN_SCRIPT),
          trigger: OutreachReviewTrigger.finalize,
        })
        .then(() => service.jobs.settle({ allowDeadLetters: true }))

    const seedClean = (overrides: Parameters<typeof seedOutreach>[0] = {}) =>
      seedOutreach({
        script: CLEAN_SCRIPT,
        message: CLEAN_SCRIPT,
        ...overrides,
      })

    const outreachOf = (id: number) =>
      service.prisma.outreach.findUniqueOrThrow({ where: { id } })

    beforeEach(() => {
      enabledFlags.add(WIN_SMS_AUTO_APPROVE_FLAG)
    })

    it('approves a passing paid text through the staff approve', async () => {
      const draft = await seedClean({
        status: OutreachStatus.pending_payment,
        projectId: null,
      })
      await service.app
        .get(OutreachService)
        .finalizeOutreachPurchase(draft.id, campaignId)
      await service.jobs.settle()

      const row = await outreachOf(draft.id)
      expect(row.approvedBy).toBe('automated-review')
      expect(row.approvedAt).not.toBeNull()
      expect(row.canvassRequestedAt).not.toBeNull()
      expect(requestCanvassers).toHaveBeenCalledTimes(1)
      expect(requestCanvassers).toHaveBeenCalledWith(
        'peerly-job-new',
        expect.objectContaining({ date: row.scheduledLocalDate }),
      )
      const [review] = await reviewsOf(draft.id)
      expect(review).toMatchObject({
        verdict: 'pass',
        shadow: false,
        autoApproved: true,
      })
      expect(track).toHaveBeenCalledWith(
        service.user.id,
        EVENTS.Outreach.CampaignApproved,
        { channel: 'sms', medium: 'text', approved_by: 'bot' },
      )
    })

    it('approves nothing with auto-approve off, and still records the shadow review', async () => {
      enabledFlags.delete(WIN_SMS_AUTO_APPROVE_FLAG)
      const row = await seedClean()

      await queueReview(row.id)

      expect((await outreachOf(row.id)).approvedAt).toBeNull()
      expect(requestCanvassers).not.toHaveBeenCalled()
      const [review] = await reviewsOf(row.id)
      expect(review).toMatchObject({ shadow: true, autoApproved: false })
    })

    it('approves nothing on a fail verdict', async () => {
      jsonCompletion.mockResolvedValue({
        object: {
          ...passVerdicts,
          voice_and_voting_claims: { verdict: 'fail' },
        },
        tokens: 30,
        inputTokens: 20,
        outputTokens: 10,
        model: 'claude-sonnet-4-6',
      })
      const row = await seedClean()

      await queueReview(row.id)

      expect((await outreachOf(row.id)).approvedAt).toBeNull()
      expect(requestCanvassers).not.toHaveBeenCalled()
      expect((await reviewsOf(row.id))[0]).toMatchObject({
        verdict: 'fail',
        autoApproved: false,
      })
    })

    it('rolls back and retries when Peerly fails, then approves once', async () => {
      requestCanvassers.mockRejectedValueOnce(new Error('peerly 502'))
      const row = await seedClean()

      await queueReview(row.id)

      const after = await outreachOf(row.id)
      expect(after.approvedBy).toBe('automated-review')
      expect(requestCanvassers).toHaveBeenCalledTimes(2)
      const reviews = await reviewsOf(row.id)
      expect(reviews).toHaveLength(1)
      expect(reviews[0]).toMatchObject({ autoApproved: true })
      expect(jsonCompletion).toHaveBeenCalledTimes(1)
    })

    it('retries while the payment is capturing and approves once it lands', async () => {
      const row = await seedClean()
      await service.prisma.outreachP2pSms.create({
        data: { outreachId: row.id, settleState: P2pSmsSettleState.capturing },
      })
      const satellite = service.prisma.outreachP2pSms
      const original = satellite.findUnique.bind(satellite)
      vi.spyOn(satellite, 'findUnique').mockImplementationOnce((async (
        ...args: Parameters<typeof original>
      ) => {
        const result = await original(...args)
        await satellite.update({
          where: { outreachId: row.id },
          data: { settleState: P2pSmsSettleState.captured },
        })
        return result
      }) as never)

      await queueReview(row.id)

      expect((await outreachOf(row.id)).approvedBy).toBe('automated-review')
      expect(requestCanvassers).toHaveBeenCalledTimes(1)
      expect(await reviewsOf(row.id)).toHaveLength(1)
    })

    it('leaves the text for staff when the payment never lands', async () => {
      const row = await seedClean()
      await service.prisma.outreachP2pSms.create({
        data: { outreachId: row.id, settleState: P2pSmsSettleState.capturing },
      })

      const result = await queueReview(row.id)

      expect(result.deadLetters).toHaveLength(0)
      expect((await outreachOf(row.id)).approvedAt).toBeNull()
      expect(requestCanvassers).not.toHaveBeenCalled()
      expect((await reviewsOf(row.id))[0]).toMatchObject({
        verdict: 'pass',
        autoApproved: false,
      })
    })

    it('books once when the same job is delivered twice', async () => {
      const row = await seedClean()

      await queueReview(row.id)
      await queueReview(row.id)

      expect(requestCanvassers).toHaveBeenCalledTimes(1)
      expect(await reviewsOf(row.id)).toHaveLength(1)
    })

    it('flags a closed send window as unsure and does not approve', async () => {
      const row = await seedClean({
        scheduledLocalDate: formatInTimeZone(
          addDays(new Date(), -2),
          EASTERN_TIMEZONE,
          'yyyy-MM-dd',
        ),
      })

      const result = await queueReview(row.id)

      expect(result.deadLetters).toHaveLength(0)
      expect((await outreachOf(row.id)).approvedAt).toBeNull()
      expect(requestCanvassers).not.toHaveBeenCalled()
      const [review] = await reviewsOf(row.id)
      expect(review).toMatchObject({ verdict: 'unsure', autoApproved: false })
      expect(review?.findings).toContainEqual(
        expect.objectContaining({ rule: 'send_window', verdict: 'unsure' }),
      )
      expect(track).toHaveBeenCalledWith(
        service.user.id,
        EVENTS.Outreach.CampaignReviewCompleted,
        expect.objectContaining({ verdict: 'unsure', reason: 'send_window' }),
        undefined,
        `outreach_review:${review?.id}`,
      )
    })

    it('tells staff and the candidate once when a pass is turned unsure by a closed send window', async () => {
      const row = await seedClean({
        scheduledLocalDate: formatInTimeZone(
          addDays(new Date(), -2),
          EASTERN_TIMEZONE,
          'yyyy-MM-dd',
        ),
      })

      await queueReview(row.id)
      await queueReview(row.id)

      const heldCalls = slackMessage.mock.calls
        .map(([message]) => JSON.stringify(message))
        .filter((text) => text.includes('Held for Review'))
      expect(heldCalls).toHaveLength(1)
      expect(heldCalls[0]).toContain('send window is closed')
      expect(sendEmail).toHaveBeenCalledTimes(1)
      const email = sendEmail.mock.calls[0]?.[0]
      expect(email.to).toBe(service.user.email)
      expect(email.message).toContain(
        'The send window for this text has closed.',
      )
    })

    it('does not overwrite a staff approval that lands just before the bot claims', async () => {
      const row = await seedClean()
      const satellite = service.prisma.outreachP2pSms
      const original = satellite.findUnique.bind(satellite)
      vi.spyOn(satellite, 'findUnique').mockImplementationOnce((async (
        ...args: Parameters<typeof original>
      ) => {
        const result = await original(...args)
        await service.prisma.outreach.update({
          where: { id: row.id },
          data: { approvedAt: new Date(), approvedBy: 'cas@goodparty.org' },
        })
        return result
      }) as never)

      const result = await queueReview(row.id)

      expect(result.deadLetters).toHaveLength(0)
      expect((await outreachOf(row.id)).approvedBy).toBe('cas@goodparty.org')
      expect(requestCanvassers).not.toHaveBeenCalled()
      expect((await reviewsOf(row.id))[0]).toMatchObject({
        autoApproved: false,
      })
    })

    it('does not approve text that was edited after the reviewed hash was checked', async () => {
      const row = await seedClean()
      const editedText = `${CLEAN_SCRIPT} Edited after the check.`
      const satellite = service.prisma.outreachP2pSms
      const original = satellite.findUnique.bind(satellite)
      vi.spyOn(satellite, 'findUnique').mockImplementationOnce((async (
        ...args: Parameters<typeof original>
      ) => {
        const result = await original(...args)
        await service.prisma.outreach.update({
          where: { id: row.id },
          data: { script: editedText, message: editedText },
        })
        return result
      }) as never)

      const result = await queueReview(row.id)

      expect(result.deadLetters).toHaveLength(0)
      const after = await outreachOf(row.id)
      expect(after.approvedAt).toBeNull()
      expect(after.approvedBy).toBeNull()
      expect(requestCanvassers).not.toHaveBeenCalled()
      expect((await reviewsOf(row.id))[0]).toMatchObject({
        autoApproved: false,
      })
    })

    it('does not approve a text staff denied during the model call', async () => {
      const row = await seedClean()
      const { promise: gate, resolve: release } = Promise.withResolvers<void>()
      const defaultImpl = jsonCompletion.getMockImplementation()
      jsonCompletion.mockImplementationOnce(async (...args: never[]) => {
        await gate
        return defaultImpl?.(...args)
      })

      const queued = queueReview(row.id)
      await vi.waitFor(() => expect(jsonCompletion).toHaveBeenCalledTimes(1))
      await service.prisma.outreach.update({
        where: { id: row.id },
        data: { deniedAt: new Date() },
      })
      release()
      await queued

      expect((await outreachOf(row.id)).approvedAt).toBeNull()
      expect(requestCanvassers).not.toHaveBeenCalled()
      expect(await reviewsOf(row.id)).toHaveLength(0)
    })
  })

  describe('edits', () => {
    it('reviews a candidate edit with the candidate_edit trigger', async () => {
      const row = await seedOutreach()

      const res = await candidateEdit(row.id, NEW_SCRIPT)
      await service.jobs.settle()

      expect(res.status).toBe(HttpStatus.OK)
      const reviews = await reviewsOf(row.id)
      expect(reviews).toHaveLength(1)
      expect(reviews[0]).toMatchObject({
        trigger: OutreachReviewTrigger.candidate_edit,
        messageHash: hashSmsMessage(NEW_SCRIPT),
      })
    })

    it('reviews a staff edit of an unapproved row with the staff_edit trigger', async () => {
      const row = await seedOutreach()

      const res = await staffEdit(row.id, NEW_SCRIPT)
      await service.jobs.settle()

      expect(res.status).toBe(HttpStatus.OK)
      const reviews = await reviewsOf(row.id)
      expect(reviews).toHaveLength(1)
      expect(reviews[0]).toMatchObject({
        trigger: OutreachReviewTrigger.staff_edit,
        messageHash: hashSmsMessage(NEW_SCRIPT),
      })
    })

    it('does not re-review a staff edit of an approved row', async () => {
      const row = await seedOutreach({ approvedAt: new Date() })

      const res = await staffEdit(row.id, NEW_SCRIPT)
      await service.jobs.settle()

      expect(res.status).toBe(HttpStatus.OK)
      expect(await reviewsOf(row.id)).toHaveLength(0)
    })

    it('reviews only the newest text after two quick edits', async () => {
      const row = await seedOutreach()

      const { promise: gate, resolve: release } = Promise.withResolvers<void>()
      const defaultImpl = jsonCompletion.getMockImplementation()
      jsonCompletion.mockImplementationOnce(async (...args: never[]) => {
        await gate
        return defaultImpl?.(...args)
      })

      await candidateEdit(row.id, NEW_SCRIPT)
      await vi.waitFor(() => expect(jsonCompletion).toHaveBeenCalledTimes(1))
      await candidateEdit(row.id, NEWER_SCRIPT)
      release()
      await service.jobs.settle()

      const reviews = await reviewsOf(row.id)
      expect(reviews.map((review) => review.messageHash)).toEqual([
        hashSmsMessage(NEWER_SCRIPT),
      ])
    })
  })

  describe('the worker', () => {
    const sendJob = (
      outreachId: number,
      messageHash: string,
      trigger: OutreachReviewTrigger = OutreachReviewTrigger.finalize,
    ) =>
      service.app
        .get(JobsService)
        .send('outreachSmsReview', { outreachId, messageHash, trigger })
        .then(() => service.jobs.settle())

    it('exits without writing when the text changed since the job was sent', async () => {
      const row = await seedOutreach()

      await sendJob(row.id, hashSmsMessage(NEW_SCRIPT))

      expect(await reviewsOf(row.id)).toHaveLength(0)
      expect(jsonCompletion).not.toHaveBeenCalled()
    })

    it('writes no second row when the same text is queued again', async () => {
      const row = await seedOutreach()

      await sendJob(row.id, hashSmsMessage(OLD_SCRIPT))
      await sendJob(row.id, hashSmsMessage(OLD_SCRIPT))

      expect(await reviewsOf(row.id)).toHaveLength(1)
    })

    it('saves nothing when staff approve the row during the model call', async () => {
      const row = await seedOutreach()
      const { promise: gate, resolve: release } = Promise.withResolvers<void>()
      const defaultImpl = jsonCompletion.getMockImplementation()
      jsonCompletion.mockImplementationOnce(async (...args: never[]) => {
        await gate
        return defaultImpl?.(...args)
      })

      await service.app.get(JobsService).send('outreachSmsReview', {
        outreachId: row.id,
        messageHash: hashSmsMessage(OLD_SCRIPT),
        trigger: OutreachReviewTrigger.finalize,
      })
      await vi.waitFor(() => expect(jsonCompletion).toHaveBeenCalledTimes(1))
      await service.prisma.outreach.update({
        where: { id: row.id },
        data: { approvedAt: new Date() },
      })
      release()
      await service.jobs.settle()

      expect(await reviewsOf(row.id)).toHaveLength(0)
      expect(track).not.toHaveBeenCalledWith(
        expect.anything(),
        EVENTS.Outreach.CampaignReviewCompleted,
        expect.anything(),
        expect.anything(),
        expect.anything(),
      )
    })

    it('skips an approved row', async () => {
      const row = await seedOutreach({ approvedAt: new Date() })

      await sendJob(row.id, hashSmsMessage(OLD_SCRIPT))

      expect(await reviewsOf(row.id)).toHaveLength(0)
    })

    it('retries a model failure and reviews the text once the model is back', async () => {
      const row = await seedOutreach()
      jsonCompletion.mockRejectedValueOnce(new Error('bedrock 503'))

      const result = await service.app
        .get(JobsService)
        .send('outreachSmsReview', {
          outreachId: row.id,
          messageHash: hashSmsMessage(OLD_SCRIPT),
          trigger: OutreachReviewTrigger.finalize,
        })
        .then(() => service.jobs.settle({ allowDeadLetters: true }))

      expect(jsonCompletion).toHaveBeenCalledTimes(2)
      expect(result.deadLetters).toHaveLength(0)
      expect(await reviewsOf(row.id)).toHaveLength(1)
    })

    it('leaves the text for staff when the model stays down, with no review, notice or approval', async () => {
      enabledFlags.add(WIN_SMS_AUTO_APPROVE_FLAG)
      const row = await seedOutreach({
        script: CLEAN_SCRIPT,
        message: CLEAN_SCRIPT,
      })
      jsonCompletion.mockRejectedValue(new Error('bedrock 503'))

      const result = await service.app
        .get(JobsService)
        .send('outreachSmsReview', {
          outreachId: row.id,
          messageHash: hashSmsMessage(CLEAN_SCRIPT),
          trigger: OutreachReviewTrigger.finalize,
        })
        .then(() => service.jobs.settle({ allowDeadLetters: true }))

      expect(jsonCompletion).toHaveBeenCalledTimes(3)
      expect(result.deadLetters).toHaveLength(0)
      expect(await reviewsOf(row.id)).toHaveLength(0)
      const after = await service.prisma.outreach.findUniqueOrThrow({
        where: { id: row.id },
      })
      expect(after.approvedAt).toBeNull()
      expect(requestCanvassers).not.toHaveBeenCalled()
      expect(sendEmail).not.toHaveBeenCalled()
      expect(slackMessage).not.toHaveBeenCalled()
    })

    it('dead-letters when the review cannot be saved, instead of dropping it', async () => {
      const row = await seedOutreach()
      const create = vi
        .spyOn(service.prisma.outreachReview, 'create')
        .mockRejectedValue(new Error('db down'))
      onTestFinished(() => create.mockRestore())

      const result = await service.app
        .get(JobsService)
        .send('outreachSmsReview', {
          outreachId: row.id,
          messageHash: hashSmsMessage(OLD_SCRIPT),
          trigger: OutreachReviewTrigger.finalize,
        })
        .then(() => service.jobs.settle({ allowDeadLetters: true }))

      expect(result.deadLetters).toHaveLength(1)
      expect(result.deadLetters[0]?.name).toBe('outreachSmsReview')
      expect(await reviewsOf(row.id)).toHaveLength(0)
    })
  })

  describe('flagged text notices', () => {
    const failVerdicts = {
      ...passVerdicts,
      voice_and_voting_claims: { verdict: 'fail' },
      engagement_prompt: { verdict: 'unsure' },
    }
    const verdictWith = (object: typeof passVerdicts | typeof failVerdicts) =>
      jsonCompletion.mockResolvedValue({
        object,
        tokens: 30,
        inputTokens: 20,
        outputTokens: 10,
        model: 'claude-sonnet-4-6',
      })
    // A candidate edit posts its own edit notice to the same channel.
    const flaggedSlackCalls = () =>
      slackMessage.mock.calls
        .map(([message]) => JSON.stringify(message))
        .filter((text) => /Failed Review|Held for Review/.test(text))
    const slackText = () => flaggedSlackCalls()[0]
    const getDetail = (id: number) =>
      service.client.get(`/v1/outreach/${id}`, {
        headers: { 'x-organization-slug': orgSlug },
      })

    it('tells staff and the candidate once when a live review fails', async () => {
      enabledFlags.add(WIN_SMS_AUTO_APPROVE_FLAG)
      verdictWith(failVerdicts)
      const row = await seedOutreach()

      await candidateEdit(row.id, NEW_SCRIPT)
      await service.jobs.settle()

      expect(flaggedSlackCalls()).toHaveLength(1)
      expect(slackText()).toContain('Failed Review')
      expect(slackText()).toContain('misleading claim about voting')
      expect(slackText()).toContain(`/dashboard/sms-outreach/${row.id}`)
      expect(slackText()).not.toContain('engagement prompt')
      expect(sendEmail).toHaveBeenCalledTimes(1)
      const email = sendEmail.mock.calls[0]?.[0]
      expect(email.to).toBe(service.user.email)
      expect(email.message).toContain('Some claims about voting')
      expect(email.html).toContain('What to fix:<br />- ')
      expect(email.message).not.toContain('A question can help')
      expect(email.message).toContain('for ')

      const detail = await getDetail(row.id)
      expect(detail.data.review).toMatchObject({ verdict: 'fail' })
      expect(detail.data.review.findings).toContainEqual(
        expect.objectContaining({ rule: 'voice_and_voting_claims' }),
      )
    })

    it('does not notify again when the same text is queued again', async () => {
      enabledFlags.add(WIN_SMS_AUTO_APPROVE_FLAG)
      verdictWith(failVerdicts)
      const row = await seedOutreach()
      const send = () =>
        service.app
          .get(JobsService)
          .send('outreachSmsReview', {
            outreachId: row.id,
            messageHash: hashSmsMessage(OLD_SCRIPT),
            trigger: OutreachReviewTrigger.finalize,
          })
          .then(() => service.jobs.settle())

      await send()
      await send()

      expect(flaggedSlackCalls()).toHaveLength(1)
      expect(sendEmail).toHaveBeenCalledTimes(1)
    })

    it('notifies no one and shows no review for a shadow review', async () => {
      verdictWith(failVerdicts)
      const row = await seedOutreach()

      await candidateEdit(row.id, NEW_SCRIPT)
      await service.jobs.settle()

      expect(await reviewsOf(row.id)).toHaveLength(1)
      expect(flaggedSlackCalls()).toHaveLength(0)
      expect(sendEmail).not.toHaveBeenCalled()
      expect((await getDetail(row.id)).data.review).toBeNull()
    })

    it('notifies no one when a live review passes', async () => {
      enabledFlags.add(WIN_SMS_AUTO_APPROVE_FLAG)
      const row = await seedOutreach()

      await candidateEdit(row.id, NEW_SCRIPT)
      await service.jobs.settle()

      expect(flaggedSlackCalls()).toHaveLength(0)
      expect(sendEmail).not.toHaveBeenCalled()
      expect((await getDetail(row.id)).data.review).toBeNull()
    })

    it('still emails the candidate when the Slack post fails', async () => {
      enabledFlags.add(WIN_SMS_AUTO_APPROVE_FLAG)
      verdictWith(failVerdicts)
      slackMessage.mockRejectedValue(new Error('slack down'))
      const row = await seedOutreach()

      await candidateEdit(row.id, NEW_SCRIPT)
      await service.jobs.settle()

      expect(sendEmail).toHaveBeenCalledTimes(1)
    })

    it('shows no review once staff approve the flagged text', async () => {
      enabledFlags.add(WIN_SMS_AUTO_APPROVE_FLAG)
      verdictWith(failVerdicts)
      const row = await seedOutreach()
      await candidateEdit(row.id, NEW_SCRIPT)
      await service.jobs.settle()
      expect((await getDetail(row.id)).data.review).not.toBeNull()

      await service.prisma.outreach.update({
        where: { id: row.id },
        data: { approvedAt: new Date() },
      })

      expect((await getDetail(row.id)).data.review).toBeNull()
    })

    it('hides the old reason after an edit, until the new text is reviewed', async () => {
      enabledFlags.add(WIN_SMS_AUTO_APPROVE_FLAG)
      verdictWith(failVerdicts)
      const row = await seedOutreach()
      await candidateEdit(row.id, NEW_SCRIPT)
      await service.jobs.settle()

      await service.prisma.outreach.update({
        where: { id: row.id },
        data: { script: NEWER_SCRIPT, message: NEWER_SCRIPT },
      })

      expect((await getDetail(row.id)).data.review).toBeNull()
    })
  })
})
