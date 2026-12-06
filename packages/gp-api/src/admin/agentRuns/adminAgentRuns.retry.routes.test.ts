import { HttpStatus } from '@nestjs/common'
import { addMinutes, subMinutes } from 'date-fns'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { useTestService } from '@/test-service'
import { AGENT_RUN_QUEUE } from '@/agents/agentRunQueue'
import {
  AUTH_PROVIDER_TOKEN,
  AuthProvider,
} from '@/authentication/interfaces/auth-provider.interface'
import { AgentsService } from '@/agents/agents.service'
import { CampaignTcrComplianceService } from '@/campaigns/tcrCompliance/services/campaignTcrCompliance.service'
import {
  AgentRunStatus,
  ExperimentRunStatus,
  OfficeLevel,
  Prisma,
  TcrComplianceStatus,
} from '@/generated/prisma'

// The staff retry takes the SAME dispatch claim the kickoff worker does, and
// that claim is the only thing that stops two paid compliance runs starting
// side by side. A mocked `claimComplianceSetupDispatch` decides its own winner,
// so the guard is only real against Postgres (docs/writing-tests.md §
// Atomicity, locks, and races). No `{ jobs: true }`: a queued agent job
// has to stay queued for a test to count it, and this file must never reach a
// model.
const service = useTestService()

const MACHINE_HEADERS = { Authorization: 'Bearer mt_test' }

const spies: Array<{ mockRestore: () => void }> = []

// Restored one at a time rather than with vi.restoreAllMocks(): the harness's
// own spies (the auth provider's, the election reads) must survive the file.
const track = <S extends { mockRestore: () => void }>(spy: S): S => {
  spies.push(spy)
  return spy
}

const asMachine = () =>
  track(
    vi.spyOn<AuthProvider, 'verifyM2MToken'>(
      service.app.get<AuthProvider>(AUTH_PROVIDER_TOKEN),
      'verifyM2MToken',
    ),
  ).mockResolvedValue({ id: 'mt_test', subject: 'mch_gp_admin' })

let seq = 0

// A FAILED compliance_setup run, its Pro campaign and its filing record: what
// the operator is looking at when they click Retry.
const seedFailedRun = async () => {
  seq += 1
  const slug = `admin-retry-${Date.now()}-${seq}`
  const user = await service.prisma.user.create({
    data: {
      email: `candidate-${slug}@example.com`,
      firstName: 'Ada',
      lastName: 'Lovelace',
      clerkId: `user_${slug}`,
    },
  })
  await service.prisma.organization.create({
    data: { slug, ownerId: user.id },
  })
  const campaign = await service.prisma.campaign.create({
    data: {
      slug,
      organizationSlug: slug,
      userId: user.id,
      isPro: true,
      placeId: 'place-123',
      details: { electionDate: '2027-11-02' },
    },
  })
  await service.prisma.website.create({
    data: {
      campaignId: campaign.id,
      vanityPath: campaign.slug,
      content: {
        about: {
          bio: `<p>${'a'.repeat(600)}</p>`,
          issues: [{ title: 'Roads', description: 'Fix the roads' }],
        },
        contact: { email: 'candidate@example.com' },
      },
    },
  })
  const record = await service.prisma.tcrCompliance.create({
    data: {
      campaignId: campaign.id,
      ein: '12-3456789',
      postalAddress: '123 Main St',
      committeeName: 'Friends of Jane Doe',
      websiteDomain: 'example.org',
      filingUrl: 'https://sos.example.gov/filing',
      phone: '555-000-1234',
      email: `filing-${slug}@example.com`,
      officeLevel: OfficeLevel.local,
      kickoffSentAt: new Date(),
    },
  })
  const run = await service.prisma.experimentRun.create({
    data: {
      organizationSlug: slug,
      experimentType: 'compliance_setup',
      status: ExperimentRunStatus.FAILED,
      params: {
        campaign_id: campaign.id,
        candidate_first_name: 'Ada',
        candidate_last_name: 'Lovelace',
        clerk_user_id: user.clerkId,
        election_date: '2027-11-02',
        trigger: 'initial',
      } satisfies Prisma.InputJsonObject,
      error: 'publish_website failed',
    },
  })
  return { slug, campaign, record, run }
}

const retryPath = (runId: string) => `/v1/admin/agent-runs/${runId}/retry`

