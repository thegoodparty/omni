import { Injectable } from '@nestjs/common'
import { parseISO, subDays } from 'date-fns'
import { Prisma } from '@/generated/prisma'
import type { CaseScoutSession } from '@/generated/prisma'
import { isUniqueConstraintError } from '@/prisma/util/prismaErrors.util'
import { createPrismaBase, MODELS } from '@/prisma/util/prisma.util'
import { handoffEnvironment } from '../caseScout.config'
import {
  BundleSchema,
  LedgerLineSchema,
  ManifestSchema,
  RecordSchema,
  ScoreStatus,
  SessionScoreSchema,
  WrittenMarkerSchema,
  type Bundle,
  type LedgerLine,
  type Manifest,
  type Marker,
  type RunRecord,
  type SessionScore,
  type Sources,
  type WrittenMarker,
} from '../schemas/caseScoutState.schema'
import { handoffWebhookId } from '../util/handoff.util'
import {
  RECENT_PROPOSALS_WINDOW_DAYS,
  type LedgerEntry,
} from '../util/ledger.util'

// One run a night. A night row already there is an earlier attempt of the
// nightly job, which picks the night back up.
export type Claim = 'claimed' | 'resumed'

export type Delivery = {
  runId: string
  webhookId: string
  sentAt: string
  status: number
}

type ScoreFields = Pick<
  CaseScoutSession,
  | 'runId'
  | 'sessionId'
  | 'scoreStatus'
  | 'severity'
  | 'scoreError'
  | 'costUsd'
  | 'measuredCostUsd'
>

