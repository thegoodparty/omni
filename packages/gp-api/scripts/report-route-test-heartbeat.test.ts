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
    const reportPath = join(dir, 'report.json')
    if (jsonl !== undefined) writeFileSync(log, jsonl)

    const stdout = execFileSync(process.execPath, [script], {
      encoding: 'utf8',
      env: {
        ...process.env,
        GP_API_ROUTE_HEARTBEAT_LOG: log,
        GP_API_ROUTE_HEARTBEAT_REPORT: reportPath,
        GP_API_ROUTE_HEARTBEAT_SHARD: '2/4',
        GP_API_ROUTE_HEARTBEAT_TEST_OUTCOME: 'failure',
        GITHUB_SHA: 'abc123'.repeat(6) + 'a123',
        GITHUB_RUN_ID: '12345',
        GITHUB_RUN_ATTEMPT: '2',
        GITHUB_STEP_SUMMARY: summaryPath,
      },
    })
    return {
      stdout,
      summary: readFileSync(summaryPath, 'utf8'),
      reportText: readFileSync(reportPath, 'utf8'),
    }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

const measurement = (index: number, durationMs: number) => ({
  file: 'src/example.test.ts',
  testId: `-28049105_1_${index}`,
  elapsedMs: durationMs + 10,
  requestCount: 0,
  jobCount: 0,
  tickCount: 1,
  worstGap: {
    startMs: 10,
    durationMs,
    kind: 'tick',
    routes: [],
    jobs: [],
    threadCpuMs: null,
    gc: null,
  },
})

describe('report-route-test-heartbeat', () => {
  it.each([
    { name: 'missing', log: undefined },
    { name: 'empty', log: '' },
  ])('retains diagnostics for a $name log', ({ name, log }) => {
    const { stdout, summary, reportText } = runReport(log)
    expect(summary).toContain('No heartbeat measurements were recorded')
    expect(summary).toContain('Test step: failure.')
    expect(stdout.trim()).toBe(summary.trim())
    expect(JSON.parse(reportText)).toMatchObject({
      schemaVersion: 1,
      thresholdMs: 250,
      measurementStatus: 'missing',
      diagnostics: { input: name },
      summary: { measured: 0, p95GapMs: null, worstGapMs: null },
      run: {
        shard: '2/4',
        testOutcome: 'failure',
        sha: 'abc123'.repeat(6) + 'a123',
        runId: '12345',
        runAttempt: '2',
        nodeVersion: process.version,
        platform: process.platform,
        architecture: process.arch,
      },
      tests: [],
    })
  })

  it('keeps valid records and strips data outside the report schema', () => {
    const larger = measurement(0, 380)
    const flagged = {
      ...larger,
      test: 'reads https://private-account.test/?token=private-token',
      fullTestName: 'handles private-parameter',
      requestCount: 2,
      jobCount: 1,
      jobId: 'private-id',
      request: { headers: { authorization: 'private-token' } },
      worstGap: {
        ...larger.worstGap,
        routes: [
          {
            name: 'GET /v1/example/export_:id',
            count: 2,
            maxOverlapMs: 340,
            url: 'private-url',
          },
        ],
        jobs: [
          {
            name: 'generateReport',
            count: 1,
            maxOverlapMs: 280,
            data: 'private-job-payload',
          },
        ],
        threadCpuMs: 44,
        gc: { count: 2, overlapMs: 8, details: 'private-gc-detail' },
      },
    }
    const unflagged = measurement(1, 12)
    const zeroGap = {
      ...measurement(2, 0),
      elapsedMs: 0,
      tickCount: 0,
      worstGap: null,
    }
    const rawUrl = {
      ...flagged,
      worstGap: {
        ...flagged.worstGap,
        routes: [
          {
            name: 'GET /example/42?private-query',
            count: 1,
            maxOverlapMs: 340,
          },
        ],
      },
    }
    const { stdout, summary, reportText } = runReport(
      [
        JSON.stringify(unflagged),
        JSON.stringify(flagged),
        JSON.stringify(zeroGap),
        JSON.stringify(rawUrl),
        JSON.stringify({ ...larger, testId: 'private-value' }),
        'private-malformed-record',
        '{"worstGap":"private-truncated',
      ].join('\n'),
    )

    expect(summary).toContain('2 tests measured, 2 HTTP requests,')
    expect(summary).toContain('1 job handler calls; 1 tests over budget.')
    expect(summary).toContain('p95 380.0 ms, worst 380.0 ms.')
    expect(summary).toContain('overlap does not establish cause')
    expect(summary).toContain('src/example.test.ts — test -28049105_1_0')
    expect(summary).toContain(
      'tick at +10.0 ms; HTTP: GET /v1/example/export_:id ×2 (max 340.0 ms); ' +
        'jobs: generateReport ×1 (max 280.0 ms); 390.0 ms elapsed',
    )
    expect(stdout + reportText).not.toContain('private-')
    expect(JSON.parse(reportText)).toMatchObject({
      measurementStatus: 'incomplete',
      diagnostics: {
        input: 'present',
        malformedRecords: 3,
        truncatedRecords: 1,
        zeroTickSamples: 1,
        zeroGapSamples: 1,
      },
      summary: { samples: 3, measured: 2, flagged: 1, requests: 2, jobs: 1 },
      tests: [
        {
          testId: flagged.testId,
          elapsedMs: 390,
          flagged: true,
          worstGap: { threadCpuMs: 44, gc: { count: 2, overlapMs: 8 } },
        },
        { ...unflagged, flagged: false },
        { ...zeroGap, flagged: false },
      ],
    })
  })

  it('keeps the exact threshold unflagged and uses nearest-rank p95', () => {
    const gaps = [...Array<number>(18).fill(15), 380, 250]
    const records = gaps.map((gap, index) =>
      JSON.stringify(measurement(index, gap)),
    )
    const { summary, reportText } = runReport(records.join('\n'))

    expect(summary).toContain('p95 250.0 ms, worst 380.0 ms.')
    expect(summary).not.toContain('250.0 ms —')
    expect(JSON.parse(reportText)).toMatchObject({
      measurementStatus: 'available',
      summary: { samples: 20, flagged: 1, p95GapMs: 250, worstGapMs: 380 },
    })
  })
})
