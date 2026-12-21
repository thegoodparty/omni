import { appendFileSync, existsSync } from 'node:fs'
import { performance, PerformanceObserver } from 'node:perf_hooks'
import type { PerformanceEntry } from 'node:perf_hooks'
import { clearInterval, setInterval } from 'node:timers'
import { setTimeout as delay } from 'node:timers/promises'

const INTERVAL_MS = 10
const PROBE_READY_TIMEOUT_MS = 2000

export const EVENT_LOOP_REPLAY_PROBE_PATH = '/__event-loop-replay-probe'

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

  let maxGapMs = 0
  const heartbeat = startEventLoopHeartbeat((previousTick, now) => {
    maxGapMs = Math.max(maxGapMs, now - previousTick)
  })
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
    const started = performance.now()
    const startCpu = process.threadCpuUsage()
    heartbeat.reset(started)
    maxGapMs = 0
    try {
      return await workload()
    } finally {
      const finishedAtMs = Number(process.hrtime.bigint()) / 1e6
      const finished = performance.now()
      const cpu = process.threadCpuUsage(startCpu)
      // A settled promise can beat the timer that observed its stall.
      maxGapMs = Math.max(maxGapMs, finished - heartbeat.previousTick)
      heartbeat.stop()
      appendFileSync(
        logPath,
        JSON.stringify({
          stage: 'measured',
          label,
          atMs: finishedAtMs,
          elapsedMs: finished - started,
          maxGapMs,
          threadCpuUserMs: cpu.user / 1000,
          threadCpuSystemMs: cpu.system / 1000,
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
        }) + '\n',
      )
    }
  } finally {
    heartbeat.stop()
    gc.disconnect()
  }
}
