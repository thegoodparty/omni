import { HttpException, HttpStatus, Injectable } from '@nestjs/common'
import { isAfter, subDays, subHours, subMinutes } from 'date-fns'
import {
  PollIndividualMessageSender,
  Prisma,
  SynthesisRunStatus,
  SynthesisScope,
} from '@/generated/prisma'
import type { JobRun, ScheduleData } from '@/jobs/jobs.registry'
import { JobsService } from '@/jobs/jobs.service'
import { createPrismaBase, MODELS } from '@/prisma/util/prisma.util'
import { FeedbackSynthesisService } from './feedbackSynthesis.service'
import { MIN_CONFIRMED_FOR_SYNTHESIS } from './feedbackReport.service'

const EXPECTED_REPOOL_REFUSALS: ReadonlySet<number> = new Set([
  HttpStatus.CONFLICT,
  HttpStatus.UNPROCESSABLE_ENTITY,
])

// A pipeline run takes minutes. One that has not reported back in thirty
// lost its completion event, or its engine died mid-run.
const STALE_AFTER_MINUTES = 30

// A failed run is started again on each sweep until this many in a row
// have failed: a run that fails the same way every time stops.
const MAX_FAILED_RUNS = 3

// How far back the sweep looks for efforts and priorities owed a run.
const OWED_LOOKBACK_DAYS = 30

// Late notes start a run only once none has been confirmed for this long.
// An effort still being walked or called confirms notes all day, and a run
// per sweep would supersede the last every ten minutes: a quiet effort is
// the sweep's stand-in for a finished one.
const QUIET_BEFORE_RUN_HOURS = 2

const SETTLED_RUN_STATUSES: ReadonlySet<SynthesisRunStatus> = new Set([
  SynthesisRunStatus.completed,
  SynthesisRunStatus.superseded,
])

// The keys whose newest runs failed, fewer than MAX_FAILED_RUNS in a row.
// `runs` is newest first.
const failedNotGivenUp = <K>(
  runs: ReadonlyArray<{
    key: K | null
    organizationSlug: string
    status: SynthesisRunStatus
  }>,
): Array<{ key: K; organizationSlug: string }> => {
  const latest = new Map<
    K,
    { organizationSlug: string; failedInARow: number; settled: boolean }
  >()
  for (const run of runs) {
    if (run.key === null) continue
    const seen = latest.get(run.key) ?? {
      organizationSlug: run.organizationSlug,
      failedInARow: 0,
      settled: false,
    }
    if (!seen.settled) {
      if (run.status === SynthesisRunStatus.failed) seen.failedInARow += 1
      else seen.settled = true
    }
    latest.set(run.key, seen)
  }
  return [...latest].flatMap(([key, seen]) =>
    seen.failedInARow > 0 && seen.failedInARow < MAX_FAILED_RUNS
      ? [{ key, organizationSlug: seen.organizationSlug }]
      : [],
  )
}

const OWED_REPOOL_WHERE = {
  scope: SynthesisScope.priority,
  repoolOwed: true,
  status: { not: SynthesisRunStatus.running },
  priorityId: { not: null },
} satisfies Prisma.FeedbackSynthesisRunWhereInput

