import { appendFileSync, existsSync, readFileSync } from 'node:fs'
import { basename } from 'node:path'
import { performance, PerformanceObserver } from 'node:perf_hooks'
import type { PerformanceEntry } from 'node:perf_hooks'
import { clearInterval, setInterval } from 'node:timers'
import { setTimeout as delay } from 'node:timers/promises'

const INTERVAL_MS = 10
const PROBE_READY_TIMEOUT_MS = 2000

export const EVENT_LOOP_REPLAY_PROBE_PATH = '/__event-loop-replay-probe'

const readCpuBudget = (group: string) => {
  const stats = Object.fromEntries(
    readFileSync(`${group}/cpu.stat`, 'utf8')
      .trim()
      .split('\n')
      .map((line) => line.split(' ')),
  )
  return {
    cpuMs: Number(stats.usage_usec) / 1000,
    throttledPeriods: Number(stats.nr_throttled),
    throttledMs: Number(stats.throttled_usec) / 1000,
  }
}

export const startEventLoopHeartbeat = (
  observeGap: (previousTick: number, now: number) => void,
) => {
  let previousTick = performance.now()
  const interval = setInterval(() => {
    const now = performance.now()
    observeGap(previousTick, now)
    previousTick = now
  }, INTERVAL_MS).unref()

  return {
    get previousTick() {
      return previousTick
    },
    reset: (now: number) => {
      previousTick = now
    },
    stop: () => clearInterval(interval),
  }
}

export const measureEventLoopReplay = async <T>(
  label: string,
  workload: () => Promise<T>,
  probeTarget?: URL,
): Promise<T> => {
  const logPath = process.env.EVENT_LOOP_REPLAY_LOG
  if (!logPath) return workload()

  if (probeTarget && process.env.EVENT_LOOP_REPLAY_PROBE === '1') {
    const readyPath = `${logPath}.ready-${encodeURIComponent(label)}`
    appendFileSync(
      logPath,
      JSON.stringify({ stage: 'probe-requested', label, target: probeTarget }) +
        '\n',
    )
    const until = performance.now() + PROBE_READY_TIMEOUT_MS
    while (!existsSync(readyPath) && performance.now() < until) {
      await delay(INTERVAL_MS)
    }
  }

  const group = process.env.GP_API_BENCHMARK_CGROUP
  if (
    group &&
    readFileSync('/proc/self/cgroup', 'utf8').trim() !==
      `0::/${basename(group)}`
  ) {
    throw new Error('Replay worker is outside its assigned cgroup')
  }
  let worstGap = { start: 0, end: 0, cpuMs: 0 }
  let lastCpu = process.threadCpuUsage()
  const observeGap = (start: number, end: number) => {
    const cpu = process.threadCpuUsage()
    if (end - start > worstGap.end - worstGap.start) {
      worstGap = {
        start,
        end,
        cpuMs: (cpu.user - lastCpu.user + cpu.system - lastCpu.system) / 1000,
      }
    }
    lastCpu = cpu
  }
  const heartbeat = startEventLoopHeartbeat(observeGap)
  const gcEntries: PerformanceEntry[] = []
  const gc = new PerformanceObserver((list) => {
    gcEntries.push(...list.getEntries())
  })
  gc.observe({ entryTypes: ['gc'] })
  try {
    await delay(INTERVAL_MS * 2)
    // The POSIX supervisor and worker use the same host monotonic clock.
    const startedAtMs = Number(process.hrtime.bigint()) / 1e6
    appendFileSync(
      logPath,
      JSON.stringify({ stage: 'started', label, atMs: startedAtMs }) + '\n',
    )
    const startBudget = group ? readCpuBudget(group) : null
    const started = performance.now()
    const startCpu = process.threadCpuUsage()
    heartbeat.reset(started)
    lastCpu = startCpu
    worstGap = { start: started, end: started, cpuMs: 0 }
    try {
      return await workload()
    } finally {
      const finishedAtMs = Number(process.hrtime.bigint()) / 1e6
      const finished = performance.now()
      const cpu = process.threadCpuUsage(startCpu)
      // A settled promise can beat the timer that observed its stall.
      observeGap(heartbeat.previousTick, finished)
      heartbeat.stop()
      const endBudget = group ? readCpuBudget(group) : null
      appendFileSync(
        logPath,
        JSON.stringify({
          stage: 'measured',
          label,
          atMs: finishedAtMs,
          elapsedMs: finished - started,
          maxGapMs: worstGap.end - worstGap.start,
          worstGapThreadCpuMs: worstGap.cpuMs,
          threadCpuUserMs: cpu.user / 1000,
          threadCpuSystemMs: cpu.system / 1000,
          ...(startBudget &&
            endBudget && {
              cgroupCpuMs: endBudget.cpuMs - startBudget.cpuMs,
              cpuThrottledPeriods:
                endBudget.throttledPeriods - startBudget.throttledPeriods,
              cpuThrottledMs: endBudget.throttledMs - startBudget.throttledMs,
            }),
        }) + '\n',
      )
      // GC entries may arrive after the microtask that ended the workload.
      await delay(INTERVAL_MS * 2)
      gcEntries.push(...gc.takeRecords())
      const pauses = gcEntries
        .map(
          ({ startTime, duration }) =>
            Math.min(finished, startTime + duration) -
            Math.max(started, startTime),
        )
        .filter((duration) => duration > 0)
      appendFileSync(
        logPath,
        JSON.stringify({
          stage: 'gc',
          label,
          gcCount: pauses.length,
          gcMs: pauses.reduce((sum, duration) => sum + duration, 0),
          maxGcMs: Math.max(0, ...pauses),
          worstGapGcOverlapMs: gcEntries.reduce(
            (sum, { startTime, duration }) =>
              sum +
              Math.max(
                0,
                Math.min(worstGap.end, startTime + duration) -
                  Math.max(worstGap.start, startTime),
              ),
            0,
          ),
        }) + '\n',
      )
    }
  } finally {
    heartbeat.stop()
    gc.disconnect()
  }
}
