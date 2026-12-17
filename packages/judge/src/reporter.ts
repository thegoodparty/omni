import { appendFileSync, writeFileSync } from 'node:fs'
import type { Reporter, TestModule } from 'vitest/node'
import type { FailedTry } from './grade'
import type {
  NotJudgedAttempt,
  PairwiseArmVersions,
  PairwiseGrading,
} from './pairwise'
import type { SuiteVerdict } from './stats'

// A cell's text is run- or model-derived, and the table is rendered as markdown
// in a job summary and in a PR comment. Escaping the HTML entities alone leaves
// `@`, `#` and link syntax live, so an error message could notify a person or
// post a link under the bot's name. One pass over the characters, so an entity's
// own `#` is never escaped again.
const CELL_ENTITIES: Record<string, string> = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '|': '&#124;',
  '`': '&#96;',
  '[': '&#91;',
  ']': '&#93;',
  '#': '&#35;',
  '@': '&#64;',
  '\n': ' ',
  '\r': '',
}

const escapeCell = (value: string) =>
  [...value]
    .map((char) => CELL_ENTITIES[char] ?? char)
    .join('')
    // Schemes and bare `www.` hosts are autolinked without any markdown, so
    // break both. No entity contains a slash or a dot, so this is safe.
    .replaceAll('//', '&#47;&#47;')
    .replace(/www\./gi, (match) => `${match.slice(0, 3)}&#46;`)

const shorten = (value: string, limit = 300) =>
  value.length > limit ? `${value.slice(0, limit)}…` : value

type SuiteMeta = {
  pairwiseVerdict?: SuiteVerdict
  pairwiseNotJudged?: NotJudgedAttempt[]
  pairwiseArms?: PairwiseArmVersions
  pairwiseVoid?: boolean
}

export const VOID_LABEL = 'VOID'

const NO_ARMS: PairwiseArmVersions = { base: [], candidate: [] }

const shortCommits = (commits: readonly string[]): string =>
  commits.length > 0
    ? commits.map((commit) => escapeCell(commit.slice(0, 7))).join(' → ')
    : 'not read'

export type NotJudgedBy = {
  // Attempts on which that arm produced no usable output.
  base: number
  candidate: number
  // Attempts both arms answered that the grader could not grade.
  grader: number
  // How the grader's last try ended on each pair it could not grade, counted:
  // the AI SDK's finish reason (`length` is the output cap), `rate limited`, or
  // `other error` when the call threw an error that is never retried.
  graderLastTry: Record<string, number>
}

const lastTryEnding = (failedTries: readonly FailedTry[] | undefined) => {
  const last = failedTries?.at(-1)
  if (last === undefined) return 'other error'
  if (last.failure === 'rate_limited') return 'rate limited'
  return last.finishReason ?? 'no finish reason'
}

export const countNotJudged = (
  attempts: readonly NotJudgedAttempt[],
): NotJudgedBy => {
  const pairs = (side?: NotJudgedAttempt['side']) =>
    new Set(
      attempts
        .filter((attempt) => side === undefined || attempt.side === side)
        .map(({ caseId, attempt }) => JSON.stringify([caseId, attempt])),
    ).size
  const graderLastTry: Record<string, number> = {}
  const counted = new Set<string>()
  for (const attempt of attempts) {
    if (attempt.side !== 'grader') continue
    const key = JSON.stringify([attempt.caseId, attempt.attempt])
    if (counted.has(key)) continue
    counted.add(key)
    const ending = lastTryEnding(attempt.failedTries)
    graderLastTry[ending] = (graderLastTry[ending] ?? 0) + 1
  }
  return {
    base: pairs('base'),
    candidate: pairs('candidate'),
    grader: pairs('grader'),
    graderLastTry,
  }
}

