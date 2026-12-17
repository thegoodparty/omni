import { appendFileSync } from 'node:fs'
import { performance } from 'node:perf_hooks'
import { startEventLoopHeartbeat } from './eventLoopReplay'

export const startRouteTestHeartbeat = (
  logPath: string,
  file: string,
  test: string,
) => {
  type Request = { route: string; startedAt: number }
  const inFlight = new Set<Request>()
  const routesAtMaxGap = new Set<string>()
  let requestCount = 0
  let maxGapMs = 0
  let maxRouteGapMs = 0

  const recordOverlap = (request: Request, since: number, until: number) => {
    const gap = until - Math.max(request.startedAt, since)
    if (gap > maxRouteGapMs) {
      maxRouteGapMs = gap
      routesAtMaxGap.clear()
    }
    if (gap === maxRouteGapMs) routesAtMaxGap.add(request.route)
  }

  const observeGap = (since: number, until: number) => {
    maxGapMs = Math.max(maxGapMs, until - since)
    for (const request of inFlight) recordOverlap(request, since, until)
  }
  const heartbeat = startEventLoopHeartbeat(observeGap)

  return {
    startRequest: (route: string) => {
      requestCount++
      const request = { route, startedAt: performance.now() }
      inFlight.add(request)
      return () => {
        if (inFlight.delete(request)) {
          recordOverlap(request, heartbeat.previousTick, performance.now())
        }
      }
    },
    finish: () => {
      heartbeat.stop()
      // The response or test can finish before a delayed timer gets to run.
      observeGap(heartbeat.previousTick, performance.now())
      inFlight.clear()
      appendFileSync(
        logPath,
        JSON.stringify({
          file,
          test,
          requestCount,
          maxGapMs,
          maxRouteGapMs,
          routesAtMaxGap: [...routesAtMaxGap].sort(),
        }) + '\n',
      )
    },
  }
}
