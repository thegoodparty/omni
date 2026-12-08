import { addMinutes, getTime, subMinutes } from 'date-fns'
import { HttpStatus } from '@nestjs/common'
import {
  AUTH_PROVIDER_TOKEN,
  AuthProvider,
} from '@/authentication/interfaces/auth-provider.interface'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { useTestService } from '@/test-service'
import { JobsService } from '@/jobs/jobs.service'
import { seedArchivedAgentRun } from '@/shared/test-utils/archivedAgentRun.test-util'
import { WebsitesService } from '@/websites/services/websites.service'
import {
  AgentRunStatus,
  ExperimentRunStatus,
  OfficeLevel,
  Prisma,
  TcrComplianceStatus,
} from '../../../generated/prisma'
import { CampaignTcrComplianceService } from '../services/campaignTcrCompliance.service'

// The dispatch claim, the transaction that writes the run with its pointer, and
// the lost race are only real against Postgres: a mocked `$transaction` has no
// rollback and a mocked `updateMany` decides its own winner
// (docs/writing-tests.md § Atomicity, locks, and races). No workers here (no
// `{ jobs: true }`), so a dispatched job stays queued where a test can see
// whether it was rolled back, and a real `agentRun` worker can never pick it up
// and call a model.
const service = useTestService()

// Passes the kickoff's profile re-check and leaves the real
// ensureCompliancePublishableWebsite nothing to backfill, so the dispatch gate
// reads the content this test seeded.
const publishableContent = {
  about: {
    bio: `<p>${'a'.repeat(600)}</p>`,
    issues: [{ title: 'Roads', description: 'Fix the roads' }],
  },
  contact: { email: 'candidate@example.com' },
}

const spies: Array<{ mockRestore: () => void }> = []

// Restored one at a time rather than with vi.restoreAllMocks(): the harness's
// own spies (the auth provider's, the election reads) must survive the file.
const track = <S extends { mockRestore: () => void }>(spy: S): S => {
  spies.push(spy)
  return spy
}

let seq = 0

const seedKickoff = async () => {
  seq += 1
  const slug = `compliance-dispatch-${Date.now()}-${seq}`
  await service.prisma.organization.create({
    data: { slug, ownerId: service.user.id },
  })
  const campaign = await service.prisma.campaign.create({
    data: {
      slug,
      organizationSlug: slug,
      userId: service.user.id,
      isPro: true,
      placeId: 'place-123',
      details: { electionDate: '2027-11-02' },
    },
  })
  await service.prisma.website.create({
    data: {
      campaignId: campaign.id,
      vanityPath: campaign.slug,
      content: publishableContent,
    },
  })
  const filingCreatedAt = subMinutes(new Date(), 60)
  const record = await service.prisma.tcrCompliance.create({
    data: {
      campaignId: campaign.id,
      ein: '12-3456789',
      postalAddress: '123 Main St',
      committeeName: 'Friends of Jane Doe',
      websiteDomain: 'example.org',
      filingUrl: 'https://sos.example.gov/filing',
      phone: '555-000-1234',
      email: `candidate-${campaign.id}@example.com`,
      officeLevel: OfficeLevel.local,
      createdAt: filingCreatedAt,
      kickoffSentAt: addMinutes(filingCreatedAt, 1),
    },
  })
  return {
    campaign,
    record,
    kickoff: {
      campaignId: campaign.id,
      tcrComplianceId: record.id,
      clerkUserId: 'user_clerk_abc',
    },
  }
}

const prepareKickoff = async () => {
  return seedKickoff()
}

const complianceService = () => service.app.get(CampaignTcrComplianceService)

const recordOf = (id: string) =>
  service.prisma.tcrCompliance.findUniqueOrThrow({ where: { id } })

const agentRunJobs = () =>
  service.prisma.$queryRaw<Array<{ data: Prisma.JsonValue }>>`
    SELECT data FROM pgboss.job WHERE name = 'agentRunCompat'`

// Postgres, not a test-only branch, decides the pointer write fails: the run,
// its queued job and the pointer all roll back with it.
const failPointerStamp = async () => {
  await service.prisma.$executeRawUnsafe(`
    CREATE OR REPLACE FUNCTION test_fail_pointer_stamp() RETURNS trigger AS $$
    BEGIN RAISE EXCEPTION 'pointer write failed'; END;
    $$ LANGUAGE plpgsql
  `)
  await service.prisma.$executeRawUnsafe(`
    CREATE TRIGGER test_fail_pointer_stamp
    BEFORE UPDATE OF agentic_run_id ON tcr_compliance
    FOR EACH ROW WHEN (NEW.agentic_run_id IS DISTINCT FROM OLD.agentic_run_id)
    EXECUTE FUNCTION test_fail_pointer_stamp()
  `)
}

const allowPointerStamp = () =>
  service.prisma.$executeRawUnsafe(
    'DROP TRIGGER IF EXISTS test_fail_pointer_stamp ON tcr_compliance',
  )

afterEach(async () => {
  vi.useRealTimers()
  vi.unstubAllEnvs()
  spies.splice(0).forEach((spy) => spy.mockRestore())
  // DDL outlives the row cleanup between tests.
  await allowPointerStamp()
})

