import { randomUUID } from 'node:crypto'
import type { LanguageModelV3StreamPart } from '@ai-sdk/provider'
import { BadGatewayException } from '@nestjs/common'
import { simulateReadableStream } from 'ai'
import { MockLanguageModelV3 } from 'ai/test'
import { addDays, format, subDays, subMinutes } from 'date-fns'
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
  type MockInstance,
} from 'vitest'
import { useTestService } from '@/test-service'
import { AgentModels } from '@/agents/agentModels'
import { AGENT_RUN_QUEUE } from '@/agents/agentRunQueue'
import { AgentsService } from '@/agents/agents.service'
import { AnalyticsService } from '@/analytics/analytics.service'
import { ExperimentRunsService } from '@/agentExperiments/services/experimentRuns.service'
import { CrmCampaignsService } from '@/campaigns/services/crmCampaigns.service'
import { JobsService } from '@/jobs/jobs.service'
import { disableVendorCrons } from '@/shared/test-utils/appEnvOverrides'
import * as sleepUtil from '@/shared/util/sleep.util'
import { PeerlyCvVerificationStatus } from '@/vendors/peerly/peerly.types'
import { PEERLY_USECASE } from '@/vendors/peerly/services/peerly.const'
import { PeerlyIdentityService } from '@/vendors/peerly/services/peerlyIdentity.service'
import { EVENTS } from '@/vendors/segment/segment.types'
import { SlackService } from '@/vendors/slack/services/slack.service'
import { SlackChannel } from '@/vendors/slack/slackService.types'
import { WebsitesService } from '@/websites/services/websites.service'
import {
  AgentRunStatus,
  ExperimentRunStatus,
  OfficeLevel,
  Prisma,
  TcrComplianceStatus,
} from '../../../generated/prisma'
import { CampaignTcrComplianceService } from '../services/campaignTcrCompliance.service'

// Every test runs the real 10DLC jobs and schedules on the real pg-boss
// workers (src/jobs/AGENTS.md § Tests).
const service = useTestService({ jobs: true })

const electionDateIn = (days: number) =>
  format(addDays(new Date(), days), 'yyyy-MM-dd')

// Passes the kickoff's publish gate: a genuine bio and a genuine issue.
const publishableContent = {
  about: {
    bio: `<p>${'a'.repeat(600)}</p>`,
    issues: [{ title: 'Roads', description: 'Fix the roads' }],
  },
}

let seq = 0

