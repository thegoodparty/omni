import { execFileSync, spawn } from 'node:child_process'
import { once } from 'node:events'
import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { availableParallelism, release, tmpdir } from 'node:os'
import { join } from 'node:path'
import { parseArgs } from 'node:util'

const usage = `Usage: node packages/gp-api/scripts/measure-route-test-heartbeat.mjs
  [--shard 1|2|3|4] [--pairs 2|4|6|8] [--plan]

Use a disposable, exclusive Linux runner with local Docker and no dev/prod
environment files. From a fresh checkout with the Node version in .nvmrc:
  npm ci
  npm run build -w packages/contracts
  npm run build -w packages/nest-common
  npm run generate -w packages/gp-api
  docker pull public.ecr.aws/docker/library/postgres:16-alpine
Leave both Vitest caches absent. Use only the checked-in test configuration.

Each shard gets an untimed primer, then 2 pairs per cache state by default.
Cold and warm refer to the on-disk module and test-ordering caches only;
Postgres is kept warm and no OS caches are flushed. The script emits JSONL:
paired test deltas, separate report timings, and one replay timing after the
last shard-1 arm. Test/advisory failures are recorded without a budget gate.
--plan prints the schedule without provisioning or running any tests.`

const { values } = parseArgs({
  options: {
    shard: { type: 'string' },
    pairs: { type: 'string', default: '2' },
    plan: { type: 'boolean' },
    help: { type: 'boolean' },
  },
})
if (values.help) {
  console.log(usage)
  process.exit(0)
}
if (values.shard !== undefined && !/^[1-4]$/.test(values.shard)) {
  throw new Error('--shard must be 1, 2, 3, or 4')
}
if (!/^[2468]$/.test(values.pairs)) {
  throw new Error('--pairs must be 2, 4, 6, or 8 to balance arm order')
}

const shards = values.shard ? [Number(values.shard)] : [1, 2, 3, 4]
const schedule = shards.flatMap((shard) =>
  Array.from({ length: Number(values.pairs) }, (_, index) => {
    const pair = index + 1
    const offFirst = (shard + pair) % 2 === 0
    const order = offFirst ? ['off', 'on'] : ['on', 'off']
    const caches = offFirst ? ['cold', 'warm'] : ['warm', 'cold']
    return caches.map((cache) => ({ shard, pair, cache, order }))
  }).flat(),
)
const emit = (event) => console.log(JSON.stringify(event))
if (values.plan) {
  emit({ type: 'plan', schedule })
  process.exit(0)
}
if (process.platform !== 'linux') {
  throw new Error('Timing runs require an exclusive Linux runner')
}

const root = new URL('../../../', import.meta.url)
const workspace = 'packages/gp-api'
const git = (args) =>
  execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim()
const sha = git(['rev-parse', 'HEAD'])
const verifyCheckout = () => {
  if (
    git(['rev-parse', 'HEAD']) !== sha ||
    git(['status', '-uno', '--porcelain'])
  ) {
    throw new Error('Keep the same clean checkout for all timing arms')
  }
}
verifyCheckout()
const inCheckout = (path) => new URL(path, root)
const nodeVersion = readFileSync(inCheckout('.nvmrc'), 'utf8').trim()
if (process.versions.node !== nodeVersion) {
  throw new Error(`Use Node ${nodeVersion} from .nvmrc`)
}
for (const base of ['', `${workspace}/`]) {
  for (const name of ['.env', '.env.local', '.env.test.local']) {
    if (existsSync(inCheckout(base + name))) {
      throw new Error('Use a clean test-only checkout without local env files')
    }
  }
}
for (const path of [
  'node_modules/vitest',
  `${workspace}/src/generated/route-types.ts`,
]) {
  if (!existsSync(inCheckout(path))) throw new Error(`Missing setup: ${path}`)
}

const caches = [
  `${workspace}/.vitest-fs-module-cache`,
  // Vitest persists test durations used by its sequencer under Vite's cache.
  `${workspace}/node_modules/.vite/vitest`,
].map(inCheckout)
if (caches.some(existsSync)) {
  throw new Error('Use a disposable checkout without preexisting Vitest caches')
}
execFileSync('touch', ['-c', '-t', '200001010000', 'patches'], { cwd: root })

const scratch = mkdtempSync(join(tmpdir(), 'gp-api-heartbeat-overhead-'))
const env = {
  PATH: process.env.PATH,
  HOME: scratch,
  CI: 'true',
  GITHUB_SHA: sha,
  AWS_EC2_METADATA_DISABLED: 'true',
  npm_config_offline: 'true',
}
const postgresImage = 'public.ecr.aws/docker/library/postgres:16-alpine'
let activeChild
let interrupted = false
const stop = () => {
  interrupted = true
  activeChild?.()
}
process.on('SIGINT', stop)
process.on('SIGTERM', stop)

