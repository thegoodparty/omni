import {
  BadRequestException,
  ForbiddenException,
  Injectable,
} from '@nestjs/common'
import { z } from 'zod'
import {
  RaceOpponentResearch,
  RaceOpponentResearchStatusResponse,
  RaceOpponentReportResponse,
  StartSelfResearchResponse,
} from '@goodparty_org/contracts'
import { createPrismaBase, MODELS } from '@/prisma/util/prisma.util'
import { isUniqueConstraintError } from '@/prisma/util/prismaErrors.util'
import {
  AgentRunStatus,
  ExperimentRunStatus,
  Prisma,
  RaceOpponentFindingKind,
  RaceOpponentResearchStatus,
  RaceOpponentResearch as RaceOpponentResearchRow,
  RaceOpponentFinding as RaceOpponentFindingRow,
} from '@/generated/prisma'
import { CampaignWith } from '@/campaigns/campaigns.types'
import { ExperimentRunsService } from '@/agentExperiments/services/experimentRuns.service'
import { runsOnGpApi } from '@/agents/agents.registry'
import { AgentsService } from '@/agents/agents.service'
import { AgentJobContracts } from '@/generated/agent-job-contracts'
import { RaceContextService } from '@/campaignStrategy/services/raceContext.service'
import { getUserFullName, isTestUser } from '@/users/util/users.util'
import {
  MAX_SELF_RESEARCH_ATTEMPTS,
  SELF_RESEARCH,
} from '../raceOpponent.constants'
import type { SelfResearchInput } from '../selfResearchAgent/selfResearch.schema'

type PmfSelfResearchInput = AgentJobContracts['self_research']['Input']

// Only the campaign-details keys this module reads; the column is untyped JSON
// at runtime, so each leaf is independently fault-tolerant.
const lenientString = z.string().nullable().optional().catch(null)
const CampaignDetailsSchema = z
  .object({
    raceId: lenientString,
    city: lenientString,
    website: lenientString,
    normalizedOffice: lenientString,
    occupation: lenientString,
    pastExperience: z.string().nullable().optional().catch(null),
  })
  .partial()

