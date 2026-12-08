import { describe, expect, it } from 'vitest'
import { useTestService } from '@/test-service'
import {
  AgentRunStatus,
  RaceOpponentFindingKind,
  RaceOpponentResearchStatus,
} from '@/generated/prisma'

const service = useTestService()

const SLUG = 'campaign-activity'
const ORG_SLUG_HEADER = 'X-Organization-Slug'
const ACTIVITY_PATH = '/v1/campaigns/mine/race-opponent/opponents/activity'
const OPPONENT = 'Jane Rival'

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
    },
  })
}

const seedSelfComplete = (campaignId: number) =>
  service.prisma.raceOpponentResearch.create({
    data: {
      campaignId,
      kind: RaceOpponentFindingKind.self,
      status: RaceOpponentResearchStatus.completed,
      runId: 'self-done',
    },
  })

const seedOpponentResearch = (
  campaignId: number,
  lastViewedAt: Date | null = null,
  opponentName: string = OPPONENT,
  runId: string = 'opp-done',
  status: RaceOpponentResearchStatus = RaceOpponentResearchStatus.completed,
) =>
  service.prisma.raceOpponentResearch.create({
    data: {
      campaignId,
      kind: RaceOpponentFindingKind.opponent,
      opponentName,
      status,
      runId,
      lastViewedAt,
    },
  })

const seedFinding = (
  researchId: number,
  opts: { claim: string; occurredAt: Date | null; createdAt?: Date },
) =>
  service.prisma.raceOpponentFinding.create({
    data: {
      researchId,
      claim: opts.claim,
      sourceUrl: 'https://ballotpedia.org/Jane_Rival',
      sourceExtract: 'extract',
      category: 'record',
      occurredAt: opts.occurredAt,
      sourceReachableAt: new Date(),
      ...(opts.createdAt ? { createdAt: opts.createdAt } : {}),
    },
  })

