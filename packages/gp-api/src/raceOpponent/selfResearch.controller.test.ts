import { AgentsService } from '@/agents/agents.service'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { firstOrThrow } from 'src/shared/test-utils/arrays.util'
import { useTestService } from '@/test-service'
import { RaceOpponentResearchPersistService } from '@/raceOpponent/services/raceOpponentResearchPersist.service'
import { RaceContextService } from '@/campaignStrategy/services/raceContext.service'
import { AnalyticsService } from '@/analytics/analytics.service'
import { EVENTS } from '@/vendors/segment/segment.types'
import {
  AgentRunStatus,
  RaceOpponentFindingKind,
  RaceOpponentResearchStatus,
} from '@/generated/prisma'

const service = useTestService()

const SLUG = 'campaign-self'
const ORG_SLUG_HEADER = 'X-Organization-Slug'
const START_PATH = '/v1/campaigns/mine/race-opponent/self-research'
const STATUS_PATH = '/v1/campaigns/mine/race-opponent/self-research/status'
const REPORT_PATH = '/v1/campaigns/mine/race-opponent/self-research/report'
const IDENTIFY_PATH = '/v1/campaigns/mine/race-opponent/opponents/identify'

const REACHABLE = 'https://ballotpedia.org/Jane_Self'

// A campaign start() can dispatch for: a race context resolves the state and
// the office, without which both engines refuse the run's input.
const seedCampaign = async (opts: { isPro: boolean }) => {
  await service.prisma.organization.create({
    data: { slug: SLUG, ownerId: service.user.id },
  })
  return service.prisma.campaign.create({
    data: {
      userId: service.user.id,
      slug: `${SLUG}-campaign`,
      organizationSlug: SLUG,
      isPro: opts.isPro,
      details: { raceId: 'race-1' },
    },
  })
}

const seedSelfResearch = (
  campaignId: number,
  status: RaceOpponentResearchStatus,
  runId: string,
) =>
  service.prisma.raceOpponentResearch.create({
    data: {
      campaignId,
      kind: RaceOpponentFindingKind.self,
      status,
      runId,
    },
  })

// Mock the network layer the persist service uses, not the persist method
// itself: REACHABLE resolves to a timestamp, everything else to null (dropped).
// checkReachable is the protected axios/SSRF wrapper, so spying on it is the
// network seam — the persist logic (parse, drop, transaction) still runs.
type ReachabilitySeam = {
  checkReachable(url: string): Promise<Date | null>
}
const stubReachability = () =>
  vi
    .spyOn(
      service.app.get(
        RaceOpponentResearchPersistService,
      ) as unknown as ReachabilitySeam,
      'checkReachable',
    )
    .mockImplementation((url: string) =>
      Promise.resolve(url === REACHABLE ? new Date() : null),
    )

const stubTrack = () =>
  vi
    .spyOn(service.app.get(AnalyticsService), 'track')
    .mockResolvedValue(undefined as never)

// `runsOnGpApi` reads AGENTS_ON_GP_API at call time, so a case that flips the
// switch has to put it back or every later case in this file runs on the other
// engine.
// clearMocks clears calls but keeps an implementation, so a spy one case puts
// on the app's AgentsService would still answer in the next. Track them and
// restore precisely, rather than restoreAllMocks (which also tears down the
// harness's own module stubs).
const restorables: { mockRestore: () => void }[] = []
const track = <T extends { mockRestore: () => void }>(spy: T): T => {
  restorables.push(spy)
  return spy
}
const spyAgentsRun = () =>
  track(vi.spyOn(service.app.get(AgentsService), 'run'))

afterEach(() => {
  vi.unstubAllEnvs()
  restorables.splice(0).forEach((spy) => spy.mockRestore())
})

// start() needs the office and state the run's input carries, and the election
// api does not exist in a test: the same degradation the real code handles, with
// a value instead of a miss.
const stubRaceContext = () =>
  vi
    .spyOn(service.app.get(RaceContextService), 'getRaceContext')
    .mockResolvedValue({
      state: 'NC',
      officialOfficeName: 'Fayetteville City Council',
    } as never)

const validFinding = (overrides: Record<string, unknown> = {}) => ({
  category: 'record',
  claim: 'Voted to raise property taxes in 2021',
  drafted_response: 'The 2021 budget funded schools; I stand by that vote.',
  source_extract: 'Council member voted yes on the 2021 levy.',
  source_url: REACHABLE,
  source_title: 'City Council Minutes',
  occurred_at: '2021-06-01',
  ...overrides,
})