@Injectable()
export class SelfResearchService extends createPrismaBase(
  MODELS.RaceOpponentResearch,
) {
  constructor(
    private readonly experimentRuns: ExperimentRunsService,
    private readonly agents: AgentsService,
    private readonly raceContextService: RaceContextService,
  ) {
    super()
  }

  // The ownership guard (@UseCampaign) already scopes the campaign to the
  // current user, so reaching here means the caller owns it. Pro is the
  // remaining gate; 4xx so the webapp can branch cleanly.
  private assertAccess(campaign: CampaignWith<'user'>): void {
    if (!campaign.isPro) {
      throw new ForbiddenException('Self-research requires Pro.')
    }
    if (!campaign.user) {
      throw new BadRequestException(
        'Campaign has no associated user — check @UseCampaign include.',
      )
    }
  }

  // The run's own outcome, applied to the research row when the row is the only
  // thing the product reads. onArtifact marks the row completed on the success
  // path, so this is the failure path: an AgentRun has no callback to flip a row
  // the PMF Engine's consumer would have flipped, and left queued the pass could
  // never be retried and the opponent gate would 403 forever.
  //
  // The run is read by the id the row holds, from either table, and never by the
  // switch: `runsOnGpApi` picks the engine for the NEXT run, so checking it here
  // would strand every row bound before a rollback. Reading both tables is what
  // keeps this the dispatch gate across a revert too — a row bound to an
  // ExperimentRun still settles instead of hanging `running` forever
  // (docs/adr/2026-11-25-an-agent-migration-is-one-pr-judged-on-the-pr.md).
  private async reconciledSelfRow(
    campaignId: number,
  ): Promise<RaceOpponentResearchRow | null> {
    const row = await this.model.findFirst({
      where: { campaignId, kind: RaceOpponentFindingKind.self },
    })
    if (!row?.runId) return row
    if (
      row.status !== RaceOpponentResearchStatus.queued &&
      row.status !== RaceOpponentResearchStatus.running
    ) {
      return row
    }
    const settled = await this.followedRun(row.runId, row.id)
    if (settled === null) return row
    // Following a superseded run rebinds the row, so its id can be newer than the
    // one read above; re-read rather than returning a row naming the dead
    // predecessor.
    const current =
      settled.runId === row.runId
        ? row
        : ((await this.model.findFirst({
            where: { id: row.id },
          })) ?? row)
    return settled.status === null
      ? current
      : this.settleRow(current, settled.status)
  }

  // Follows a run to the run that superseded it, rebinding the row as it goes,
  // and reports the run's own outcome as a research status.
  //
  // `supersede` writes `superseded` on the old run and starts its replacement
  // under a NEW id in the same transaction, and nothing links the two — the new
  // id appears only in a log line. That replacement runs the full paid loop with
  // the predecessor's own input, so the pass is still in progress: reading the
  // predecessor as `failed` would show the candidate a failure while it works and
  // spend a `MAX_SELF_RESEARCH_ATTEMPTS` attempt on a retry it does not need.
  //
  // A null status means the run is still in flight; `runId` is always the run the
  // row now names, so a caller can tell a rebind happened even when nothing has
  // settled yet.
  private async followedRun(
    runId: string,
    rowId: number,
  ): Promise<{
    status: RaceOpponentResearchStatus | null
    runId: string
  } | null> {
    const agentRun = await this.client.agentRun.findUnique({
      where: { id: runId },
      select: { status: true, organizationSlug: true, agentName: true },
    })
    if (agentRun) {
      if (agentRun.status === AgentRunStatus.completed) {
        return { status: RaceOpponentResearchStatus.completed, runId }
      }
      if (agentRun.status === AgentRunStatus.failed) {
        return { status: RaceOpponentResearchStatus.failed, runId }
      }
      if (agentRun.status !== AgentRunStatus.superseded) {
        return { status: null, runId }
      }
      const successor = await this.client.agentRun.findFirst({
        where: {
          organizationSlug: agentRun.organizationSlug,
          agentName: agentRun.agentName,
          status: { not: AgentRunStatus.superseded },
        },
        orderBy: { createdAt: Prisma.SortOrder.desc },
        select: { id: true },
      })
      // No successor means nothing is working this pass, so it is dead.
      if (!successor) {
        return { status: RaceOpponentResearchStatus.failed, runId }
      }
      // Rebind, so the row names the run that will actually produce its artifact.
      // `ingestAgentArtifact` adopts the row for the same reason (a replacement
      // can finish before any read settles this one).
      await this.model.update({
        where: { id: rowId },
        data: { runId: successor.id },
      })
      return this.followedRun(successor.id, rowId)
    }

    const experimentRun = await this.client.experimentRun.findUnique({
      where: { runId },
      select: { status: true },
    })
    if (!experimentRun) return null
    if (experimentRun.status === ExperimentRunStatus.FAILED) {
      return { status: RaceOpponentResearchStatus.failed, runId }
    }
    // COMPLETED is the PMF Engine's run status, not this pass's: the consumer
    // that writes it persists the findings afterwards, and that persist sets the
    // row `completed` itself. Settling here would mark the pass complete in the
    // window between the two — a `/self-research/status` read or `start()` would
    // see `completed` with no findings yet, and `assertSelfResearchComplete`
    // would open every opponent route on an empty report.
    //
    // So COMPLETED leaves the row in flight, and `superseded` too: the PMF
    // Engine's resume sweep writes that on a predecessor whose successor shares
    // this run id, so that work is live (`raceOpponentRun.ts` reads it the same
    // way). Only the agent path above can settle a completed pass on read,
    // because `AgentsService` marks a run `completed` after `onArtifact` returns.
    return { status: null, runId }
  }

  private settleRow(
    row: RaceOpponentResearchRow,
    status: RaceOpponentResearchStatus,
  ): Promise<RaceOpponentResearchRow> {
    return this.model.update({
      where: { id: row.id },
      data: {
        status,
        ...(status === RaceOpponentResearchStatus.completed && {
          completedAt: row.completedAt ?? new Date(),
        }),
      },
    })
  }

  // The self pass per campaign. opponentName is null for kind=self, so the
  // @@unique([campaignId, kind, opponentName]) doesn't enforce a single row
  // (Postgres treats nulls as distinct); findFirst on (campaignId, kind=self)
  // is the lookup, and the orchestration below keeps it single via a claim.
  private selfRow(campaignId: number) {
    return this.model.findFirst({
      where: { campaignId, kind: RaceOpponentFindingKind.self },
    })
  }

  async start(
    campaign: CampaignWith<'user'>,
  ): Promise<StartSelfResearchResponse> {
    this.assertAccess(campaign)

    if (!campaign.user?.clerkId) {
      throw new BadRequestException(
        'User must be signed in to start self-research.',
      )
    }

    const existing = await this.reconciledSelfRow(campaign.id)

    // Reuse an already-settled or in-flight pass rather than dispatching a
    // duplicate paid run. completed is included: re-running a finished pass is a
    // separate explicit path (out of scope here), and overwriting it would
    // destroy the result. A second POST simply returns what's there.
    if (
      existing &&
      (existing.status === RaceOpponentResearchStatus.queued ||
        existing.status === RaceOpponentResearchStatus.running ||
        existing.status === RaceOpponentResearchStatus.completed)
    ) {
      return { research: this.toResearch(existing) }
    }

    if (existing && existing.attempts >= MAX_SELF_RESEARCH_ATTEMPTS) {
      throw new BadRequestException(
        'Self-research has failed repeatedly. Please try again later.',
      )
    }

    const params = await this.buildParams(campaign)

    // A run cannot start without these three, and both engines refuse an input
    // that lacks them: the manifest's input_schema requires them, and the
    // agent's schema is the same shape. Checking here rather than letting the
    // engine throw keeps the claim unspent and the answer a 400 instead of a
    // 500 — a campaign with no race context and no office on file is a details
    // problem the candidate can fix, not a server fault.
    if (
      params.full_name.length === 0 ||
      params.office_name.length === 0 ||
      !/^[A-Z]{2}$/.test(params.state)
    ) {
      throw new BadRequestException(
        'Self-research needs your name, your office and your state. Add them to your campaign details, then start the pass.',
      )
    }

    // Claim the row BEFORE the external dispatch (DB-claim-before-external-call):
    // queued with runId still null and attempts incremented. If dispatch then
    // fails, the claim is rolled back to failed (scoped to this exact row) so the
    // user can retry — no ExperimentRun/SQS orphan with no research row to
    // receive its result.
    let claimed: RaceOpponentResearchRow
    if (existing) {
      claimed = await this.model.update({
        where: { id: existing.id },
        data: {
          status: RaceOpponentResearchStatus.queued,
          runId: null,
          attempts: { increment: 1 },
          completedAt: null,
        },
      })
    } else {
      try {
        claimed = await this.model.create({
          data: {
            campaignId: campaign.id,
            kind: RaceOpponentFindingKind.self,
            status: RaceOpponentResearchStatus.queued,
            attempts: 1,
          },
        })
      } catch (error) {
        // Concurrent POST won the (campaignId, self, NULL) claim. The unique
        // index is NULLS NOT DISTINCT, so the loser trips P2002 here — return
        // the winner's in-flight row instead of dispatching a duplicate run.
        if (isUniqueConstraintError(error)) {
          const winner = await this.selfRow(campaign.id)
          if (winner) {
            return { research: this.toResearch(winner) }
          }
        }
        throw error
      }
    }

    let bound: RaceOpponentResearchRow
    try {
      const dispatched = await this.dispatchRun(campaign, params, claimed)
      if (!dispatched) {
        throw new BadRequestException(
          'Self-research is not available in this environment.',
        )
      }
      bound = dispatched
    } catch (error) {
      // One rollback for every way this can fail, so the claim is only ever
      // released once.
      await this.rollbackClaim(claimed.id)
      throw error
    }

    return { research: this.toResearch(bound) }
  }

  // The engine switch (runsOnGpApi): gp-api's own agent, or a PMF Engine
  // dispatch. The PMF Engine's dispatchRun makes the test-user and test-mode
  // check itself; run() does not, so the gp-api path makes it here, as the
  // community-issues dispatcher does.
  //
  // Returns the claimed row with its run bound, or undefined when dispatch
  // declined. Invariant after this: the row is either queued-with-runId-bound or
  // failed (the caller rolls back), never queued-with-null-runId.
  private async dispatchRun(
    campaign: CampaignWith<'user'>,
    params: PmfSelfResearchInput,
    claim: RaceOpponentResearchRow,
  ): Promise<RaceOpponentResearchRow | undefined> {
    if (!runsOnGpApi(SELF_RESEARCH)) {
      const run = await this.experimentRuns.dispatchRun({
        type: SELF_RESEARCH,
        organizationSlug: campaign.organizationSlug,
        clerkUserId: campaign.user?.clerkId ?? undefined,
        params,
      })
      // The PMF Engine's dispatch is an SQS send it cannot enlist in a
      // transaction, so the bind follows the dispatch. Its run is QUEUED and
      // cannot complete before this returns, so no callback can arrive first.
      return run ? this.bindRun(claim, run.runId) : undefined
    }
    const organization = await this.client.organization.findUnique({
      where: { slug: campaign.organizationSlug },
      select: { owner: { select: { email: true } }, testModeCreatedAt: true },
    })
    if (
      isTestUser({ email: organization?.owner.email ?? '' }) ||
      organization?.testModeCreatedAt
    ) {
      this.logger.info(
        { organizationSlug: campaign.organizationSlug },
        'Skipping agent run for test-user org',
      )
      return
    }

    // The run and the bind land in one transaction. `run()` creates the
    // AgentRun and queues its job on `tx`, so both become visible at the same
    // commit: a worker that picked the job up between a separate dispatch and a
    // separate bind would have `ingestAgentArtifact` look for a row this run
    // owns and find none, and the pass would persist nothing while its run
    // read `completed` (the same shape `compliance_setup`'s dispatch uses).
    return this.client.$transaction(async (tx) => {
      const { runId } = await this.agents.run(
        SELF_RESEARCH,
        {
          organizationSlug: campaign.organizationSlug,
          fullName: params.full_name,
          state: params.state,
          // The PMF Engine's manifest accepts '' for the hint fields, and the
          // campaign-details column holds '' for one the candidate skipped.
          // Here a hint is a URL or a place name the model should try, so an
          // empty one is no hint: null says that, and '' would also fail the
          // input schema.
          city: params.city || null,
          officeName: params.office_name,
          priorRoles: params.prior_roles ?? [],
          websiteUrl: params.website_url || null,
          socialUrls: params.social_urls ?? [],
          coverageUrls: params.coverage_urls ?? [],
        } satisfies SelfResearchInput,
        { tx },
      )
      return tx.raceOpponentResearch.update({
        where: { id: claim.id },
        data: { runId },
      })
    })
  }

  // Bind the dispatched run to the claimed row so the persist's by-runId lookup
  // resolves. A bind that throws leaves the job running with no row to receive
  // its result, so the caller rolls the claim back to failed and the candidate
  // can re-trigger.
  private bindRun(
    claim: RaceOpponentResearchRow,
    runId: string,
  ): Promise<RaceOpponentResearchRow> {
    return this.model.update({
      where: { id: claim.id },
      data: { runId },
    })
  }

  // Scope the rollback to the exact claimed row id so a concurrent retry's
  // active claim can't be cleared by this caller's late failure. Swallow a
  // rollback fault: rethrowing it would leave the row stuck queued-with-null
  // (no sweep reclaims that state) and re-mask the original dispatch error.
  private async rollbackClaim(id: number): Promise<void> {
    await this.model
      .update({
        where: { id },
        data: {
          status: RaceOpponentResearchStatus.failed,
          attempts: { decrement: 1 },
        },
      })
      .catch((err: unknown) => {
        this.logger.error(
          { err, id },
          'rollbackClaim failed; research row may remain queued',
        )
      })
  }

  async status(
    campaign: CampaignWith<'user'>,
  ): Promise<RaceOpponentResearchStatusResponse> {
    this.assertAccess(campaign)

    const row = await this.reconciledSelfRow(campaign.id)

    return {
      status: row?.status ?? RaceOpponentResearchStatus.not_started,
      research: row ? this.toResearch(row) : null,
    }
  }

  async report(
    campaign: CampaignWith<'user'>,
  ): Promise<RaceOpponentReportResponse> {
    this.assertAccess(campaign)

    const row = await this.model.findFirst({
      where: { campaignId: campaign.id, kind: RaceOpponentFindingKind.self },
      include: { findings: { orderBy: { createdAt: Prisma.SortOrder.asc } } },
    })

    if (!row) {
      throw new BadRequestException('No self-research pass found.')
    }

    return {
      research: {
        ...this.toResearch(row),
        findings: row.findings.map((f) => this.toFinding(f)),
      },
    }
  }

  // self_research input: full_name/office_name/state are required, the rest are
  // disambiguation/footprint hints the agent can rediscover. A missing race
  // context (no raceId, or election-api down) degrades the optional fields to
  // null/empty rather than blocking — the agent works from name + office alone.
  private async buildParams(
    campaign: CampaignWith<'user'>,
  ): Promise<PmfSelfResearchInput> {
    const user = campaign.user
    if (!user) {
      throw new BadRequestException(
        'Campaign has no associated user — cannot build self-research params.',
      )
    }

    const details = CampaignDetailsSchema.safeParse(campaign.details)
    const data = details.success ? details.data : {}
    const city = data.city ?? null
    const websiteUrl = data.website ?? null
    const detailsOffice = data.normalizedOffice ?? null
    const priorRoles = [data.occupation, data.pastExperience].filter(
      (role): role is string => typeof role === 'string' && role.length > 0,
    )
    const raceId = (data.raceId ?? '').trim()

    const raceContext =
      raceId.length > 0 ? await this.tryRaceContext(campaign.id, raceId) : null

    return {
      full_name: getUserFullName(user),
      office_name:
        raceContext?.officialOfficeName ??
        raceContext?.candidateOffice ??
        detailsOffice ??
        '',
      state: raceContext?.state ?? '',
      city,
      prior_roles: priorRoles,
      website_url: websiteUrl,
    }
  }

  private async tryRaceContext(campaignId: number, raceId: string) {
    try {
      return await this.raceContextService.getRaceContext(raceId)
    } catch {
      this.logger.warn(
        { campaignId, raceId },
        'race context unavailable; dispatching self-research with name-only hints',
      )
      return null
    }
  }

  private toResearch(row: RaceOpponentResearchRow): RaceOpponentResearch {
    return {
      id: row.id,
      kind: row.kind,
      opponentName: row.opponentName,
      electionCandidacyId: row.electionCandidacyId,
      status: row.status,
      runId: row.runId,
      attempts: row.attempts,
      completedAt: row.completedAt,
      lastViewedAt: row.lastViewedAt,
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
    }
  }

  private toFinding(row: RaceOpponentFindingRow) {
    return {
      id: row.id,
      researchId: row.researchId,
      claim: row.claim,
      sourceUrl: row.sourceUrl,
      sourceExtract: row.sourceExtract,
      sourceTitle: row.sourceTitle,
      sourceReachableAt: row.sourceReachableAt,
      category: row.category,
      occurredAt: row.occurredAt,
      draftedResponse: row.draftedResponse,
      createdAt: row.createdAt,
    }
  }
}