// A campaign of its own user, so the scans and the report (which skip
// internal accounts) see it. Pass `owner` to put it on the test user.
const seedCampaign = async (
  overrides: Partial<Prisma.CampaignUncheckedCreateInput> = {},
  owner?: { id: number },
) => {
  seq += 1
  const unique = `${Date.now()}-${seq}`
  const userId =
    owner?.id ??
    (
      await service.prisma.user.create({
        data: {
          email: `candidate-${unique}@example.com`,
          firstName: 'Jane',
          lastName: 'Doe',
        },
      })
    ).id
  const slug = `tcr-jobs-${unique}`
  await service.prisma.organization.create({
    data: { slug, ownerId: userId },
  })
  return service.prisma.campaign.create({
    data: {
      slug,
      organizationSlug: slug,
      userId,
      isPro: true,
      placeId: 'place-123',
      details: { electionDate: electionDateIn(60) },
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

const recordOf = (id: string) =>
  service.prisma.tcrCompliance.findUniqueOrThrow({ where: { id } })

afterEach(() => {
  vi.unstubAllEnvs()
})

describe('tcrComplianceStatusSweep', () => {
  let track: ReturnType<typeof vi.spyOn>

  beforeEach(() => {
    track = vi
      .spyOn(service.app.get(AnalyticsService), 'track')
      .mockResolvedValue({ event: 'tracked', userId: 'tracked' })
    vi.spyOn(service.app.get(AnalyticsService), 'identify').mockResolvedValue(
      undefined,
    )
  })

  const seedPending = async (peerlyIdentityId: string) => {
    const campaign = await seedCampaign()
    return seedRecord(campaign.id, {
      status: TcrComplianceStatus.pending,
      peerlyIdentityId,
      peerlyCvStatus: PeerlyCvVerificationStatus.VERIFIED,
    })
  }

  it('approves each pending registration whose usecase Peerly activated', async () => {
    const active = await seedPending('peerly-active')
    const waiting = await seedPending('peerly-waiting')
    vi.spyOn(
      service.app.get(PeerlyIdentityService),
      'getIdentityUseCases',
    ).mockImplementation(async (identityId) =>
      identityId === 'peerly-active'
        ? [{ usecase: PEERLY_USECASE, activated: 1 }]
        : [],
    )

    await service.jobs.runSchedule('tcrComplianceStatusSweep')

    expect((await recordOf(active.id)).status).toBe(
      TcrComplianceStatus.approved,
    )
    expect((await recordOf(waiting.id)).status).toBe(
      TcrComplianceStatus.pending,
    )
    const { userId } = await service.prisma.campaign.findUniqueOrThrow({
      where: { id: active.campaignId },
    })
    expect(track).toHaveBeenCalledWith(
      userId,
      EVENTS.Outreach.ComplianceCompleted,
    )
  })

  it('dead-letters only the check whose Peerly call keeps failing', async () => {
    const active = await seedPending('peerly-active')
    const failing = await seedPending('peerly-down')
    vi.spyOn(
      service.app.get(PeerlyIdentityService),
      'getIdentityUseCases',
    ).mockImplementation(async (identityId) => {
      if (identityId === 'peerly-down') {
        throw new BadGatewayException('Peerly down')
      }
      return [{ usecase: PEERLY_USECASE, activated: 1 }]
    })

    const { deadLetters } = await service.jobs.runSchedule(
      'tcrComplianceStatusSweep',
      { allowDeadLetters: true },
    )

    expect(deadLetters).toEqual([
      {
        name: 'tcrComplianceStatusCheck',
        data: { tcrComplianceId: failing.id },
        error: 'Peerly down',
      },
    ])
    expect((await recordOf(active.id)).status).toBe(
      TcrComplianceStatus.approved,
    )
  })
})

describe('tcrUnsubmittedUsecaseSweep', () => {
  // A retry can start while the attempt it replaces is still in a Peerly
  // call (a timeout, or a deploy that requeues a running job). The direct
  // call below stands in for that leftover attempt.
  it('mints one CV token when a run overlaps a pass still in Peerly', async () => {
    const campaign = await seedCampaign()
    await seedRecord(campaign.id, {
      status: TcrComplianceStatus.submitted,
      peerlyIdentityId: 'peerly-verified',
      peerlyCvStatus: PeerlyCvVerificationStatus.VERIFIED,
    })
    const peerly = service.app.get(PeerlyIdentityService)
    let enterPeerly: () => void = () => undefined
    const inPeerly = new Promise<void>((resolve) => {
      enterPeerly = resolve
    })
    let releasePeerly: () => void = () => undefined
    const peerlyAnswers = new Promise<void>((resolve) => {
      releasePeerly = resolve
    })
    vi.spyOn(peerly, 'getIdentityProfile').mockImplementation(async () => {
      enterPeerly()
      await peerlyAnswers
      return { profile: { status: 'pending' } } as never
    })
    const mint = vi
      .spyOn(peerly, 'createCampaignVerifyToken')
      .mockResolvedValue('cv-token')

    const leftover = service.app
      .get(CampaignTcrComplianceService)
      .runUnsubmittedUsecaseSweep()
    await inPeerly
    await service.jobs.runSchedule('tcrUnsubmittedUsecaseSweep')
    expect(mint).not.toHaveBeenCalled()

    releasePeerly()
    await leftover
    expect(mint).toHaveBeenCalledOnce()
  })

  // A pass that died mid-submission leaves its claim behind. The record's
  // Peerly profile is still `pending`, so its usecase was never submitted.
  it('takes over a claim a dead pass left, and clears its own when done', async () => {
    const campaign = await seedCampaign()
    const record = await seedRecord(campaign.id, {
      status: TcrComplianceStatus.submitted,
      peerlyIdentityId: 'peerly-stale-claim',
      peerlyCvStatus: PeerlyCvVerificationStatus.VERIFIED,
      usecaseSubmitClaimedAt: subMinutes(new Date(), 11),
    })
    const peerly = service.app.get(PeerlyIdentityService)
    vi.spyOn(peerly, 'getIdentityProfile').mockResolvedValue({
      profile: { status: 'pending' },
    } as never)
    const mint = vi
      .spyOn(peerly, 'createCampaignVerifyToken')
      .mockResolvedValue('cv-token')

    await service.jobs.runSchedule('tcrUnsubmittedUsecaseSweep')

    expect(mint).toHaveBeenCalledOnce()
    expect((await recordOf(record.id)).usecaseSubmitClaimedAt).toBeNull()
  })
})

describe('agenticComplianceKickoff', () => {
  let dispatchRun: ReturnType<typeof vi.spyOn>
  let getContentForCampaign: MockInstance<
    WebsitesService['getContentForCampaign']
  >

  beforeEach(() => {
    vi.spyOn(
      service.app.get(CrmCampaignsService),
      'trackCampaign',
    ).mockResolvedValue(undefined)
    vi.spyOn(service.app.get(SlackService), 'message').mockResolvedValue(
      undefined,
    )
    getContentForCampaign = vi
      .spyOn(service.app.get(WebsitesService), 'getContentForCampaign')
      .mockResolvedValue(publishableContent)
    // Back to the real dispatchRun, which a test may have stubbed.
    dispatchRun = vi
      .spyOn(service.app.get(ExperimentRunsService), 'dispatchRun')
      .mockReset()
  })

  afterEach(() => {
    getContentForCampaign.mockRestore()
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

  const submitAsPro = async () => {
    const campaign = await seedCampaign({}, service.user)
    const res = await service.client.post(
      '/v1/campaigns/tcr-compliance/agentic',
      submission,
      { headers: { 'x-organization-slug': campaign.slug } },
    )
    expect(res.status).toBe(202)
    return campaign
  }

  it('dispatches the compliance agent for a paid submission', async () => {
    dispatchRun.mockResolvedValue({ runId: 'run-kickoff' } as never)

    const campaign = await submitAsPro()
    await service.jobs.settle()

    expect(dispatchRun).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        type: 'compliance_setup',
        params: expect.objectContaining({
          campaign_id: campaign.id,
          trigger: 'initial',
        }),
      }),
    )
    const record = await service.prisma.tcrCompliance.findUniqueOrThrow({
      where: { campaignId: campaign.id },
    })
    expect(record.kickoffSentAt).not.toBeNull()
    expect(record.agenticRunId).toBe('run-kickoff')
    // The kickoff guaranteed the agent a website to publish.
    expect(
      await service.prisma.website.findUnique({
        where: { campaignId: campaign.id },
      }),
    ).not.toBeNull()
  })

  it.each([
    { isPro: false, filing: {} },
    { isPro: true, filing: { status: TcrComplianceStatus.rejected } },
    { isPro: true, filing: { status: TcrComplianceStatus.error } },
    { isPro: true, filing: { cvValidationFailedAt: new Date() } },
  ])(
    'does not enqueue or dispatch an ineligible PMF kickoff: %j',
    async (fixture) => {
      vi.stubEnv('AGENTS_ON_GP_API', '')
      const campaign = await seedCampaign(
        { isPro: fixture.isPro },
        service.user,
      )
      const record = await seedRecord(campaign.id, fixture.filing)
      const jobs = service.app.get(JobsService)
      const send = vi.spyOn(jobs, 'send')
      await service.app
        .get(CampaignTcrComplianceService)
        .enqueueAgenticKickoffIfNeeded(campaign.id)
      expect(send).not.toHaveBeenCalled()

      await jobs.send('agenticComplianceKickoff', {
        campaignId: campaign.id,
        tcrComplianceId: record.id,
        clerkUserId: 'test-clerk-owner',
      })
      await service.jobs.settle()
      expect(dispatchRun).not.toHaveBeenCalled()
      expect((await recordOf(record.id)).kickoffSentAt).toBeNull()
      expect(await service.prisma.website.count()).toBe(0)
    },
  )

  it('does not dispatch PMF over a queued SDK run after a switch back', async () => {
    vi.stubEnv('AGENTS_ON_GP_API', '')
    const campaign = await seedCampaign({}, service.user)
    await service.prisma.agentRun.create({
      data: {
        agentName: 'compliance_setup',
        organizationSlug: campaign.slug,
        status: 'queued',
        manifest: {},
        shapeHash: 'fixture',
        input: { campaignId: campaign.id },
      },
    })
    const res = await service.client.post(
      '/v1/campaigns/tcr-compliance/agentic',
      submission,
      { headers: { 'x-organization-slug': campaign.slug } },
    )
    expect(res.status).toBe(202)
    await service.jobs.settle()

    expect(dispatchRun).not.toHaveBeenCalled()
    const record = await service.prisma.tcrCompliance.findUniqueOrThrow({
      where: { campaignId: campaign.id },
    })
    expect(record.kickoffSentAt).not.toBeNull()
    expect(record.agenticDispatchAttemptedAt).toBeNull()
  })

  it('leaves no claim without a job when the kickoff send fails', async () => {
    const send = vi
      .spyOn(service.app.get(JobsService), 'send')
      .mockRejectedValueOnce(new Error('pg-boss insert failed'))
    const campaign = await seedCampaign({}, service.user)

    const res = await service.client.post(
      '/v1/campaigns/tcr-compliance/agentic',
      submission,
      { headers: { 'x-organization-slug': campaign.slug } },
    )

    expect(res.status).toBeGreaterThanOrEqual(500)
    expect(send).toHaveBeenCalledOnce()
    const record = await service.prisma.tcrCompliance.findUniqueOrThrow({
      where: { campaignId: campaign.id },
    })
    // The claim rolled back with the send, so the record has no kickoff to
    // wait on; `error` lets the candidate's resubmit recreate it.
    expect(record.kickoffSentAt).toBeNull()
    expect(record.status).toBe(TcrComplianceStatus.error)
    await service.jobs.settle()
    expect(dispatchRun).not.toHaveBeenCalled()
  })

  // Previews: no agent dispatch queue, so dispatchRun creates no run.
  it('completes without a run when no agent queue is configured', async () => {
    const campaign = await submitAsPro()
    await service.jobs.settle()

    expect(dispatchRun).toHaveBeenCalledOnce()
    const record = await service.prisma.tcrCompliance.findUniqueOrThrow({
      where: { campaignId: campaign.id },
    })
    expect(record.agenticRunId).toBeNull()
    expect(record.agenticDispatchAttemptedAt).toBeNull()
    expect(record.status).toBe(TcrComplianceStatus.submitted)
  })

  it('the stranded sweep kicks off open paid records and skips ones past the cutoff', async () => {
    dispatchRun.mockResolvedValue({ runId: 'run-swept' } as never)
    const closed = await seedCampaign(
      { details: { electionDate: electionDateIn(10) } },
      service.user,
    )
    const open = await seedCampaign({}, service.user)
    const createdAt = subMinutes(new Date(), 30)
    const closedRecord = await seedRecord(closed.id, { createdAt })
    const openRecord = await seedRecord(open.id, { createdAt })

    await service.jobs.runSchedule('tcrStrandedKickoffSweep')

    expect(dispatchRun).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        params: expect.objectContaining({ campaign_id: open.id }),
      }),
    )
    expect((await recordOf(openRecord.id)).agenticRunId).toBe('run-swept')
    expect((await recordOf(closedRecord.id)).kickoffSentAt).toBeNull()
  })

  it('the stranded sweep leaves alone a record claimed since it read it', async () => {
    const campaign = await seedCampaign({}, service.user)
    const record = await seedRecord(campaign.id, {
      createdAt: subMinutes(new Date(), 30),
    })
    // The payment webhook claims the record while the sweep checks its
    // profile, between the sweep's read and its claim.
    const claimedAt = subMinutes(new Date(), 1)
    vi.spyOn(
      service.app.get(WebsitesService),
      'getContentForCampaign',
    ).mockImplementation(async () => {
      await service.prisma.tcrCompliance.update({
        where: { id: record.id },
        data: { kickoffSentAt: claimedAt },
      })
      return publishableContent
    })

    await service.jobs.runSchedule('tcrStrandedKickoffSweep')

    expect(dispatchRun).not.toHaveBeenCalled()
    expect((await recordOf(record.id)).kickoffSentAt).toEqual(claimedAt)
  })
})