describe('GET /opponents/activity', () => {
  it('returns findings in occurredAt order, undated last', async () => {
    const campaign = await seedCampaign({ isPro: true })
    await seedSelfComplete(campaign.id)
    const research = await seedOpponentResearch(campaign.id)
    await seedFinding(research.id, {
      claim: 'middle',
      occurredAt: new Date('2021-06-01'),
    })
    await seedFinding(research.id, {
      claim: 'earliest',
      occurredAt: new Date('2020-01-01'),
    })
    await seedFinding(research.id, { claim: 'undated', occurredAt: null })

    const result = await service.client.get(ACTIVITY_PATH, {
      headers: { [ORG_SLUG_HEADER]: SLUG },
    })

    expect(result.status).toBe(200)
    expect(result.data.findings.map((f: { claim: string }) => f.claim)).toEqual(
      ['earliest', 'middle', 'undated'],
    )
  })

  it('flags items after lastViewedAt as new, and viewing advances it', async () => {
    const campaign = await seedCampaign({ isPro: true })
    await seedSelfComplete(campaign.id)
    const lastViewedAt = new Date('2024-01-01T00:00:00Z')
    const research = await seedOpponentResearch(campaign.id, lastViewedAt)
    // Persisted (createdAt) before the last view => not new.
    await seedFinding(research.id, {
      claim: 'old',
      occurredAt: new Date('2019-01-01'),
      createdAt: new Date('2023-06-01T00:00:00Z'),
    })
    // Persisted after the last view => new.
    await seedFinding(research.id, {
      claim: 'fresh',
      occurredAt: new Date('2019-02-01'),
      createdAt: new Date('2024-06-01T00:00:00Z'),
    })

    const first = await service.client.get(ACTIVITY_PATH, {
      headers: { [ORG_SLUG_HEADER]: SLUG },
    })

    expect(first.status).toBe(200)
    const byClaim = new Map(
      first.data.findings.map(
        (f: { claim: string; newSinceLastVisit: boolean }) => [
          f.claim,
          f.newSinceLastVisit,
        ],
      ),
    )
    expect(byClaim.get('old')).toBe(false)
    expect(byClaim.get('fresh')).toBe(true)

    // Viewing advanced lastViewedAt to now; nothing reads as new on re-view.
    const second = await service.client.get(ACTIVITY_PATH, {
      headers: { [ORG_SLUG_HEADER]: SLUG },
    })
    expect(
      second.data.findings.every(
        (f: { newSinceLastVisit: boolean }) => f.newSinceLastVisit === false,
      ),
    ).toBe(true)
  })

  it('advances from a null lastViewedAt: first view all new, second view none', async () => {
    const campaign = await seedCampaign({ isPro: true })
    await seedSelfComplete(campaign.id)
    // Never-viewed row (lastViewedAt null) with findings persisted before the
    // first GET. First view treats all as new (no prior visit); the advance
    // writes the snapshot, so the second view flags none.
    const research = await seedOpponentResearch(campaign.id, null)
    await seedFinding(research.id, {
      claim: 'a',
      occurredAt: new Date('2020-01-01'),
      createdAt: new Date('2023-06-01T00:00:00Z'),
    })
    await seedFinding(research.id, {
      claim: 'b',
      occurredAt: new Date('2021-01-01'),
      createdAt: new Date('2023-07-01T00:00:00Z'),
    })

    const first = await service.client.get(ACTIVITY_PATH, {
      headers: { [ORG_SLUG_HEADER]: SLUG },
    })
    expect(first.status).toBe(200)
    expect(
      first.data.findings.every(
        (f: { newSinceLastVisit: boolean }) => f.newSinceLastVisit === true,
      ),
    ).toBe(true)

    const second = await service.client.get(ACTIVITY_PATH, {
      headers: { [ORG_SLUG_HEADER]: SLUG },
    })
    expect(
      second.data.findings.every(
        (f: { newSinceLastVisit: boolean }) => f.newSinceLastVisit === false,
      ),
    ).toBe(true)
  })

  it('merges findings across opponent rows and uses the cross-row last-view high-water mark', async () => {
    const campaign = await seedCampaign({ isPro: true })
    await seedSelfComplete(campaign.id)
    // Two opponent rows: one never viewed (null), one viewed 2024-01-01. The
    // cross-row high-water mark is the most recent view across them (2024-01-01),
    // so a finding persisted before that is not new and one after it is new —
    // regardless of which row carries it.
    const rowA = await seedOpponentResearch(
      campaign.id,
      null,
      'Jane Rival',
      'a',
    )
    const rowB = await seedOpponentResearch(
      campaign.id,
      new Date('2024-01-01T00:00:00Z'),
      'Bob Other',
      'b',
    )
    await seedFinding(rowA.id, {
      claim: 'from-A-old',
      occurredAt: new Date('2019-01-01'),
      createdAt: new Date('2023-06-01T00:00:00Z'),
    })
    await seedFinding(rowB.id, {
      claim: 'from-B-fresh',
      occurredAt: new Date('2019-02-01'),
      createdAt: new Date('2024-06-01T00:00:00Z'),
    })

    const result = await service.client.get(ACTIVITY_PATH, {
      headers: { [ORG_SLUG_HEADER]: SLUG },
    })

    expect(result.status).toBe(200)
    const byClaim = new Map(
      result.data.findings.map(
        (f: { claim: string; newSinceLastVisit: boolean }) => [
          f.claim,
          f.newSinceLastVisit,
        ],
      ),
    )
    // Both rows' findings appear (flatMap, not a single-row read).
    expect([...byClaim.keys()].sort()).toEqual(['from-A-old', 'from-B-fresh'])
    // High-water mark is 2024-01-01 (the later of null and that date), so the
    // pre-2024 finding is not new and the post-2024 one is.
    expect(byClaim.get('from-A-old')).toBe(false)
    expect(byClaim.get('from-B-fresh')).toBe(true)
  })

  it('does not flag a future occurredAt as new (falls back to createdAt)', async () => {
    const campaign = await seedCampaign({ isPro: true })
    await seedSelfComplete(campaign.id)
    const lastViewedAt = new Date('2024-01-01T00:00:00Z')
    const research = await seedOpponentResearch(campaign.id, lastViewedAt)
    // An upcoming scheduled vote: occurredAt is in the future but the finding
    // was persisted before the last view, so it must NOT read as new (its
    // future occurredAt would otherwise mark it new on every poll forever).
    await seedFinding(research.id, {
      claim: 'upcoming',
      occurredAt: new Date('2099-01-01'),
      createdAt: new Date('2023-06-01T00:00:00Z'),
    })

    const result = await service.client.get(ACTIVITY_PATH, {
      headers: { [ORG_SLUG_HEADER]: SLUG },
    })

    expect(result.status).toBe(200)
    const upcoming = result.data.findings.find(
      (f: { claim: string }) => f.claim === 'upcoming',
    )
    expect(upcoming.newSinceLastVisit).toBe(false)
  })

  it('mirrors the community-issues refresh envelope shape', async () => {
    const campaign = await seedCampaign({ isPro: true })
    await seedSelfComplete(campaign.id)
    await seedOpponentResearch(campaign.id)
    await service.prisma.agentRun.create({
      data: {
        agentName: 'opponent_research',
        organizationSlug: SLUG,
        status: AgentRunStatus.completed,
        manifest: {},
        shapeHash: 'fixture',
        input: { organizationSlug: SLUG },
      },
    })

    const result = await service.client.get(ACTIVITY_PATH, {
      headers: { [ORG_SLUG_HEADER]: SLUG },
    })

    expect(result.status).toBe(200)
    expect(result.data.refresh).toEqual({
      status: 'completed',
      lastCompletedAt: expect.any(String),
    })
  })

  it('falls back to a completed empty pass with no native refresh', async () => {
    const campaign = await seedCampaign({ isPro: true })
    await seedSelfComplete(campaign.id)
    const abandoned = await seedOpponentResearch(
      campaign.id,
      null,
      'Older Opponent',
      'retired-abandoned-run',
      RaceOpponentResearchStatus.failed,
    )
    const completedAt = new Date('2026-12-01T00:00:00Z')
    const report = await seedOpponentResearch(campaign.id)
    await service.prisma.raceOpponentResearch.update({
      where: { id: abandoned.id },
      data: { updatedAt: new Date('2026-11-01T00:00:00Z') },
    })
    await service.prisma.raceOpponentResearch.update({
      where: { id: report.id },
      data: { completedAt, updatedAt: completedAt },
    })

    const headers = { [ORG_SLUG_HEADER]: SLUG }
    const result = await service.client.get(ACTIVITY_PATH, { headers })

    expect(result.status).toBe(200)
    expect(result.data).toMatchObject({
      findings: [],
      researchStatus: RaceOpponentResearchStatus.completed,
      refresh: {
        status: 'completed',
        lastCompletedAt: completedAt.toISOString(),
      },
    })
    const viewed = await service.prisma.raceOpponentResearch.findUniqueOrThrow({
      where: { id: report.id },
    })
    expect(viewed.lastViewedAt).not.toBeNull()
    expect(viewed.updatedAt).toEqual(completedAt)
  })

  it('reports refresh status running when neither a run nor a pass exists', async () => {
    const campaign = await seedCampaign({ isPro: true })
    await seedSelfComplete(campaign.id)

    const result = await service.client.get(ACTIVITY_PATH, {
      headers: { [ORG_SLUG_HEADER]: SLUG },
    })

    expect(result.status).toBe(200)
    expect(result.data.refresh).toEqual({
      status: 'running',
      lastCompletedAt: null,
    })
  })

  it('reports refresh status running for an in-flight run', async () => {
    const campaign = await seedCampaign({ isPro: true })
    await seedSelfComplete(campaign.id)
    await seedOpponentResearch(campaign.id)
    await service.prisma.agentRun.create({
      data: {
        agentName: 'opponent_research',
        organizationSlug: SLUG,
        status: AgentRunStatus.running,
        manifest: {},
        shapeHash: 'fixture',
        input: { organizationSlug: SLUG },
      },
    })

    const result = await service.client.get(ACTIVITY_PATH, {
      headers: { [ORG_SLUG_HEADER]: SLUG },
    })

    expect(result.status).toBe(200)
    expect(result.data.refresh).toEqual({
      status: 'running',
      lastCompletedAt: null,
    })
  })

  it('reports refresh status failed for a failed latest run', async () => {
    const campaign = await seedCampaign({ isPro: true })
    await seedSelfComplete(campaign.id)
    await seedOpponentResearch(campaign.id)
    await service.prisma.agentRun.create({
      data: {
        agentName: 'opponent_research',
        organizationSlug: SLUG,
        status: AgentRunStatus.failed,
        manifest: {},
        shapeHash: 'fixture',
        input: { organizationSlug: SLUG },
      },
    })

    const result = await service.client.get(ACTIVITY_PATH, {
      headers: { [ORG_SLUG_HEADER]: SLUG },
    })

    expect(result.status).toBe(200)
    expect(result.data.refresh).toEqual({
      status: 'failed',
      lastCompletedAt: null,
    })
  })

  it('a failed run after a completed one still surfaces the last completion time', async () => {
    const campaign = await seedCampaign({ isPro: true })
    await seedSelfComplete(campaign.id)
    await seedOpponentResearch(campaign.id)
    const completedAt = new Date('2026-01-01T00:00:00Z')
    // An earlier COMPLETED run, then a later FAILED run for the same org. The
    // two-query design must report status from the latest (failed) AND
    // lastCompletedAt from the latest COMPLETED — the case the single null seed
    // never exercised.
    await service.prisma.agentRun.create({
      data: {
        agentName: 'opponent_research',
        organizationSlug: SLUG,
        status: AgentRunStatus.completed,
        manifest: {},
        shapeHash: 'fixture',
        input: { organizationSlug: SLUG },
        createdAt: completedAt,
        updatedAt: completedAt,
      },
    })
    await service.prisma.agentRun.create({
      data: {
        agentName: 'opponent_research',
        organizationSlug: SLUG,
        status: AgentRunStatus.failed,
        manifest: {},
        shapeHash: 'fixture',
        input: { organizationSlug: SLUG },
        createdAt: new Date('2026-02-01T00:00:00Z'),
        updatedAt: new Date('2026-02-01T00:00:00Z'),
      },
    })

    const result = await service.client.get(ACTIVITY_PATH, {
      headers: { [ORG_SLUG_HEADER]: SLUG },
    })

    expect(result.status).toBe(200)
    expect(result.data.refresh.status).toBe('failed')
    expect(result.data.refresh.lastCompletedAt).toBe(completedAt.toISOString())
  })

  // The envelope picks the newest run for status and the newest COMPLETED run
  // (by updatedAt) for the last completion time, so a live refresh cannot hide
  // the last one that actually landed.
  it('reports status from the newest run and the last completion separately', async () => {
    const campaign = await seedCampaign({ isPro: true })
    await seedSelfComplete(campaign.id)
    await seedOpponentResearch(campaign.id)
    const completedAt = new Date('2026-03-01T00:00:00Z')
    await service.prisma.agentRun.create({
      data: {
        agentName: 'opponent_research',
        organizationSlug: SLUG,
        status: AgentRunStatus.completed,
        manifest: {},
        shapeHash: 'fixture',
        input: { organizationSlug: SLUG },
        createdAt: new Date('2026-02-27T00:00:00Z'),
        updatedAt: completedAt,
      },
    })
    await service.prisma.agentRun.create({
      data: {
        agentName: 'opponent_research',
        organizationSlug: SLUG,
        status: AgentRunStatus.running,
        manifest: {},
        shapeHash: 'fixture',
        input: { organizationSlug: SLUG },
        createdAt: new Date('2026-03-02T00:00:00Z'),
      },
    })

    const result = await service.client.get(ACTIVITY_PATH, {
      headers: { [ORG_SLUG_HEADER]: SLUG },
    })

    expect(result.status).toBe(200)
    expect(result.data.refresh).toEqual({
      status: 'running',
      lastCompletedAt: completedAt.toISOString(),
    })
  })

  it('reports researchStatus not_started when no opponent row exists', async () => {
    const campaign = await seedCampaign({ isPro: true })
    await seedSelfComplete(campaign.id)

    const result = await service.client.get(ACTIVITY_PATH, {
      headers: { [ORG_SLUG_HEADER]: SLUG },
    })

    expect(result.status).toBe(200)
    expect(result.data.researchStatus).toBe(
      RaceOpponentResearchStatus.not_started,
    )
  })

  it('reports researchStatus from the persisted row, not refresh.status', async () => {
    const campaign = await seedCampaign({ isPro: true })
    await seedSelfComplete(campaign.id)
    // An in-flight (running) opponent row with no run, so refresh.status
    // defaults to 'running' too — but researchStatus must come from the row.
    await seedOpponentResearch(
      campaign.id,
      null,
      OPPONENT,
      'opp-running',
      RaceOpponentResearchStatus.running,
    )

    const result = await service.client.get(ACTIVITY_PATH, {
      headers: { [ORG_SLUG_HEADER]: SLUG },
    })

    expect(result.status).toBe(200)
    expect(result.data.researchStatus).toBe(RaceOpponentResearchStatus.running)
  })

  it('reports researchStatus failed for a failed opponent row', async () => {
    const campaign = await seedCampaign({ isPro: true })
    await seedSelfComplete(campaign.id)
    await seedOpponentResearch(
      campaign.id,
      null,
      OPPONENT,
      'opp-failed',
      RaceOpponentResearchStatus.failed,
    )

    const result = await service.client.get(ACTIVITY_PATH, {
      headers: { [ORG_SLUG_HEADER]: SLUG },
    })

    expect(result.status).toBe(200)
    expect(result.data.researchStatus).toBe(RaceOpponentResearchStatus.failed)
  })

  it('reports researchStatus from the most recently updated opponent row', async () => {
    const campaign = await seedCampaign({ isPro: true })
    await seedSelfComplete(campaign.id)
    // An older completed row, then a newer failed row. updatedAt is @updatedAt
    // (set on create), so the row created last is the most-recently-updated — the
    // active pass the UI drives off.
    await seedOpponentResearch(
      campaign.id,
      null,
      'Old Opponent',
      'opp-old-complete',
      RaceOpponentResearchStatus.completed,
    )
    await seedOpponentResearch(
      campaign.id,
      null,
      'New Opponent',
      'opp-new-failed',
      RaceOpponentResearchStatus.failed,
    )

    const result = await service.client.get(ACTIVITY_PATH, {
      headers: { [ORG_SLUG_HEADER]: SLUG },
    })

    expect(result.status).toBe(200)
    expect(result.data.researchStatus).toBe(RaceOpponentResearchStatus.failed)
  })

  it('403s without a completed self-research pass', async () => {
    const campaign = await seedCampaign({ isPro: true })
    await seedOpponentResearch(campaign.id)

    const result = await service.client.get(ACTIVITY_PATH, {
      headers: { [ORG_SLUG_HEADER]: SLUG },
    })

    expect(result.status).toBe(403)
  })

  it('403s for a non-Pro campaign', async () => {
    const campaign = await seedCampaign({ isPro: false })
    await seedSelfComplete(campaign.id)

    const result = await service.client.get(ACTIVITY_PATH, {
      headers: { [ORG_SLUG_HEADER]: SLUG },
    })

    expect(result.status).toBe(403)
  })
})
