import { appendFileSync } from 'node:fs'
import { performance } from 'node:perf_hooks'
import { clearInterval, setInterval } from 'node:timers'
import { setTimeout as delay } from 'node:timers/promises'

const INTERVAL_MS = 10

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
): Promise<T> => {
  const logPath = process.env.EVENT_LOOP_REPLAY_LOG
  if (!logPath) return workload()

  let maxGapMs = 0
  const heartbeat = startEventLoopHeartbeat((previousTick, now) => {
    maxGapMs = Math.max(maxGapMs, now - previousTick)
  })
  try {
    await delay(INTERVAL_MS * 2)
    appendFileSync(logPath, JSON.stringify({ stage: 'started', label }) + '\n')
    const started = performance.now()
    heartbeat.reset(started)
    maxGapMs = 0
    try {
      return await workload()
    } finally {
      const elapsedMs = performance.now() - started
      // A settled promise can beat the timer that observed its stall.
      await delay(INTERVAL_MS * 2)
      appendFileSync(
        logPath,
        JSON.stringify({ stage: 'measured', label, elapsedMs, maxGapMs }) +
          '\n',
      )
    }
  } finally {
    heartbeat.stop()
  }
}
