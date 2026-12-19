import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const script = fileURLToPath(
  new URL('./report-route-test-heartbeat.mjs', import.meta.url),
)

const runReport = (jsonl?: string) => {
  const dir = mkdtempSync(join(tmpdir(), 'gp-api-route-heartbeat-report-'))
  try {
    const log = join(dir, 'heartbeat.jsonl')
    const summaryPath = join(dir, 'summary.md')
    if (jsonl !== undefined) writeFileSync(log, jsonl)

    const stdout = execFileSync(process.execPath, [script], {
      encoding: 'utf8',
      env: {
        ...process.env,
        GP_API_ROUTE_HEARTBEAT_LOG: log,
        GITHUB_STEP_SUMMARY: summaryPath,
      },
    })
    return { stdout, summary: readFileSync(summaryPath, 'utf8') }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

const measurement = (test: string, maxGapMs: number) => ({
  file: 'src/example.test.ts',
  test,
  requestCount: 0,
  maxGapMs,
  maxRouteGapMs: 0,
  routesAtMaxGap: [],
})

describe('report-route-test-heartbeat', () => {
  it.each([
    { name: 'missing', log: undefined },
    { name: 'empty', log: '' },
  ])('reports no measurements for a $name log', ({ log }) => {
    const { stdout, summary } = runReport(log)
    expect(summary).toContain('No heartbeat measurements were recorded')
    expect(stdout.trim()).toBe(summary.trim())
  })

  it('ignores a partial record and reports flagged gaps in descending order', () => {
    const smaller = measurement('reads in the background', 270)
    const larger = {
      ...measurement('reads ``` safely', 380),
      requestCount: 2,
      maxRouteGapMs: 340,
      routesAtMaxGap: ['GET /v1/example/:id'],
    }
    const { stdout, summary } = runReport(
      `${JSON.stringify(smaller)}\n${JSON.stringify(larger)}\n{"maxGapMs":`,
    )

    expect(summary).toContain('2 tests, 2 HTTP requests; 2 tests over budget.')
    expect(summary).toContain('p95 380.0 ms, worst 380.0 ms.')
    expect(summary).toContain(
      '```text\n' +
        '380.0 ms — src/example.test.ts — "reads \\u0060\\u0060\\u0060 safely" (340.0 ms overlapping GET /v1/example/:id)\n' +
        '270.0 ms — src/example.test.ts — "reads in the background" (no HTTP request observed)\n' +
        '```\n',
    )
    expect(stdout).toContain(
      `${JSON.stringify(larger)}\n${JSON.stringify(smaller)}\n`,
    )
  })

  it('excludes the worst outlier from p95 at 20 samples and leaves the exact budget unflagged', () => {
    const gaps = [...Array<number>(18).fill(15), 380, 250]
    const records = gaps.map((gap, index) =>
      JSON.stringify(measurement(`test ${index}`, gap)),
    )
    const { summary } = runReport(`${records.join('\n')}\n`)

    expect(summary).toContain('20 tests, 0 HTTP requests; 1 tests over budget.')
    expect(summary).toContain('p95 250.0 ms, worst 380.0 ms.')
    expect(summary).not.toContain('250.0 ms —')
  })
})