const staffPath = (campaignId: number, action: string) =>
  `/v1/campaigns/tcr-compliance/admin/${campaignId}/${action}`

const asStaff = (path: string) =>
  service.client.post(path, {}, { headers: MACHINE_HEADERS })

const complianceService = () => service.app.get(CampaignTcrComplianceService)

const recordOf = (id: string) =>
  service.prisma.tcrCompliance.findUniqueOrThrow({ where: { id } })

const agentRunJobs = () =>
  service.prisma.$queryRaw<Array<{ data: Prisma.JsonValue }>>`
    SELECT data FROM pgboss.job WHERE name = ${AGENT_RUN_QUEUE}`

afterEach(() => {
  vi.unstubAllEnvs()
  spies.splice(0).forEach((spy) => spy.mockRestore())
})

describe('POST /v1/admin/agent-runs/:runId/retry', () => {
  const prepare = async () => {
    vi.stubEnv('AGENTS_ON_GP_API', '')
    asMachine()
    return seedFailedRun()
  }

  // The retry claims, re-gates (`findLiveComplianceSetupRun` runs only after a
  // successful claim) and dispatches. Parking the first claimant there holds
  // the slot for real, so the second retry meets a claim that is still held
  // instead of racing one that may already have been released.
  const parkFirstAfterItsClaim = () => {
    const compliance = complianceService()
    const realFindLive = compliance.findLiveComplianceSetupRun.bind(compliance)
    let parked: () => void = () => undefined
    const claimed = new Promise<void>((resolve) => {
      parked = resolve
    })
    let releaseParked: () => void = () => undefined
    const held = new Promise<void>((resolve) => {
      releaseParked = resolve
    })
    let holderTaken = false
    track(
      vi.spyOn(compliance, 'findLiveComplianceSetupRun'),
    ).mockImplementation(async (args) => {
      if (!holderTaken) {
        holderTaken = true
        parked()
        await held
      }
      return realFindLive(args)
    })
    return { claimed, releaseParked }
  }

  it('returns 404 without queuing anything when neither engine has the run', async () => {
    asMachine()
    const runId = '00000000-0000-4000-8000-000000000001'
    const res = await service.client.post(
      retryPath(runId),
      {},
      {
        headers: MACHINE_HEADERS,
      },
    )

    expect(res.status).toBe(HttpStatus.NOT_FOUND)
    expect(await service.prisma.agentRun.count()).toBe(0)
    expect(await service.prisma.experimentRun.count()).toBe(0)
    expect(await agentRunJobs()).toHaveLength(0)
  })

  it('starts exactly one run when two staff retries land at once', async () => {
    const { slug, record, run } = await prepare()
    const parked = parkFirstAfterItsClaim()

    const first = service.client.post(
      retryPath(run.runId),
      {},
      {
        headers: MACHINE_HEADERS,
      },
    )
    await parked.claimed
    const second = await service.client.post(
      retryPath(run.runId),
      {},
      {
        headers: MACHINE_HEADERS,
      },
    )

    // The second retry found the slot taken, so it dispatched nothing.
    expect(second.status).toBe(HttpStatus.CONFLICT)
    expect(await service.prisma.agentRun.count()).toBe(0)

    parked.releaseParked()
    const response = await first
    expect(response.status).toBe(HttpStatus.CREATED)
    expect(response.data).toMatchObject({ status: ExperimentRunStatus.QUEUED })

    const runs = await service.prisma.agentRun.findMany({
      where: { organizationSlug: slug },
    })
    expect(runs).toHaveLength(1)
    expect(response.data).toMatchObject({ runId: runs[0]?.id })
    expect(runs[0]).toMatchObject({
      agentName: 'compliance_setup',
      status: 'queued',
      input: {
        organizationSlug: slug,
        campaignId: record.campaignId,
        tcrComplianceId: record.id,
        candidateLastName: 'Lovelace',
        electionDate: '2027-11-02',
        domainBudgetCapUsd: 10,
        resumeAttempts: 0,
      },
    })
    expect(await service.prisma.experimentRun.count()).toBe(1)
    const jobs = await agentRunJobs()
    expect(jobs).toHaveLength(1)
    expect(jobs[0]?.data).toEqual({ runId: runs[0]?.id })

    // The retry releases its claim once the dispatch commits, so the slot is
    // free for the next attempt while the pointer records the run it started.
    const after = await recordOf(record.id)
    expect(after.agenticRunId).toBe(runs[0]?.id)
    expect(after.agenticDispatchAttemptedAt).toBeNull()
  })

  it.each([
    { lastName: '', electionDate: '2027-11-02', field: 'candidate last name' },
    {
      lastName: '  ',
      electionDate: '2027-11-02',
      field: 'candidate last name',
    },
    {
      lastName: null,
      electionDate: '2027-11-02',
      field: 'candidate last name',
    },
    {
      lastName: 'Lovelace',
      electionDate: '11/02/2027',
      field: 'election date',
    },
    { lastName: 'Lovelace', electionDate: undefined, field: 'election date' },
  ])('rejects an invalid $field before queuing the retry', async (fixture) => {
    const { campaign, record, run } = await prepare()
    await service.prisma.user.update({
      where: { id: campaign.userId },
      data: { lastName: fixture.lastName },
    })
    await service.prisma.campaign.update({
      where: { id: campaign.id },
      data: {
        details: fixture.electionDate
          ? { electionDate: fixture.electionDate }
          : {},
      },
    })

    const res = await service.client.post(
      retryPath(run.runId),
      {},
      {
        headers: MACHINE_HEADERS,
      },
    )

    expect(res.status).toBe(HttpStatus.BAD_REQUEST)
    expect(res.data).toMatchObject({
      message: expect.stringContaining(fixture.field),
    })
    expect(await service.prisma.agentRun.count()).toBe(0)
    expect(await agentRunJobs()).toHaveLength(0)
    expect(await recordOf(record.id)).toMatchObject({
      agenticRunId: null,
      agenticDispatchAttemptedAt: null,
    })
  })

  it.each(['PMF', 'gp-api'] as const)(
    'refuses an older retry when a newer %s run completed the same setup',
    async (engine) => {
      const { slug, record, run } = await prepare()
      const createdAt = addMinutes(run.createdAt, 1)
      const newerId =
        engine === 'PMF'
          ? (
              await service.prisma.experimentRun.create({
                data: {
                  organizationSlug: slug,
                  experimentType: 'compliance_setup',
                  status: ExperimentRunStatus.COMPLETED,
                  params: { campaign_id: record.campaignId },
                  createdAt,
                },
              })
            ).runId
          : (
              await service.prisma.agentRun.create({
                data: {
                  organizationSlug: slug,
                  agentName: 'compliance_setup',
                  status: AgentRunStatus.completed,
                  input: { campaignId: record.campaignId },
                  manifest: {},
                  shapeHash: 'fixture',
                  createdAt,
                },
              })
            ).id

      const res = await service.client.post(
        retryPath(run.runId),
        {},
        {
          headers: MACHINE_HEADERS,
        },
      )

      expect(res.status).toBe(HttpStatus.CONFLICT)
      expect(res.data).toMatchObject({
        message: `A newer compliance run (${newerId}) already completed.`,
      })
      expect(await agentRunJobs()).toHaveLength(0)
      expect(await recordOf(record.id)).toMatchObject({
        agenticRunId: null,
        agenticDispatchAttemptedAt: null,
      })
    },
  )

  it('ignores older completions, another campaign, and newer failures', async () => {
    const { slug, record, run } = await prepare()
    await service.prisma.experimentRun.create({
      data: {
        organizationSlug: slug,
        experimentType: 'compliance_setup',
        status: ExperimentRunStatus.COMPLETED,
        params: { campaign_id: record.campaignId },
        createdAt: subMinutes(run.createdAt, 1),
      },
    })
    await service.prisma.agentRun.createMany({
      data: [
        {
          organizationSlug: slug,
          agentName: 'compliance_setup',
          status: AgentRunStatus.completed,
          input: { campaignId: record.campaignId + 1 },
          manifest: {},
          shapeHash: 'fixture',
          createdAt: addMinutes(run.createdAt, 1),
        },
        {
          organizationSlug: slug,
          agentName: 'compliance_setup',
          status: AgentRunStatus.failed,
          input: { campaignId: record.campaignId },
          manifest: {},
          shapeHash: 'fixture',
          createdAt: addMinutes(run.createdAt, 1),
        },
      ],
    })

    const res = await service.client.post(
      retryPath(run.runId),
      {},
      {
        headers: MACHINE_HEADERS,
      },
    )

    expect(res.status).toBe(HttpStatus.CREATED)
    expect(await agentRunJobs()).toHaveLength(1)
    expect((await recordOf(record.id)).agenticRunId).not.toBeNull()
  })

  it('rolls back the run and job if staff loses the dispatch claim', async () => {
    const { slug, record, run } = await prepare()
    const compliance = complianceService()
    const findLive = compliance.findLiveComplianceSetupRun.bind(compliance)
    const replacement = addMinutes(new Date(), 1)
    track(
      vi.spyOn(compliance, 'findLiveComplianceSetupRun'),
    ).mockImplementationOnce(async (args) => {
      expect(
        (await recordOf(record.id)).agenticDispatchAttemptedAt,
      ).not.toBeNull()
      await service.prisma.tcrCompliance.update({
        where: { id: record.id },
        data: { agenticDispatchAttemptedAt: replacement },
      })
      return findLive(args)
    })

    const res = await service.client.post(
      retryPath(run.runId),
      {},
      {
        headers: MACHINE_HEADERS,
      },
    )

    expect(res.status).toBe(HttpStatus.CONFLICT)
    expect(res.data).toMatchObject({
      message: expect.stringContaining('The compliance dispatch claim expired'),
    })
    expect(
      await service.prisma.agentRun.count({
        where: { organizationSlug: slug },
      }),
    ).toBe(0)
    expect(await agentRunJobs()).toHaveLength(0)
    expect(await recordOf(record.id)).toMatchObject({
      agenticRunId: null,
      agenticDispatchAttemptedAt: replacement,
    })
  })

  it.each([
    ExperimentRunStatus.QUEUED,
    ExperimentRunStatus.RUNNING,
    ExperimentRunStatus.AWAITING_RESUME,
    ExperimentRunStatus.SUPERSEDED,
    ExperimentRunStatus.COMPLETED,
  ])('refuses historical runs in %s', async (status) => {
    const { run } = await prepare()
    await service.prisma.experimentRun.update({
      where: { runId: run.runId },
      data: { status },
    })
    expect((await asStaff(retryPath(run.runId))).status).toBe(
      HttpStatus.CONFLICT,
    )
    expect(await agentRunJobs()).toHaveLength(0)
  })

  it('refuses recovery while another PMF run is awaiting resume', async () => {
    const { run, record } = await prepare()
    await service.prisma.experimentRun.create({
      data: {
        organizationSlug: run.organizationSlug,
        experimentType: 'compliance_setup',
        status: ExperimentRunStatus.AWAITING_RESUME,
        params: { campaign_id: record.campaignId },
      },
    })
    for (const path of [
      retryPath(run.runId),
      staffPath(record.campaignId, 'resubmit-agentic'),
    ]) {
      expect((await asStaff(path)).status).toBe(HttpStatus.CONFLICT)
    }
    expect(await agentRunJobs()).toHaveLength(0)
  })

  it('refuses while the kickoff worker holds the claim', async () => {
    const { slug, record, run } = await prepare()
    const kickoffClaim = await complianceService().claimComplianceSetupDispatch(
      record.id,
      { requireNoRun: false },
    )
    expect(kickoffClaim.claimed).toBe(true)

    const res = await service.client.post(
      retryPath(run.runId),
      {},
      {
        headers: MACHINE_HEADERS,
      },
    )

    expect(res.status).toBe(HttpStatus.CONFLICT)
    expect(
      await service.prisma.agentRun.findMany({
        where: { organizationSlug: slug },
      }),
    ).toEqual([])
    expect(await agentRunJobs()).toHaveLength(0)
    // The refusal leaves the other caller's claim exactly as it found it.
    const after = await recordOf(record.id)
    expect(after.agenticRunId).toBeNull()
    expect(after.agenticDispatchAttemptedAt).toEqual(
      kickoffClaim.claimTimestamp,
    )
  })
})