describe('native compliance worker eligibility and ownership', () => {
  const enqueue = async (
    campaign: Awaited<ReturnType<typeof seedCampaign>>,
    record: Awaited<ReturnType<typeof seedRecord>>,
    runChanges: Prisma.AgentRunUpdateInput = {},
    afterEnqueue?: (tx: Prisma.TransactionClient) => Promise<void>,
  ) =>
    service.prisma.$transaction(async (tx) => {
      const { runId } = await service.app.get(AgentsService).run(
        'compliance_setup',
        {
          organizationSlug: campaign.organizationSlug,
          campaignId: campaign.id,
          tcrComplianceId: record.id,
          candidateLastName: 'Doe',
          electionDate: electionDateIn(60),
        },
        { tx },
      )
      await tx.agentRun.update({ where: { id: runId }, data: runChanges })
      await tx.tcrCompliance.update({
        where: { id: record.id },
        data: { agenticRunId: runId },
      })
      await afterEnqueue?.(tx)
      return runId
    })

  const runOf = (id: string) =>
    service.prisma.agentRun.findUniqueOrThrow({ where: { id } })

  const mockOutput = (
    output: Prisma.InputJsonObject,
    onModelCall?: () => Promise<void>,
  ) => {
    const stream = vi.fn(async () => {
      await onModelCall?.()
      return {
        stream: simulateReadableStream<LanguageModelV3StreamPart>({
          chunks: [
            {
              type: 'tool-call',
              toolCallId: 'submit',
              toolName: 'submitOutput',
              input: JSON.stringify({ output }),
            },
            {
              type: 'finish',
              finishReason: { unified: 'tool-calls', raw: 'tool_use' },
              usage: {
                inputTokens: {
                  total: 1,
                  noCache: 1,
                  cacheRead: 0,
                  cacheWrite: 0,
                },
                outputTokens: { total: 1, text: 1, reasoning: 0 },
              },
            },
          ],
        }),
      }
    })
    vi.spyOn(service.app.get(AgentModels), 'resolve').mockReturnValue({
      model: new MockLanguageModelV3({ doStream: stream }),
      modelId: 'claude-sonnet-4-6',
      provider: 'anthropic',
    })
    return stream
  }

  it.each([
    { campaign: { isPro: false }, filing: {}, reason: 'not Pro' },
    {
      campaign: {},
      filing: { status: TcrComplianceStatus.rejected },
      reason: 'unresolved',
    },
    {
      campaign: {},
      filing: { cvValidationFailedAt: new Date() },
      reason: 'validation hold',
    },
  ])(
    'refuses a queued run before the model when it hits $reason',
    async (fixture) => {
      const campaign = await seedCampaign()
      const record = await seedRecord(campaign.id)
      const stream = mockOutput({
        outcome: 'submitted',
        peerlyIdentityId: null,
      })
      const runId = await enqueue(campaign, record, {}, async (tx) => {
        await tx.campaign.update({
          where: { id: campaign.id },
          data: fixture.campaign,
        })
        await tx.tcrCompliance.update({
          where: { id: record.id },
          data: fixture.filing,
        })
      })

      await service.jobs.settle({ allowDeadLetters: true })

      expect(stream).not.toHaveBeenCalled()
      expect(await runOf(runId)).toMatchObject({
        status: AgentRunStatus.failed,
        error: expect.stringContaining(fixture.reason),
        artifact: null,
      })
    },
  )

  it('reopens kickoff after an owned run fails unpaid and Pro is restored', async () => {
    vi.stubEnv('AGENTS_ON_GP_API', 'compliance_setup')
    const campaign = await seedCampaign()
    await service.prisma.user.update({
      where: { id: campaign.userId },
      data: { clerkId: 'test-clerk-owner' },
    })
    await service.prisma.website.create({
      data: {
        campaignId: campaign.id,
        vanityPath: campaign.slug,
        content: publishableContent,
      },
    })
    const record = await seedRecord(campaign.id, { kickoffSentAt: new Date() })
    const stream = mockOutput({ outcome: 'submitted', peerlyIdentityId: null })
    const failedId = await enqueue(campaign, record, {}, async (tx) => {
      await tx.campaign.update({
        where: { id: campaign.id },
        data: { isPro: false },
      })
    })

    const { deadLetters } = await service.jobs.settle({
      allowDeadLetters: true,
    })

    expect(deadLetters).toHaveLength(1)
    expect(stream).not.toHaveBeenCalled()
    expect((await runOf(failedId)).status).toBe(AgentRunStatus.failed)
    expect(await recordOf(record.id)).toMatchObject({
      kickoffSentAt: null,
      agenticRunId: failedId,
    })

    await service.prisma.campaign.update({
      where: { id: campaign.id },
      data: { isPro: true },
    })
    await service.app
      .get(CampaignTcrComplianceService)
      .enqueueAgenticKickoffIfNeeded(campaign.id)
    expect(await service.jobs.settle({ allowDeadLetters: true })).toMatchObject(
      {
        deadLetters,
      },
    )

    const restored = await recordOf(record.id)
    expect(restored.kickoffSentAt).not.toBeNull()
    expect(restored.agenticRunId).not.toBe(failedId)
    expect((await runOf(restored.agenticRunId ?? '')).status).toBe(
      AgentRunStatus.completed,
    )
    expect(stream).toHaveBeenCalledOnce()
  })

  it.each([false, true])(
    'preserves the owner’s rejection artifact (already saved: %s)',
    async (saved) => {
      const campaign = await seedCampaign()
      const record = await seedRecord(campaign.id)
      const artifact = { outcome: 'blocked', reason: 'peerly_rejection' }
      const stream = mockOutput(artifact, async () => {
        await service.prisma.tcrCompliance.update({
          where: { id: record.id },
          data: { status: TcrComplianceStatus.rejected },
        })
      })
      const runId = await enqueue(
        campaign,
        record,
        saved ? { artifact } : {},
        async (tx) => {
          if (!saved) return
          await tx.tcrCompliance.update({
            where: { id: record.id },
            data: { status: TcrComplianceStatus.rejected },
          })
        },
      )

      await service.jobs.settle()

      expect(stream).toHaveBeenCalledTimes(saved ? 0 : 1)
      expect(await runOf(runId)).toMatchObject({
        status: AgentRunStatus.failed,
        error: 'peerly_rejection',
        artifact,
      })
      expect((await recordOf(record.id)).agenticRunId).toBe(runId)
    },
  )

  it.each(['wait', 'shape change'] as const)(
    'moves the filing to the successor on %s',
    async (reason) => {
      const campaign = await seedCampaign()
      const record = await seedRecord(campaign.id)
      const shouldWait = reason === 'wait'
      mockOutput(
        shouldWait
          ? { outcome: 'wait', reason: 'transient' }
          : { outcome: 'submitted', peerlyIdentityId: null },
      )
      const runId = await enqueue(
        campaign,
        record,
        shouldWait ? {} : { shapeHash: 'old-shape' },
      )
      service.app.get(JobsService).wakeWorkersForTest([AGENT_RUN_QUEUE])

      await vi.waitFor(
        async () => {
          const current = await recordOf(record.id)
          expect(current.agenticRunId).not.toBe(runId)
          const next = await runOf(current.agenticRunId ?? '')
          expect(next.status).toBe(
            shouldWait ? AgentRunStatus.queued : AgentRunStatus.completed,
          )
          expect(next.input).toMatchObject({
            tcrComplianceId: record.id,
            resumeAttempts: shouldWait ? 1 : 0,
          })
        },
        { timeout: 5_000 },
      )
      expect((await runOf(runId)).status).toBe(AgentRunStatus.superseded)
    },
  )
})