describe('compliance_setup dispatch claim', () => {
  // The claim is a compare-and-swap on the record's own timestamp column, so
  // what it wins and loses is Postgres's answer, not a mock's. An assertion on
  // the `where` object would pass whether or not the CAS is right.
  const seedRecord = async (
    overrides: {
      agenticRunId?: string
      agenticDispatchAttemptedAt?: Date
    } = {},
  ) => {
    const { record } = await seedKickoff()
    if (Object.keys(overrides).length === 0) return record
    return service.prisma.tcrCompliance.update({
      where: { id: record.id },
      data: overrides,
    })
  }

  it('lets exactly one of two simultaneous claims win', async () => {
    const record = await seedRecord()

    const claims = await Promise.all([
      complianceService().claimComplianceSetupDispatch(record.id),
      complianceService().claimComplianceSetupDispatch(record.id),
    ])

    expect(claims.filter((claim) => claim.claimed)).toHaveLength(1)
    const after = await recordOf(record.id)
    expect(after.agenticDispatchAttemptedAt).toEqual(
      claims.find((claim) => claim.claimed)?.claimTimestamp,
    )
  })

  it('refuses while the slot still holds a live claim, and takes it past the TTL', async () => {
    const live = await seedRecord({
      agenticDispatchAttemptedAt: subMinutes(new Date(), 1),
    })
    const liveClaim = await complianceService().claimComplianceSetupDispatch(
      live.id,
    )
    expect(liveClaim.claimed).toBe(false)
    expect((await recordOf(live.id)).agenticDispatchAttemptedAt).toEqual(
      live.agenticDispatchAttemptedAt,
    )

    // A pass that died leaves its claim behind; the TTL is what re-opens it.
    const stale = await seedRecord({
      agenticDispatchAttemptedAt: subMinutes(new Date(), 6),
    })
    const staleClaim = await complianceService().claimComplianceSetupDispatch(
      stale.id,
    )
    expect(staleClaim.claimed).toBe(true)
    expect((await recordOf(stale.id)).agenticDispatchAttemptedAt).toEqual(
      staleClaim.claimTimestamp,
    )
  })

  it('refuses a record that already has a run unless the caller asks for it', async () => {
    const record = await seedRecord({ agenticRunId: 'run-prior' })
    const compliance = complianceService()

    expect(
      (await compliance.claimComplianceSetupDispatch(record.id)).claimed,
    ).toBe(false)
    expect((await recordOf(record.id)).agenticDispatchAttemptedAt).toBeNull()

    // The staff retry re-dispatches over a finished run, so it passes
    // `requireNoRun: false` and takes the same slot.
    expect(
      (
        await compliance.claimComplianceSetupDispatch(record.id, {
          requireNoRun: false,
        })
      ).claimed,
    ).toBe(true)
  })
})

