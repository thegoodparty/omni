import { execFileSync, spawn } from 'node:child_process'
import {
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  readFileSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { parseArgs } from 'node:util'
import { z } from 'zod'
import { readArmCommit, UNREADABLE } from '../armVersion'
import { planForBaseSkew } from '../guard/baseDrift'
import { gitChangedPathsBetween } from '../guard/baseSkewCli'
import { CODE_MAP } from '../guard/codeMap'
import { suiteDirectoriesFrom } from '../guard/reach'
import { ATTEMPTS_PER_PASS } from '../stats'
import {
  caseReport,
  REQUIRED_RUNS,
  renderMarkdown,
  shouldRunAgain,
  stabilityReport,
  VerdictRowSchema,
  whyNotCounted,
  type ArmsAgree,
  type CaseReport,
  type StabilityRun,
} from './stability'

const REPO_ROOT = path.resolve(__dirname, '../../../..')
const GP_API = path.join(REPO_ROOT, 'packages/gp-api')

const EnvSchema = z.object({
  JUDGE_BASE_URL: z.string().url(),
  JUDGE_CANDIDATE_URL: z.string().url(),
  JUDGE_MODEL: z.string().min(1),
  CLERK_SECRET_KEY: z.string().min(1),
})

const ArgsSchema = z.object({
  suite: z.string().regex(/^[A-Za-z0-9_-]+$/),
  caseIds: z.array(z.string().regex(/^[A-Za-z0-9_-]+$/)).min(1),
  runs: z.coerce.number().int().min(1),
  out: z.string().min(1),
  replies: z.boolean(),
})

const ChangeSchema = z.object({
  criterion: z.string(),
  direction: z.enum(['better', 'worse']),
  attempts: z.array(
    z.object({ attempt: z.number(), evidence: z.array(z.string()) }),
  ),
})

// Only what this check reads of the reporter's results file.
const ResultsSchema = z.array(
  z.object({
    suite: z.string(),
    verdict: z.object({
      confirmed: z.array(ChangeSchema),
      possible: z.array(ChangeSchema).optional(),
      possibleImprovements: z.array(ChangeSchema).optional(),
      cases: z.array(z.object({ caseId: z.string() })),
    }),
    notJudged: z.array(
      z.object({
        caseId: z.string(),
        attempt: z.number(),
        side: z.string(),
        error: z.string(),
      }),
    ),
  }),
)

const shorten = (text: string, limit: number): string =>
  text.length > limit ? `${text.slice(0, limit)}…` : text

const readJson = <T>(file: string, schema: z.ZodType<T>): T | undefined => {
  if (!existsSync(file)) return undefined
  try {
    const parsed = schema.safeParse(JSON.parse(readFileSync(file, 'utf8')))
    return parsed.success ? parsed.data : undefined
  } catch {
    return undefined
  }
}

const git = (args: readonly string[]): string =>
  execFileSync('git', args, { cwd: REPO_ROOT, encoding: 'utf8' }).trim()

const findEvalFile = (suite: string): string => {
  const matches = git(['ls-files', '--', 'packages/gp-api/src/*.eval.ts'])
    .split('\n')
    .filter((file) => path.posix.basename(file) === `${suite}.eval.ts`)
  if (matches.length !== 1)
    throw new Error(`Expected one ${suite}.eval.ts, found ${matches.length}`)
  const file = matches[0]!
  if (
    !readFileSync(path.join(REPO_ROOT, file), 'utf8').includes(
      'definePairwiseAgentEvalSuite',
    )
  )
    throw new Error(`${file} is not a pairwise suite`)
  return file
}

const runEval = (
  args: readonly string[],
  env: NodeJS.ProcessEnv,
  logFile: string,
): Promise<number> =>
  new Promise((resolve, reject) => {
    const log = openSync(logFile, 'w')
    const child = spawn('npm', ['run', 'eval', '--', ...args], {
      cwd: GP_API,
      env,
      stdio: ['ignore', log, log],
    })
    child.on('error', (error) => {
      closeSync(log)
      reject(error)
    })
    child.on('close', (code) => {
      closeSync(log)
      resolve(code ?? 1)
    })
  })

const graderReasons = (
  result: z.infer<typeof ResultsSchema>[number] | undefined,
): string[] => {
  if (result === undefined) return []
  const line = (
    kind: string,
    { criterion, attempts }: z.infer<typeof ChangeSchema>,
  ) =>
    shorten(
      `${kind} on ${criterion}, attempts ${attempts.map(({ attempt }) => attempt).join(', ')}: ` +
        attempts
          .flatMap(({ evidence }) => evidence.filter((e) => e.length > 0))
          .join(' / '),
      600,
    )
  return [
    ...result.verdict.confirmed.map((change) =>
      line(change.direction === 'worse' ? 'Regression' : 'Improvement', change),
    ),
    ...(result.verdict.possible ?? []).map((change) =>
      line('Possible regression', change),
    ),
    ...(result.verdict.possibleImprovements ?? []).map((change) =>
      line('Possible improvement', change),
    ),
  ]
}

const main = async (): Promise<number> => {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      runs: { type: 'string', default: String(REQUIRED_RUNS) },
      out: {
        type: 'string',
        default: path.join(
          tmpdir(),
          `case-stability-${new Date().toISOString().replace(/[:.]/g, '-')}`,
        ),
      },
      replies: { type: 'boolean', default: false },
    },
  })
  const parsedArgs = ArgsSchema.safeParse({
    suite: positionals[0],
    caseIds: positionals.slice(1),
    runs: values.runs,
    out: values.out,
    replies: values.replies,
  })
  if (!parsedArgs.success) {
    console.error(
      'Usage: npm run eval:stability -w packages/judge -- <suite stem> ' +
        '<case id> [<case id>...] [--runs 10] [--out <dir>] [--replies]',
    )
    return 2
  }
  const parsedEnv = EnvSchema.safeParse(process.env)
  if (!parsedEnv.success) {
    console.error(
      'Set JUDGE_BASE_URL, JUDGE_CANDIDATE_URL, JUDGE_MODEL (plus its ' +
        "provider's key) and CLERK_SECRET_KEY.",
    )
    return 2
  }
  const { suite, caseIds, runs: required, replies } = parsedArgs.data
  const out = path.resolve(parsedArgs.data.out)
  const { JUDGE_BASE_URL: baseUrl, JUDGE_CANDIDATE_URL: candidateUrl } =
    parsedEnv.data
  const evalFile = findEvalFile(suite)
  const source = readFileSync(path.join(REPO_ROOT, evalFile), 'utf8')
  const skewContext = {
    suiteDirectories: suiteDirectoriesFrom([evalFile]),
    codeMap: CODE_MAP,
  }

  // CI runs dev against itself: the case is in the eval file this checkout
  // runs, so neither arm needs the change's code. Two commits from one server
  // mean it deployed between readings, never two builds side by side.
  const oneServer =
    baseUrl.replace(/\/+$/, '') === candidateUrl.replace(/\/+$/, '')

  // Between two servers, the base check the guard runs, on the two commits
  // the arms actually serve. A case-scout change touches only `*.eval.ts`,
  // which reaches no suite, so a path that does is code the arms really run
  // differently.
  const agreement = new Map<string, ArmsAgree>()
  const armsAgree = (base: string, candidate: string): ArmsAgree => {
    if (base === candidate) return 'same'
    if (oneServer) return 'differs'
    const key = `${base} ${candidate}`
    const known = agreement.get(key)
    if (known !== undefined) return known
    const paths = gitChangedPathsBetween(base, candidate)
    const plan = planForBaseSkew([suite], paths, skewContext)
    const answer: ArmsAgree =
      paths === undefined
        ? 'unknown'
        : plan.skipped.length > 0 || plan.cautioned.length > 0
          ? 'differs'
          : 'same'
    agreement.set(key, answer)
    return answer
  }

  mkdirSync(out, { recursive: true })
  console.log(`Writing results to ${out}`)
  const reports: CaseReport[] = []
  const writeSummary = (current?: CaseReport) => {
    const report = stabilityReport(
      current === undefined ? reports : [...reports, current],
      required,
    )
    writeFileSync(
      path.join(out, 'summary.json'),
      `${JSON.stringify(report, null, 2)}\n`,
    )
    writeFileSync(path.join(out, 'summary.md'), renderMarkdown(report))
    return report
  }

  for (const caseId of caseIds) {
    const dir = path.join(out, suite, caseId)
    mkdirSync(dir, { recursive: true })
    const runs: StabilityRun[] = []
    let stopped: string | undefined
    // Vitest matches `-t` against a test's fullTestName, its describe and
    // test names joined by ` > ` (createTaskName), so anchoring
    // `^<suite> > <case id>$` picks this case alone. A second case with the
    // same id would run too, so that is refused before anything is spent.
    // Ids and stems are checked to `[A-Za-z0-9_-]`, so neither needs
    // escaping in a pattern.
    const named = source.match(new RegExp(`\\bid:\\s*(['"])${caseId}\\1`, 'g'))
    if (named?.length !== 1)
      stopped = `${evalFile} names this case id ${named?.length ?? 0} times, not once`

    while (stopped === undefined && shouldRunAgain(runs, required)) {
      const n = runs.length + 1
      const [baseNow, candidateNow] = await Promise.all([
        readArmCommit(baseUrl),
        readArmCommit(candidateUrl),
      ])
      if (baseNow === undefined || candidateNow === undefined) {
        stopped = 'an arm did not report its commit on /v1/version'
        break
      }
      const before = armsAgree(baseNow, candidateNow)
      if (!oneServer && before !== 'same') {
        stopped =
          before === 'differs'
            ? `the base (${baseNow.slice(0, 7)}) and candidate ` +
              `(${candidateNow.slice(0, 7)}) differ in code this suite ` +
              'reaches; update the branch or wait for dev to deploy main'
            : 'git could not compare the base and candidate commits'
        break
      }

      const stem = `run-${String(n).padStart(2, '0')}`
      const verdictsFile = path.join(dir, `${stem}.verdicts.json`)
      const resultsFile = path.join(dir, `${stem}.results.json`)
      // The judge's reporter appends its table to the step summary and the
      // table file when they are set; this check writes its own summary.
      const env: NodeJS.ProcessEnv = {
        ...process.env,
        JUDGE_REQUIRE_PAIRWISE: 'true',
        JUDGE_VERDICTS_FILE: verdictsFile,
        JUDGE_RESULTS_FILE: resultsFile,
      }
      delete env.GITHUB_STEP_SUMMARY
      delete env.JUDGE_TABLE_FILE
      // A reply can carry individual voter records (query_people_data reads
      // names, addresses and phones), so only a run that asks writes them, and
      // the CI workflow, whose artifact is public, never asks.
      if (replies) env.JUDGE_REPLIES_FILE = path.join(dir, `${stem}.replies.md`)
      else delete env.JUDGE_REPLIES_FILE
      const code = await runEval(
        [
          path.posix.relative('packages/gp-api', evalFile),
          '-t',
          `^${suite} > ${caseId}$`,
          '--reporter=default',
          '--reporter=../judge/src/reporter.ts',
        ],
        env,
        path.join(dir, `${stem}.log`),
      )

      const rows = readJson(verdictsFile, z.array(VerdictRowSchema))
      const results = readJson(resultsFile, ResultsSchema)
      const row = rows?.find((candidate) => candidate.suite === suite)
      const result = results?.find((candidate) => candidate.suite === suite)
      if (rows !== undefined && row === undefined) {
        stopped = `the run judged no suite named ${suite}; see ${stem}.log`
      }
      const ranCases = result?.verdict.cases.map((tally) => tally.caseId) ?? []
      if (ranCases.some((id) => id !== caseId)) {
        stopped = `the filter ran other cases too (${ranCases.join(', ')})`
      }
      const runBase = (row?.arms.base ?? []).filter((c) => c !== UNREADABLE)
      const runCandidate = (row?.arms.candidate ?? []).filter(
        (c) => c !== UNREADABLE,
      )
      // Only a run whose arms each held still can be compared; one that moved
      // is already not counted, for that reason.
      const steady = runBase.length === 1 && runCandidate.length === 1
      const agree: ArmsAgree = steady
        ? armsAgree(runBase[0]!, runCandidate[0]!)
        : 'unknown'
      const note = whyNotCounted({
        row,
        caseRan: ranCases.length === 1 && ranCases[0] === caseId,
        armsAgree: agree,
      })
      const firstMiss = result?.notJudged.find(
        (missed) => missed.caseId === caseId,
      )
      const thisRun: StabilityRun = {
        run: n,
        label: row?.label ?? null,
        possible: row?.possible ?? 0,
        possibleImprovements: result?.verdict.possibleImprovements?.length ?? 0,
        counted: note === undefined,
        note:
          note === undefined
            ? undefined
            : row === undefined
              ? `${note} (vitest exited ${code}; see ${stem}.log)`
              : firstMiss === undefined
                ? note
                : shorten(
                    `${note}: ${firstMiss.side} attempt ${firstMiss.attempt}: ${firstMiss.error}`,
                    300,
                  ),
        base: row?.arms.base ?? [],
        candidate: row?.arms.candidate ?? [],
        reasons: note === undefined ? graderReasons(result) : [],
        improvements:
          note === undefined
            ? (result?.verdict.confirmed ?? [])
                .filter(({ direction }) => direction === 'better')
                .map(({ criterion, attempts }) => ({
                  criterion,
                  pairs: attempts.filter(
                    ({ attempt }) => attempt <= ATTEMPTS_PER_PASS,
                  ).length,
                }))
            : [],
      }
      runs.push(thisRun)
      const counted = runs.filter((r) => r.counted).length
      console.log(
        `${suite} > ${caseId} run ${n}: ${thisRun.label ?? 'no verdict'}` +
          (thisRun.possible > 0 ? ` (${thisRun.possible} possible)` : '') +
          (thisRun.possibleImprovements > 0
            ? ` (${thisRun.possibleImprovements} possible improvement(s))`
            : '') +
          (thisRun.counted
            ? `, counted (${counted} of ${required})`
            : `, not counted: ${thisRun.note}`),
      )
      if (!oneServer && steady && agree === 'differs' && stopped === undefined)
        stopped =
          'the base and candidate served code that differs where this suite reaches'
      writeSummary(caseReport({ suite, caseId, runs, required, stopped }))
    }
    reports.push(caseReport({ suite, caseId, runs, required, stopped }))
    writeSummary()
  }

  const report = writeSummary()
  console.log(renderMarkdown(report))
  console.log(`Results, logs and summary: ${out}`)
  return report.passed ? 0 : 1
}

if (require.main === module) {
  main().then(
    (code) => process.exit(code),
    (error: unknown) => {
      console.error(error)
      process.exit(2)
    },
  )
}