describe('old worker writes with the compliance compatibility triggers', () => {
  it.each([0, 1])(
    'moves native filing ownership for a replacement or continuation (attempt %i)',
    async (resumeAttempts) => {
      const campaign = await seedCampaign()
      const record = await seedRecord(campaign.id)
      const input = { campaignId: campaign.id, tcrComplianceId: record.id }
      const previous = await service.prisma.agentRun.create({
        data: {
          agentName: 'compliance_setup',
          organizationSlug: campaign.organizationSlug,
          status: AgentRunStatus.running,
          input: { ...input, resumeAttempts: 0 },
          manifest: {},
          shapeHash: 'old-shape',
          createdAt: subMinutes(new Date(), 1),
        },
      })
      await service.prisma.tcrCompliance.update({
        where: { id: record.id },
        data: { agenticRunId: previous.id },
      })
      const successorId = randomUUID()
      await service.prisma.$transaction(async (tx) => {
        await tx.agentRun.update({
          where: { id: previous.id },
          data: { status: AgentRunStatus.superseded },
        })
        await tx.$executeRaw`
          INSERT INTO agent_run (
            id, organization_slug, agent_name, status, input, manifest,
            shape_hash, created_at, updated_at
          ) VALUES (
            ${successorId}, ${campaign.organizationSlug}, 'compliance_setup',
            'queued', ${JSON.stringify({ ...input, resumeAttempts })}::jsonb,
            '{}'::jsonb, 'new-shape', NOW() AT TIME ZONE 'UTC',
            NOW() AT TIME ZONE 'UTC'
          )
        `
      })

      expect((await recordOf(record.id)).agenticRunId).toBe(successorId)
    },
  )

  it('moves PMF filing ownership from a parked predecessor and only clears the failed owner’s kickoff', async () => {
    const campaign = await seedCampaign()
    const kickoffSentAt = new Date()
    const record = await seedRecord(campaign.id, { kickoffSentAt })
    const params = {
      campaign_id: campaign.id,
      clerk_user_id: 'test-clerk-owner',
      trigger: 'initial',
    }
    const previous = await service.prisma.experimentRun.create({
      data: {
        experimentType: 'compliance_setup',
        organizationSlug: campaign.organizationSlug,
        status: ExperimentRunStatus.AWAITING_RESUME,
        params,
        createdAt: subMinutes(kickoffSentAt, 1),
      },
    })
    await service.prisma.tcrCompliance.update({
      where: { id: record.id },
      data: { agenticRunId: previous.runId },
    })
    const successorId = randomUUID()
    const resumeParams = { ...params, trigger: 'recovery_resume' }
    await service.prisma.$executeRaw`
      INSERT INTO experiment_run (
        run_id, organization_slug, experiment_type, status, params,
        resume_attempts, created_at, updated_at
      ) VALUES (
        ${successorId}, ${campaign.organizationSlug}, 'compliance_setup',
        'QUEUED', ${JSON.stringify(resumeParams)}::jsonb, 1,
        NOW() AT TIME ZONE 'UTC', NOW() AT TIME ZONE 'UTC'
      )
    `
    expect((await recordOf(record.id)).agenticRunId).toBe(successorId)

    await service.prisma.campaign.update({
      where: { id: campaign.id },
      data: { isPro: false },
    })
    await service.prisma.experimentRun.update({
      where: { runId: previous.runId },
      data: { status: ExperimentRunStatus.FAILED },
    })
    expect((await recordOf(record.id)).kickoffSentAt).toEqual(kickoffSentAt)

    await service.prisma.experimentRun.update({
      where: { runId: successorId },
      data: { status: ExperimentRunStatus.FAILED },
    })
    expect(await recordOf(record.id)).toMatchObject({
      agenticRunId: successorId,
      kickoffSentAt: null,
    })
  })
})