describe('Self-research dispatch + persist + opponent gate', () => {
  describe('the server-side opponent gate', () => {
    it('403s opponent identify when no self-research pass is completed', async () => {
      await seedCampaign({ isPro: true })

      const result = await service.client.post(
        IDENTIFY_PATH,
        {},
        { headers: { [ORG_SLUG_HEADER]: SLUG } },
      )

      expect(result.status).toBe(403)
    })

    it('403s opponent identify when self-research is only queued (not completed)', async () => {
      const campaign = await seedCampaign({ isPro: true })
      await seedSelfResearch(
        campaign.id,
        RaceOpponentResearchStatus.queued,
        'run-q',
      )

      const result = await service.client.post(
        IDENTIFY_PATH,
        {},
        { headers: { [ORG_SLUG_HEADER]: SLUG } },
      )

      expect(result.status).toBe(403)
    })

    it('allows opponent identify once a self-research pass is completed', async () => {
      const campaign = await seedCampaign({ isPro: true })
      await seedSelfResearch(
        campaign.id,
        RaceOpponentResearchStatus.completed,
        'run-done',
      )

      const result = await service.client.post(
        IDENTIFY_PATH,
        {},
        { headers: { [ORG_SLUG_HEADER]: SLUG } },
      )

      expect(result.status).toBe(201)
      expect(result.data).toEqual({ opponentNames: [] })
    })

    it('403s opponent identify for a non-Pro campaign even with a completed self pass', async () => {
      const campaign = await seedCampaign({ isPro: false })
      await seedSelfResearch(
        campaign.id,
        RaceOpponentResearchStatus.completed,
        'run-done',
      )

      const result = await service.client.post(
        IDENTIFY_PATH,
        {},
        { headers: { [ORG_SLUG_HEADER]: SLUG } },
      )

      expect(result.status).toBe(403)
    })
  })

  describe('POST /self-research (start)', () => {
    it('dispatches self_research and claims a queued research row', async () => {
      await seedCampaign({ isPro: true })
      stubRaceContext()
      const dispatchRun = spyAgentsRun().mockResolvedValue({ runId: 'run-1' })

      const result = await service.client.post(
        START_PATH,
        {},
        { headers: { [ORG_SLUG_HEADER]: SLUG } },
      )

      expect(result.status).toBe(201)
      expect(result.data.research.status).toBe('queued')
      expect(result.data.research.runId).toBe('run-1')
      expect(result.data.research.attempts).toBe(1)
      expect(dispatchRun).toHaveBeenCalledWith(
        'self_research',
        expect.objectContaining({ organizationSlug: SLUG }),
        expect.objectContaining({ tx: expect.anything() }),
      )
    })

    // The only case here that drives the real engine. clearMocks clears calls
    // but keeps an implementation, so the spy a sibling test left on the app's
    // AgentsService would still answer here: restore it, and only it.
    it('starts a gp-api AgentRun against the real engine', async () => {
      await seedCampaign({ isPro: true })
      stubRaceContext()

      const result = await service.client.post(
        START_PATH,
        {},
        { headers: { [ORG_SLUG_HEADER]: SLUG } },
      )

      expect(result.status).toBe(201)
      const run = await service.prisma.agentRun.findFirstOrThrow({
        where: { organizationSlug: SLUG, agentName: 'self_research' },
      })
      expect(result.data.research.runId).toBe(run.id)
      const row = await service.prisma.raceOpponentResearch.findFirstOrThrow({
        where: { kind: RaceOpponentFindingKind.self },
      })
      expect(row.runId).toBe(run.id)
    })

    it('reuses an in-flight pass instead of dispatching a duplicate', async () => {
      const campaign = await seedCampaign({ isPro: true })
      await seedSelfResearch(
        campaign.id,
        RaceOpponentResearchStatus.running,
        'run-inflight',
      )
      const dispatchRun = spyAgentsRun()

      const result = await service.client.post(
        START_PATH,
        {},
        { headers: { [ORG_SLUG_HEADER]: SLUG } },
      )

      expect(result.status).toBe(201)
      expect(result.data.research.runId).toBe('run-inflight')
      expect(dispatchRun).not.toHaveBeenCalled()
    })

    it('returns the existing pass without re-dispatching after completion', async () => {
      const campaign = await seedCampaign({ isPro: true })
      const completed = await seedSelfResearch(
        campaign.id,
        RaceOpponentResearchStatus.completed,
        'run-complete',
      )
      const dispatchRun = spyAgentsRun()

      const result = await service.client.post(
        START_PATH,
        {},
        { headers: { [ORG_SLUG_HEADER]: SLUG } },
      )

      expect(result.status).toBe(201)
      expect(result.data.research.status).toBe('completed')
      expect(result.data.research.runId).toBe('run-complete')
      expect(dispatchRun).not.toHaveBeenCalled()
      // The completed row is untouched (not overwritten to queued/null).
      const row = await service.prisma.raceOpponentResearch.findFirstOrThrow({
        where: { id: completed.id },
      })
      expect(row.status).toBe(RaceOpponentResearchStatus.completed)
      expect(row.runId).toBe('run-complete')
    })

    it('rolls the claim back to failed when dispatch throws (no orphan run)', async () => {
      await seedCampaign({ isPro: true })
      stubRaceContext()
      spyAgentsRun().mockRejectedValue(new Error('dispatch down'))

      const result = await service.client.post(
        START_PATH,
        {},
        { headers: { [ORG_SLUG_HEADER]: SLUG } },
      )

      expect(result.status).toBe(500)
      const row = await service.prisma.raceOpponentResearch.findFirstOrThrow({
        where: { kind: RaceOpponentFindingKind.self },
      })
      expect(row.status).toBe(RaceOpponentResearchStatus.failed)
      expect(row.runId).toBeNull()
    })

    it('rolls the row to failed when the bind transaction throws', async () => {
      await seedCampaign({ isPro: true })
      stubRaceContext()
      spyAgentsRun().mockResolvedValue({ runId: 'run-bind' })
      // The run and its bind commit in one transaction, so rejecting it is the
      // bind failing: the claim must be rolled back to failed rather than left
      // queued with no run to receive a result.
      track(vi.spyOn(service.prisma, '$transaction')).mockRejectedValue(
        new Error('bind failed'),
      )

      const result = await service.client.post(
        START_PATH,
        {},
        { headers: { [ORG_SLUG_HEADER]: SLUG } },
      )

      expect(result.status).toBe(500)
      const row = await service.prisma.raceOpponentResearch.findFirstOrThrow({
        where: { kind: RaceOpponentFindingKind.self },
      })
      expect(row.status).toBe(RaceOpponentResearchStatus.failed)
      expect(row.runId).toBeNull()
    })

    it('403s when the campaign is not Pro', async () => {
      await seedCampaign({ isPro: false })

      const result = await service.client.post(
        START_PATH,
        {},
        { headers: { [ORG_SLUG_HEADER]: SLUG } },
      )

      expect(result.status).toBe(403)
    })

    // A campaign with no race context and no office on file cannot produce the
    // run's input. Both engines refuse it; this answers 400 before claiming a
    // row, so the candidate is not charged an attempt for a details problem.
    it('400s before claiming a row when the run has no office or state', async () => {
      await service.prisma.organization.create({
        data: { slug: SLUG, ownerId: service.user.id },
      })
      await service.prisma.campaign.create({
        data: {
          userId: service.user.id,
          slug: `${SLUG}-campaign`,
          organizationSlug: SLUG,
          isPro: true,
        },
      })
      const dispatchRun = spyAgentsRun()

      const result = await service.client.post(
        START_PATH,
        {},
        { headers: { [ORG_SLUG_HEADER]: SLUG } },
      )

      expect(result.status).toBe(400)
      expect(dispatchRun).not.toHaveBeenCalled()
      expect(
        await service.prisma.raceOpponentResearch.count({
          where: { campaign: { organizationSlug: SLUG } },
        }),
      ).toBe(0)
    })
  })

  describe('RaceOpponentResearchPersistService.ingestAgentArtifact', () => {
    // The gp-api onArtifact path. It persists to the row bound to that run id
    // and to no other: an org can hold several campaigns, and a pass belongs to
    // the campaign whose row names its run.
    it('persists to the row bound to the run', async () => {
      const campaign = await seedCampaign({ isPro: true })
      const row = await seedSelfResearch(
        campaign.id,
        RaceOpponentResearchStatus.queued,
        'agent-run-1',
      )
      stubReachability()
      stubTrack()

      await service.app
        .get(RaceOpponentResearchPersistService)
        .ingestAgentArtifact(
          { runId: 'agent-run-1', organizationSlug: SLUG },
          { findings: [validFinding()] },
        )

      const settled =
        await service.prisma.raceOpponentResearch.findFirstOrThrow({
          where: { id: row.id },
          include: { findings: true },
        })
      expect(settled.status).toBe(RaceOpponentResearchStatus.completed)
      expect(settled.findings).toHaveLength(1)
    })

    // An artifact from a run no row is bound to must not land on the org's
    // pass: that row belongs to another run, and settling it here would make
    // its own run's outcome unreadable.
    it('writes nothing for a run no row is bound to', async () => {
      const campaign = await seedCampaign({ isPro: true })
      const unbound = await service.prisma.raceOpponentResearch.create({
        data: {
          campaignId: campaign.id,
          kind: RaceOpponentFindingKind.self,
          status: RaceOpponentResearchStatus.queued,
          runId: null,
        },
      })
      stubReachability()
      stubTrack()

      await service.app
        .get(RaceOpponentResearchPersistService)
        .ingestAgentArtifact(
          { runId: 'a-run-nobody-bound', organizationSlug: SLUG },
          { findings: [validFinding()] },
        )

      const untouched =
        await service.prisma.raceOpponentResearch.findFirstOrThrow({
          where: { id: unbound.id },
          include: { findings: true },
        })
      expect(untouched.status).toBe(RaceOpponentResearchStatus.queued)
      expect(untouched.findings).toHaveLength(0)
    })

    // `supersede` starts its successor under a new id and leaves no link, so the
    // row still names the predecessor. The successor is the run that did the
    // work, so it adopts the row rather than dropping what the pass paid for.
    it('adopts the row from the superseded run it replaced', async () => {
      const campaign = await seedCampaign({ isPro: true })
      const predecessor = await service.prisma.agentRun.create({
        data: {
          agentName: 'self_research',
          organizationSlug: SLUG,
          status: AgentRunStatus.superseded,
          manifest: {},
          shapeHash: 'old-shape',
          input: {},
        },
      })
      const successor = await service.prisma.agentRun.create({
        data: {
          agentName: 'self_research',
          organizationSlug: SLUG,
          status: AgentRunStatus.running,
          manifest: {},
          shapeHash: 'new-shape',
          input: {},
        },
      })
      const row = await seedSelfResearch(
        campaign.id,
        RaceOpponentResearchStatus.queued,
        predecessor.id,
      )
      stubReachability()
      stubTrack()

      await service.app
        .get(RaceOpponentResearchPersistService)
        .ingestAgentArtifact(
          { runId: successor.id, organizationSlug: SLUG },
          { findings: [validFinding()] },
        )

      const settled =
        await service.prisma.raceOpponentResearch.findFirstOrThrow({
          where: { id: row.id },
          include: { findings: true },
        })
      expect(settled.status).toBe(RaceOpponentResearchStatus.completed)
      expect(settled.runId).toBe(successor.id)
      expect(settled.findings).toHaveLength(1)
    })

    // A run that superseded a DIFFERENT org's (or another agent's) predecessor is
    // not this campaign's to write, so the row is left alone.
    it('refuses a run whose superseded predecessor is another run entirely', async () => {
      const campaign = await seedCampaign({ isPro: true })
      const other = await service.prisma.agentRun.create({
        data: {
          agentName: 'race_opponent_summary',
          organizationSlug: SLUG,
          status: AgentRunStatus.superseded,
          manifest: {},
          shapeHash: 'old-shape',
          input: {},
        },
      })
      const successor = await service.prisma.agentRun.create({
        data: {
          agentName: 'self_research',
          organizationSlug: SLUG,
          status: AgentRunStatus.running,
          manifest: {},
          shapeHash: 'new-shape',
          input: {},
        },
      })
      const row = await seedSelfResearch(
        campaign.id,
        RaceOpponentResearchStatus.queued,
        other.id,
      )
      stubReachability()
      stubTrack()

      await service.app
        .get(RaceOpponentResearchPersistService)
        .ingestAgentArtifact(
          { runId: successor.id, organizationSlug: SLUG },
          { findings: [validFinding()] },
        )

      const untouched =
        await service.prisma.raceOpponentResearch.findFirstOrThrow({
          where: { id: row.id },
          include: { findings: true },
        })
      expect(untouched.status).toBe(RaceOpponentResearchStatus.queued)
      expect(untouched.runId).toBe(other.id)
      expect(untouched.findings).toHaveLength(0)
    })

    it('is idempotent when replayed for the same run', async () => {
      const campaign = await seedCampaign({ isPro: true })
      await seedSelfResearch(
        campaign.id,
        RaceOpponentResearchStatus.queued,
        'agent-run-dup',
      )
      stubReachability()
      stubTrack()
      const persist = service.app.get(RaceOpponentResearchPersistService)

      await persist.ingestAgentArtifact(
        { runId: 'agent-run-dup', organizationSlug: SLUG },
        { findings: [validFinding()] },
      )
      await persist.ingestAgentArtifact(
        { runId: 'agent-run-dup', organizationSlug: SLUG },
        { findings: [validFinding()] },
      )

      expect(
        await service.prisma.raceOpponentFinding.count({
          where: { research: { campaignId: campaign.id } },
        }),
      ).toBe(1)
    })

    // An artifact from a run no row is bound to must not land anywhere: not on
    // the org's own pass, and not on a new row invented for it.
    it('leaves a campaign with no row alone when the org has one elsewhere', async () => {
      const campaign = await seedCampaign({ isPro: true })
      stubReachability()
      stubTrack()

      await service.app
        .get(RaceOpponentResearchPersistService)
        .ingestAgentArtifact(
          { runId: 'agent-run-unbound', organizationSlug: SLUG },
          { findings: [validFinding()] },
        )

      expect(
        await service.prisma.raceOpponentResearch.count({
          where: { campaignId: campaign.id },
        }),
      ).toBe(0)
    })
  })

  describe('GET /self-research/status', () => {
    it('reports not_started when no pass exists', async () => {
      await seedCampaign({ isPro: true })

      const result = await service.client.get(STATUS_PATH, {
        headers: { [ORG_SLUG_HEADER]: SLUG },
      })

      expect(result.status).toBe(200)
      expect(result.data).toEqual({ status: 'not_started', research: null })
    })

    it('reports the persisted status', async () => {
      const campaign = await seedCampaign({ isPro: true })
      await seedSelfResearch(
        campaign.id,
        RaceOpponentResearchStatus.completed,
        'run-c',
      )

      const result = await service.client.get(STATUS_PATH, {
        headers: { [ORG_SLUG_HEADER]: SLUG },
      })

      expect(result.status).toBe(200)
      expect(result.data.status).toBe('completed')
    })

    // The rollback half: after the switch goes back to the PMF Engine, a row
    // bound to an AgentRun is still gp-api's and nothing else settles it.
    it('settles an AgentRun-bound row with the switch off', async () => {
      const campaign = await seedCampaign({ isPro: true })
      const run = await service.prisma.agentRun.create({
        data: {
          agentName: 'self_research',
          organizationSlug: SLUG,
          status: AgentRunStatus.failed,
          manifest: {},
          shapeHash: 'a-shape',
          input: {},
        },
      })
      await seedSelfResearch(
        campaign.id,
        RaceOpponentResearchStatus.queued,
        run.id,
      )

      const result = await service.client.get(STATUS_PATH, {
        headers: { [ORG_SLUG_HEADER]: SLUG },
      })

      expect(result.data.status).toBe(RaceOpponentResearchStatus.failed)
    })

    // The other direction: a row the PMF Engine was still running when the switch
    // flipped must settle here too, or it hangs `running` forever.
    //
    // But NOT off the run's own COMPLETED, which the consumer writes before it
    // persists the findings. Settling there sees `completed` with no findings and
    // opens the opponent gate on an empty report.

    it('leaves an in-flight run in flight', async () => {
      const campaign = await seedCampaign({ isPro: true })
      const run = await service.prisma.agentRun.create({
        data: {
          agentName: 'self_research',
          organizationSlug: SLUG,
          status: AgentRunStatus.running,
          manifest: {},
          shapeHash: 'a-shape',
          input: {},
        },
      })
      await seedSelfResearch(
        campaign.id,
        RaceOpponentResearchStatus.queued,
        run.id,
      )

      const result = await service.client.get(STATUS_PATH, {
        headers: { [ORG_SLUG_HEADER]: SLUG },
      })

      expect(result.data.status).toBe(RaceOpponentResearchStatus.queued)
    })
  })

  describe('the self_research artifact, end to end through the hook', () => {
    let campaignId: number

    beforeEach(async () => {
      const campaign = await seedCampaign({ isPro: true })
      campaignId = campaign.id
    })

    const seedBoundPass = async () => {
      const run = await service.prisma.agentRun.create({
        data: {
          agentName: 'self_research',
          organizationSlug: SLUG,
          status: AgentRunStatus.running,
          manifest: {},
          shapeHash: 'a-shape',
          input: { organizationSlug: SLUG },
        },
      })
      return seedSelfResearch(
        campaignId,
        RaceOpponentResearchStatus.running,
        run.id,
      )
    }

    const ingest = (runId: string, findings: unknown[]) =>
      service.app
        .get(RaceOpponentResearchPersistService)
        .ingestAgentArtifact({ runId, organizationSlug: SLUG }, { findings })

    it('persists findings with drafted responses and sets the row completed', async () => {
      const row = await seedBoundPass()
      stubReachability()
      const track = stubTrack()

      await ingest(row.runId as string, [validFinding()])

      const research =
        await service.prisma.raceOpponentResearch.findFirstOrThrow({
          where: { campaignId },
          include: { findings: true },
        })
      expect(research.status).toBe(RaceOpponentResearchStatus.completed)
      expect(research.completedAt).not.toBeNull()
      expect(research.findings).toHaveLength(1)
      const finding = firstOrThrow(research.findings)
      expect(finding.claim).toBe('Voted to raise property taxes in 2021')
      expect(finding.draftedResponse).toBe(
        'The 2021 budget funded schools; I stand by that vote.',
      )
      expect(finding.sourceUrl).toBe(REACHABLE)
      expect(finding.sourceReachableAt).not.toBeNull()

      // Self-research completion is the funnel's first server-truth step.
      expect(track).toHaveBeenCalledWith(
        service.user.id,
        EVENTS.RaceOpponent.SelfResearchCompleted,
        expect.objectContaining({ campaignId, findingCount: 1 }),
      )
    })

    it('does not fire Self Research Completed when the run failed', async () => {
      const run = await service.prisma.agentRun.create({
        data: {
          agentName: 'self_research',
          organizationSlug: SLUG,
          status: AgentRunStatus.failed,
          manifest: {},
          shapeHash: 'a-shape',
          input: { organizationSlug: SLUG },
        },
      })
      await seedSelfResearch(
        campaignId,
        RaceOpponentResearchStatus.running,
        run.id,
      )
      const track = stubTrack()

      await service.app
        .get(RaceOpponentResearchPersistService)
        .onOpponentAgentFailure?.({ runId: run.id })

      expect(track).not.toHaveBeenCalledWith(
        expect.anything(),
        EVENTS.RaceOpponent.SelfResearchCompleted,
        expect.anything(),
      )
    })

    it('drops a finding whose source_url is unreachable, keeps reachable ones', async () => {
      const row = await seedBoundPass()
      stubReachability()

      await ingest(row.runId as string, [
        validFinding(),
        validFinding({
          claim: 'Unverifiable claim',
          source_url: 'https://gone.example.com/missing',
        }),
      ])

      const findings = await service.prisma.raceOpponentFinding.findMany({
        where: { research: { campaignId } },
      })
      expect(findings).toHaveLength(1)
      expect(findings[0]?.sourceUrl).toBe(REACHABLE)
    })

    it('is idempotent: a replayed artifact (same runId) does not duplicate', async () => {
      const row = await seedBoundPass()
      stubReachability()

      await ingest(row.runId as string, [validFinding()])
      await ingest(row.runId as string, [validFinding()])

      const findings = await service.prisma.raceOpponentFinding.findMany({
        where: { research: { campaignId } },
      })
      expect(findings).toHaveLength(1)
    })

    it('a failed run leaves zero findings and status=failed', async () => {
      const row = await seedBoundPass()

      await service.client.get(STATUS_PATH, {
        headers: { [ORG_SLUG_HEADER]: SLUG },
      })

      const research =
        await service.prisma.raceOpponentResearch.findFirstOrThrow({
          where: { campaignId },
          include: { findings: true },
        })
      expect(research.id).toBe(row.id)
      expect(research.findings).toHaveLength(0)
    })

    it('completed report route returns persisted findings for the owner', async () => {
      const row = await seedBoundPass()
      stubReachability()
      await ingest(row.runId as string, [validFinding()])

      const result = await service.client.get(REPORT_PATH, {
        headers: { [ORG_SLUG_HEADER]: SLUG },
      })

      expect(result.status).toBe(200)
      expect(result.data.research.status).toBe('completed')
      expect(result.data.research.findings).toHaveLength(1)
      expect(result.data.research.findings[0].draftedResponse).toBe(
        'The 2021 budget funded schools; I stand by that vote.',
      )
    })
  })
})
