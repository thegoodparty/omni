import { appendFileSync } from 'node:fs'
import {
  performance,
  PerformanceObserver,
  type PerformanceEntry,
} from 'node:perf_hooks'
import { setImmediate as nextTurn } from 'node:timers/promises'
import { startEventLoopHeartbeat } from './eventLoopReplay'

type Activity = {
  kind: 'routes' | 'jobs'
  name: string
  start: number
  end?: number
}

type Overlap = { name: string; count: number; maxOverlapMs: number }

type WorstGap = {
  startMs: number
  durationMs: number
  kind: 'tick' | 'final'
  routes: Overlap[]
  jobs: Overlap[]
  threadCpuMs: number | null
}

const overlapMs = (start: number, end: number, since: number, until: number) =>
  Math.max(0, Math.min(end, until) - Math.max(start, since))

const threadCpuUsage = () => {
  const { user, system } = process.threadCpuUsage()
  return (user + system) / 1000
}

export const createRouteTestHeartbeat = (
  logPath: string,
  clock = {
    now: () => performance.now(),
    startHeartbeat: startEventLoopHeartbeat,
  },
) => {
  const diagnostic = process.env.GP_API_ROUTE_HEARTBEAT_DIAGNOSTICS === '1'
  const active = new Set<Activity>()
  let measurement:
    | { counts: Record<Activity['kind'], number>; closed: Activity[] }
    | undefined

  const startActivity = (kind: Activity['kind'], name: string) => {
    const activity: Activity = { kind, name, start: clock.now() }
    active.add(activity)
    if (measurement) measurement.counts[kind]++
    return () => {
      if (!active.delete(activity) || !measurement) return
      activity.end = clock.now()
      measurement.closed.push(activity)
    }
  }

  const startTest = (file: string, testId: string) => {
    const counts = { routes: 0, jobs: 0 }
    for (const activity of active) counts[activity.kind]++
    const sample = { counts, closed: new Array<Activity>() }
    measurement = sample
    let tickCount = 0
    let worstGap: WorstGap | null = null
    let worstSince = 0
    let worstUntil = 0
    const gcEntries: PerformanceEntry[] = []
    const gcObserver = diagnostic
      ? new PerformanceObserver((list) => {
          gcEntries.push(...list.getEntries())
        })
      : null
    gcObserver?.observe({ entryTypes: ['gc'] })
    let previousCpuMs = diagnostic ? threadCpuUsage() : null

    const observeGap = (
      since: number,
      until: number,
      kind: WorstGap['kind'],
    ) => {
      const cpuMs = diagnostic ? threadCpuUsage() : null
      const durationMs = until - since
      if (durationMs > (worstGap?.durationMs ?? 0)) {
        const overlapByKind = {
          routes: new Map<string, Overlap>(),
          jobs: new Map<string, Overlap>(),
        }
        for (const activities of [active, sample.closed]) {
          for (const { kind, name, start, end } of activities) {
            const duration = overlapMs(start, end ?? until, since, until)
            if (duration === 0) continue
            const byName = overlapByKind[kind]
            const overlap = byName.get(name) ?? {
              name,
              count: 0,
              maxOverlapMs: 0,
            }
            overlap.count++
            overlap.maxOverlapMs = Math.max(overlap.maxOverlapMs, duration)
            byName.set(name, overlap)
          }
        }
        worstSince = since
        worstUntil = until
        worstGap = {
          startMs: since - startedAt,
          durationMs,
          kind,
          routes: [...overlapByKind.routes.values()],
          jobs: [...overlapByKind.jobs.values()],
          threadCpuMs:
            cpuMs === null || previousCpuMs === null
              ? null
              : cpuMs - previousCpuMs,
        }
      }
      // A span closed between ticks is eligible only for the current gap.
      sample.closed.length = 0
      previousCpuMs = cpuMs
      return worstGap
    }
    const heartbeat = clock.startHeartbeat((since, until) => {
      tickCount++
      observeGap(since, until, 'tick')
    })
    const startedAt = heartbeat.previousTick

    return async () => {
      if (measurement === sample) measurement = undefined
      heartbeat.stop()
      // A response or test can finish before a delayed timer gets to run.
      const finishedAt = clock.now()
      const gap = observeGap(heartbeat.previousTick, finishedAt, 'final')
      let gc = null
      if (gcObserver) {
        // V8 can enqueue entries only after the test's last microtask exits.
        await nextTurn()
        gcEntries.push(...gcObserver.takeRecords())
        gcObserver.disconnect()
        gc = { count: 0, overlapMs: 0 }
        for (const { startTime, duration } of gcEntries) {
          const overlap = overlapMs(
            startTime,
            startTime + duration,
            worstSince,
            worstUntil,
          )
          if (overlap === 0) continue
          gc.count++
          gc.overlapMs += overlap
        }
      }
      appendFileSync(
        logPath,
        JSON.stringify({
          file,
          testId,
          elapsedMs: finishedAt - startedAt,
          requestCount: counts.routes,
          jobCount: counts.jobs,
          tickCount,
          worstGap: gap && { ...gap, gc },
        }) + '\n',
      )
    }
  }

  return {
    startRequest: (route: string) => startActivity('routes', route),
    startJob: (name: string) => startActivity('jobs', name),
    startTest,
  }
}