describe('CV status scans', () => {
  let retrieve: ReturnType<typeof vi.spyOn>

  beforeEach(() => {
    // The scans pace retrieve_cv a minute apart.
    vi.spyOn(sleepUtil, 'sleep').mockResolvedValue(undefined)
    retrieve = vi
      .spyOn(
        service.app.get(PeerlyIdentityService),
        'retrieveCampaignVerifyDetails',
      )
      .mockResolvedValue({
        status: PeerlyCvVerificationStatus.IN_REVIEW,
        pinDelivery: null,
      } as never)
  })

  const seedInFlight = async () => {
    const campaign = await seedCampaign()
    return seedRecord(campaign.id, {
      status: TcrComplianceStatus.submitted,
      peerlyIdentityId: `peerly-${campaign.id}`,
      peerlySubmissionStartedAt: new Date(),
    })
  }

  it.each(['cvStatusScan', 'cvStatusFreshScan'] as const)(
    '%s records the CV status Peerly reports',
    async (schedule) => {
      const record = await seedInFlight()

      await service.jobs.runSchedule(schedule)

      expect(retrieve).toHaveBeenCalledOnce()
      expect((await recordOf(record.id)).peerlyCvStatus).toBe(
        PeerlyCvVerificationStatus.IN_REVIEW,
      )
    },
  )

  it.each(['cvStatusScan', 'cvStatusFreshScan'] as const)(
    '%s makes no Peerly call on a non-prod deploy in live mode',
    async (schedule) => {
      disableVendorCrons()
      const record = await seedInFlight()

      await service.jobs.runSchedule(schedule)

      expect(retrieve).not.toHaveBeenCalled()
      expect((await recordOf(record.id)).peerlyCvStatus).toBeNull()
    },
  )
})

