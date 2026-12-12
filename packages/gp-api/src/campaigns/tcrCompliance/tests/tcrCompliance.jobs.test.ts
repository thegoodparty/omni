import { randomUUID } from 'crypto'
import { BadGatewayException, HttpStatus } from '@nestjs/common'
import type { TenDlcStatusSnapshot } from '@goodparty_org/contracts'
import type { LanguageModelV3StreamPart } from '@ai-sdk/provider'
import { simulateReadableStream } from 'ai'
import { MockLanguageModelV3 } from 'ai/test'
import {
  addDays,
  addMilliseconds,
  addMinutes,
  addSeconds,
  format,
  getTime,
  subDays,
  subMinutes,
  subSeconds,
} from 'date-fns'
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
import * as agentModels from '@/agents/agentModels'
import { AgentsService } from '@/agents/agents.service'
import { AnalyticsService } from '@/analytics/analytics.service'
import {
  AUTH_PROVIDER_TOKEN,
  type AuthProvider,
} from '@/authentication/interfaces/auth-provider.interface'
import { CrmCampaignsService } from '@/campaigns/services/crmCampaigns.service'
import { JobsService } from '@/jobs/jobs.service'
import { disableVendorCrons } from '@/shared/test-utils/appEnvOverrides'
import { seedArchivedAgentRun } from '@/shared/test-utils/archivedAgentRun.test-util'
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
          clerkId: `user_${randomUUID()}`,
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

