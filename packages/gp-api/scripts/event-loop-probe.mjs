import { Agent, get } from 'node:http'

const INTERVAL_MS = 20
const REQUEST_TIMEOUT_MS = 1000
const WARMUP_COUNT = 4

const monotonicMs = () => Number(process.hrtime.bigint()) / 1e6

const request = (url, agent, sentAtMs) =>
  new Promise((resolve) => {
    let ttfbMs = null
    let statusCode
    const finish = (outcome) => {
      const completedAtMs = monotonicMs()
      clearTimeout(deadline)
      resolve({
        sentAtMs,
        completedAtMs,
        outcome,
        ttfbMs: statusCode === 200 ? ttfbMs : null,
        rttMs: outcome === 'ok' ? completedAtMs - sentAtMs : null,
        reusedSocket: req.reusedSocket,
      })
    }
    const req = get(url, { agent }, (response) => {
      ttfbMs = monotonicMs() - sentAtMs
      statusCode = response.statusCode
      response.once('end', () => finish(statusCode === 200 ? 'ok' : 'http'))
      response.once('error', () => finish('transport'))
      response.resume()
    })
    req.once('error', () => finish('transport'))
    const deadline = setTimeout(() => {
      finish('timeout')
      req.destroy()
    }, REQUEST_TIMEOUT_MS)
  })

const maxMs = (values) => {
  const available = values.filter((value) => value !== null)
  return available.length ? Math.max(...available) : null
}

export const createEventLoopProbe = (target) => {
  const url = new URL(target)
  if (
    url.protocol !== 'http:' ||
    url.hostname !== '127.0.0.1' ||
    !url.port ||
    url.username ||
    url.password
  ) {
    throw new Error('event-loop replay probe needs an IPv4 loopback URL')
  }

  const agent = new Agent({ keepAlive: true, maxSockets: 1 })
  const warmup = []
  const samples = []
  const skippedBusy = []
  const skippedLate = []
  let nextSlotMs
  let timer
  let inFlight
  let stopped = false
  let ready = false

  const tick = () => {
    const now = monotonicMs()
    if (now >= nextSlotMs) {
      while (nextSlotMs + INTERVAL_MS <= now) {
        skippedLate.push(nextSlotMs)
        nextSlotMs += INTERVAL_MS
      }
      if (inFlight) {
        skippedBusy.push(nextSlotMs)
      } else {
        const scheduledAtMs = nextSlotMs
        inFlight = request(url, agent, now).then((sample) => {
          samples.push({ ...sample, sendDelayMs: now - scheduledAtMs })
          inFlight = undefined
        })
      }
      nextSlotMs += INTERVAL_MS
    }
    timer = setTimeout(tick, Math.max(1, nextSlotMs - monotonicMs()))
  }

  const stop = () => {
    stopped = true
    clearTimeout(timer)
    return inFlight
  }

  return {
    start: async () => {
      for (let i = 0; i < WARMUP_COUNT && !stopped; i++) {
        inFlight = request(url, agent, monotonicMs())
        const sample = await inFlight
        inFlight = undefined
        warmup.push(sample)
        if (sample.outcome !== 'ok') return
      }
      if (stopped || !warmup.at(-1)?.reusedSocket) return
      ready = true
      nextSlotMs = monotonicMs()
      tick()
    },
    stop,
    finish: async (startedAtMs, finishedAtMs) => {
      await stop()
      agent.destroy()

      const inWorkload = (atMs) =>
        atMs >= startedAtMs && atMs < (finishedAtMs ?? Infinity)
      const attempts = samples.filter(
        ({ sentAtMs, completedAtMs }) =>
          completedAtMs > startedAtMs && sentAtMs < (finishedAtMs ?? Infinity),
      )
      const count = (outcome) =>
        attempts.filter((sample) => sample.outcome === outcome).length
      const responses = count('ok')
      const timeouts = count('timeout')
      let status = 'measured'
      if (startedAtMs === undefined) status = 'missing: workload did not start'
      else if (!ready) status = 'missing: keepalive warmup failed'
      else if (!attempts.length) status = 'missing: no overlap with workload'
      else if (responses === 0) status = timeouts ? 'timed out' : 'failed'

      return {
        status,
        intervalMs: INTERVAL_MS,
        requestTimeoutMs: REQUEST_TIMEOUT_MS,
        warmupResponses: warmup.filter(({ outcome }) => outcome === 'ok')
          .length,
        warmupMaxTtfbMs: maxMs(
          warmup
            .filter(({ reusedSocket }) => reusedSocket)
            .map((s) => s.ttfbMs),
        ),
        warmupMaxRttMs: maxMs(
          warmup.filter(({ reusedSocket }) => reusedSocket).map((s) => s.rttMs),
        ),
        attempts: attempts.length,
        responses,
        timeouts,
        transportErrors: count('transport'),
        httpErrors: count('http'),
        reusedSockets: attempts.filter(({ reusedSocket }) => reusedSocket)
          .length,
        maxTtfbMs: maxMs(attempts.map(({ ttfbMs }) => ttfbMs)),
        maxRttMs: maxMs(attempts.map(({ rttMs }) => rttMs)),
        skippedBusySends: skippedBusy.filter(inWorkload).length,
        skippedLateSends: skippedLate.filter(inWorkload).length,
        maxSendDelayMs: maxMs(attempts.map(({ sendDelayMs }) => sendDelayMs)),
      }
    },
  }
}
