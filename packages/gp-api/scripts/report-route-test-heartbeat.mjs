import { appendFileSync, readFileSync, writeFileSync } from 'node:fs'
import { z } from 'zod'

const thresholdMs = 250
const count = z.int().nonnegative()
const milliseconds = z.number().nonnegative()
const routeName = z
  .string()
  .regex(
    /^(?:<unmatched>|[A-Z-]+ (?=\/)(?:\/(?:[\w.*-]+|[\w.*-]*:[\w-]+\??))*\/?)$/,
  )
const jobName = z.string().regex(/^[A-Za-z][\w-]*$/)
const overlap = {
  count: count.positive(),
  maxOverlapMs: milliseconds.positive(),
}
// Construct every nested field explicitly; never copy objects from the log.
const measurementSchema = z.object({
  file: z.string().regex(/^(?:[\w-][\w.-]*\/)*[\w.-]+\.test\.ts$/),
  testId: z.string().regex(/^-?\d{1,10}(?:_\d+)+$/),
  elapsedMs: milliseconds,
  requestCount: count,
  jobCount: count,
  tickCount: count,
  worstGap: z
    .object({
      startMs: milliseconds,
      durationMs: milliseconds.positive(),
      kind: z.enum(['tick', 'final']),
      routes: z.array(z.object({ name: routeName, ...overlap })),
      jobs: z.array(z.object({ name: jobName, ...overlap })),
      threadCpuMs: milliseconds.nullable(),
      gc: z.object({ count, overlapMs: milliseconds }).nullable(),
    })
    .nullable(),
})

const readMeasurements = (path) => {
  const tests = []
  const diagnostics = {
    input: 'unconfigured',
    malformedRecords: 0,
    truncatedRecords: 0,
    zeroTickSamples: 0,
    zeroGapSamples: 0,
  }
  if (!path) return { tests, diagnostics }

  let log
  try {
    log = readFileSync(path, 'utf8')
  } catch (error) {
    diagnostics.input = error.code === 'ENOENT' ? 'missing' : 'unreadable'
    return { tests, diagnostics }
  }
  diagnostics.input = log.trim() ? 'present' : 'empty'
  const lines = log.split('\n')
  for (const [index, line] of lines.entries()) {
    if (!line.trim()) continue
    let record
    try {
      record = JSON.parse(line)
    } catch {
      if (index === lines.length - 1) diagnostics.truncatedRecords++
      else diagnostics.malformedRecords++
      continue
    }
    const parsed = measurementSchema.safeParse(record)
    if (!parsed.success) {
      diagnostics.malformedRecords++
      continue
    }
    const test = parsed.data
    if (test.tickCount === 0) diagnostics.zeroTickSamples++
    if (test.worstGap === null) diagnostics.zeroGapSamples++
    tests.push({
      ...test,
      flagged: (test.worstGap?.durationMs ?? 0) > thresholdMs,
    })
  }
  tests.sort(
    (a, b) => (b.worstGap?.durationMs ?? 0) - (a.worstGap?.durationMs ?? 0),
  )
  return { tests, diagnostics }
}

const allowed = (value, pattern) => (pattern.test(value ?? '') ? value : null)

const run = {
  shard: allowed(
    process.env.GP_API_ROUTE_HEARTBEAT_SHARD,
    /^[1-9]\d*\/[1-9]\d*$/,
  ),
  testOutcome: allowed(
    process.env.GP_API_ROUTE_HEARTBEAT_TEST_OUTCOME,
    /^(success|failure|cancelled|skipped)$/,
  ),
  sha: allowed(process.env.GITHUB_SHA, /^[a-f0-9]{40}$/),
  runId: allowed(process.env.GITHUB_RUN_ID, /^\d+$/),
  runAttempt: allowed(process.env.GITHUB_RUN_ATTEMPT, /^\d+$/),
  nodeVersion: process.version,
  platform: process.platform,
  architecture: process.arch,
}

const { tests, diagnostics } = readMeasurements(
  process.env.GP_API_ROUTE_HEARTBEAT_LOG,
)
const measured = tests.filter(({ worstGap }) => worstGap !== null)
const flagged = measured.filter((test) => test.flagged)
const p95GapMs =
  measured[Math.floor(measured.length * 0.05)]?.worstGap.durationMs ?? null
const worstGapMs = measured[0]?.worstGap.durationMs ?? null
const summary = {
  samples: tests.length,
  measured: measured.length,
  flagged: flagged.length,
  requests: tests.reduce((sum, test) => sum + test.requestCount, 0),
  jobs: tests.reduce((sum, test) => sum + test.jobCount, 0),
  p95GapMs,
  worstGapMs,
}
const incomplete =
  diagnostics.malformedRecords > 0 ||
  diagnostics.truncatedRecords > 0 ||
  diagnostics.zeroGapSamples > 0
const measurementStatus =
  measured.length === 0 ? 'missing' : incomplete ? 'incomplete' : 'available'

const reportPath = process.env.GP_API_ROUTE_HEARTBEAT_REPORT
if (reportPath) {
  const report = {
    schemaVersion: 1,
    thresholdMs,
    run,
    measurementStatus,
    diagnostics,
    summary,
    tests,
  }
  writeFileSync(reportPath, JSON.stringify(report, null, 2) + '\n')
}

const lines = [`### gp-api route-test heartbeat (advisory, ${thresholdMs} ms)`]
if (run.testOutcome) lines.push(`Test step: ${run.testOutcome}.`)
if (measured.length === 0) {
  lines.push(
    `No heartbeat measurements were recorded on this shard (log: ${diagnostics.input}).`,
  )
} else {
  lines.push(
    `${summary.measured} tests measured, ${summary.requests} HTTP requests, ` +
      `${summary.jobs} job handler calls; ${summary.flagged} tests over budget. ` +
      `Per-test maximum gap: p95 ${p95GapMs.toFixed(1)} ms, worst ${worstGapMs.toFixed(1)} ms.`,
  )
}
if (incomplete || diagnostics.zeroTickSamples > 0) {
  lines.push(
    `Diagnostics: ${diagnostics.malformedRecords} malformed records, ` +
      `${diagnostics.truncatedRecords} truncated records, ` +
      `${diagnostics.zeroGapSamples} samples with no elapsed gap, ` +
      `${diagnostics.zeroTickSamples} samples with no timer tick.`,
  )
}
if (flagged.length > 0) {
  const formatOverlap = ({ name, count, maxOverlapMs }) =>
    `${name} ×${count} (max ${maxOverlapMs.toFixed(1)} ms)`
  const details = flagged
    .slice(0, 20)
    .map(({ file, testId, elapsedMs, worstGap }) => {
      const routes = worstGap.routes.map(formatOverlap)
      const jobs = worstGap.jobs.map(formatOverlap)
      return (
        `${worstGap.durationMs.toFixed(1)} ms — ${file} — test ${testId} ` +
        `(${worstGap.kind} at +${worstGap.startMs.toFixed(1)} ms; ` +
        `HTTP: ${routes.join(', ') || 'none'}; jobs: ${jobs.join(', ') || 'none'}; ` +
        `${elapsedMs.toFixed(1)} ms elapsed)`
      )
    })
  lines.push(
    '',
    'Largest flagged gaps (activity overlapping the same gap; overlap does not establish cause):',
    '```text',
    ...details,
    '```',
  )
}

const markdown = lines.join('\n') + '\n'
if (process.env.GITHUB_STEP_SUMMARY) {
  appendFileSync(process.env.GITHUB_STEP_SUMMARY, markdown)
}
console.log(markdown)
