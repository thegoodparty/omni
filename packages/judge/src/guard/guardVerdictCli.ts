import { appendFileSync, existsSync, readFileSync } from 'node:fs'
import { z } from 'zod'
import { classifyBaseChange, type BaseChange } from './baseDrift'
import { gitChangedPathsBetween } from './baseSkewCli'
import { CODE_MAP } from './codeMap'
import { resolveGuardVerdict, type SuiteVerdictRow } from './guardVerdict'
import { suiteDirectoriesFrom } from './reach'
import { worseSteps } from './resultMapping'

const EnvSchema = z.object({
  GUARD_SUITES: z.string().default(''),
  GUARD_VERDICTS_FILE: z.string().min(1),
  GUARD_EVAL_FILES_FILE: z.string().min(1),
  GUARD_PREVIEW_READY: z.string().optional(),
  GITHUB_OUTPUT: z.string().min(1),
  GITHUB_RUN_ID: z.string().optional(),
  GUARD_RESULTS_FILE: z.string().optional(),
  GUARD_RESULTS_UPLOADED: z.string().optional(),
})

const RowsSchema = z.array(
  z.object({
    suite: z.string(),
    label: z.string(),
    arms: z.object({
      base: z.array(z.string()),
      candidate: z.array(z.string()),
    }),
    possible: z.number().int().nonnegative().optional(),
    // Which side left pairs unjudged. Optional, so a file from a reporter
    // that predates it still reads.
    notJudgedBy: z
      .object({
        base: z.number().int().nonnegative(),
        candidate: z.number().int().nonnegative(),
        grader: z.number().int().nonnegative(),
        notRun: z.number().int().nonnegative(),
        // Open keys: a finish reason a newer AI SDK adds must not refuse the
        // file. The comment echoes only lowercase words. A value this cannot
        // read drops the counts, not the row: a refused row reads as a crash.
        graderLastTry: z
          .record(z.string(), z.number().int().nonnegative())
          .optional()
          .catch(undefined),
      })
      .optional(),
    // Why the invocation stopped, when it did. A plain object, so an unknown
    // field here is dropped rather than refusing the whole file: a row this
    // cannot read would read as a crash and hide every verdict in it.
    stopped: z
      .object({
        side: z.enum(['grader', 'suite']),
        caseId: z.string(),
        reason: z.string(),
      })
      .optional(),
  }),
)

const writeOutput = (path: string, key: string, value: string): void => {
  const delimiter = `ghadelim_${Math.random().toString(36).slice(2)}`
  appendFileSync(path, `${key}<<${delimiter}\n${value}\n${delimiter}\n`, 'utf8')
}

// Exported so a test reads a row the reporter actually writes, rather than a
// hand-built one that would pass with the field the schema drops.
export const parseRows = (text: string): SuiteVerdictRow[] | undefined => {
  const parsed = RowsSchema.safeParse(JSON.parse(text))
  return parsed.success ? parsed.data : undefined
}

const readRows = (path: string): SuiteVerdictRow[] | undefined => {
  if (!existsSync(path)) return undefined
  return parseRows(readFileSync(path, 'utf8'))
}

export const main = (): void => {
  const env = EnvSchema.parse(process.env)
  const requested = env.GUARD_SUITES.split(',').filter((s) => s.length > 0)
  const rows = readRows(env.GUARD_VERDICTS_FILE)
  const evalFiles = existsSync(env.GUARD_EVAL_FILES_FILE)
    ? readFileSync(env.GUARD_EVAL_FILES_FILE, 'utf8')
        .split('\n')
        .map((line) => line.trim())
        .filter((line) => line.length > 0)
    : []
  const ctx = {
    suiteDirectories: suiteDirectoriesFrom(evalFiles),
    codeMap: CODE_MAP,
  }
  const baseChanges = new Map<string, BaseChange>(
    (rows ?? []).map((row) => [
      row.suite,
      classifyBaseChange(row.suite, row.arms.base, gitChangedPathsBetween, ctx),
    ]),
  )
  const verdict = resolveGuardVerdict(
    requested,
    rows,
    env.GUARD_PREVIEW_READY !== 'false',
    baseChanges,
  )

  const fails = verdict.worseSuites.length > 0
  // The upload step is continue-on-error and ignores a missing file, so both
  // are read, as the comment's evidence line does.
  const resultsUploaded =
    env.GUARD_RESULTS_UPLOADED === 'true' &&
    env.GUARD_RESULTS_FILE !== undefined &&
    existsSync(env.GUARD_RESULTS_FILE)
  const note = fails
    ? `${verdict.note}\n\n${worseSteps(env.GITHUB_RUN_ID ?? '<id>', resultsUploaded)}`
    : verdict.note
  writeOutput(env.GITHUB_OUTPUT, 'outcome', verdict.outcome)
  writeOutput(env.GITHUB_OUTPUT, 'note', note)
  writeOutput(env.GITHUB_OUTPUT, 'fails', String(fails))

  console.log(
    `::notice::guard verdict: outcome=${verdict.outcome} fails=${fails}`,
  )
}

if (require.main === module) {
  try {
    main()
  } catch (err: unknown) {
    console.error(err)
    process.exit(1)
  }
}