export const renderPairwiseVerdicts = (
  modules: ReadonlyArray<TestModule>,
): string => {
  const rows: string[] = []
  const changeRows: string[] = []
  const caseRows: string[] = []
  const notJudgedRows: string[] = []
  const armRows: string[] = []
  const causeRows: string[] = []
  let anyVoid = false
  for (const module of modules) {
    for (const suite of module.children.allSuites()) {
      const { pairwiseVerdict, pairwiseNotJudged, pairwiseArms, pairwiseVoid } =
        suite.meta() as SuiteMeta
      const attempts = pairwiseNotJudged ?? []
      for (const { caseId, attempt, side, runs, error } of attempts)
        notJudgedRows.push(
          [
            escapeCell(suite.fullName),
            escapeCell(caseId),
            attempt,
            side,
            runs.length
              ? escapeCell(
                  runs
                    .map(({ runId, status }) => `${runId} (${status})`)
                    .join(', '),
                )
              : 'none',
            escapeCell(shorten(error)),
          ].join(' | '),
        )
      if (!pairwiseVerdict) continue
      const { confirmed, cases, judged, notJudged } = pairwiseVerdict
      if (notJudged > 0) {
        const by = countNotJudged(attempts)
        causeRows.push(
          [
            escapeCell(suite.fullName),
            by.base,
            by.candidate,
            by.grader,
          ].join(' | '),
        )
      }
      const label = pairwiseVoid ? VOID_LABEL : pairwiseVerdict.label
      if (pairwiseVoid) anyVoid = true
      const arms = pairwiseArms ?? NO_ARMS
      armRows.push(
        [
          escapeCell(suite.fullName),
          shortCommits(arms.base),
          shortCommits(arms.candidate),
        ].join(' | '),
      )
      const regressions = confirmed.filter(
        ({ direction }) => direction === 'worse',
      ).length
      const improvements = confirmed.length - regressions
      const ties = cases.reduce(
        (total, tally) =>
          total + tally.ties + (tally.recheck?.second?.ties ?? 0),
        0,
      )
      rows.push(
        [
          escapeCell(suite.fullName),
          label,
          judged,
          notJudged,
          regressions,
          improvements,
          ties,
        ].join(' | '),
      )
      for (const change of confirmed)
        changeRows.push(
          [
            escapeCell(suite.fullName),
            escapeCell(change.caseId),
            change.direction === 'worse' ? 'regression' : 'improvement',
            // A confirmed regression has been through the re-check, so it was
            // read over both passes; an improvement in all of pass 1 alone.
            `${change.attempts.length} of ${change.direction === 'worse' ? 2 * 3 : 3}`,
            escapeCell(
              shorten(
                change.attempts
                  .map(({ reason }) => reason)
                  .filter((line) => line.length > 0)
                  .join(' / '),
              ),
            ),
          ].join(' | '),
        )
      for (const tally of cases)
        caseRows.push(
          [
            escapeCell(suite.fullName),
            escapeCell(tally.caseId),
            tally.verdict,
            tally.judged,
            tally.notJudged,
            tally.ties,
            tally.recheck === undefined
              ? 'not needed'
              : tally.recheck.outcome === 'confirmed'
                ? 'confirmed'
                : tally.recheck.outcome === 'not_repeated'
                  ? 'not repeated'
                  : tally.recheck.reason === 'over_cap'
                    ? 'did not run: over the re-check cap'
                    : 'did not run',
            tally.confirmed.length
              ? escapeCell(
                  tally.confirmed
                    .map(({ direction }) =>
                      direction === 'worse' ? 'regression' : 'improvement',
                    )
                    .join(', '),
                )
              : 'none',
          ].join(' | '),
        )
    }
  }
  if (!rows.length) return ''
  return [
    '',
    '## Pairwise eval verdicts',
    '',
    '| Suite | Verdict | Judged pairs | Not judged | Confirmed regressions | Confirmed improvements | Ties |',
    '| --- | --- | ---: | ---: | ---: | ---: | ---: |',
    ...rows.sort().map((row) => `| ${row} |`),
    '',
    ...(anyVoid
      ? [
          'VOID: the candidate arm changed while the suite ran, so its pairs compare more than one candidate.',
          '',
        ]
      : []),
    ...(causeRows.length
      ? [
          '### Why pairs were not judged',
          '',
          'A base or candidate that failed to answer is about that build: on a PR, the candidate is its preview and the base is dev. A grader that failed to grade, after its retries, is about the judge and says nothing about either build. Each error is in **Not judged attempts**.',
          '',
          '| Suite | Base failed to answer | Candidate failed to answer | Judge failed to grade |',
          '| --- | ---: | ---: | ---: |',
          ...causeRows.sort().map((row) => `| ${row} |`),
          '',
        ]
      : []),
    '### Arm versions',
    '',
    'The commit each arm served at the start and end of the run.',
    '',
    '| Suite | Base | Candidate |',
    '| --- | --- | --- |',
    ...armRows.sort().map((row) => `| ${row} |`),
    '',
    ...(changeRows.length
      ? [
          '### Confirmed changes',
          '',
          'A change is confirmed when the grader reads the same preference in attempts of one case: at least two of three for a regression, all three of the first pass for an improvement. A regression must then repeat on a re-check of that case, with at least five of the six attempts reading it worse and none reading it better.',
          '',
          '| Suite | Case | Direction | Attempts | Evidence |',
          '| --- | --- | --- | --- | --- |',
          ...changeRows.map((row) => `| ${row} |`),
          '',
        ]
      : []),
    ...(caseRows.length
      ? [
          '### Cases',
          '',
          '| Suite | Case | Verdict | Judged | Not judged | Ties | Re-check | Confirmed |',
          '| --- | --- | --- | ---: | ---: | ---: | --- | --- |',
          ...caseRows.map((row) => `| ${row} |`),
          '',
        ]
      : []),
    ...(notJudgedRows.length
      ? [
          '## Not judged attempts',
          '',
          '| Suite | Case | Attempt | Failed at | Runs | Error |',
          '| --- | --- | ---: | --- | --- | --- |',
          ...notJudgedRows.map((row) => `| ${row} |`),
          '',
        ]
      : []),
  ].join('\n')
}