describe('campaign-scoped compliance recovery', () => {
  const seedNativeFailure = async () => {
    asMachine()
    vi.stubEnv('AGENTS_ON_GP_API', '')
    const fixture = await seedFailedRun()
    const failed = await service.prisma.agentRun.create({
      data: {
        agentName: 'compliance_setup',
        organizationSlug: fixture.slug,
        status: AgentRunStatus.failed,
        input: {
          campaignId: fixture.campaign.id,
          tcrComplianceId: fixture.record.id,
        },
        manifest: {},
        shapeHash: 'fixture',
      },
    })
    await service.prisma.tcrCompliance.update({
      where: { id: fixture.record.id },
      data: { agenticRunId: failed.id },
    })
    return { ...fixture, failed }
  }

  it('returns the actual queued run ID without starting PMF', async () => {
    const { campaign, record, failed } = await seedNativeFailure()
    const response = await asStaff(
      staffPath(campaign.id, `agent-runs/${failed.id}/retry`),
    )
    expect(response.status).toBe(HttpStatus.CREATED)
    const current = await recordOf(record.id)
    expect(current.agenticRunId).not.toBeNull()
    expect(response.data).toEqual({
      status: 'queued',
      runId: current.agenticRunId,
    })
    expect(await agentRunJobs()).toEqual([
      { data: { runId: current.agenticRunId } },
    ])
    expect(await service.prisma.experimentRun.count()).toBe(1)
  })

  it('can resubmit without a native run but only via the unscoped recovery action', async () => {
    asMachine()
    const { campaign, run, record } = await seedFailedRun()
    const retry = await asStaff(
      staffPath(campaign.id, `agent-runs/${run.runId}/retry`),
    )
    expect(retry.status).toBe(HttpStatus.CONFLICT)
    expect(await agentRunJobs()).toHaveLength(0)

    const resubmit = await asStaff(staffPath(campaign.id, 'resubmit-agentic'))
    expect(resubmit.status).toBe(HttpStatus.CREATED)
    expect(resubmit.data).toEqual({
      status: 'queued',
      runId: (await recordOf(record.id)).agenticRunId,
    })
    expect(await agentRunJobs()).toHaveLength(1)
  })

  it('refuses retry for another campaign or a replaced filing', async () => {
    const { campaign, record, failed } = await seedNativeFailure()
    const other = await seedFailedRun()
    const action = `agent-runs/${failed.id}/retry`
    expect((await asStaff(staffPath(other.campaign.id, action))).status).toBe(
      HttpStatus.CONFLICT,
    )
    await service.prisma.agentRun.update({
      where: { id: failed.id },
      data: {
        input: { campaignId: campaign.id, tcrComplianceId: other.record.id },
      },
    })
    expect((await asStaff(staffPath(campaign.id, action))).status).toBe(
      HttpStatus.CONFLICT,
    )
    expect((await recordOf(record.id)).agenticRunId).toBe(failed.id)
    expect(await agentRunJobs()).toHaveLength(0)
  })

  it.each([
    { status: TcrComplianceStatus.rejected, reason: 'unresolved' },
    { status: TcrComplianceStatus.error, reason: 'unresolved' },
    { cvValidationFailedAt: new Date(), reason: 'validation hold' },
  ])('refuses to queue after a filing gate fails: $reason', async (fixture) => {
    const { campaign, record, run, failed } = await seedNativeFailure()
    const { reason, ...filing } = fixture
    await service.prisma.tcrCompliance.update({
      where: { id: record.id },
      data: filing,
    })
    for (const path of [
      staffPath(campaign.id, 'resubmit-agentic'),
      staffPath(campaign.id, `agent-runs/${failed.id}/retry`),
      retryPath(run.runId),
    ]) {
      const response = await asStaff(path)
      expect(response.status).toBe(HttpStatus.CONFLICT)
      expect(response.data).toMatchObject({
        message: expect.stringContaining(reason),
      })
    }
    expect(await agentRunJobs()).toHaveLength(0)
  })

  it('refuses a fresh Peerly submission claim without changing it or queuing work', async () => {
    const { campaign, record, run, failed } = await seedNativeFailure()
    const claimedAt = new Date()
    await service.prisma.tcrCompliance.update({
      where: { id: record.id },
      data: { peerlySubmissionStartedAt: claimedAt },
    })

    for (const path of [
      staffPath(campaign.id, 'resubmit-agentic'),
      staffPath(campaign.id, `agent-runs/${failed.id}/retry`),
      retryPath(run.runId),
    ]) {
      const response = await asStaff(path)
      expect(response.status).toBe(HttpStatus.CONFLICT)
      expect(response.data).toMatchObject({
        message: expect.stringContaining('A Peerly submission is in progress'),
      })
    }
    expect(await agentRunJobs()).toHaveLength(0)
    expect(await recordOf(record.id)).toMatchObject({
      peerlySubmissionStartedAt: claimedAt,
      agenticRunId: failed.id,
      agenticDispatchAttemptedAt: null,
    })

    await service.prisma.tcrCompliance.update({
      where: { id: record.id },
      data: { peerlySubmissionStartedAt: subMinutes(claimedAt, 6) },
    })
    expect(
      (await asStaff(staffPath(campaign.id, 'resubmit-agentic'))).status,
    ).toBe(HttpStatus.CREATED)
    expect(await agentRunJobs()).toHaveLength(1)
  })

  it('refuses a Peerly submission that starts during retry validation', async () => {
    const { campaign, record, failed } = await seedNativeFailure()
    const compliance = complianceService()
    const realFindLive = compliance.findLiveComplianceSetupRun.bind(compliance)
    const claimedAt = new Date()
    track(
      vi.spyOn(compliance, 'findLiveComplianceSetupRun'),
    ).mockImplementationOnce(async (args) => {
      await service.prisma.tcrCompliance.update({
        where: { id: record.id },
        data: { peerlySubmissionStartedAt: claimedAt },
      })
      return realFindLive(args)
    })

    const response = await asStaff(staffPath(campaign.id, 'resubmit-agentic'))
    expect(response.status).toBe(HttpStatus.CONFLICT)
    expect(await agentRunJobs()).toHaveLength(0)
    expect(await recordOf(record.id)).toMatchObject({
      peerlySubmissionStartedAt: claimedAt,
      agenticRunId: failed.id,
      agenticDispatchAttemptedAt: null,
    })
  })

  it.each(['resubmit', 'native retry', 'legacy retry'])(
    'returns the Peerly 409 when the database refuses a race during %s',
    async (action) => {
      const { campaign, record, failed } = await seedNativeFailure()
      const agents = service.app.get(AgentsService)
      const realRun = agents.run.bind(agents)
      track(vi.spyOn(agents, 'run')).mockImplementationOnce(
        async (name, input, options) => {
          await options?.tx?.tcrCompliance.update({
            where: { id: record.id },
            data: { peerlySubmissionStartedAt: new Date() },
          })
          return realRun(name, input, options)
        },
      )

      const path =
        action === 'resubmit'
          ? staffPath(campaign.id, 'resubmit-agentic')
          : action === 'native retry'
            ? staffPath(campaign.id, `agent-runs/${failed.id}/retry`)
            : retryPath(failed.id)
      const response = await asStaff(path)
      expect(response.status).toBe(HttpStatus.CONFLICT)
      expect(response.data).toMatchObject({
        message: expect.stringContaining('A Peerly submission is in progress'),
      })
      expect(await agentRunJobs()).toHaveLength(0)
      expect(await service.prisma.agentRun.count()).toBe(1)
      expect(await recordOf(record.id)).toMatchObject({
        agenticRunId: failed.id,
        agenticDispatchAttemptedAt: null,
        peerlySubmissionStartedAt: null,
      })
    },
  )

  it('returns 409 for a late Pro lapse on the legacy retry route', async () => {
    const { campaign, record, failed } = await seedNativeFailure()
    const agents = service.app.get(AgentsService)
    const realRun = agents.run.bind(agents)
    track(vi.spyOn(agents, 'run')).mockImplementationOnce(
      async (name, input, options) => {
        await options?.tx?.campaign.update({
          where: { id: campaign.id },
          data: { isPro: false },
        })
        return realRun(name, input, options)
      },
    )

    const response = await asStaff(retryPath(failed.id))
    expect(response.status).toBe(HttpStatus.CONFLICT)
    expect(await agentRunJobs()).toHaveLength(0)
    expect(await service.prisma.agentRun.count()).toBe(1)
    expect(await recordOf(record.id)).toMatchObject({
      agenticRunId: failed.id,
      agenticDispatchAttemptedAt: null,
    })
  })

  it('refuses to queue after Pro lapses', async () => {
    const { campaign, failed } = await seedNativeFailure()
    await service.prisma.campaign.update({
      where: { id: campaign.id },
      data: { isPro: false },
    })
    const response = await asStaff(
      staffPath(campaign.id, `agent-runs/${failed.id}/retry`),
    )
    expect(response.status).toBe(HttpStatus.CONFLICT)
    expect(response.data).toMatchObject({
      message: expect.stringContaining('not Pro'),
    })
    expect(await agentRunJobs()).toHaveLength(0)
  })
})