describe('nightly10DlcReport and peerlyVendorEscalation', () => {
  let message: MockInstance<SlackService['message']>

  beforeEach(() => {
    message = vi
      .spyOn(service.app.get(SlackService), 'message')
      .mockResolvedValue('ok' as never)
  })

  const channelsPosted = () => message.mock.calls.map(([, channel]) => channel)

  it('posts the nightly report to the internal channel in prod', async () => {
    vi.stubEnv('OTEL_SERVICE_ENVIRONMENT', 'prod')

    await service.jobs.runSchedule('nightly10DlcReport')

    expect(channelsPosted()).toEqual([SlackChannel.bot10DlcCompliance])
  })

  it('retries a failed report post until it dead-letters', async () => {
    vi.stubEnv('OTEL_SERVICE_ENVIRONMENT', 'prod')
    message.mockResolvedValue(undefined)

    const { deadLetters } = await service.jobs.runSchedule(
      'nightly10DlcReport',
      { allowDeadLetters: true },
    )

    expect(deadLetters).toEqual([
      {
        name: 'nightly10DlcReport',
        data: {},
        error: '10DLC nightly report: Slack post failed',
      },
    ])
    expect(message).toHaveBeenCalledTimes(3)
  })

  it('escalates a stalled CV review to the shared Peerly channel once, in prod', async () => {
    vi.stubEnv('OTEL_SERVICE_ENVIRONMENT', 'prod')
    const campaign = await seedCampaign()
    const stalled = await seedRecord(campaign.id, {
      status: TcrComplianceStatus.submitted,
      peerlyIdentityId: 'peerly-stalled',
      peerlyCvStatus: PeerlyCvVerificationStatus.IN_REVIEW,
      peerlyCvStatusChangedAt: subDays(new Date(), 14),
    })

    await service.jobs.runSchedule('peerlyVendorEscalation')
    await service.jobs.runSchedule('peerlyVendorEscalation')

    expect(channelsPosted()).toEqual([SlackChannel.sharedGoodpartyPeerly10Dlc])
    expect((await recordOf(stalled.id)).cvInReviewEscalatedAt).not.toBeNull()
  })

  it.each(['nightly10DlcReport', 'peerlyVendorEscalation'] as const)(
    '%s posts nothing outside prod',
    async (schedule) => {
      vi.stubEnv('OTEL_SERVICE_ENVIRONMENT', 'dev')
      const campaign = await seedCampaign()
      await seedRecord(campaign.id, {
        status: TcrComplianceStatus.submitted,
        peerlyIdentityId: 'peerly-stalled',
        peerlyCvStatus: PeerlyCvVerificationStatus.IN_REVIEW,
        peerlyCvStatusChangedAt: subDays(new Date(), 14),
      })

      await service.jobs.runSchedule(schedule)

      expect(message).not.toHaveBeenCalled()
    },
  )
})
