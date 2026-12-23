import { spawn } from 'node:child_process'
import { once } from 'node:events'
import {
  appendFileSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { performance } from 'node:perf_hooks'
import { createEventLoopProbe } from './event-loop-probe.mjs'

const GAP_BUDGET_MS = 250
const DEADLINE_MS = 90_000
const LOG_POLL_MS = 20
const PROGRESS_STAGES = [
  'probe-requested',
  'started',
  'measured',
  'gc',
  'pdf-phases',
]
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
const scheduledPeerly = {
  file: 'src/outreach/services/outreachInboundSweep.service.test.ts',
  pattern: 'replays a Peerly report through the scheduled sweep',
  labels: ['Peerly scheduled sweep'],
}
const pdf = {
  file: 'src/meetings/controllers/briefingsPdf.controller.test.ts',
  pattern: 'replays a production-shaped briefing PDF',
  labels: [
    'briefing PDF missing',
    'briefing PDF first render',
    'briefing PDF repeat render',
  ],
}
const PDF_PHASES = [
  'HTTP entry',
  'load and prepare artifact',
  'QR and document setup',
  'document layout',
  'PDF finalization',
  'response headers',
  'response body',
]
const control = (mode) => ({
  command: process.execPath,
  args: [
    '--disable-warning=MODULE_TYPELESS_PACKAGE_JSON',
    'scripts/event-loop-replay-control.mjs',
    mode,
  ],
  labels: [`control ${mode}`],
})

const parseProgress = (line) => {
  try {
    const event = JSON.parse(line)
    if (
      !event ||
      !PROGRESS_STAGES.includes(event.stage) ||
      typeof event.label !== 'string'
    ) {
      return null
    }
    if (
      event.stage === 'measured' &&
      (!Number.isFinite(event.maxGapMs) || !Number.isFinite(event.elapsedMs))
    ) {
      return null
    }
    if (event.stage === 'started' && !Number.isFinite(event.atMs)) {
      return null
    }
    return event
  } catch {
    return null
  }
}

const asNumber = (value) => (Number.isFinite(value) ? value : null)
const monotonicMs = () => Number(process.hrtime.bigint()) / 1e6

const run = async (replay, logPath) => {
  const { file, pattern, labels } = replay
  appendFileSync(logPath, '')
  const started = performance.now()
  const command = replay.command ?? 'npm'
  const args = replay.args ?? [
    'test',
    '--',
    file,
    '-t',
    pattern,
    '--maxWorkers=1',
  ]
  const launcher = process.env.GP_API_BENCHMARK_LAUNCHER
  const group = process.env.GP_API_BENCHMARK_CGROUP
  if (
    group &&
    readFileSync('/proc/self/cgroup', 'utf8').trim() ===
      `0::/${basename(group)}`
  ) {
    throw new Error(
      'The HTTP probe and watchdog must remain outside the worker cgroup',
    )
  }
  const child = spawn(
    launcher ?? command,
    launcher ? [command, ...args] : args,
    {
      cwd: new URL('..', import.meta.url),
      env: {
        ...process.env,
        EVENT_LOOP_REPLAY_LOG: logPath,
        EVENT_LOOP_REPLAY_PROBE: '1',
      },
      detached: true,
      stdio: 'inherit',
    },
  )
  const events = []
  const probes = new Map()
  let linesRead = 0
  let malformedProgressLines = 0
  let previousProbe = Promise.resolve()
  const readProgress = () => {
    // A killed worker may leave an incomplete final record.
    const lines = readFileSync(logPath, 'utf8').split('\n').slice(0, -1)
    for (const line of lines.slice(linesRead)) {
      linesRead++
      const event = parseProgress(line)
      if (!event) {
        malformedProgressLines++
        continue
      }
      const { stage, label, target } = event
      if (!labels.includes(label)) continue
      events.push(event)
      if (stage === 'probe-requested') {
        if (probes.has(label)) continue
        const readyPath = `${logPath}.ready-${encodeURIComponent(label)}`
        let probe
        try {
          probe = createEventLoopProbe(target)
        } catch {
          probes.set(label, { status: 'missing: invalid loopback target' })
          writeFileSync(readyPath, '')
          continue
        }
        probes.set(label, { probe })
        void previousProbe
          .then(() => probe.start())
          .then(() => writeFileSync(readyPath, ''))
          .catch(() => {
            probe.stop()
            probes.get(label).status = 'missing: could not arm probe'
          })
      } else if (stage === 'measured') {
        previousProbe = Promise.resolve(probes.get(label)?.probe?.stop())
      }
    }
  }

  let terminatedAtMs
  const killGroup = () => {
    if (!child.pid) return
    terminatedAtMs ??= monotonicMs()
    try {
      process.kill(-child.pid, 'SIGKILL')
    } catch (error) {
      if (error.code !== 'ESRCH') throw error
    }
  }
  let interrupted = false
  const abort = () => {
    interrupted = true
    killGroup()
  }
  process.once('SIGINT', abort)
  process.once('SIGTERM', abort)
  let timedOut = false
  const deadline = setTimeout(() => {
    timedOut = true
    killGroup()
  }, DEADLINE_MS)

  let progressReadFailed = false
  let progressAborted = false
  const pollProgress = () => {
    try {
      readProgress()
    } catch {
      progressReadFailed = true
    }
  }
  const poll = setInterval(() => {
    pollProgress()
    if (progressReadFailed) {
      progressAborted = true
      killGroup()
    }
  }, LOG_POLL_MS)
  let spawnFailed = false
  const [code, signal] = await once(child, 'close')
    .catch(() => {
      spawnFailed = true
      return []
    })
    .finally(() => {
      clearTimeout(deadline)
      clearInterval(poll)
      process.off('SIGINT', abort)
      process.off('SIGTERM', abort)
    })
  const invocationEndedAtMs = terminatedAtMs ?? monotonicMs()
  pollProgress()
  const last = events.at(-1)
  const timeoutPhase =
    !last || last.stage === 'probe-requested'
      ? 'setup'
      : last.stage === 'started'
        ? 'workload'
        : 'teardown'
  const phaseName =
    timeoutPhase === 'teardown'
      ? 'post-workload checks or teardown'
      : timeoutPhase
  const phase = last ? `${phaseName}: ${last.label}` : phaseName
  const measurements = events
    .filter((event) => event.stage === 'measured')
    .map((event) => {
      const gc = events.find((e) => e.stage === 'gc' && e.label === event.label)
      return {
        label: event.label,
        elapsedMs: event.elapsedMs,
        maxGapMs: event.maxGapMs,
        threadCpuUserMs: asNumber(event.threadCpuUserMs),
        threadCpuSystemMs: asNumber(event.threadCpuSystemMs),
        gcCount: asNumber(gc?.gcCount),
        gcMs: asNumber(gc?.gcMs),
        maxGcMs: asNumber(gc?.maxGcMs),
        worstGapThreadCpuMs: asNumber(event.worstGapThreadCpuMs),
        worstGapGcOverlapMs: asNumber(gc?.worstGapGcOverlapMs),
        cpuThrottledPeriods: asNumber(event.cpuThrottledPeriods),
        cpuThrottledMs: asNumber(event.cpuThrottledMs),
        cgroupCpuMs: asNumber(event.cgroupCpuMs),
      }
    })
  const missingMeasurements = labels.filter(
    (label) => !measurements.some((event) => event.label === label),
  )
  const correctness =
    timedOut || interrupted || spawnFailed || progressAborted
      ? 'unknown'
      : code === 0
        ? 'passed'
        : 'failed'
  let outcome = 'passed'
  if (timedOut) outcome = `timed out during ${phase}`
  else if (interrupted) outcome = `interrupted during ${phase}`
  else if (spawnFailed) outcome = 'could not start invocation'
  else if (progressReadFailed) outcome = 'could not read replay progress'
  else if (code !== 0) {
    outcome = `test failed (${signal ?? `exit ${code}`})`
  } else if (missingMeasurements.length) outcome = 'missing measurements'
  else if (measurements.length !== labels.length) {
    outcome = 'duplicate measurements'
  }

  const probeResults = await Promise.all(
    labels.map(async (label) => {
      const entry = probes.get(label)
      const started = events.find(
        (e) => e.stage === 'started' && e.label === label,
      )
      const measured = events.find(
        (e) => e.stage === 'measured' && e.label === label,
      )
      const missingEnd = measured && !Number.isFinite(measured.atMs)
      const result = await entry?.probe?.finish(
        missingEnd ? undefined : started?.atMs,
        measured?.atMs ?? invocationEndedAtMs,
      )
      const status = missingEnd
        ? 'missing: no workload end timestamp'
        : result?.status
      return {
        label,
        ...result,
        status: entry?.status ?? status ?? 'missing: no target',
      }
    }),
  )
  const pdfPhases = events
    .filter((event) => event.stage === 'pdf-phases')
    .map(({ label, status, responseBytes, phases }) => ({
      label,
      httpStatus: asNumber(status),
      responseBytes: asNumber(responseBytes),
      phases: (Array.isArray(phases) ? phases : [])
        .filter((phase) => PDF_PHASES.includes(phase?.name))
        .map(({ name, startedAtMs, finishedAtMs, threadCpuMs }) => ({
          name,
          elapsedMs:
            Number.isFinite(startedAtMs) && Number.isFinite(finishedAtMs)
              ? finishedAtMs - startedAtMs
              : null,
          threadCpuMs: asNumber(threadCpuMs),
        })),
    }))
  return {
    labels,
    outcome,
    correctness,
    timeoutPhase: timedOut ? timeoutPhase : null,
    timeoutLabel: timedOut ? (last?.label ?? null) : null,
    missingMeasurements,
    interrupted,
    flagged: measurements.some(({ maxGapMs }) => maxGapMs > GAP_BUDGET_MS),
    malformedProgressLines,
    durationMs: Math.round(performance.now() - started),
    measurements,
    probes: probeResults,
    ...(pdfPhases.length ? { pdfPhases } : {}),
  }
}

const formatMs = (value) =>
  Number.isFinite(value) ? `${value.toFixed(1)} ms` : 'n/a'

const formatCpu = ({ threadCpuUserMs, threadCpuSystemMs }) =>
  threadCpuUserMs === null || threadCpuSystemMs === null
    ? 'n/a'
    : formatMs(threadCpuUserMs + threadCpuSystemMs)

const summarize = (result) => [
  `- ${result.labels.join(', ')}: **${result.outcome}** ` +
    `(correctness ${result.correctness}; ${result.durationMs} ms total)`,
  ...result.missingMeasurements.map(
    (label) => `  - ${label}: missing heartbeat measurement`,
  ),
  ...result.measurements.map(
    (m) =>
      `  - ${m.label}: ${formatMs(m.maxGapMs)} max gap, ` +
      `${formatMs(m.elapsedMs)} workload` +
      (m.maxGapMs > GAP_BUDGET_MS ? ' — over budget' : '') +
      `; same-thread CPU ${formatCpu(m)}, ` +
      `GC ${m.gcCount ?? 'n/a'} pauses / ${formatMs(m.gcMs)}`,
  ),
  ...result.probes.map(
    (p) =>
      `  - ${p.label} loopback: **${p.status}**` +
      (p.attempts === undefined
        ? ''
        : `; max TTFB ${formatMs(p.maxTtfbMs)} / RTT ${formatMs(p.maxRttMs)}, ` +
          `${p.responses}/${p.attempts} responses, ${p.timeouts} timeouts, ` +
          `${p.transportErrors + p.httpErrors} errors, ` +
          `${p.skippedBusySends} busy / ${p.skippedLateSends} late sends skipped, ` +
          `warm RTT max ${formatMs(p.warmupMaxRttMs)}`),
  ),
  ...(result.pdfPhases ?? []).flatMap((pdf) => [
    `  - ${pdf.label}: HTTP ${pdf.httpStatus}, ${pdf.responseBytes} bytes`,
    ...pdf.phases.map(
      (phase) =>
        `    - ${phase.name}: ${formatMs(phase.elapsedMs)} elapsed, ` +
        `${formatMs(phase.threadCpuMs)} same-thread CPU`,
    ),
  ]),
]

const reportPath = process.env.EVENT_LOOP_REPLAY_REPORT
const publish = (result, reports) => {
  console.log(JSON.stringify(result))
  if (reportPath) {
    const temporaryPath = `${reportPath}.${process.pid}.tmp`
    writeFileSync(temporaryPath, JSON.stringify(reports, null, 2) + '\n')
    renameSync(temporaryPath, reportPath)
  }
}

const appendSummary = (lines) => {
  if (process.env.GITHUB_STEP_SUMMARY) {
    appendFileSync(process.env.GITHUB_STEP_SUMMARY, lines.join('\n') + '\n')
  }
}

const mode = process.argv[2]
const casesByMode = new Map([
  [undefined, [civic, peerly('loopback'), scheduledPeerly]],
  ['--eager', [peerly('eager')]],
  ['--pdf', [pdf]],
  ['--controls', [control('blocking'), control('async')]],
])
const cases = casesByMode.get(mode)
if (!cases) throw new Error('expected --eager, --pdf, --controls, or no option')

const metadataValue = (key, pattern) =>
  pattern.test(process.env[key] ?? '') ? process.env[key] : null
const metadata = {
  mode: mode ?? 'default',
  commitSha: metadataValue('GITHUB_SHA', /^[a-f0-9]{40}$/i),
  workflowRunId: metadataValue('GITHUB_RUN_ID', /^\d+$/),
  workflowRunAttempt: metadataValue('GITHUB_RUN_ATTEMPT', /^\d+$/),
  nodeVersion: process.versions.node,
  gapBudgetMs: GAP_BUDGET_MS,
  deadlineMs: DEADLINE_MS,
}

const dir = mkdtempSync(join(tmpdir(), 'gp-api-event-loop-'))
try {
  const results = []
  appendSummary([`### gp-api event-loop replay (budget: ${GAP_BUDGET_MS} ms)`])
  for (const [index, replay] of cases.entries()) {
    const result = {
      metadata: { ...metadata, caseNumber: index + 1 },
      ...(await run(replay, join(dir, `${index}.jsonl`))),
    }
    results.push(result)
    publish(result, results)
    appendSummary(summarize(result))
    if (
      result.outcome !== 'passed' ||
      (mode !== '--controls' && result.flagged)
    ) {
      process.exitCode = 1
    }
    if (result.interrupted) break
  }
  if (mode === '--controls') {
    const [blocking, asyncWait] = results
    const blockingTtfb = blocking?.probes[0]?.maxTtfbMs
    const asyncTtfb = asyncWait?.probes[0]?.maxTtfbMs
    const calibrated =
      blocking?.outcome === 'passed' &&
      asyncWait?.outcome === 'passed' &&
      blocking?.flagged &&
      !asyncWait?.flagged &&
      blockingTtfb > GAP_BUDGET_MS &&
      asyncTtfb != null &&
      asyncTtfb <= GAP_BUDGET_MS
    const calibration = calibrated ? 'passed' : 'failed'
    console.log(`Event-loop replay controls: ${calibration}`)
    appendSummary([`- Calibration: **${calibration}**`])
    if (!calibrated) process.exitCode = 1
  }
} finally {
  rmSync(dir, { recursive: true })
}
