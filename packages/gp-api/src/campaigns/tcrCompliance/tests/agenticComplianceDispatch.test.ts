import { addMinutes, subMinutes } from 'date-fns'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { useTestService } from '@/test-service'
import { OfficeLevel, Prisma } from '../../../generated/prisma'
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
      kickoffSentAt: new Date(),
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
  vi.stubEnv('AGENTS_ON_GP_API', 'compliance_setup')
  return seedKickoff()
}

const complianceService = () => service.app.get(CampaignTcrComplianceService)

const recordOf = (id: string) =>
  service.prisma.tcrCompliance.findUniqueOrThrow({ where: { id } })

const agentRunJobs = () =>
  service.prisma.$queryRaw<Array<{ data: Prisma.JsonValue }>>`
    SELECT data FROM pgboss.job WHERE name = 'agentRun'`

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
  it('starts exactly one run when two workers handle one kickoff at once', async () => {
    const { campaign, record, kickoff } = await prepareKickoff()
    const compliance = complianceService()

    // Both deliveries run to completion against the one record. The claim is a
    // committed compare-and-swap, so exactly one of them can win it and the
    // other returns before it dispatches anything.
    await Promise.all([
      compliance.handleAgenticKickoff(kickoff),
      compliance.handleAgenticKickoff(kickoff),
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

  it('writes nothing when a re-claimant takes the slot before the transaction', async () => {
    const { record, kickoff } = await prepareKickoff()
    const compliance = complianceService()
    const realFindLive = compliance.findLiveComplianceSetupRun.bind(compliance)

    // A re-claimant writes its own timestamp between this caller's claim and
    // its transaction, which is the window the in-transaction re-check closes.
    track(
      vi.spyOn(compliance, 'findLiveComplianceSetupRun'),
    ).mockImplementation(async (args) => {
      const live = await realFindLive(args)
      const current = await recordOf(record.id)
      if (!current.agenticDispatchAttemptedAt) {
        throw new Error('expected this caller to hold the dispatch claim')
      }
      await service.prisma.tcrCompliance.update({
        where: { id: record.id },
        data: {
          agenticDispatchAttemptedAt: addMinutes(
            current.agenticDispatchAttemptedAt,
            1,
          ),
        },
      })
      return live
    })

    await compliance.handleAgenticKickoff(kickoff)

    expect(await service.prisma.agentRun.count()).toBe(0)
    expect(await agentRunJobs()).toHaveLength(0)
    const after = await recordOf(record.id)
    expect(after.agenticRunId).toBeNull()
    // The re-claimant's slot is untouched: nothing rolled it back.
    expect(after.agenticDispatchAttemptedAt).not.toBeNull()
  })
})