const time = async (command, args, extraEnv = {}) => {
  if (interrupted) throw new Error('Timing run interrupted')
  const started = performance.now()
  const child = spawn(command, args, {
    cwd: root,
    env: { ...env, ...extraEnv },
    detached: true,
    stdio: 'ignore',
  })
  activeChild = () => {
    if (!child.pid) return
    try {
      process.kill(-child.pid, 'SIGKILL')
    } catch (error) {
      if (error.code !== 'ESRCH') throw error
    }
  }
  let timedOut = false
  const timer = setTimeout(() => {
    timedOut = true
    activeChild()
  }, 15 * 60_000)
  try {
    const [code, signal] = await once(child, 'close')
    if (interrupted) throw new Error('Timing run interrupted')
    return { wallMs: performance.now() - started, code, signal, timedOut }
  } finally {
    clearTimeout(timer)
    activeChild = undefined
  }
}

const test = (shard, log) =>
  time(
    'npm',
    ['run', 'test', '-w', workspace, '--', `--shard=${shard}/4`],
    log ? { GP_API_ROUTE_HEARTBEAT_LOG: log } : {},
  )
const clearCaches = () => {
  for (const cache of caches) rmSync(cache, { recursive: true, force: true })
}

try {
  const postgresImageId = execFileSync(
    'docker',
    ['image', 'inspect', '--format', '{{.Id}}', postgresImage],
    { cwd: root, env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] },
  ).trim()
  emit({
    type: 'runner',
    sha,
    nodeVersion,
    platform: process.platform,
    architecture: process.arch,
    kernel: release(),
    availableCpus: availableParallelism(),
    postgresImageId,
  })
  for (const shard of shards) {
    clearCaches()
    const primer = await test(shard)
    const populatedCaches = caches.every(existsSync)
    emit({ type: 'primer', shard, ...primer, populatedCaches })
    if (primer.code !== 0 || !populatedCaches) continue

    const warmCopies = caches.map((cache, index) => {
      const snapshot = join(scratch, `shard-${shard}-cache-${index}`)
      cpSync(cache, snapshot, { recursive: true, preserveTimestamps: true })
      return snapshot
    })
    for (const plan of schedule.filter((entry) => entry.shard === shard)) {
      const log = join(
        scratch,
        `heartbeat-${shard}-${plan.cache}-${plan.pair}.jsonl`,
      )
      const reportPath = `${log}.report.json`
      const tests = {}
      for (const arm of plan.order) {
        verifyCheckout()
        clearCaches()
        if (plan.cache === 'warm') {
          for (const [index, snapshot] of warmCopies.entries()) {
            cpSync(snapshot, caches[index], {
              recursive: true,
              preserveTimestamps: true,
            })
          }
        }
        tests[arm] = await test(shard, arm === 'on' ? log : undefined)
      }
      const report = await time(
        process.execPath,
        [`${workspace}/scripts/report-route-test-heartbeat.mjs`],
        {
          GP_API_ROUTE_HEARTBEAT_LOG: log,
          GP_API_ROUTE_HEARTBEAT_REPORT: reportPath,
          GP_API_ROUTE_HEARTBEAT_SHARD: `${shard}/4`,
          GP_API_ROUTE_HEARTBEAT_TEST_OUTCOME:
            tests.on.code === 0 ? 'success' : 'failure',
          GITHUB_STEP_SUMMARY: `${log}.summary.md`,
        },
      )
      const measurement =
        report.code === 0 && existsSync(reportPath)
          ? JSON.parse(readFileSync(reportPath, 'utf8'))
          : null
      const eligible =
        tests.on.code === 0 &&
        tests.off.code === 0 &&
        measurement?.measurementStatus === 'available'
      const deltaMs = eligible ? tests.on.wallMs - tests.off.wallMs : null
      emit({
        type: 'pair',
        ...plan,
        tests,
        report: {
          ...report,
          measurementStatus: measurement?.measurementStatus ?? 'missing',
          measured: measurement?.summary.measured ?? 0,
        },
        deltaMs,
        deltaPercent: eligible ? (100 * deltaMs) / tests.off.wallMs : null,
      })
    }
    if (shard === 1) {
      const replay = await time(
        process.execPath,
        [`${workspace}/scripts/event-loop-replay.mjs`],
        {
          EVENT_LOOP_REPLAY_REPORT: join(scratch, 'replay.json'),
          GITHUB_STEP_SUMMARY: join(scratch, 'replay-summary.md'),
        },
      )
      emit({ type: 'replay', shard, ...replay })
    }
  }
  verifyCheckout()
} finally {
  process.off('SIGINT', stop)
  process.off('SIGTERM', stop)
  clearCaches()
  rmSync(scratch, { recursive: true, force: true })
}