describe('compliance_setup dispatch on gp-api’s engine', () => {
  it.each(['before kickoff', 'before dispatch'])(
    'recovers after payment lapses %s',
    async (when) => {
      const { campaign, record, kickoff } = await prepareKickoff()
      const compliance = complianceService()
      const downgrade = () =>
        service.prisma.campaign.update({
          where: { id: campaign.id },
          data: { isPro: false },
        })
      if (when === 'before kickoff') {
        await downgrade()
      } else {
        const findLive = compliance.findLiveComplianceSetupRun.bind(compliance)
        track(
          vi.spyOn(compliance, 'findLiveComplianceSetupRun'),
        ).mockImplementationOnce(async (scope) => {
          await downgrade()
          return findLive(scope)
        })
      }

      await compliance.handleAgenticKickoff(kickoff)

      expect(await recordOf(record.id)).toMatchObject({
        kickoffSentAt: null,
        agenticRunId: null,
        agenticDispatchAttemptedAt: null,
      })
      expect(await agentRunJobs()).toHaveLength(0)

      await service.prisma.campaign.update({
        where: { id: campaign.id },
        data: { isPro: true },
      })
      await service.prisma.tcrCompliance.update({
        where: { id: record.id },
        data: { createdAt: subMinutes(new Date(), 20) },
      })
      await compliance.sweepStrandedAgenticKickoffs()
      expect((await recordOf(record.id)).kickoffSentAt).not.toBeNull()
      await compliance.handleAgenticKickoff(kickoff)
      expect(await agentRunJobs()).toHaveLength(1)
    },
  )

  it('leaves the newer dispatch claim and kickoff intact if payment lapses during a race', async () => {
    const { campaign, record, kickoff } = await prepareKickoff()
    const compliance = complianceService()
    const findLive = compliance.findLiveComplianceSetupRun.bind(compliance)
    const newerClaim = addMinutes(new Date(), 1)
    track(
      vi.spyOn(compliance, 'findLiveComplianceSetupRun'),
    ).mockImplementationOnce(async (scope) => {
      await service.prisma.campaign.update({
        where: { id: campaign.id },
        data: { isPro: false },
      })
      await service.prisma.tcrCompliance.update({
        where: { id: record.id },
        data: { agenticDispatchAttemptedAt: newerClaim },
      })
      return findLive(scope)
    })

    await compliance.handleAgenticKickoff(kickoff)

    expect(await recordOf(record.id)).toMatchObject({
      kickoffSentAt: record.kickoffSentAt,
      agenticDispatchAttemptedAt: newerClaim,
      agenticRunId: null,
    })
    expect(await agentRunJobs()).toHaveLength(0)
  })

  it.each([null, '', '  '])(
    'marks a campaign owner with last name %j as needing a correction',
    async (lastName) => {
      const { campaign, record, kickoff } = await prepareKickoff()
      await service.prisma.user.update({
        where: { id: campaign.userId },
        data: { firstName: 'Ada', lastName },
      })

      await complianceService().handleAgenticKickoff(kickoff)

      expect(await recordOf(record.id)).toMatchObject({
        status: TcrComplianceStatus.error,
        agenticRunId: null,
        agenticDispatchAttemptedAt: null,
      })
      expect(await service.prisma.agentRun.count()).toBe(0)
      expect(await agentRunJobs()).toHaveLength(0)
    },
  )

  it.each(['a CV hold', 'an active Peerly submission'])(
    'rechecks a kickoff when %s appears after the dispatch claim',
    async (blocker) => {
      const { record, kickoff } = await prepareKickoff()
      const change =
        blocker === 'a CV hold'
          ? { cvValidationFailedAt: new Date() }
          : { peerlySubmissionStartedAt: new Date() }
      const compliance = complianceService()
      const findLive = compliance.findLiveComplianceSetupRun.bind(compliance)
      const gate = track(
        vi.spyOn(compliance, 'findLiveComplianceSetupRun'),
      ).mockImplementationOnce(async (scope) => {
        await service.prisma.tcrCompliance.update({
          where: { id: record.id },
          data: change,
        })
        return findLive(scope)
      })

      await compliance.handleAgenticKickoff(kickoff)

      expect(gate).toHaveBeenCalledOnce()
      expect(await recordOf(record.id)).toMatchObject({
        ...change,
        agenticRunId: null,
        agenticDispatchAttemptedAt: null,
      })
      expect(await service.prisma.agentRun.count()).toBe(0)
      expect(await agentRunJobs()).toHaveLength(0)
    },
  )

  it.each([TcrComplianceStatus.rejected, TcrComplianceStatus.error])(
    'leaves a %s filing ineligible for automatic kickoff',
    async (status) => {
      const { campaign, record, kickoff } = await prepareKickoff()
      await service.prisma.campaign.update({
        where: { id: campaign.id },
        data: { isPro: false },
      })
      await service.prisma.tcrCompliance.update({
        where: { id: record.id },
        data: { status },
      })

      await complianceService().handleAgenticKickoff(kickoff)

      expect(await recordOf(record.id)).toMatchObject({
        status,
        kickoffSentAt: record.kickoffSentAt,
        agenticRunId: null,
      })
      expect(await agentRunJobs()).toHaveLength(0)
    },
  )

  it('dispatches one run when kickoff and continuation overlap', async () => {
    const { campaign, record, kickoff } = await prepareKickoff()
    if (!record.kickoffSentAt) throw new Error('Kickoff was not stamped')
    const compliance = complianceService()
    const claim = compliance.claimComplianceSetupDispatch.bind(compliance)
    const bothReady = Promise.withResolvers<void>()
    let contenders = 0
    track(
      vi.spyOn(compliance, 'claimComplianceSetupDispatch'),
    ).mockImplementation(async (...args) => {
      contenders += 1
      if (contenders === 2) bothReady.resolve()
      await bothReady.promise
      return claim(...args)
    })

    // Both deliveries run to completion against the one record. The claim is a
    // committed compare-and-swap, so exactly one of them can win it and the
    // other returns before it dispatches anything.
    await Promise.all([
      compliance.handleAgenticKickoff(kickoff),
      compliance.handleAgenticKickoff({
        ...kickoff,
        unownedKickoffAt: getTime(record.kickoffSentAt),
      }),
    ])

    const runs = await service.prisma.agentRun.findMany({
      where: { organizationSlug: campaign.organizationSlug },
    })
    expect(runs).toHaveLength(1)
    const jobs = await agentRunJobs()
    expect(jobs).toHaveLength(1)
    expect(jobs[0]?.data).toEqual({ runId: runs[0]?.id })

    // The winner holds the slot it claimed. That timestamp is what keeps the
    // next delivery out until the TTL, and it names the run it started.
    const after = await recordOf(record.id)
    expect(after.agenticRunId).toBe(runs[0]?.id)
    expect(after.agenticDispatchAttemptedAt).not.toBeNull()
  })

  it('rolls the run, its job and the pointer back when the stamp fails', async () => {
    const { record, kickoff } = await prepareKickoff()
    const compliance = complianceService()
    await failPointerStamp()

    await expect(compliance.handleAgenticKickoff(kickoff)).rejects.toThrow(
      'pointer write failed',
    )

    // The AgentRun, its input message and the pg-boss insert all went back with
    // the failed transaction, so no orphaned paid run is left behind.
    expect(await service.prisma.agentRun.count()).toBe(0)
    expect(await service.prisma.agentMessage.count()).toBe(0)
    expect(await agentRunJobs()).toHaveLength(0)

    // The release is the one write that survives the rollback, so the job's own
    // retry can take the slot.
    const after = await recordOf(record.id)
    expect(after.agenticRunId).toBeNull()
    expect(after.agenticDispatchAttemptedAt).toBeNull()

    await allowPointerStamp()
    await compliance.handleAgenticKickoff(kickoff)
    expect(await service.prisma.agentRun.count()).toBe(1)
    expect((await recordOf(record.id)).agenticRunId).not.toBeNull()
  })

  it('does not defer or release a claim it lost before the transaction', async () => {
    const { record, kickoff } = await prepareKickoff()
    const compliance = complianceService()
    const realFindLive = compliance.findLiveComplianceSetupRun.bind(compliance)
    const jobs = service.app.get(JobsService)
    const send = track(vi.spyOn(jobs, 'send'))

    // A re-claimant wrote a newer timestamp while this caller was paused.
    const newerClaim = new Date()
    track(
      vi.spyOn(compliance, 'findLiveComplianceSetupRun'),
    ).mockImplementationOnce(async (args) => {
      vi.setSystemTime(newerClaim)
      await service.prisma.tcrCompliance.update({
        where: { id: record.id },
        data: {
          agenticDispatchAttemptedAt: newerClaim,
          peerlySubmissionStartedAt: newerClaim,
        },
      })
      return realFindLive(args)
    })

    vi.useFakeTimers({ toFake: ['Date'], now: subMinutes(newerClaim, 6) })
    await compliance.handleAgenticKickoff(kickoff)

    expect(await service.prisma.agentRun.count()).toBe(0)
    expect(send).not.toHaveBeenCalled()
    expect(await recordOf(record.id)).toMatchObject({
      agenticRunId: null,
      agenticDispatchAttemptedAt: newerClaim,
      peerlySubmissionStartedAt: newerClaim,
      kickoffSentAt: record.kickoffSentAt,
    })
  })
})