const ineligibleFilings = [
  { label: 'unpaid', isPro: false },
  {
    label: 'rejected',
    filing: () => ({ status: TcrComplianceStatus.rejected }),
  },
  { label: 'in error', filing: () => ({ status: TcrComplianceStatus.error }) },
  { label: 'pending', filing: () => ({ status: TcrComplianceStatus.pending }) },
  {
    label: 'submitted to Peerly',
    filing: () => ({ peerlyIdentityId: 'peerly-1' }),
  },
  { label: 'on CV hold', filing: () => ({ cvValidationFailedAt: new Date() }) },
  {
    label: 'internal testing',
    filing: () => ({ internalTestingAt: new Date() }),
  },
  {
    label: 'submitting to Peerly',
    filing: () => ({ peerlySubmissionStartedAt: new Date() }),
    temporary: true,
  },
]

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

  beforeEach(() => {
    vi.spyOn(
      service.app.get(CrmCampaignsService),
      'trackCampaign',
    ).mockResolvedValue(undefined)
    vi.spyOn(service.app.get(SlackService), 'message').mockResolvedValue(
      undefined,
    )
    vi.spyOn(
      service.app.get(WebsitesService),
      'getContentForCampaign',
    ).mockResolvedValue(publishableContent)
    // Back to the real run, which a test may have stubbed.
    dispatchRun = vi.spyOn(service.app.get(AgentsService), 'run').mockReset()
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
      'compliance_setup',
      expect.objectContaining({ campaignId: campaign.id }),
      expect.anything(),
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

  it.each(ineligibleFilings.filter(({ temporary }) => !temporary))(
    'drops a queued kickoff when the filing is $label',
    async ({ isPro, filing }) => {
      const campaign = await seedCampaign(
        { isPro: isPro ?? true },
        service.user,
      )
      const record = await seedRecord(campaign.id, {
        ...filing?.(),
        kickoffSentAt: new Date(),
      })
      await service.app.get(JobsService).send('agenticComplianceKickoff', {
        campaignId: campaign.id,
        tcrComplianceId: record.id,
        clerkUserId: 'test-clerk-owner',
      })

      await service.jobs.settle()

      expect(dispatchRun).not.toHaveBeenCalled()
      expect((await recordOf(record.id)).agenticRunId).toBeNull()
      expect(await service.prisma.website.count()).toBe(0)
    },
  )

  it.each(['on delivery', 'before commit'] as const)(
    'requeues the paid kickoff at Peerly claim expiry when blocked %s',
    async (when) => {
      const campaign = await seedCampaign({}, service.user)
      const expiry = addSeconds(new Date(), 1)
      const peerlySubmissionStartedAt = subMinutes(expiry, 5)
      const kickoffSentAt = subMinutes(expiry, 20)
      const record = await seedRecord(campaign.id, {
        createdAt: subMinutes(kickoffSentAt, 1),
        kickoffSentAt,
        ...(when === 'on delivery' && { peerlySubmissionStartedAt }),
      })
      const data = {
        campaignId: campaign.id,
        tcrComplianceId: record.id,
        clerkUserId: 'test-clerk-owner',
      }
      const group = String(campaign.id)
      const jobs = service.app.get(JobsService)
      const sendJob = jobs.send.bind(jobs)
      const send = vi.spyOn(jobs, 'send').mockImplementation((...args) => {
        if (args[0] === 'agenticComplianceKickoffContinuation') {
          // The continuation can start before the original worker returns.
          vi.useRealTimers()
        }
        return sendJob(...args)
      })
      const compliance = service.app.get(CampaignTcrComplianceService)
      const findLive = compliance.findLiveComplianceSetupRun.bind(compliance)
      const gate = vi.spyOn(compliance, 'findLiveComplianceSetupRun')
      if (when === 'before commit') {
        gate.mockImplementationOnce(async (scope) => {
          await service.prisma.tcrCompliance.update({
            where: { id: record.id },
            data: { peerlySubmissionStartedAt },
          })
          return findLive(scope)
        })
      }
      dispatchRun.mockResolvedValue({ runId: 'run-after-peerly' } as never)

      try {
        // Keep the first delivery inside the lease even on a busy runner.
        // pg-boss uses the real database clock for the scheduled delivery.
        vi.useFakeTimers({ toFake: ['Date'], now: subSeconds(expiry, 10) })
        await jobs.send('agenticComplianceKickoff', data, { group })
        await service.jobs.settle()

        expect(send).toHaveBeenCalledTimes(2)
        expect(send).toHaveBeenNthCalledWith(
          2,
          'agenticComplianceKickoffContinuation',
          data,
          expect.objectContaining({
            group,
            startAfter: addMilliseconds(expiry, 1),
          }),
        )
        expect(dispatchRun).toHaveBeenCalledOnce()
        expect(await recordOf(record.id)).toMatchObject({
          kickoffSentAt,
          peerlySubmissionStartedAt,
          agenticRunId: 'run-after-peerly',
        })
      } finally {
        vi.useRealTimers()
        gate.mockRestore()
        send.mockRestore()
      }
    },
  )

  it.each([true, false])(
    'keeps a kickoff that loses its dispatch claim to staff (still Pro: %s)',
    async (isPro) => {
      const campaign = await seedCampaign({}, service.user)
      const kickoffSentAt = subMinutes(new Date(), 20)
      const record = await seedRecord(campaign.id, {
        createdAt: subMinutes(kickoffSentAt, 1),
        kickoffSentAt,
      })
      const compliance = service.app.get(CampaignTcrComplianceService)
      const findLive = compliance.findLiveComplianceSetupRun.bind(compliance)
      const staffClaimed = Promise.withResolvers<void>()
      const resumeStaff = Promise.withResolvers<void>()
      const gate = vi
        .spyOn(compliance, 'findLiveComplianceSetupRun')
        .mockImplementationOnce(async (scope) => {
          staffClaimed.resolve()
          await resumeStaff.promise
          return findLive(scope)
        })
      const handle = compliance.handleAgenticKickoff.bind(compliance)
      const delivered = Promise.withResolvers<void>()
      const continued = Promise.withResolvers<void>()
      const kickoff = vi
        .spyOn(compliance, 'handleAgenticKickoff')
        .mockImplementationOnce(async (...args) => {
          try {
            await handle(...args)
            // A redelivery must not enqueue another continuation.
            await handle(...args)
          } finally {
            delivered.resolve()
          }
        })
        .mockImplementationOnce(async (...args) => {
          try {
            await handle(...args)
          } finally {
            continued.resolve()
          }
        })
      const auth = vi
        .spyOn(
          service.app.get<AuthProvider>(AUTH_PROVIDER_TOKEN),
          'verifyM2MToken',
        )
        .mockResolvedValue({ id: 'mt_test', subject: 'gp-admin' })
      dispatchRun.mockResolvedValue({ runId: 'run-after-staff' } as never)

      const staff = service.client.post<{ message: string }>(
        `/v1/campaigns/tcr-compliance/admin/${campaign.id}/resubmit-agentic`,
        {},
        { headers: { Authorization: 'Bearer mt_test' } },
      )
      try {
        expect(
          await Promise.race([
            staffClaimed.promise.then(() => true),
            staff.then(() => false),
          ]),
        ).toBe(true)
        const { agenticDispatchAttemptedAt: staffClaim } = await recordOf(
          record.id,
        )
        if (!staffClaim) throw new Error('Staff did not claim the filing')

        const group = String(campaign.id)
        const jobs = service.app.get(JobsService)
        const data = {
          campaignId: campaign.id,
          tcrComplianceId: record.id,
          clerkUserId: 'test-clerk-owner',
        }
        await jobs.send('agenticComplianceKickoff', data, { group })
        await delivered.promise
        const peerlySubmissionStartedAt = new Date()
        await service.prisma.tcrCompliance.update({
          where: { id: record.id },
          data: { peerlySubmissionStartedAt },
        })
        resumeStaff.resolve()

        const response = await staff
        expect(response.status).toBe(HttpStatus.CONFLICT)
        expect(response.data.message).toContain(
          'Peerly submission is in progress',
        )
        expect(dispatchRun).not.toHaveBeenCalled()
        expect(await recordOf(record.id)).toMatchObject({
          agenticDispatchAttemptedAt: null,
          agenticRunId: null,
          kickoffSentAt,
        })

        const activateDeferred = (startAfter: Date) =>
          service.prisma.$queryRaw<
            Array<{ name: string; data: Prisma.JsonValue }>
          >`
            UPDATE pgboss.job SET start_after = now()
            WHERE name IN (
              'agenticComplianceKickoff', 'agenticComplianceKickoffContinuation'
            ) AND singleton_key = ${group}
              AND state = 'created' AND start_after = ${startAfter}
            RETURNING name, data
          `
        const continuation = {
          name: 'agenticComplianceKickoffContinuation',
          data: { ...data, unownedKickoffAt: getTime(kickoffSentAt) },
        }
        expect(
          await activateDeferred(addMilliseconds(addMinutes(staffClaim, 5), 1)),
        ).toEqual([continuation])
        jobs.wakeWorkersForTest([continuation.name])
        await continued.promise
        expect(dispatchRun).not.toHaveBeenCalled()

        await service.prisma.campaign.update({
          where: { id: campaign.id },
          data: { isPro },
        })
        await service.prisma.tcrCompliance.update({
          where: { id: record.id },
          data: { peerlySubmissionStartedAt: null },
        })
        expect(
          await activateDeferred(
            addMilliseconds(addMinutes(peerlySubmissionStartedAt, 5), 1),
          ),
        ).toEqual([continuation])
        await service.jobs.settle()

        expect(dispatchRun).toHaveBeenCalledTimes(isPro ? 1 : 0)
        expect(await recordOf(record.id)).toMatchObject({
          agenticRunId: isPro ? 'run-after-staff' : null,
          kickoffSentAt: isPro ? kickoffSentAt : null,
        })
      } finally {
        resumeStaff.resolve()
        await staff
        gate.mockRestore()
        kickoff.mockRestore()
        auth.mockRestore()
      }
    },
  )

  it.each([
    {
      scenario: 'a matching completed filing stamp',
      completed: true,
      later: false,
      stale: false,
      blocked: true,
    },
    {
      scenario: 'a later campaign completion after a failed predecessor',
      completed: false,
      later: true,
      stale: false,
      blocked: true,
    },
    {
      scenario: 'a stale filing stamp after relinking',
      completed: true,
      later: true,
      stale: true,
      blocked: false,
    },
    {
      scenario: 'a completion tied with the failed predecessor',
      completed: false,
      later: false,
      stale: false,
      blocked: false,
    },
  ])(
    'checks bounded compliance evidence: $scenario',
    async ({ completed, later, stale, blocked }) => {
      const campaign = await seedCampaign({}, service.user)
      const now = new Date()
      const runId = 'historical-predecessor'
      const runCreatedAt = subMinutes(now, 30)
      const record = await seedRecord(campaign.id, {
        createdAt: subMinutes(now, 45),
        kickoffSentAt: subMinutes(now, 40),
        agenticRunId: runId,
      })
      await service.prisma.tcrComplianceLegacyAgenticRun.create({
        data: {
          filingId: record.id,
          runId: stale ? 'old-predecessor' : runId,
          runCreatedAt,
          completed,
        },
      })
      await service.prisma.campaignLegacyComplianceCompletion.create({
        data: {
          campaignId: campaign.id,
          runId: 'preserved-completion',
          runCreatedAt: later ? subMinutes(now, 20) : runCreatedAt,
        },
      })
      const execute = vi
        .spyOn(service.app.get(AgentsService), 'execute')
        .mockResolvedValue(undefined)
      await service.app.get(JobsService).send(
        'agenticComplianceKickoff',
        {
          campaignId: campaign.id,
          tcrComplianceId: record.id,
          clerkUserId: 'test-clerk-owner',
        },
        { group: String(campaign.id) },
      )

      await service.jobs.settle()

      expect(dispatchRun).toHaveBeenCalledTimes(blocked ? 0 : 1)
      expect(execute).toHaveBeenCalledTimes(blocked ? 0 : 1)
      execute.mockRestore()
      const after = await recordOf(record.id)
      if (blocked) {
        expect(await service.prisma.agentRun.count()).toBe(0)
        expect(after.agenticRunId).toBe(runId)
        expect(after.agenticDispatchAttemptedAt).toBeNull()
      } else {
        const native = await service.prisma.agentRun.findFirstOrThrow()
        expect(after.agenticRunId).toBe(native.id)
      }
      expect(after.kickoffSentAt).toEqual(record.kickoffSentAt)
    },
  )

  it.each(['live-run lookup', 'agent service lookup'] as const)(
    'retries a historical retake after a transient %s failure',
    async (failure) => {
      const campaign = await seedCampaign({}, service.user)
      const now = new Date()
      const historical = {
        runId: 'historical-predecessor',
        runCreatedAt: subMinutes(now, 30),
      }
      const kickoffSentAt = subMinutes(now, 40)
      const record = await seedRecord(campaign.id, {
        createdAt: subMinutes(kickoffSentAt, 1),
        kickoffSentAt,
        agenticRunId: historical.runId,
      })
      await service.prisma.tcrComplianceLegacyAgenticRun.create({
        data: { filingId: record.id, ...historical, completed: false },
      })
      const compliance = service.app.get(CampaignTcrComplianceService)
      const findLive = compliance.findLiveComplianceSetupRun.bind(compliance)
      const resolveAgent = vi.spyOn(compliance['moduleRef'], 'get')
      const execute = vi
        .spyOn(service.app.get(AgentsService), 'execute')
        .mockResolvedValue(undefined)
      let held: Awaited<ReturnType<typeof recordOf>> | undefined
      let beforeRetry: Awaited<ReturnType<typeof recordOf>> | undefined
      const gate = vi
        .spyOn(compliance, 'findLiveComplianceSetupRun')
        .mockImplementation(async (scope) => {
          const liveRunId = await findLive(scope)
          const filing = await recordOf(record.id)
          if (!filing.agenticDispatchAttemptedAt) {
            if (held) beforeRetry = filing
          } else if (!held) {
            held = filing
            const err = new Error(`Transient ${failure} failure`)
            if (failure === 'live-run lookup') throw err
            resolveAgent.mockImplementationOnce(() => {
              throw err
            })
          }
          return liveRunId
        })

      try {
        await service.app.get(JobsService).send(
          'agenticComplianceKickoff',
          {
            campaignId: campaign.id,
            tcrComplianceId: record.id,
            clerkUserId: 'test-clerk-owner',
          },
          { group: String(campaign.id) },
        )
        await service.jobs.settle()

        expect(held).toMatchObject({
          agenticDispatchAttemptedAt: expect.any(Date),
          agenticRunId: historical.runId,
          kickoffSentAt,
        })
        expect(beforeRetry).toMatchObject({
          agenticDispatchAttemptedAt: null,
          agenticRunId: historical.runId,
          kickoffSentAt,
        })
        const after = await recordOf(record.id)
        expect(after.kickoffSentAt).toEqual(kickoffSentAt)
        expect(
          await service.prisma.agentRun.findMany({ select: { id: true } }),
        ).toEqual([{ id: after.agenticRunId }])
        expect(execute.mock.calls.map(([job]) => job.data.runId)).toEqual([
          after.agenticRunId,
        ])
      } finally {
        gate.mockRestore()
        resolveAgent.mockRestore()
        execute.mockRestore()
      }
    },
  )

  it('does not dispatch over a run that is already queued', async () => {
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

  it('completes with the run the kickoff started', async () => {
    dispatchRun.mockResolvedValue({ runId: 'run-kickoff' } as never)
    const campaign = await submitAsPro()
    await service.jobs.settle()

    expect(dispatchRun).toHaveBeenCalledOnce()
    const record = await service.prisma.tcrCompliance.findUniqueOrThrow({
      where: { campaignId: campaign.id },
    })
    expect(record.agenticRunId).toBe('run-kickoff')
    expect(record.agenticDispatchAttemptedAt).not.toBeNull()
    expect(record.status).toBe(TcrComplianceStatus.submitted)
  })

  it('the stranded sweep kicks off eligible paid records only', async () => {
    dispatchRun.mockResolvedValue({ runId: 'run-swept' } as never)
    const closed = await seedCampaign(
      { details: { electionDate: electionDateIn(10) } },
      service.user,
    )
    const open = await seedCampaign({}, service.user)
    const held = await seedCampaign({}, service.user)
    const submitting = await seedCampaign({}, service.user)
    const createdAt = subMinutes(new Date(), 30)
    const closedRecord = await seedRecord(closed.id, { createdAt })
    const openRecord = await seedRecord(open.id, { createdAt })
    const heldRecord = await seedRecord(held.id, {
      createdAt,
      cvValidationFailedAt: new Date(),
    })
    const submittingRecord = await seedRecord(submitting.id, {
      createdAt,
      peerlySubmissionStartedAt: new Date(),
    })

    await service.jobs.runSchedule('tcrStrandedKickoffSweep')

    expect(dispatchRun).toHaveBeenCalledExactlyOnceWith(
      'compliance_setup',
      expect.objectContaining({ campaignId: open.id }),
      expect.anything(),
    )
    expect((await recordOf(openRecord.id)).agenticRunId).toBe('run-swept')
    for (const skipped of [closedRecord, heldRecord, submittingRecord]) {
      expect((await recordOf(skipped.id)).kickoffSentAt).toBeNull()
    }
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

describe('the compliance agent worker', () => {
  const queueOwnedRun = (
    campaignId: number,
    organizationSlug: string,
    tcrComplianceId: string,
    change: {
      isPro?: boolean
      filing?: Prisma.TcrComplianceUncheckedUpdateInput
    } = {},
  ) =>
    service.prisma.$transaction(async (tx) => {
      const run = await service.app.get(AgentsService).run(
        'compliance_setup',
        {
          campaignId,
          organizationSlug,
          tcrComplianceId,
          candidateLastName: 'Goodparty',
          electionDate: electionDateIn(60),
        },
        { tx },
      )
      await tx.tcrCompliance.update({
        where: { id: tcrComplianceId },
        data: { ...change.filing, agenticRunId: run.runId },
      })
      if (change.isPro === false) {
        await tx.campaign.update({
          where: { id: campaignId },
          data: { isPro: false },
        })
      }
      return run
    })

  it.each(ineligibleFilings)(
    'does not call a model when a queued run becomes $label',
    async ({ isPro, filing }) => {
      const campaign = await seedCampaign({}, service.user)
      const record = await seedRecord(campaign.id, {
        kickoffSentAt: new Date(),
      })
      const model = vi.spyOn(agentModels, 'resolveAgentModel')
      try {
        const { runId } = await queueOwnedRun(
          campaign.id,
          campaign.organizationSlug,
          record.id,
          { isPro, filing: filing?.() },
        )
        await service.jobs.settle({ allowDeadLetters: true })

        expect(model).not.toHaveBeenCalled()
        expect(
          await service.prisma.agentRun.findUnique({ where: { id: runId } }),
        ).toMatchObject({ status: AgentRunStatus.failed })
        expect(await recordOf(record.id)).toMatchObject({
          agenticRunId: runId,
          kickoffSentAt: isPro === false ? null : record.kickoffSentAt,
        })
      } finally {
        model.mockRestore()
      }
    },
  )

  it.each([
    { status: TcrComplianceStatus.rejected, filing: 'owned' },
    { status: TcrComplianceStatus.error, filing: 'owned' },
    { status: TcrComplianceStatus.rejected, filing: 'stale' },
    { status: TcrComplianceStatus.rejected, filing: 'replaced' },
  ])(
    'validates the artifact after a $filing filing becomes $status',
    async ({ status, filing }) => {
      const campaign = await seedCampaign({}, service.user)
      const record = await seedRecord(campaign.id)
      const output = { outcome: 'blocked', reason: 'peerly_rejection' }
      const model = new MockLanguageModelV3({
        doStream: async () => {
          if (filing === 'replaced') {
            await service.prisma.tcrCompliance.delete({
              where: { id: record.id },
            })
            await seedRecord(campaign.id)
          } else {
            await service.prisma.tcrCompliance.update({
              where: { id: record.id },
              data: {
                status,
                ...(filing === 'stale' && { agenticRunId: 'replacement-run' }),
              },
            })
          }
          return {
            stream: simulateReadableStream<LanguageModelV3StreamPart>({
              chunks: [
                { type: 'stream-start', warnings: [] },
                {
                  type: 'tool-call',
                  toolCallId: 'submit-rejection',
                  toolName: 'submitOutput',
                  input: JSON.stringify({ output }),
                },
                {
                  type: 'finish',
                  finishReason: { unified: 'tool-calls', raw: 'tool_use' },
                  usage: {
                    inputTokens: {
                      total: 10,
                      noCache: 10,
                      cacheRead: 0,
                      cacheWrite: 0,
                    },
                    outputTokens: { total: 10, text: 10, reasoning: undefined },
                  },
                },
              ],
            }),
          }
        },
      })
      const resolveModel = vi
        .spyOn(agentModels, 'resolveAgentModel')
        .mockReturnValue({
          model,
          modelId: 'bedrock.anthropic.claude-sonnet-4-6',
          provider: 'anthropic',
        })
      try {
        const { runId } = await queueOwnedRun(
          campaign.id,
          campaign.organizationSlug,
          record.id,
        )
        await service.jobs.settle({ allowDeadLetters: true })

        const run = await service.prisma.agentRun.findUniqueOrThrow({
          where: { id: runId },
        })
        expect(run.status).toBe(AgentRunStatus.failed)
        if (filing === 'owned') {
          expect(run.error).toBe(output.reason)
          expect(run.artifact).toEqual(output)
        } else {
          expect(run.error).toContain(
            filing === 'replaced' ? 'replaced' : 'unresolved',
          )
          expect(run.artifact).toBeNull()
        }
        expect(model.doStreamCalls).toHaveLength(1)
      } finally {
        resolveModel.mockRestore()
      }
    },
  )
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

  it('keeps the archived ID and status on the staff snapshot and Slack report', async () => {
    vi.stubEnv('OTEL_SERVICE_ENVIRONMENT', 'prod')
    vi.spyOn(
      service.app.get<AuthProvider>(AUTH_PROVIDER_TOKEN),
      'verifyM2MToken',
    ).mockResolvedValue({ id: 'mt_test', subject: 'gp-admin' })
    const archivedCampaign = await seedCampaign()
    const archived = await seedArchivedAgentRun(
      service.prisma,
      archivedCampaign.organizationSlug,
      {
        status: 'FAILED',
      },
    )
    const nativeCampaign = await seedCampaign()
    const native = await seedArchivedAgentRun(
      service.prisma,
      nativeCampaign.organizationSlug,
      {
        status: 'FAILED',
      },
    )
    await service.prisma.agentRun.create({
      data: {
        id: native.runId,
        organizationSlug: nativeCampaign.organizationSlug,
        agentName: 'compliance_setup',
        status: AgentRunStatus.completed,
        manifest: {},
        input: {},
        shapeHash: 'fixture',
      },
    })
    const missingCampaign = await seedCampaign()
    const noRunCampaign = await seedCampaign()
    const cases = [
      {
        campaignId: archivedCampaign.id,
        agenticRunId: archived.runId,
        runStatus: 'FAILED',
      },
      {
        campaignId: nativeCampaign.id,
        agenticRunId: native.runId,
        runStatus: 'COMPLETED',
      },
      {
        campaignId: missingCampaign.id,
        agenticRunId: 'missing-run',
        runStatus: 'unknown',
      },
      { campaignId: noRunCampaign.id, agenticRunId: null, runStatus: null },
    ]
    for (const { campaignId, agenticRunId } of cases) {
      await seedRecord(campaignId, {
        status: TcrComplianceStatus.submitted,
        kickoffSentAt: subDays(new Date(), 2),
        agenticRunId,
      })
    }

    const response = await service.client.get<TenDlcStatusSnapshot>(
      '/v1/campaigns/tcr-compliance/admin/status-snapshot',
      { headers: { Authorization: 'Bearer mt_test' } },
    )
    expect(response.status).toBe(HttpStatus.OK)
    const stuck = response.data.buckets.find(
      ({ key }) => key === 'stuckSubmission',
    )
    expect(stuck?.entries).toHaveLength(cases.length)
    for (const expected of cases) {
      expect(
        stuck?.entries.find(
          ({ campaignId }) => campaignId === expected.campaignId,
        ),
      ).toMatchObject(expected)
    }

    await service.jobs.runSchedule('nightly10DlcReport')

    const slack = JSON.stringify(message.mock.calls)
    for (const { agenticRunId, runStatus } of cases) {
      expect(slack).toContain(
        agenticRunId ? `\`${agenticRunId}\` (${runStatus})` : 'run none',
      )
    }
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
