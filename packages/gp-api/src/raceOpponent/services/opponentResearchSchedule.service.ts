import { Injectable } from '@nestjs/common'
import { isAfter, subMinutes } from 'date-fns'
import { createPrismaBase, MODELS } from '@/prisma/util/prisma.util'
import {
  Prisma,
  RaceOpponentFindingKind,
  RaceOpponentResearchStatus,
} from '@/generated/prisma'
import { CampaignWith } from '@/campaigns/campaigns.types'
import { JobsService } from '@/jobs/jobs.service'
import type { JobRun } from '@/jobs/jobs.registry'
import { isTestUser } from '@/users/util/users.util'
import {
  MAX_OPPONENT_RESEARCH_ATTEMPTS,
  OPPONENT_RESEARCH,
} from '../raceOpponent.constants'
import { OpponentResearchService } from './opponentResearch.service'
import { findInFlightChainRun } from './raceOpponentRun'

// Per-tick cap on how many opponent rows the schedule re-dispatches in one run,
// keeping the fan-out (and paid Fargate runs) bounded per day.
const REDISPATCH_CAP_PER_TICK = 200

// A user start() claims a row and then inserts its run, so a claim with no
// run that has stood this long is not one a start() is still binding.
const STRANDED_CLAIM_MINUTES = 1

const SETTLED: RaceOpponentResearchStatus[] = [
  RaceOpponentResearchStatus.completed,
  RaceOpponentResearchStatus.failed,
]

const isAutomationEnabled = () =>
  process.env.MEETINGS_AUTOMATION_ENABLED === 'true'

@Injectable()
export class OpponentResearchScheduleService extends createPrismaBase(
  MODELS.RaceOpponentResearch,
) {
  constructor(
    private readonly opponentResearch: OpponentResearchService,
    private readonly jobs: JobsService,
  ) {
    super()
  }

  // The opponentResearchRefreshDaily schedule's worker: the daily refresh of
  // the opponent activity stream. Sends one opponentResearchRedispatch job per
  // row whose pass already settled (completed/failed), so the "what's new"
  // feed picks up findings that surfaced since the last run. The dispatch
  // path is reused from OpponentResearchService (claim-then-dispatch), and
  // replace-on-persist keyed by runId means an overlapping finding set
  // supersedes the row's findings without duplicating.
  async fanOutRefresh(): Promise<void> {
    if (!isAutomationEnabled()) {
      this.logger.info(
        'automation disabled; skipping opponent_research refresh cron',
      )
      return
    }

    const rows = await this.model.findMany({
      where: {
        kind: RaceOpponentFindingKind.opponent,
        status: { in: SETTLED },
        attempts: { lt: MAX_OPPONENT_RESEARCH_ATTEMPTS },
        // The schedule bypasses assertAccess (no request context), so the Pro
        // gate the user path enforces must live in the query: a campaign whose
        // Pro lapsed after its rows were created must not get a paid re-dispatch.
        campaign: { isPro: true, organization: { testModeCreatedAt: null } },
      },
      // One row per campaign per tick so a single org with many settled rows
      // can't consume the whole budget and starve other orgs. distinct keeps
      // the first row per campaignId in orderBy order, so campaignId leads the
      // sort (required for distinct to be deterministic) and updatedAt asc picks
      // the stalest row for that campaign.
      distinct: ['campaignId'],
      orderBy: [
        { campaignId: Prisma.SortOrder.asc },
        { updatedAt: Prisma.SortOrder.asc },
      ],
      take: REDISPATCH_CAP_PER_TICK,
      select: { id: true },
    })

    const day = new Date().toISOString().slice(0, 10)
    await this.jobs.sendMany(
      'opponentResearchRedispatch',
      rows.map(({ id }) => ({
        data: { researchId: id },
        key: `${id}:${day}`,
      })),
    )
  }

  // The opponentResearchRedispatch job's worker. Re-reads the row, since a
  // user may have started a pass since the fan-out picked it.
  async redispatch(job: JobRun<{ researchId: number }>): Promise<void> {
    const row = await this.model.findFirst({
      where: {
        id: job.data.researchId,
        kind: RaceOpponentFindingKind.opponent,
        campaign: { isPro: true, organization: { testModeCreatedAt: null } },
      },
      include: {
        campaign: {
          include: {
            user: true,
            organization: { select: { owner: { select: { email: true } } } },
          },
        },
      },
    })
    if (!row) return
    const campaign: CampaignWith<'user'> = row.campaign
    if (
      !campaign.user ||
      isTestUser({ email: row.campaign.organization.owner.email ?? '' })
    )
      return
    if (
      await findInFlightChainRun(
        this.client,
        OPPONENT_RESEARCH,
        campaign.organizationSlug,
      )
    )
      return

    if (SETTLED.includes(row.status)) {
      await this.opponentResearch.redispatchForRow(campaign, row)
      return
    }
    // No new job will pick up a claim stranded by a failed rollback.
    if (
      job.retryCount === 0 ||
      row.status !== RaceOpponentResearchStatus.queued ||
      row.runId !== null
    )
      return

    if (
      isAfter(row.updatedAt, subMinutes(new Date(), STRANDED_CLAIM_MINUTES))
    ) {
      throw new Error(
        `Opponent research row ${row.id} is claimed with no run yet`,
      )
    }
    const { count } = await this.model.updateMany({
      where: {
        id: row.id,
        status: row.status,
        runId: null,
        updatedAt: row.updatedAt,
      },
      data: {
        status: RaceOpponentResearchStatus.failed,
        attempts: { decrement: 1 },
      },
    })
    if (count === 0) return
    await this.opponentResearch.redispatchForRow(campaign, {
      ...row,
      status: RaceOpponentResearchStatus.failed,
      attempts: row.attempts - 1,
    })
  }
}