describe('legacy PMF compliance dispatch guard', () => {
  it('rejects an unpaid PMF insert before it can queue a run', async () => {
    const { campaign, record } = await seedKickoff()
    await service.prisma.campaign.update({
      where: { id: campaign.id },
      data: { isPro: false },
    })

    await expect(
      service.prisma.experimentRun.create({
        data: {
          organizationSlug: campaign.organizationSlug,
          experimentType: 'compliance_setup',
          status: ExperimentRunStatus.QUEUED,
          params: { campaign_id: campaign.id, trigger: 'initial' },
        },
      }),
    ).rejects.toMatchObject({ code: 'P2002' })
    expect(await service.prisma.experimentRun.count()).toBe(0)
    expect((await recordOf(record.id)).agenticRunId).toBeNull()
  })

  it('allows only the current parked PMF owner to hand off the filing', async () => {
    const { campaign, record, kickoff } = await seedKickoff()
    const params = {
      campaign_id: campaign.id,
      clerk_user_id: kickoff.clerkUserId,
      trigger: 'initial',
    }
    const parked = {
      organizationSlug: campaign.organizationSlug,
      experimentType: 'compliance_setup',
      status: ExperimentRunStatus.AWAITING_RESUME,
      createdAt: subMinutes(new Date(), 1),
    }
    const predecessor = await service.prisma.experimentRun.create({
      data: { ...parked, params },
    })
    const unrelated = await service.prisma.experimentRun.create({
      data: {
        ...parked,
        params: { ...params, clerk_user_id: 'user_other' },
      },
    })
    await service.prisma.tcrCompliance.update({
      where: { id: record.id },
      data: { agenticRunId: predecessor.runId },
    })
    const resume = {
      organizationSlug: campaign.organizationSlug,
      experimentType: 'compliance_setup',
      status: ExperimentRunStatus.QUEUED,
      resumeAttempts: 1,
      params: {
        ...params,
        clerk_user_id: 'user_other',
        trigger: 'recovery_resume',
      },
    }

    await expect(
      service.prisma.experimentRun.create({ data: resume }),
    ).rejects.toMatchObject({ code: 'P2002' })
    expect(await service.prisma.experimentRun.count()).toBe(2)
    expect((await recordOf(record.id)).agenticRunId).toBe(predecessor.runId)

    await service.prisma.tcrCompliance.update({
      where: { id: record.id },
      data: { agenticRunId: unrelated.runId },
    })
    const successor = await service.prisma.experimentRun.create({
      data: resume,
    })
    expect((await recordOf(record.id)).agenticRunId).toBe(successor.runId)
  })
})