// Fails runs whose completion never arrived, which frees the scope's
// activeKey so the report offers the button again. The previous run's
// themes stay live throughout: only a completed run supersedes anything.
@Injectable()
export class SynthesisStaleRunSweepService extends createPrismaBase(
  MODELS.FeedbackSynthesisRun,
) {
  constructor(
    private readonly jobs: JobsService,
    private readonly synthesis: FeedbackSynthesisService,
  ) {
    super()
  }

  // The feedbackSynthesisStaleRuns schedule's worker
  // (src/jobs/jobs.registry.ts). No deploy allowlist: it reads this
  // deploy's own database, and asks the flag once per org with work owed.
  async sweep(job: JobRun<ScheduleData>): Promise<void> {
    const { count } = await this.model.updateMany({
      where: {
        status: SynthesisRunStatus.running,
        createdAt: { lt: subMinutes(new Date(), STALE_AFTER_MINUTES) },
      },
      data: {
        status: SynthesisRunStatus.failed,
        error: 'timeout',
        activeKey: null,
      },
    })
    if (count > 0) {
      this.logger.warn({ count }, 'Failed stale feedback synthesis runs')
    }

    // A send that finished while its priority's pooled run was in flight
    // marked that run owed. Once the run is done, pool again so the send's
    // answers reach the priority's themes. Grouped by priority, so two
    // re-pools of one priority never start at once.
    const owed = await this.model.findMany({
      where: OWED_REPOOL_WHERE,
      select: { id: true, priorityId: true },
    })
    await this.jobs.sendMany(
      'feedbackSynthesisRepool',
      owed.map((run) => ({
        data: { runId: run.id },
        key: `${run.id}:${job.id}`,
        group: `priority:${run.priorityId}`,
      })),
    )

    // Nothing in the product starts a run by hand, so the sweep starts the
    // ones a completion trigger missed. Grouped by the effort, so two never
    // start at once.
    const rolledOut = this.rolledOutOnce()
    const efforts = await this.onlyRolledOut(
      await this.effortsOwedARun(),
      rolledOut,
    )
    await this.jobs.sendMany(
      'feedbackSynthesisEffortRun',
      efforts.map((effort) => ({
        data: effort,
        key: `${effort.outreachId}:${job.id}`,
        group: `effort:${effort.outreachId}`,
      })),
    )

    // A priority's pooled run that failed is pooled again, the same way.
    const priorities = await this.onlyRolledOut(
      await this.prioritiesOwedARun(),
      rolledOut,
    )
    await this.jobs.sendMany(
      'feedbackSynthesisPriorityRun',
      priorities.map((priority) => ({
        data: priority,
        key: `${priority.priorityId}:${job.id}`,
        group: `priority:${priority.priorityId}`,
      })),
    )
  }

  // An org whose flag is off writes no run, so its efforts would stay owed
  // and be sent again on every sweep. One lookup per org per sweep.
  private rolledOutOnce(): (organizationSlug: string) => Promise<boolean> {
    const seen = new Map<string, Promise<boolean>>()
    return (organizationSlug) => {
      const known = seen.get(organizationSlug)
      if (known) return known
      const asked = this.synthesis.rolledOutFor(organizationSlug)
      seen.set(organizationSlug, asked)
      return asked
    }
  }

  private async onlyRolledOut<T extends { organizationSlug: string }>(
    owed: T[],
    rolledOut: (organizationSlug: string) => Promise<boolean>,
  ): Promise<T[]> {
    const keep = await Promise.all(
      owed.map((item) => rolledOut(item.organizationSlug)),
    )
    return owed.filter((_, index) => keep[index])
  }

  // The feedbackSynthesisEffortRun job's worker.
  async runOwedEffort(
    job: JobRun<{ organizationSlug: string; outreachId: number }>,
  ): Promise<void> {
    await this.synthesis.runOwedEffort(job.data)
  }

  // The feedbackSynthesisPriorityRun job's worker.
  async runOwedPriority(
    job: JobRun<{ organizationSlug: string; priorityId: string }>,
  ): Promise<void> {
    await this.synthesis.runOwedPriority(job.data)
  }

  private async prioritiesOwedARun(): Promise<
    Array<{ organizationSlug: string; priorityId: string }>
  > {
    const runs = await this.model.findMany({
      where: {
        scope: SynthesisScope.priority,
        priorityId: { not: null },
        createdAt: { gte: subDays(new Date(), OWED_LOOKBACK_DAYS) },
      },
      orderBy: { createdAt: Prisma.SortOrder.desc },
      select: { organizationSlug: true, priorityId: true, status: true },
    })
    return failedNotGivenUp(
      runs.map((run) => ({ ...run, key: run.priorityId })),
    ).map(({ key, organizationSlug }) => ({
      organizationSlug,
      priorityId: key,
    }))
  }

  // Efforts whose latest run failed, fewer than MAX_FAILED_RUNS in a row,
  // and efforts at the floor with a note confirmed since their latest run
  // started, or with no run at all, and none confirmed in the last
  // QUIET_BEFORE_RUN_HOURS: the notes were confirmed after the turf's Done
  // or the list's last call, often offline memos that synced late. A run in
  // flight, or one that failed, is left to its own rule.
  private async effortsOwedARun(): Promise<
    Array<{ organizationSlug: string; outreachId: number }>
  > {
    const since = subDays(new Date(), OWED_LOOKBACK_DAYS)
    const quietSince = subHours(new Date(), QUIET_BEFORE_RUN_HOURS)
    const runs = await this.model.findMany({
      where: {
        scope: SynthesisScope.effort,
        outreachId: { not: null },
        createdAt: { gte: since },
      },
      orderBy: { createdAt: Prisma.SortOrder.desc },
      select: {
        organizationSlug: true,
        outreachId: true,
        status: true,
        createdAt: true,
      },
    })
    const retries = failedNotGivenUp(
      runs.map((run) => ({ ...run, key: run.outreachId })),
    ).map(({ key, organizationSlug }) => ({
      organizationSlug,
      outreachId: key,
    }))

    const lastConfirmed = await this.client.constituentFeedback.groupBy({
      by: ['organizationSlug', 'outreachId'],
      where: {
        outreachId: { not: null },
        confirmedAt: { gte: since },
        transcript: { not: null },
      },
      _max: { confirmedAt: true },
    })
    const lastRuns = await this.model.findMany({
      where: {
        scope: SynthesisScope.effort,
        outreachId: {
          in: lastConfirmed.flatMap((row) =>
            row.outreachId === null ? [] : [row.outreachId],
          ),
        },
      },
      orderBy: { createdAt: Prisma.SortOrder.desc },
      distinct: ['outreachId'],
      select: { outreachId: true, status: true, createdAt: true },
    })
    const lastRun = new Map(lastRuns.map((run) => [run.outreachId, run]))
    const withNewNotes = lastConfirmed.flatMap((row) => {
      if (row.outreachId === null || row._max.confirmedAt === null) return []
      if (isAfter(row._max.confirmedAt, quietSince)) return []
      const run = lastRun.get(row.outreachId)
      const owed =
        run === undefined ||
        (SETTLED_RUN_STATUSES.has(run.status) &&
          isAfter(row._max.confirmedAt, run.createdAt))
      return owed
        ? [
            {
              organizationSlug: row.organizationSlug,
              outreachId: row.outreachId,
            },
          ]
        : []
    })
    const counts = await this.client.constituentFeedback.groupBy({
      by: ['outreachId'],
      where: {
        outreachId: { in: withNewNotes.map((effort) => effort.outreachId) },
        confirmedAt: { not: null },
        transcript: { not: null },
      },
      _count: { _all: true },
    })
    const atFloor = new Set(
      counts.flatMap((row) =>
        row._count._all >= MIN_CONFIRMED_FOR_SYNTHESIS ? [row.outreachId] : [],
      ),
    )
    return [
      ...retries,
      ...withNewNotes.filter((effort) => atFloor.has(effort.outreachId)),
      ...(await this.textSendsWithNewReplies(runs, quietSince)),
    ]
  }

  // A text send's replies can land after its run: a second upload refused
  // while that run was in flight, or replies the panel's agent took in. Its
  // run read every reply then, so one that arrived (`createdAt`, not the
  // reply's own `sentAt`, which a late upload backdates) after the run
  // started, with none in the last QUIET_BEFORE_RUN_HOURS, means it is
  // owed another. Only sends whose latest run settled: that run met the
  // floor, and a failed one is the retry rule's.
  private async textSendsWithNewReplies(
    runs: ReadonlyArray<{
      organizationSlug: string
      outreachId: number | null
      status: SynthesisRunStatus
      createdAt: Date
    }>,
    quietSince: Date,
  ): Promise<Array<{ organizationSlug: string; outreachId: number }>> {
    const latest = new Map<number, (typeof runs)[number]>()
    for (const run of runs) {
      if (run.outreachId !== null && !latest.has(run.outreachId)) {
        latest.set(run.outreachId, run)
      }
    }
    const settled = [...latest.values()].filter((run) =>
      SETTLED_RUN_STATUSES.has(run.status),
    )
    if (settled.length === 0) return []
    const lastReplies = await this.client.pollIndividualMessage.groupBy({
      by: ['outreachId'],
      where: {
        outreachId: {
          in: settled.flatMap((run) =>
            run.outreachId === null ? [] : [run.outreachId],
          ),
        },
        sender: PollIndividualMessageSender.CONSTITUENT,
        OR: [{ isOptOut: false }, { isOptOut: null }],
        content: { not: null },
      },
      _max: { createdAt: true },
    })
    const lastReply = new Map(
      lastReplies.map((row) => [row.outreachId, row._max.createdAt]),
    )
    return settled.flatMap((run) => {
      if (run.outreachId === null) return []
      const replyAt = lastReply.get(run.outreachId)
      return replyAt &&
        isAfter(replyAt, run.createdAt) &&
        !isAfter(replyAt, quietSince)
        ? [
            {
              organizationSlug: run.organizationSlug,
              outreachId: run.outreachId,
            },
          ]
        : []
    })
  }

  // The feedbackSynthesisRepool job's worker. The flag clears only once the
  // re-pool is settled, so a failure leaves it owed: the job retries, and
  // the next sweep sends it again.
  async repool(job: JobRun<{ runId: string }>): Promise<void> {
    const run = await this.model.findFirst({
      where: { id: job.data.runId, ...OWED_REPOOL_WHERE },
      select: { id: true, organizationSlug: true, priorityId: true },
    })
    if (run === null || run.priorityId === null) return
    try {
      await this.synthesis.requestPriorityRun({
        organizationSlug: run.organizationSlug,
        priorityId: run.priorityId,
        requestedByUserId: null,
      })
    } catch (err) {
      // A conflict re-marks the run now in flight; under the floor there is
      // nothing to pool.
      if (
        !(
          err instanceof HttpException &&
          EXPECTED_REPOOL_REFUSALS.has(err.getStatus())
        )
      ) {
        throw err
      }
    }
    await this.model.update({
      where: { id: run.id },
      data: { repoolOwed: false },
    })
  }
}
