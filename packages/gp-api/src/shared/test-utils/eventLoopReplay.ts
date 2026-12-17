import { appendFileSync } from 'node:fs'
import { performance } from 'node:perf_hooks'
import { setTimeout as delay } from 'node:timers/promises'

const INTERVAL_MS = 10

export const measureEventLoopReplay = async <T>(
  label: string,
  workload: () => Promise<T>,
): Promise<T> => {
  const logPath = process.env.EVENT_LOOP_REPLAY_LOG
  if (!logPath) return workload()

  let previousTick = performance.now()
  let maxGapMs = 0
  const interval = setInterval(() => {
    const now = performance.now()
    maxGapMs = Math.max(maxGapMs, now - previousTick)
    previousTick = now
  }, INTERVAL_MS)
  try {
    await delay(INTERVAL_MS * 2)
    appendFileSync(logPath, JSON.stringify({ stage: 'started', label }) + '\n')
    const started = performance.now()
    previousTick = started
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
    clearInterval(interval)
  }
}