describe('compliance_setup cross-engine ownership gate', () => {
  const seedAgentRun = async (
    organizationSlug: string,
    campaignId: number,
    status: AgentRunStatus,
    tcrComplianceId?: string,
  ) =>
    service.prisma.agentRun.create({
      data: {
        agentName: 'compliance_setup',
        organizationSlug,
        status,
        manifest: {},
        shapeHash: 'fixture',
        input: { campaignId, ...(tcrComplianceId && { tcrComplianceId }) },
      },
    })

  const seedExperimentRun = async (
    organizationSlug: string,
    campaignId: number,
    status: ExperimentRunStatus,
    createdAt?: Date,
  ) =>
    service.prisma.experimentRun.create({
      data: {
        organizationSlug,
        experimentType: 'compliance_setup',
        status,
        params: { campaign_id: campaignId },
        ...(createdAt && { createdAt }),
      },
    })

  const assertNoDuplicateDispatch = async ({
    campaign,
    record,
    expectedAgentRuns,
    expectedExperimentRuns,
  }: {
    campaign: { organizationSlug: string; id: number }
    record: {
      id: string
      kickoffSentAt: Date | null
      agenticRunId: string | null
    }
    expectedAgentRuns: number
    expectedExperimentRuns: number
  }) => {
    expect(await service.prisma.agentRun.count()).toBe(expectedAgentRuns)
    expect(await service.prisma.experimentRun.count()).toBe(
      expectedExperimentRuns,
    )
    expect(await agentRunJobs()).toHaveLength(0)
    expect(
      await complianceService().findLiveComplianceSetupRun({
        organizationSlug: campaign.organizationSlug,
        campaignId: campaign.id,
      }),
    ).not.toBeNull()

    // The slot this caller took comes back, and the persisted kickoff claim is
    // left exactly as it was: clearing it would race the next producer.
    const after = await recordOf(record.id)
    expect(after.agenticRunId).toBe(record.agenticRunId)
    expect(after.agenticDispatchAttemptedAt).toBeNull()
    expect(after.kickoffSentAt).toEqual(record.kickoffSentAt)
  }

  it('releases the claim when a live AgentRun owns it', async () => {
    const { campaign, record, kickoff } = await prepareKickoff()
    await seedAgentRun(
      campaign.organizationSlug,
      campaign.id,
      AgentRunStatus.running,
    )

    await complianceService().handleAgenticKickoff(kickoff)

    await assertNoDuplicateDispatch({
      campaign,
      record,
      expectedAgentRuns: 1,
      expectedExperimentRuns: 0,
    })
  })

  it('does not let a retired PMF run own the campaign', async () => {
    const { campaign, record, kickoff } = await prepareKickoff()
    await seedExperimentRun(
      campaign.organizationSlug,
      campaign.id,
      ExperimentRunStatus.RUNNING,
    )

    await complianceService().handleAgenticKickoff(kickoff)

    const native = await service.prisma.agentRun.findFirstOrThrow()
    expect(await service.prisma.experimentRun.count()).toBe(1)
    const jobs = await agentRunJobs()
    expect(jobs).toHaveLength(1)
    expect(jobs[0]?.data).toEqual({ runId: native.id })
    const after = await recordOf(record.id)
    expect(after.agenticRunId).toBe(native.id)
    expect(after.agenticDispatchAttemptedAt).not.toBeNull()
  })

  it('ignores live runs for another campaign or another agent', async () => {
    const { campaign, record, kickoff } = await prepareKickoff()
    // Both seeds are live and in this org, so only the campaign and agent-name
    // filters keep them from reading as this record's own run. A gate that
    // dropped either would let one campaign's run strand another's.
    await seedAgentRun(
      campaign.organizationSlug,
      campaign.id + 1,
      AgentRunStatus.running,
    )
    await service.prisma.agentRun.create({
      data: {
        agentName: 'trending_issues',
        organizationSlug: campaign.organizationSlug,
        status: AgentRunStatus.running,
        manifest: {},
        shapeHash: 'fixture',
        input: { campaignId: campaign.id },
      },
    })

    await complianceService().handleAgenticKickoff(kickoff)

    const runs = await service.prisma.agentRun.findMany({
      where: { organizationSlug: campaign.organizationSlug },
    })
    expect(runs).toHaveLength(3)
    const started = runs.find(
      (run) =>
        run.agentName === 'compliance_setup' &&
        run.status === AgentRunStatus.queued,
    )
    expect(started).toBeDefined()
    expect(await agentRunJobs()).toHaveLength(1)
    expect((await recordOf(record.id)).agenticRunId).toBe(started?.id)
  })

  it('keeps the pointer while a queued successor waits', async () => {
    const { campaign, record, kickoff } = await prepareKickoff()
    // What gp-api's own resume supersede does: terminalize the predecessor and
    // queue the successor under a new id with a future startAfter, leaving the
    // record naming the predecessor.
    const predecessor = await seedAgentRun(
      campaign.organizationSlug,
      campaign.id,
      AgentRunStatus.superseded,
    )
    const successor = await seedAgentRun(
      campaign.organizationSlug,
      campaign.id,
      AgentRunStatus.queued,
    )
    await service.prisma.$executeRaw`
      INSERT INTO pgboss.job (name, data, start_after)
      VALUES ('agentRunCompat', ${JSON.stringify({ runId: successor.id })}::jsonb,
        now() + interval '30 minutes')`
    await service.prisma.tcrCompliance.update({
      where: { id: record.id },
      data: { agenticRunId: predecessor.id },
    })

    await complianceService().handleAgenticKickoff(kickoff)

    // A retake here would null the pointer, which loses the run id for the
    // nightly report and makes a later failure of the successor restart the
    // agent from step 1 (isRecovery false).
    const after = await recordOf(record.id)
    expect(after.agenticRunId).toBe(predecessor.id)
    expect(after.agenticDispatchAttemptedAt).toBeNull()
    expect(after.kickoffSentAt).toEqual(record.kickoffSentAt)

    const runs = await service.prisma.agentRun.findMany({
      where: { organizationSlug: campaign.organizationSlug },
    })
    expect(runs.map((run) => run.id).sort()).toEqual(
      [predecessor.id, successor.id].sort(),
    )
    // The successor's delayed job is the only one: nothing new was queued.
    const jobs = await agentRunJobs()
    expect(jobs).toHaveLength(1)
    expect(jobs[0]?.data).toEqual({ runId: successor.id })
    expect(await service.prisma.experimentRun.count()).toBe(0)
  })

  it('does not re-dispatch a failed pointer when its successor completed', async () => {
    const { campaign, record, kickoff } = await prepareKickoff()
    // Neither engine repoints the record at a resume successor, so a FAILED
    // pointer can belong to a predecessor whose successor finished the work —
    // here on the engine the pointer does not name. A retake would buy a second
    // domain and submit the brand twice.
    const predecessor = await seedExperimentRun(
      campaign.organizationSlug,
      campaign.id,
      ExperimentRunStatus.FAILED,
      subMinutes(new Date(), 2),
    )
    const successor = await seedAgentRun(
      campaign.organizationSlug,
      campaign.id,
      AgentRunStatus.completed,
    )
    await service.prisma.tcrCompliance.update({
      where: { id: record.id },
      data: { agenticRunId: predecessor.runId },
    })

    await complianceService().handleAgenticKickoff(kickoff)

    // The pointer still names the predecessor for the nightly report, no run
    // was started, and the failed kickoff left no slot claimed behind it.
    const after = await recordOf(record.id)
    expect(after.agenticRunId).toBe(predecessor.runId)
    expect(after.agenticDispatchAttemptedAt).toBeNull()
    expect(after.kickoffSentAt).toEqual(record.kickoffSentAt)

    const runs = await service.prisma.agentRun.findMany({
      where: { organizationSlug: campaign.organizationSlug },
    })
    expect(runs.map((run) => run.id)).toEqual([successor.id])
    expect(await agentRunJobs()).toHaveLength(0)
    expect(await service.prisma.experimentRun.count()).toBe(1)
  })

  it.each([AgentRunStatus.completed, AgentRunStatus.running])(
    'keeps a retired pointer when its native successor is %s',
    async (status) => {
      const { campaign, record, kickoff } = await prepareKickoff()
      const agenticRunId = 'retired-run'
      const successor = await seedAgentRun(
        campaign.organizationSlug,
        campaign.id,
        status,
        record.id,
      )
      await service.prisma.tcrCompliance.update({
        where: { id: record.id },
        data: { agenticRunId },
      })

      await complianceService().handleAgenticKickoff(kickoff)

      const runs = await service.prisma.agentRun.findMany({
        select: { id: true },
      })
      expect(runs).toEqual([{ id: successor.id }])
      expect(await agentRunJobs()).toHaveLength(0)
      expect((await recordOf(record.id)).agenticRunId).toBe(agenticRunId)
    },
  )

  it('keeps a historical pointer if its replacement cannot commit', async () => {
    const { campaign, record, kickoff } = await prepareKickoff()
    const predecessor = await seedExperimentRun(
      campaign.organizationSlug,
      campaign.id,
      ExperimentRunStatus.FAILED,
      subMinutes(new Date(), 30),
    )
    await service.prisma.tcrCompliance.update({
      where: { id: record.id },
      data: { agenticRunId: predecessor.runId },
    })
    await failPointerStamp()

    await expect(
      complianceService().handleAgenticKickoff(kickoff),
    ).rejects.toThrow('pointer write failed')

    expect(await service.prisma.agentRun.count()).toBe(0)
    expect(await agentRunJobs()).toHaveLength(0)
    expect(await recordOf(record.id)).toMatchObject({
      agenticRunId: predecessor.runId,
      agenticDispatchAttemptedAt: null,
      kickoffSentAt: record.kickoffSentAt,
    })

    await allowPointerStamp()
    await complianceService().handleAgenticKickoff(kickoff)

    const replacement = await service.prisma.agentRun.findFirstOrThrow()
    expect(await agentRunJobs()).toEqual([{ data: { runId: replacement.id } }])
    expect((await recordOf(record.id)).agenticRunId).toBe(replacement.id)
  })

  it('re-takes a superseded PMF predecessor onto the gp-api engine', async () => {
    const { campaign, record, kickoff } = await prepareKickoff()
    const predecessor = await seedExperimentRun(
      campaign.organizationSlug,
      campaign.id,
      ExperimentRunStatus.SUPERSEDED,
    )
    await service.prisma.tcrCompliance.update({
      where: { id: record.id },
      data: { agenticRunId: predecessor.runId },
    })

    await complianceService().handleAgenticKickoff(kickoff)

    // A superseded run without a completed successor blocks nothing on its
    // own, so the record moves off the PMF id onto the fresh gp-api run.
    const runs = await service.prisma.agentRun.findMany({
      where: { organizationSlug: campaign.organizationSlug },
    })
    expect(runs).toHaveLength(1)
    expect(runs[0]?.status).toBe(AgentRunStatus.queued)
    expect(await agentRunJobs()).toHaveLength(1)
    expect((await recordOf(record.id)).agenticRunId).toBe(runs[0]?.id)
  })

  it('re-takes a pointer missing from both run tables', async () => {
    const { record, kickoff } = await prepareKickoff()
    await service.prisma.tcrCompliance.update({
      where: { id: record.id },
      data: { agenticRunId: 'run-from-the-retired-engine' },
    })

    await complianceService().handleAgenticKickoff(kickoff)

    const replacement = await service.prisma.agentRun.findFirstOrThrow()
    expect(await agentRunJobs()).toEqual([{ data: { runId: replacement.id } }])
    expect((await recordOf(record.id)).agenticRunId).toBe(replacement.id)
  })

  it.each([AgentRunStatus.failed, AgentRunStatus.superseded])(
    're-takes a %s predecessor with nothing live after it',
    async (status) => {
      const { campaign, record, kickoff } = await prepareKickoff()
      const predecessor = await seedAgentRun(
        campaign.organizationSlug,
        campaign.id,
        status,
      )
      await service.prisma.tcrCompliance.update({
        where: { id: record.id },
        data: { agenticRunId: predecessor.id },
      })

      await complianceService().handleAgenticKickoff(kickoff)

      // A dead predecessor nobody succeeded is exactly what FAILED and
      // SUPERSEDED stay re-dispatchable for: the pointer moves to the fresh
      // run, which is queued with its own job.
      const runs = await service.prisma.agentRun.findMany({
        where: { organizationSlug: campaign.organizationSlug },
      })
      expect(runs).toHaveLength(2)
      const started = runs.find((run) => run.id !== predecessor.id)
      expect(started?.status).toBe(AgentRunStatus.queued)
      expect(await agentRunJobs()).toHaveLength(1)
      expect((await recordOf(record.id)).agenticRunId).toBe(started?.id)
    },
  )

  it('re-takes a dead chain whose successor also failed', async () => {
    const { campaign, record, kickoff } = await prepareKickoff()
    const predecessor = await seedAgentRun(
      campaign.organizationSlug,
      campaign.id,
      AgentRunStatus.superseded,
    )
    await seedAgentRun(
      campaign.organizationSlug,
      campaign.id,
      AgentRunStatus.failed,
    )
    await service.prisma.tcrCompliance.update({
      where: { id: record.id },
      data: { agenticRunId: predecessor.id },
    })

    await complianceService().handleAgenticKickoff(kickoff)

    // Nothing live and nothing completed, so the record must stay
    // recoverable: the gate only holds the pointer back while a successor can
    // still do the work.
    const runs = await service.prisma.agentRun.findMany({
      where: { organizationSlug: campaign.organizationSlug },
    })
    expect(runs).toHaveLength(3)
    const started = runs.find(
      (run) =>
        run.id !== predecessor.id && run.status === AgentRunStatus.queued,
    )
    expect(await agentRunJobs()).toHaveLength(1)
    expect((await recordOf(record.id)).agenticRunId).toBe(started?.id)
  })
})

