import { appendFileSync, writeFileSync } from 'node:fs'
import type { Reporter, TestModule } from 'vitest/node'
import type {
  PairwiseArmVersions,
  PairwiseGrading,
  SuiteVerdict,
} from './pairwise'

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
  pairwiseArms?: PairwiseArmVersions
  pairwiseVoid?: boolean
}

export const VOID_LABEL = 'VOID'

const NO_ARMS: PairwiseArmVersions = { base: [], candidate: [] }

export const renderPairwiseVerdicts = (
  modules: ReadonlyArray<TestModule>,
): string => {
  const rows: string[] = []
  const changeRows: string[] = []
  const caseRows: string[] = []
  let anyVoid = false
  for (const module of modules) {
    for (const suite of module.children.allSuites()) {
      const { pairwiseVerdict, pairwiseVoid } = suite.meta() as SuiteMeta
      if (!pairwiseVerdict) continue
      const { confirmed, cases, judged } = pairwiseVerdict
      const label = pairwiseVoid ? VOID_LABEL : pairwiseVerdict.label
      if (pairwiseVoid) anyVoid = true
      const regressions = confirmed.filter(
        ({ direction }) => direction === 'worse',
      ).length
      const improvements = confirmed.length - regressions
      rows.push(
        [
          escapeCell(suite.fullName),
          label,
          judged,
          regressions,
          improvements,
        ].join(' | '),
      )
      for (const change of confirmed)
        changeRows.push(
          [
            escapeCell(suite.fullName),
            escapeCell(change.caseId),
            change.direction === 'worse' ? 'regression' : 'improvement',
            escapeCell(shorten(change.reason)),
          ].join(' | '),
        )
      for (const tally of cases)
        caseRows.push(
          [
            escapeCell(suite.fullName),
            escapeCell(tally.caseId),
            tally.verdict,
            tally.reason.length > 0
              ? escapeCell(shorten(tally.reason))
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
    '| Suite | Verdict | Judged cases | Confirmed regressions | Confirmed improvements |',
    '| --- | --- | ---: | ---: | ---: |',
    ...rows.sort().map((row) => `| ${row} |`),
    '',
    ...(anyVoid
      ? [
          'VOID: the candidate arm changed while the suite ran, so its pairs compare more than one candidate.',
          '',
        ]
      : []),
    ...(changeRows.length
      ? [
          '### Confirmed changes',
          '',
          "One judge call reads a case's three runs on each arm and answers one preference: a regression makes the case WORSE, an improvement BETTER, and a tie NO DIFFERENCE FOUND.",
          '',
          '| Suite | Case | Direction | Evidence |',
          '| --- | --- | --- | --- |',
          ...changeRows.map((row) => `| ${row} |`),
          '',
        ]
      : []),
    ...(caseRows.length
      ? [
          '### Cases',
          '',
          '| Suite | Case | Verdict | Reason |',
          '| --- | --- | --- | --- |',
          ...caseRows.map((row) => `| ${row} |`),
          '',
        ]
      : []),
  ].join('\n')
}

export type PairwiseCaseResult = {
  case: string
  // The case's one judgment.
  grading?: PairwiseGrading
}

export type PairwiseSuiteResult = {
  suite: string
  // The verdict's label, or VOID when the runner voided the suite.
  label: string
  arms: PairwiseArmVersions
  verdict: SuiteVerdict
  cases: PairwiseCaseResult[]
}

const readGrading = (test: {
  annotations: () => ReadonlyArray<{ type: string; message: string }>
}): PairwiseGrading | undefined => {
  for (const { type, message } of test.annotations()) {
    if (type !== 'pairwise-decision') continue
    try {
      return JSON.parse(message) as PairwiseGrading
    } catch {
      // A run can hand the reporter an annotation it cannot parse; a report
      // that threw would lose the whole run's results.
    }
  }
  return undefined
}

export const collectPairwiseResults = (
  modules: ReadonlyArray<TestModule>,
): PairwiseSuiteResult[] => {
  const results: PairwiseSuiteResult[] = []
  for (const module of modules)
    for (const suite of module.children.allSuites()) {
      const { pairwiseVerdict, pairwiseArms, pairwiseVoid } =
        suite.meta() as SuiteMeta
      if (!pairwiseVerdict) continue
      results.push({
        suite: suite.fullName,
        label: pairwiseVoid ? VOID_LABEL : pairwiseVerdict.label,
        arms: pairwiseArms ?? NO_ARMS,
        verdict: pairwiseVerdict,
        cases: [...suite.children.allTests()].map((test) => {
          const grading = readGrading(test)
          return {
            case: test.name,
            ...(grading === undefined ? {} : { grading }),
          }
        }),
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
