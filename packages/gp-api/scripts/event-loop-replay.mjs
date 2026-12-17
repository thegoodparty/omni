import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { appendFileSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { performance } from 'node:perf_hooks'

const GAP_BUDGET_MS = 250
const DEADLINE_MS = 90_000
const civic = {
  file: 'src/priorities/priorityResults.controller.test.ts',
  pattern: 'statewide district.*reads (the status|the results page) promptly',
  labels: ['statewide Civic read', 'statewide Civic results'],
}
const peerly = (delivery) => ({
  file: 'src/vendors/peerly/services/peerlyJobResults.service.test.ts',
  pattern: `replays a 61 MB Peerly report over ${delivery}`,
  labels: [`Peerly ${delivery}`],
})

const run = async ({ file, pattern, labels }, logPath) => {
  appendFileSync(logPath, '')
  const started = performance.now()
  const child = spawn(
    'npm',
    ['test', '--', file, '-t', pattern, '--maxWorkers=1'],
    {
      cwd: new URL('..', import.meta.url),
      env: { ...process.env, EVENT_LOOP_REPLAY_LOG: logPath },
      detached: true,
      stdio: 'inherit',
    },
  )
  const killGroup = () => {
    if (!child.pid) return
    try {
      process.kill(-child.pid, 'SIGKILL')
    } catch (error) {
      if (error.code !== 'ESRCH') throw error
    }
  }
  const abort = () => {
    killGroup()
    process.exit(1)
  }
  process.once('SIGINT', abort)
  process.once('SIGTERM', abort)
  let timedOut = false
  const deadline = setTimeout(() => {
    timedOut = true
    killGroup()
  }, DEADLINE_MS)

  const [code, signal] = await once(child, 'close').finally(() => {
    clearTimeout(deadline)
    process.off('SIGINT', abort)
    process.off('SIGTERM', abort)
  })
  const events = readFileSync(logPath, 'utf8')
    .split('\n')
    .slice(0, -1) // A killed worker may leave an incomplete final record.
    .map((line) => JSON.parse(line))
  const last = events.at(-1)
  const phase = !last
    ? 'setup'
    : last.stage === 'started'
      ? `workload: ${last.label}`
      : `post-workload checks or teardown: ${last.label}`
  const measurements = events.filter((event) => event.stage === 'measured')
  const measuredAll =
    measurements.length === labels.length &&
    labels.every((label) => measurements.some((event) => event.label === label))
  let outcome = 'passed'
  if (timedOut) outcome = `timed out during ${phase}`
  else if (code !== 0) {
    outcome = `test failed (${signal ?? `exit ${code}`})`
  } else if (!measuredAll) outcome = 'missing measurements'

  return {
    labels,
    outcome,
    flagged: measurements.some(({ maxGapMs }) => maxGapMs > GAP_BUDGET_MS),
    durationMs: Math.round(performance.now() - started),
    measurements,
  }
}

const dir = mkdtempSync(join(tmpdir(), 'gp-api-event-loop-'))
try {
  const cases =
    process.argv[2] === '--eager'
      ? [peerly('eager')]
      : [civic, peerly('loopback')]
  const lines = [`### gp-api event-loop replay (budget: ${GAP_BUDGET_MS} ms)`]
  for (const [index, replay] of cases.entries()) {
    const result = await run(replay, join(dir, `${index}.jsonl`))
    console.log(JSON.stringify(result))
    lines.push(
      `- ${result.labels.join(', ')}: **${result.outcome}** (${result.durationMs} ms total)`,
      ...result.measurements.map(
        ({ label, maxGapMs, elapsedMs }) =>
          `  - ${label}: ${maxGapMs.toFixed(1)} ms max gap, ${elapsedMs.toFixed(1)} ms workload${maxGapMs > GAP_BUDGET_MS ? ' — over budget' : ''}`,
      ),
    )
    if (result.outcome !== 'passed' || result.flagged) process.exitCode = 1
  }
  if (process.env.GITHUB_STEP_SUMMARY) {
    appendFileSync(process.env.GITHUB_STEP_SUMMARY, lines.join('\n') + '\n')
  }
} finally {
  rmSync(dir, { recursive: true })
}