describe('staff compliance dispatch routes', () => {
  const postAsMachine = (path: string) => {
    track(
      vi.spyOn(
        service.app.get<AuthProvider>(AUTH_PROVIDER_TOKEN),
        'verifyM2MToken',
      ),
    ).mockResolvedValue({ id: 'mt_test', subject: 'gp-admin' })
    return service.client.post<{
      status?: string
      runId?: string
      message?: string
    }>(path, {}, { headers: { Authorization: 'Bearer mt_test' } })
  }

  const resubmit = (campaignId: number, runId?: string) => {
    const path = runId ? `agent-runs/${runId}/retry` : 'resubmit-agentic'
    return postAsMachine(
      `/v1/campaigns/tcr-compliance/admin/${campaignId}/${path}`,
    )
  }

  const seedFailedRun = async (campaignId: number, filingId: string) => {
    const campaign = await service.prisma.campaign.findUniqueOrThrow({
      where: { id: campaignId },
    })
    return service.prisma.agentRun.create({
      data: {
        agentName: 'compliance_setup',
        organizationSlug: campaign.organizationSlug,
        status: AgentRunStatus.failed,
        manifest: {},
        shapeHash: 'fixture',
        input: { campaignId, tcrComplianceId: filingId },
      },
    })
  }

  it('requires a staff identity to resubmit and returns 404 for a missing campaign', async () => {
    const { campaign } = await seedKickoff()
    const response = await service.client.post(
      `/v1/campaigns/tcr-compliance/admin/${campaign.id}/resubmit-agentic`,
    )
    expect(response.status).toBe(HttpStatus.FORBIDDEN)
    expect((await resubmit(-1)).status).toBe(HttpStatus.NOT_FOUND)
    expect(await service.prisma.agentRun.count()).toBe(0)
  })

  it.each([
    { isPro: false, status: TcrComplianceStatus.submitted, reason: 'not Pro' },
    { isPro: true, status: TcrComplianceStatus.rejected, reason: 'unresolved' },
    { isPro: true, status: TcrComplianceStatus.error, reason: 'unresolved' },
  ])(
    'refuses both entry points before creating a run: %j',
    async ({ isPro, status, reason }) => {
      const { campaign, record } = await seedKickoff()
      const failed = await seedFailedRun(campaign.id, record.id)
      await service.prisma.campaign.update({
        where: { id: campaign.id },
        data: { isPro },
      })
      await service.prisma.tcrCompliance.update({
        where: { id: record.id },
        data: { status },
      })

      for (const runId of [undefined, failed.id]) {
        const response = await resubmit(campaign.id, runId)
        expect(response.status).toBe(HttpStatus.CONFLICT)
        expect(response.data.message).toContain(reason)
      }
      expect(await service.prisma.agentRun.count()).toBe(1)
      expect(await agentRunJobs()).toHaveLength(0)
    },
  )

  it('refuses both staff routes while a Peerly submission is in progress', async () => {
    const { campaign, record } = await seedKickoff()
    const failed = await seedFailedRun(campaign.id, record.id)
    const peerlySubmissionStartedAt = new Date()
    await service.prisma.tcrCompliance.update({
      where: { id: record.id },
      data: { peerlySubmissionStartedAt, agenticRunId: failed.id },
    })

    for (const runId of [undefined, failed.id]) {
      const response = await resubmit(campaign.id, runId)
      expect(response.status).toBe(HttpStatus.CONFLICT)
      expect(response.data.message).toContain(
        'Peerly submission is in progress',
      )
    }
    expect(await agentRunJobs()).toHaveLength(0)
    expect(await recordOf(record.id)).toMatchObject({
      peerlySubmissionStartedAt,
      agenticDispatchAttemptedAt: null,
      agenticRunId: failed.id,
    })

    await service.prisma.tcrCompliance.update({
      where: { id: record.id },
      data: { peerlySubmissionStartedAt: subMinutes(new Date(), 6) },
    })
    expect((await resubmit(campaign.id, failed.id)).status).toBe(
      HttpStatus.CREATED,
    )
    expect(await agentRunJobs()).toHaveLength(1)
  })

  it('returns 409 for a fresh failed-run claim, then returns the actual queued ID once stale', async () => {
    const { campaign, record } = await seedKickoff()
    const failed = await seedFailedRun(campaign.id, record.id)
    await service.prisma.tcrCompliance.update({
      where: { id: record.id },
      data: { agenticRunId: failed.id, agenticDispatchAttemptedAt: new Date() },
    })

    const refused = await resubmit(campaign.id)
    expect(refused.status).toBe(HttpStatus.CONFLICT)
    expect(refused.data.message).toContain('retry after 5 minutes')
    expect(await agentRunJobs()).toHaveLength(0)

    await service.prisma.tcrCompliance.update({
      where: { id: record.id },
      data: { agenticDispatchAttemptedAt: subMinutes(new Date(), 6) },
    })
    const queued = await resubmit(campaign.id, failed.id)
    expect(queued.status).toBe(HttpStatus.CREATED)
    const { runId } = queued.data
    expect(runId).toBeDefined()
    expect(runId).not.toBe(failed.id)
    expect(queued.data).toEqual({ status: 'queued', runId })
    expect(await agentRunJobs()).toEqual([{ data: { runId } }])
    expect((await recordOf(record.id)).agenticRunId).toBe(runId)
    expect((await resubmit(campaign.id, failed.id)).status).toBe(
      HttpStatus.CONFLICT,
    )
    expect(await service.prisma.agentRun.count()).toBe(2)
  })

  it('returns 404 for an unknown run and 409 for a completed run', async () => {
    const { campaign, record } = await seedKickoff()
    const run = await seedFailedRun(campaign.id, record.id)
    await service.prisma.agentRun.update({
      where: { id: run.id },
      data: { status: AgentRunStatus.completed },
    })

    expect((await resubmit(campaign.id, 'missing-run')).status).toBe(
      HttpStatus.NOT_FOUND,
    )
    expect((await resubmit(campaign.id, run.id)).status).toBe(
      HttpStatus.CONFLICT,
    )
    expect(await agentRunJobs()).toHaveLength(0)
  })

  it.each([
    { peerlyIdentityId: 'submitted-concurrently' },
    { cvValidationFailedAt: new Date() },
  ])('rechecks a concurrent filing change at enqueue: %j', async (change) => {
    const { campaign, record } = await seedKickoff()
    const failed = await seedFailedRun(campaign.id, record.id)
    await service.prisma.tcrCompliance.update({
      where: { id: record.id },
      data: { agenticRunId: failed.id },
    })
    const websites = service.app.get(WebsitesService)
    const getContent = websites.getContentForCampaign.bind(websites)
    track(vi.spyOn(websites, 'getContentForCampaign')).mockImplementation(
      async (campaignId) => {
        await service.prisma.tcrCompliance.update({
          where: { id: record.id },
          data: change,
        })
        return getContent(campaignId)
      },
    )

    expect((await resubmit(campaign.id, failed.id)).status).toBe(
      HttpStatus.CONFLICT,
    )
    expect(await service.prisma.agentRun.count()).toBe(1)
    expect(await agentRunJobs()).toHaveLength(0)
    expect(await recordOf(record.id)).toMatchObject({
      ...change,
      agenticDispatchAttemptedAt: null,
      agenticRunId: failed.id,
    })
  })

  it('refuses retry from a replaced filing', async () => {
    const { campaign } = await seedKickoff()
    const failed = await seedFailedRun(campaign.id, 'old-filing')

    expect((await resubmit(campaign.id, failed.id)).status).toBe(
      HttpStatus.CONFLICT,
    )
    expect(await agentRunJobs()).toHaveLength(0)
  })

  it.each(['native', 'historical'])(
    'serves the old M2M route and returns a normalized run after %s retry',
    async (source) => {
      const { campaign, record } = await seedKickoff()
      const previousId =
        source === 'native'
          ? (await seedFailedRun(campaign.id, record.id)).id
          : (
              await seedArchivedAgentRun(
                service.prisma,
                campaign.organizationSlug,
                {
                  status: 'FAILED',
                  params: { campaign_id: campaign.id },
                },
              )
            ).runId
      const path = `/v1/admin/agent-runs/${previousId}/retry`
      expect((await service.client.post(path, {})).status).toBe(
        HttpStatus.FORBIDDEN,
      )

      const response = await postAsMachine(path)

      expect(response.status).toBe(HttpStatus.CREATED)
      const { runId } = response.data
      expect(runId).toBeTruthy()
      expect(runId).not.toBe(previousId)
      expect(response.data).toMatchObject({
        runId,
        experimentType: 'compliance_setup',
        status: ExperimentRunStatus.QUEUED,
        organizationSlug: campaign.organizationSlug,
        params: { campaignId: campaign.id, tcrComplianceId: record.id },
        artifactBucket: null,
        artifactKey: null,
      })
      expect(await agentRunJobs()).toEqual([{ data: { runId } }])
      expect((await recordOf(record.id)).agenticRunId).toBe(runId)
      expect(await service.prisma.experimentRun.count()).toBe(0)
    },
  )

  it.each(['projection', 'native'] as const)(
    'refuses an old M2M retry after a newer completed run in %s',
    async (source) => {
      const { campaign, record } = await seedKickoff()
      const now = new Date()
      const historical = await seedArchivedAgentRun(
        service.prisma,
        campaign.organizationSlug,
        {
          status: 'FAILED',
          params: { campaignId: campaign.id },
          createdAt: subMinutes(now, 30),
        },
      )
      const createdAt = subMinutes(now, 20)
      const completedId =
        source === 'native'
          ? (
              await service.prisma.agentRun.create({
                data: {
                  organizationSlug: campaign.organizationSlug,
                  agentName: 'compliance_setup',
                  status: AgentRunStatus.completed,
                  manifest: {},
                  shapeHash: 'fixture',
                  input: { campaignId: campaign.id },
                  createdAt,
                },
              })
            ).id
          : (
              await service.prisma.campaignLegacyComplianceCompletion.create({
                data: {
                  campaignId: campaign.id,
                  runId: 'preserved-successor',
                  runCreatedAt: createdAt,
                },
              })
            ).runId
      await service.prisma.tcrCompliance.update({
        where: { id: record.id },
        data: { agenticRunId: historical.runId },
      })

      const response = await postAsMachine(
        `/v1/admin/agent-runs/${historical.runId}/retry`,
      )

      expect(response.status).toBe(HttpStatus.CONFLICT)
      expect(response.data.message).toBe(
        `A newer compliance run (${completedId}) already completed.`,
      )
      expect(await service.prisma.agentRun.count()).toBe(
        source === 'native' ? 1 : 0,
      )
      expect(await agentRunJobs()).toHaveLength(0)
      expect(await recordOf(record.id)).toMatchObject({
        agenticRunId: historical.runId,
        agenticDispatchAttemptedAt: null,
        kickoffSentAt: record.kickoffSentAt,
      })
    },
  )

  it('ignores same-time and unrelated campaign completions for historical retry', async () => {
    const { campaign, record } = await seedKickoff()
    const createdAt = subMinutes(new Date(), 20)
    const historical = await seedArchivedAgentRun(
      service.prisma,
      campaign.organizationSlug,
      {
        status: 'FAILED',
        params: { campaign_id: campaign.id },
        createdAt,
      },
    )
    await service.prisma.campaignLegacyComplianceCompletion.create({
      data: {
        campaignId: campaign.id,
        runId: 'tied-completion',
        runCreatedAt: createdAt,
      },
    })

    const { campaign: other } = await seedKickoff()
    await service.prisma.campaignLegacyComplianceCompletion.create({
      data: {
        campaignId: other.id,
        runId: 'other-completion',
        runCreatedAt: addMinutes(createdAt, 1),
      },
    })

    const response = await postAsMachine(
      `/v1/admin/agent-runs/${historical.runId}/retry`,
    )

    expect(response.status).toBe(HttpStatus.CREATED)
    expect(await agentRunJobs()).toEqual([
      { data: { runId: response.data.runId } },
    ])
    expect((await recordOf(record.id)).agenticRunId).toBe(response.data.runId)
    expect(await service.prisma.experimentRun.count()).toBe(0)
  })

  it('rejects archived IDs on the campaign route but distinguishes unknown IDs', async () => {
    const { campaign } = await seedKickoff()
    const { runId } = await seedArchivedAgentRun(
      service.prisma,
      campaign.organizationSlug,
      {
        status: 'FAILED',
        params: { campaign_id: campaign.id },
      },
    )
    expect((await resubmit(campaign.id, runId)).status).toBe(
      HttpStatus.CONFLICT,
    )
    expect((await resubmit(campaign.id, 'unknown-run')).status).toBe(
      HttpStatus.NOT_FOUND,
    )
    expect(await agentRunJobs()).toHaveLength(0)
  })

  it.each([
    { experimentType: 'meeting_briefing', status: 'FAILED', campaignId: 'own' },
    {
      experimentType: 'compliance_setup',
      status: 'COMPLETED',
      campaignId: 'own',
    },
    {
      experimentType: 'compliance_setup',
      status: 'FAILED',
      campaignId: 'other',
    },
  ] as const)(
    'rejects unowned or non-failed/non-compliance archive retries: %j',
    async ({ experimentType, status, campaignId }) => {
      const { campaign } = await seedKickoff()
      const org =
        campaignId === 'own' ? campaign.organizationSlug : 'other-archive-org'
      if (org !== campaign.organizationSlug) {
        await service.prisma.organization.create({
          data: { slug: org, ownerId: service.user.id },
        })
      }
      const { runId } = await seedArchivedAgentRun(service.prisma, org, {
        experimentType,
        status,
        params: { campaign_id: campaign.id },
      })
      expect(
        (await postAsMachine(`/v1/admin/agent-runs/${runId}/retry`)).status,
      ).toBe(HttpStatus.CONFLICT)
      expect(await agentRunJobs()).toHaveLength(0)
    },
  )

  it('returns 404 on the compatibility route when neither engine has the ID', async () => {
    const response = await postAsMachine(
      '/v1/admin/agent-runs/missing-run/retry',
    )
    expect(response.status).toBe(HttpStatus.NOT_FOUND)
    expect(await agentRunJobs()).toHaveLength(0)
  })

  it('can resubmit a filing whose pointer names a retired run', async () => {
    const { campaign, record } = await seedKickoff()
    await service.prisma.tcrCompliance.update({
      where: { id: record.id },
      data: { agenticRunId: 'retired-run' },
    })

    const response = await resubmit(campaign.id)
    expect(response.status).toBe(HttpStatus.CREATED)
    expect(response.data.runId).toBeTruthy()
    expect(response.data.runId).not.toBe(record.id)
    expect(await agentRunJobs()).toEqual([
      { data: { runId: response.data.runId } },
    ])
  })
})