// The case scout's state: case_scout_night (one row per UTC date, claiming
// the night) and case_scout_session (one row per session of that night, its
// score and its ledger line). src/caseScout/AGENTS.md § State. Every write is
// validated against its schema first.
@Injectable()
export class CaseScoutStateService extends createPrismaBase(
  MODELS.CaseScoutNight,
) {
  async claimNight(runId: string, startedAt: Date): Promise<Claim> {
    try {
      await this.model.create({ data: { runId, startedAt } })
      return 'claimed'
    } catch (err) {
      if (!isUniqueConstraintError(err)) throw err
      return 'resumed'
    }
  }

  async readMarker(): Promise<Marker> {
    const row = await this.model.findFirst({
      where: { markerUpdatedAt: { not: null } },
      orderBy: { markerUpdatedAt: Prisma.SortOrder.desc },
      select: {
        runId: true,
        markerLastSessionStart: true,
        markerProcessedSessionIds: true,
      },
    })
    return {
      lastSessionStart: row?.markerLastSessionStart ?? null,
      processedSessionIds: row?.markerProcessedSessionIds ?? [],
      updatedByRun: row?.runId ?? null,
    }
  }

  // Only the draft job writes the marker, one night at a time, once the
  // night's handoff is held or sent.
  async writeMarker(marker: WrittenMarker): Promise<void> {
    WrittenMarkerSchema.parse(marker)
    await this.model.update({
      where: { runId: marker.updatedByRun },
      data: {
        markerUpdatedAt: new Date(),
        markerLastSessionStart: marker.lastSessionStart,
        markerProcessedSessionIds: marker.processedSessionIds,
      },
    })
  }

  async readManifest(runId: string): Promise<Manifest | undefined> {
    const row = await this.model.findUnique({
      where: { runId },
      select: { manifest: true },
    })
    return row?.manifest === null || row?.manifest === undefined
      ? undefined
      : ManifestSchema.parse(row.manifest)
  }

  // Create-only, so two nightly attempts settle on one manifest.
  async createManifest(manifest: Manifest): Promise<Manifest> {
    ManifestSchema.parse(manifest)
    const { count } = await this.model.updateMany({
      where: { runId: manifest.runId, manifest: { equals: Prisma.AnyNull } },
      data: { manifest: manifest as Prisma.InputJsonValue },
    })
    if (count === 0) {
      const existing = await this.readManifest(manifest.runId)
      if (!existing) {
        throw new Error(`case scout run ${manifest.runId} has no manifest`)
      }
      return existing
    }
    return manifest
  }

  private scoreOf(row: ScoreFields): SessionScore | undefined {
    const base = { runId: row.runId, sessionId: row.sessionId }
    switch (row.scoreStatus) {
      case ScoreStatus.scored:
        return SessionScoreSchema.parse({
          ...base,
          status: ScoreStatus.scored,
          severity: row.severity,
          costUsd: row.costUsd,
          ...(row.measuredCostUsd === null
            ? {}
            : { measuredCostUsd: row.measuredCostUsd }),
        })
      case ScoreStatus.failed:
        return SessionScoreSchema.parse({
          ...base,
          status: ScoreStatus.failed,
          error: row.scoreError,
          costUsd: row.costUsd,
          ...(row.measuredCostUsd === null
            ? {}
            : { measuredCostUsd: row.measuredCostUsd }),
        })
      case ScoreStatus.spendCapped:
        return SessionScoreSchema.parse({
          ...base,
          status: ScoreStatus.spendCapped,
          costUsd: 0,
          ...(row.measuredCostUsd === null
            ? {}
            : { measuredCostUsd: row.measuredCostUsd }),
        })
      default:
        return undefined
    }
  }

  async readScore(
    runId: string,
    sessionId: string,
  ): Promise<SessionScore | undefined> {
    const row = await this.client.caseScoutSession.findUnique({
      where: { runId_sessionId: { runId, sessionId } },
    })
    return row ? this.scoreOf(row) : undefined
  }

  // Create-only, so a session that already has a score keeps it.
  async writeScore(score: SessionScore): Promise<void> {
    SessionScoreSchema.parse(score)
    try {
      await this.client.caseScoutSession.create({
        data: {
          runId: score.runId,
          sessionId: score.sessionId,
          scoreStatus: score.status,
          costUsd: score.costUsd,
          ...(score.measuredCostUsd === undefined
            ? {}
            : { measuredCostUsd: score.measuredCostUsd }),
          ...(score.status === ScoreStatus.scored
            ? { severity: score.severity }
            : {}),
          ...(score.status === ScoreStatus.failed
            ? { scoreError: score.error }
            : {}),
        },
      })
    } catch (err) {
      if (!isUniqueConstraintError(err)) throw err
    }
  }

  async readScores(runId: string): Promise<SessionScore[]> {
    const rows = await this.client.caseScoutSession.findMany({
      where: { runId, scoreStatus: { not: null } },
    })
    return rows.flatMap((row) => {
      const score = this.scoreOf(row)
      return score ? [score] : []
    })
  }

  async readBundle(runId: string): Promise<Bundle | undefined> {
    const row = await this.model.findUnique({
      where: { runId },
      select: { bundle: true },
    })
    return row?.bundle === null || row?.bundle === undefined
      ? undefined
      : BundleSchema.parse(row.bundle)
  }

  async readRecord(runId: string): Promise<RunRecord | undefined> {
    const row = await this.model.findUnique({
      where: { runId },
      select: { record: true },
    })
    return row?.record === null || row?.record === undefined
      ? undefined
      : RecordSchema.parse(row.record)
  }

  // The night's ledger lines, record and bundle land together, so a retry
  // before a bundle exists has written none of them.
  async saveNight({
    runId,
    bundle,
    record,
    ledgerLines,
  }: {
    runId: string
    bundle: Bundle
    record: RunRecord
    ledgerLines: LedgerLine[]
  }): Promise<void> {
    BundleSchema.parse(bundle)
    RecordSchema.parse(record)
    for (const line of ledgerLines) LedgerLineSchema.parse(line)
    await this.client.$transaction([
      ...ledgerLines.map((line) =>
        this.client.caseScoutSession.upsert({
          where: { runId_sessionId: { runId, sessionId: line.sessionId } },
          create: {
            runId,
            sessionId: line.sessionId,
            conversationId: line.conversationId,
            scope: line.agentId,
            severity: line.severity,
            outcome: line.outcome,
            caseId: line.caseId,
            coveredBy: line.coveredBy,
            needsSetup: line.needsSetup,
            gateFailures: line.gateFailures,
            failureSummary: line.failureSummary,
            decidedAt: parseISO(line.createdAt),
          },
          update: {
            conversationId: line.conversationId,
            scope: line.agentId,
            outcome: line.outcome,
            caseId: line.caseId,
            coveredBy: line.coveredBy,
            needsSetup: line.needsSetup,
            gateFailures: line.gateFailures,
            failureSummary: line.failureSummary,
            decidedAt: parseISO(line.createdAt),
          },
        }),
      ),
      this.model.update({
        where: { runId },
        data: {
          bundle: bundle as Prisma.InputJsonValue,
          record: record as Prisma.InputJsonValue,
        },
      }),
    ])
  }

  // The exact bytes held for a person to read, and the bytes sent.
  async writeHandoff(runId: string, body: string): Promise<void> {
    await this.model.update({ where: { runId }, data: { handoff: body } })
  }

  async readHandoff(runId: string): Promise<string | undefined> {
    const row = await this.model.findUnique({
      where: { runId },
      select: { handoff: true },
    })
    return row?.handoff ?? undefined
  }

  async readDelivery(runId: string): Promise<Delivery | undefined> {
    const row = await this.model.findUnique({
      where: { runId },
      select: { deliveredAt: true, deliveryStatus: true },
    })
    if (!row?.deliveredAt || row.deliveryStatus === null) return undefined
    return {
      runId,
      webhookId: handoffWebhookId(handoffEnvironment(), runId),
      sentAt: row.deliveredAt.toISOString(),
      status: row.deliveryStatus,
    }
  }

  async writeDelivery(delivery: Delivery): Promise<void> {
    await this.model.update({
      where: { runId: delivery.runId },
      data: {
        deliveredAt: parseISO(delivery.sentAt),
        deliveryStatus: delivery.status,
      },
    })
  }

  // Every night's record this month, for the month-to-date spend.
  async readMonthRecords(yyyymm: string): Promise<RunRecord[]> {
    const rows = await this.model.findMany({
      where: { runId: { startsWith: `${yyyymm}-` } },
      select: { record: true },
    })
    return rows.flatMap((row) =>
      row.record === null ? [] : [RecordSchema.parse(row.record)],
    )
  }

  // What each proposed or held-for-date draft traced back to, by caseId. The
  // Slack note is its only reader.
  async readSources(runId: string): Promise<Sources> {
    const rows = await this.client.caseScoutSession.findMany({
      where: {
        runId,
        caseId: { not: null },
        outcome: { in: ['proposed', 'heldForDate'] },
      },
      select: { caseId: true, conversationId: true, sessionId: true },
    })
    return Object.fromEntries(
      rows.flatMap((row) =>
        row.caseId === null || row.conversationId === null
          ? []
          : [
              [
                row.caseId,
                {
                  conversationId: row.conversationId,
                  sessionId: row.sessionId,
                },
              ] as const,
            ],
      ),
    )
  }

  // Every decided session in the lookups' window: this side's proposals and
  // the PR rulings (merged, rejected) the cap and duplicates read.
  async readLedgerEntries(now: Date): Promise<LedgerEntry[]> {
    const cutoff = subDays(now, RECENT_PROPOSALS_WINDOW_DAYS)
    const rows = await this.client.caseScoutSession.findMany({
      where: {
        outcome: { not: null },
        decidedAt: { not: null, gte: cutoff },
      },
      select: {
        runId: true,
        conversationId: true,
        scope: true,
        outcome: true,
        caseId: true,
        failureSummary: true,
        decidedAt: true,
        closedAt: true,
      },
    })
    return rows.flatMap((row) =>
      row.outcome === null ||
      row.decidedAt === null ||
      row.conversationId === null ||
      row.scope === null
        ? []
        : [
            {
              runId: row.runId,
              conversationId: row.conversationId,
              agentId: row.scope,
              outcome: row.outcome,
              caseId: row.caseId ?? undefined,
              failureSummary: row.failureSummary,
              createdAt: row.decidedAt,
              closedAt: row.closedAt ?? undefined,
            },
          ],
    )
  }
}
