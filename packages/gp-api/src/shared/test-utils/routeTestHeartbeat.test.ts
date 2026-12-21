import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { createRouteTestHeartbeat } from './routeTestHeartbeat'

const useManualHeartbeat = () => {
  const dir = mkdtempSync(join(tmpdir(), 'gp-api-route-heartbeat-'))
  const logPath = join(dir, 'heartbeat.jsonl')
  let now = 0
  let tick: (() => void) | undefined
  vi.stubEnv('GP_API_ROUTE_HEARTBEAT_DIAGNOSTICS', '0')
  const heartbeat = createRouteTestHeartbeat(logPath, {
    now: () => now,
    startHeartbeat: (observe) => {
      let previousTick = now
      tick = () => {
        observe(previousTick, now)
        previousTick = now
      }
      return {
        get previousTick() {
          return previousTick
        },
        reset: (time) => {
          previousTick = time
        },
        stop: () => {
          tick = undefined
        },
      }
    },
  })
  return {
    ...heartbeat,
    setTime: (time: number) => {
      now = time
    },
    tickAt: (time: number) => {
      now = time
      tick?.()
    },
    expectSample: () => expect(JSON.parse(readFileSync(logPath, 'utf8'))),
    cleanup: () => {
      rmSync(dir, { recursive: true, force: true })
      vi.unstubAllEnvs()
    },
  }
}

const testFile = 'src/example.test.ts'
const testId = '-28049105_1_0'

describe('route-test heartbeat', () => {
  it('counts closed and active spans for the worst interval only', async () => {
    const probe = useManualHeartbeat()
    try {
      const finish = probe.startTest(testFile, testId)
      const endEarlierRoute = probe.startRequest('POST /v1/previous')
      probe.setTime(180)
      endEarlierRoute()
      probe.tickAt(200)

      probe.setTime(300)
      const endFirst = probe.startRequest('GET /v1/example/:id')
      const endJob = probe.startJob('generateReport')
      probe.setTime(345)
      const endSecond = probe.startRequest('GET /v1/example/:id')
      probe.setTime(355)
      endFirst()
      probe.setTime(365)
      endSecond()
      probe.setTime(375)
      endJob()
      probe.setTime(480)
      probe.startJob('cleanup')
      probe.tickAt(500)
      probe.setTime(600)
      await finish()

      probe.expectSample().toEqual({
        file: testFile,
        testId,
        elapsedMs: 600,
        requestCount: 3,
        jobCount: 2,
        tickCount: 2,
        worstGap: {
          startMs: 200,
          durationMs: 300,
          kind: 'tick',
          routes: [{ name: 'GET /v1/example/:id', count: 2, maxOverlapMs: 55 }],
          jobs: [
            { name: 'cleanup', count: 1, maxOverlapMs: 20 },
            { name: 'generateReport', count: 1, maxOverlapMs: 75 },
          ],
          threadCpuMs: null,
          gc: null,
        },
      })
    } finally {
      probe.cleanup()
    }
  })

  it('captures the final interval when the test ends before a tick', async () => {
    const probe = useManualHeartbeat()
    try {
      const endEarlierJob = probe.startJob('carriedIn')
      probe.setTime(5)
      const finish = probe.startTest(testFile, testId)
      probe.setTime(10)
      probe.startRequest('GET /v1/stream')
      probe.setTime(275)
      endEarlierJob()
      probe.setTime(285)
      await finish()

      probe.expectSample().toMatchObject({
        elapsedMs: 280,
        requestCount: 1,
        jobCount: 1,
        tickCount: 0,
        worstGap: {
          startMs: 0,
          durationMs: 280,
          kind: 'final',
          routes: [{ name: 'GET /v1/stream', count: 1, maxOverlapMs: 275 }],
          jobs: [{ name: 'carriedIn', count: 1, maxOverlapMs: 270 }],
        },
      })
    } finally {
      probe.cleanup()
    }
  })

  it('distinguishes a gap without overlap from an absent elapsed interval', async () => {
    const probe = useManualHeartbeat()
    try {
      const finish = probe.startTest(testFile, testId)
      probe.tickAt(10)
      probe.setTime(300)
      await finish()

      probe.expectSample().toMatchObject({
        requestCount: 0,
        jobCount: 0,
        worstGap: { kind: 'final', durationMs: 290, routes: [], jobs: [] },
      })
    } finally {
      probe.cleanup()
    }
    const empty = useManualHeartbeat()
    try {
      await empty.startTest(testFile, testId)()
      empty.expectSample().toMatchObject({
        elapsedMs: 0,
        tickCount: 0,
        worstGap: null,
      })
    } finally {
      empty.cleanup()
    }
  })
})
