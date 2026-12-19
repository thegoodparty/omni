import { appendFileSync, existsSync, readFileSync } from 'node:fs'

const budgetMs = 250
const logPath = process.env.GP_API_ROUTE_HEARTBEAT_LOG
const measurements =
  logPath && existsSync(logPath)
    ? readFileSync(logPath, 'utf8')
        .split('\n')
        .slice(0, -1) // Ignore a partial record left by a killed worker.
        .map((line) => JSON.parse(line))
        .sort((a, b) => b.maxGapMs - a.maxGapMs)
    : []

const lines = [`### gp-api route-test heartbeat (advisory, ${budgetMs} ms)`]
if (measurements.length === 0) {
  lines.push('No heartbeat measurements were recorded on this shard.')
} else {
  const flagged = measurements.filter(({ maxGapMs }) => maxGapMs > budgetMs)
  const requests = measurements.reduce((sum, row) => sum + row.requestCount, 0)
  const p95 = measurements[Math.floor(measurements.length * 0.05)].maxGapMs
  const worst = measurements[0].maxGapMs
  lines.push(
    `${measurements.length} tests, ${requests} HTTP requests; ${flagged.length} tests over budget. ` +
      `Per-test maximum gap: p95 ${p95.toFixed(1)} ms, worst ${worst.toFixed(1)} ms.`,
  )

  for (const measurement of flagged) console.log(JSON.stringify(measurement))
  if (flagged.length > 0) {
    const details = flagged.slice(0, 20).map((row) => {
      const route = row.routesAtMaxGap.join(', ')
      const overlap = route
        ? `${row.maxRouteGapMs.toFixed(1)} ms overlapping ${route}`
        : 'no HTTP request observed'
      return `${row.maxGapMs.toFixed(1)} ms — ${row.file} — ${JSON.stringify(row.test)} (${overlap})`
    })
    lines.push(
      '',
      'Largest flagged gaps (all flagged records are in the step log):',
      '```text',
      ...details.map((line) => line.replaceAll('`', '\\u0060')),
      '```',
    )
  }
}

const summary = lines.join('\n') + '\n'
if (process.env.GITHUB_STEP_SUMMARY) {
  appendFileSync(process.env.GITHUB_STEP_SUMMARY, summary)
}
console.log(summary)
