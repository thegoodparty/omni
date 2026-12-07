import { Injectable } from '@nestjs/common'
import { isEqual } from 'date-fns'
import type { CampaignStrategy } from '@/generated/prisma'
import { createPrismaBase, MODELS } from 'src/prisma/util/prisma.util'
import {
  type Opponent,
  parseOpponentsArtifact,
} from '../schemas/strategicLandscape.schema'
import { recoverOppositionProvenance } from './oppositionProvenance'
import type { SectionRun } from './sectionRun'

@Injectable()
export class StrategicLandscapePersister extends createPrismaBase(
  MODELS.CampaignStrategy,
) {
  // The two CAP runs complete independently, so each section is persisted on
  // its own when its result lands. delete-then-insert makes a re-run (retry or
  // regeneration) overwrite cleanly rather than accumulate duplicate rows.
  //
  // Each persist opens with a conditional claim on the plan row, compared
  // against the race the RUN was dispatched for (from its params). The claim
  // accepts a row still on that race, or a row that is still unstamped
  // (legacy pre-backfill) — being adopted onto its campaign's race
  // mid-flight doesn't invalidate a result generated for that same race.
  // Only a genuine race change (row stamped with a different race) drops
  // the result. The claim also takes the plan row's lock first, serializing
  // against the reset transaction (which locks the plan row as its first
  // statement too). Stamping inside the same tx as the rows keeps the
  // existing invariant: 'ready' can't observe rows mid-write.
  //
  // raceId null = the run's params carried no race (shouldn't happen, but
  // Json is untyped at runtime) — claim unconditionally, the pre-stamp
  // behavior.
  private claimWhere(campaignStrategyId: number, raceId: string | null) {
    return raceId === null
      ? { id: campaignStrategyId }
      : { id: campaignStrategyId, OR: [{ raceId }, { raceId: null }] }
  }

  async repairOpposition(
    plan: CampaignStrategy,
    loadRun: () => Promise<SectionRun | null>,
  ): Promise<CampaignStrategy> {
    if (
      !plan.oppositionRunId ||
      !plan.oppositionPersistedAt ||
      (plan.oppositionProvenancePersistedAt &&
        isEqual(
          plan.oppositionProvenancePersistedAt,
          plan.oppositionPersistedAt,
        ))
    ) {
      return plan
    }

    const run = await loadRun()
    if (!run || run.candidateCountSeen === null) return plan
    if (run.engine === 'pmf' && run.status !== 'completed') return plan

    let opponents: Opponent[]
    try {
      opponents = parseOpponentsArtifact(await run.readArtifact())
    } catch (err) {
      this.logger.warn(
        { err, planId: plan.id, runId: run.runId },
        'opposition provenance unreadable; leaving unattributed rows in place',
      )
      return plan
    }
    await recoverOppositionProvenance(
      this.client,
      plan,
      run.candidateCountSeen,
      opponents,
    )
    return this.model.findUniqueOrThrow({ where: { id: plan.id } })
  }

  async persistOpponents(
    campaignStrategyId: number,
    raceId: string | null,
    opponents: Opponent[],
    runId: string,
    candidateCount: number | null,
  ): Promise<boolean> {
    return this.client.$transaction(async (tx) => {
      await tx.$executeRaw`SET LOCAL app.compat_dispatch = 'on'`
      const persistedAt = new Date()
      const { count } = await tx.campaignStrategy.updateMany({
        where: {
          ...this.claimWhere(campaignStrategyId, raceId),
          oppositionRunId: runId,
          oppositionPersistedAt: null,
        },
        // Set even for an uncontested race (zero opponents is a real result).
        data: {
          oppositionPersistedAt: persistedAt,
          oppositionCandidateCount: candidateCount,
          oppositionProvenancePersistedAt: persistedAt,
          oppositionRegenerationClaimedAt: null,
        },
      })
      if (count === 0) {
        this.logger.warn(
          { campaignStrategyId, raceId, runId },
          'dropped opposition result — no longer the pending run',
        )
        return false
      }
      await tx.campaignStrategyOpponent.deleteMany({
        where: { campaignStrategyId, generated: true },
      })
      const retained = await tx.campaignStrategyOpponent.findMany({
        where: { campaignStrategyId },
        select: { fullName: true },
      })
      const names = new Set(
        retained.map((o) => o.fullName.trim().toLowerCase()),
      )
      const generated = opponents.filter((opponent) => {
        const name = opponent.fullName.trim().toLowerCase()
        if (names.has(name)) return false
        names.add(name)
        return true
      })
      if (generated.length > 0) {
        await tx.campaignStrategyOpponent.createMany({
          data: generated.map((o) => ({
            campaignStrategyId,
            fullName: o.fullName,
            partyAffiliation: o.partyAffiliation,
            incumbent: o.incumbent,
            generated: true,
            sourceRunId: runId,
          })),
        })
      }
      return true
    })
  }

  async persistOpportunitiesAndChallenges(
    campaignStrategyId: number,
    raceId: string | null,
    opportunities: string[],
    challenges: string[],
    runId: string,
  ): Promise<boolean> {
    return this.client.$transaction(async (tx) => {
      await tx.$executeRaw`SET LOCAL app.compat_dispatch = 'on'`
      const { count } = await tx.campaignStrategy.updateMany({
        where: {
          ...this.claimWhere(campaignStrategyId, raceId),
          opportunitiesRunId: runId,
          opportunitiesPersistedAt: null,
        },
        data: {
          opportunitiesPersistedAt: new Date(),
          opportunitiesRegenerationClaimedAt: null,
        },
      })
      if (count === 0) {
        this.logger.warn(
          { campaignStrategyId, raceId, runId },
          'dropped opportunities/challenges result — no longer the pending run',
        )
        return false
      }
      await tx.campaignStrategyOpportunity.deleteMany({
        where: { campaignStrategyId },
      })
      await tx.campaignStrategyChallenge.deleteMany({
        where: { campaignStrategyId },
      })
      await tx.campaignStrategyOpportunity.createMany({
        data: opportunities.map((content, i) => ({
          campaignStrategyId,
          order: i + 1,
          content,
        })),
      })
      await tx.campaignStrategyChallenge.createMany({
        data: challenges.map((content, i) => ({
          campaignStrategyId,
          order: i + 1,
          content,
        })),
      })
      return true
    })
  }
}
