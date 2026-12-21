import { once } from 'node:events'
import { createServer } from 'node:http'
import { performance } from 'node:perf_hooks'
import { setTimeout as delay } from 'node:timers/promises'
import {
  EVENT_LOOP_REPLAY_PROBE_PATH,
  measureEventLoopReplay,
} from '../src/shared/test-utils/eventLoopReplay.ts'

const DURATION_MS = 400
const mode = process.argv[2]
if (mode !== 'blocking' && mode !== 'async') {
  throw new Error('expected blocking or async control')
}

const server = createServer((_request, response) => response.end('ok'))
await once(server.listen(0, '127.0.0.1'), 'listening')
try {
  const target = new URL(
    EVENT_LOOP_REPLAY_PROBE_PATH,
    `http://127.0.0.1:${server.address().port}`,
  )
  await measureEventLoopReplay(
    `control ${mode}`,
    async () => {
      if (mode === 'async') return delay(DURATION_MS)

      const doneAt = performance.now() + DURATION_MS
      while (performance.now() < doneAt) {
        // Busy work gives the blocking control a same-thread CPU signature.
      }
    },
    target,
  )
} finally {
  server.closeAllConnections()
  await new Promise((resolve) => server.close(resolve))
}
