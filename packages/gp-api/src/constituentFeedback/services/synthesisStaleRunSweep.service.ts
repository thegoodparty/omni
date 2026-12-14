import { HttpException, HttpStatus, Injectable } from '@nestjs/common'
import { subDays, subMinutes } from 'date-fns'
import { Prisma, SynthesisRunStatus, SynthesisScope } from '@/generated/prisma'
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

// A failed effort run is started again on each sweep until this many in a
// row have failed: a run that fails the same way every time stops.
const MAX_FAILED_EFFORT_RUNS = 3

// How far back the sweep looks for efforts owed a run.
const OWED_EFFORT_LOOKBACK_DAYS = 30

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
  // (src/jobs/jobs.registry.ts). No deploy allowlist: the pass is one
  // update against this deploy's own database, with no vendor call to
  // stampede.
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
    const efforts = await this.effortsOwedARun()
    await this.jobs.sendMany(
      'feedbackSynthesisEffortRun',
      efforts.map((effort) => ({
        data: effort,
        key: `${effort.outreachId}:${job.id}`,
        group: `effort:${effort.outreachId}`,
      })),
    )
  }

  // The feedbackSynthesisEffortRun job's worker.
  async runOwedEffort(
    job: JobRun<{ organizationSlug: string; outreachId: number }>,
  ): Promise<void> {
    await this.synthesis.runOwedEffort(job.data)
  }

  // Efforts whose latest run failed, fewer than MAX_FAILED_EFFORT_RUNS in a
  // row, and efforts with enough confirmed notes that never had a run: the
  // notes were confirmed after the turf's Done or the list's last call.
  private async effortsOwedARun(): Promise<
    Array<{ organizationSlug: string; outreachId: number }>
  > {
    const since = subDays(new Date(), OWED_EFFORT_LOOKBACK_DAYS)
    const runs = await this.model.findMany({
      where: {
        scope: SynthesisScope.effort,
        outreachId: { not: null },
        createdAt: { gte: since },
      },
      orderBy: { createdAt: Prisma.SortOrder.desc },
      select: { organizationSlug: true, outreachId: true, status: true },
    })
    const latest = new Map<
      number,
      { organizationSlug: string; failedInARow: number; settled: boolean }
    >()
    for (const run of runs) {
      if (run.outreachId === null) continue
      const seen = latest.get(run.outreachId) ?? {
        organizationSlug: run.organizationSlug,
        failedInARow: 0,
        settled: false,
      }
      if (!seen.settled) {
        if (run.status === SynthesisRunStatus.failed) seen.failedInARow += 1
        else seen.settled = true
      }
      latest.set(run.outreachId, seen)
    }
    const retries = [...latest].flatMap(([outreachId, seen]) =>
      seen.failedInARow > 0 && seen.failedInARow < MAX_FAILED_EFFORT_RUNS
        ? [{ organizationSlug: seen.organizationSlug, outreachId }]
        : [],
    )

    const recent = await this.client.constituentFeedback.findMany({
      where: { outreachId: { not: null }, confirmedAt: { gte: since } },
      select: { outreachId: true },
      distinct: ['outreachId'],
    })
    const confirmed = await this.client.constituentFeedback.groupBy({
      by: ['organizationSlug', 'outreachId'],
      where: {
        outreachId: {
          in: recent.flatMap((row) =>
            row.outreachId === null ? [] : [row.outreachId],
          ),
        },
        confirmedAt: { not: null },
        transcript: { not: null },
      },
      _count: { _all: true },
    })
    const neverRun = confirmed.flatMap((row) =>
      row.outreachId !== null &&
      row._count._all >= MIN_CONFIRMED_FOR_SYNTHESIS &&
      !latest.has(row.outreachId)
        ? [
            {
              organizationSlug: row.organizationSlug,
              outreachId: row.outreachId,
            },
          ]
        : [],
    )
    const ranBefore = await this.model.findMany({
      where: { outreachId: { in: neverRun.map((e) => e.outreachId) } },
      select: { outreachId: true },
      distinct: ['outreachId'],
    })
    const ran = new Set(ranBefore.map((run) => run.outreachId))
    return [
      ...retries,
      ...neverRun.filter((effort) => !ran.has(effort.outreachId)),
    ]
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