export type PairwiseCaseResult = {
  case: string
  attempts: PairwiseGrading[]
}

export type PairwiseSuiteResult = {
  suite: string
  // The verdict's label, or VOID when the runner voided the suite.
  label: string
  arms: PairwiseArmVersions
  verdict: SuiteVerdict
  cases: PairwiseCaseResult[]
  notJudged: NotJudgedAttempt[]
  notJudgedBy: NotJudgedBy
}

const readAttempts = (test: {
  annotations: () => ReadonlyArray<{ type: string; message: string }>
}): PairwiseGrading[] => {
  const decisions: PairwiseGrading[] = []
  for (const { type, message } of test.annotations()) {
    if (type !== 'pairwise-decision') continue
    try {
      decisions.push(JSON.parse(message) as PairwiseGrading)
    } catch {
      // A run can hand the reporter an annotation it cannot parse; a report
      // that threw would lose the whole run's results.
    }
  }
  return decisions.sort((left, right) => left.attempt - right.attempt)
}

export const collectPairwiseResults = (
  modules: ReadonlyArray<TestModule>,
): PairwiseSuiteResult[] => {
  const results: PairwiseSuiteResult[] = []
  for (const module of modules)
    for (const suite of module.children.allSuites()) {
      const { pairwiseVerdict, pairwiseNotJudged, pairwiseArms, pairwiseVoid } =
        suite.meta() as SuiteMeta
      if (!pairwiseVerdict) continue
      const notJudged = pairwiseNotJudged ?? []
      results.push({
        suite: suite.fullName,
        label: pairwiseVoid ? VOID_LABEL : pairwiseVerdict.label,
        arms: pairwiseArms ?? NO_ARMS,
        verdict: pairwiseVerdict,
        cases: [...suite.children.allTests()].map((test) => ({
          case: test.name,
          attempts: readAttempts(test),
        })),
        notJudged,
        notJudgedBy: countNotJudged(notJudged),
      })
    }
  return results.sort((left, right) => left.suite.localeCompare(right.suite))
}

export default class PairwiseReporter implements Reporter {
  onTestRunEnd: NonNullable<Reporter['onTestRunEnd']> = (modules) => {
    const resultsFile = process.env.JUDGE_RESULTS_FILE
    if (resultsFile)
      writeFileSync(
        resultsFile,
        `${JSON.stringify(collectPairwiseResults(modules), null, 2)}\n`,
      )
    const table = renderPairwiseVerdicts(modules)
    if (!table) return
    process.stdout.write(table)
    const summary = process.env.GITHUB_STEP_SUMMARY
    if (summary) appendFileSync(summary, table)
    const tableFile = process.env.JUDGE_TABLE_FILE
    if (tableFile) writeFileSync(tableFile, table)
  }
}
