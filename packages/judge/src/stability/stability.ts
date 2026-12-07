import { z } from 'zod'
import { UNREADABLE } from '../armVersion'
import { ATTEMPTS_PER_PASS } from '../stats'

// A new case joins its suite only once it reads NO DIFFERENCE FOUND on
// identical code this many times. A run that measured nothing is run again, up
// to EXTRA_RUNS more, so a bad hour on dev cannot pass or fail a case.
export const REQUIRED_RUNS = 10
export const EXTRA_RUNS = 5

const TIE = 'NO DIFFERENCE FOUND'
const COUNTED_LABELS: readonly string[] = [TIE, 'WORSE', 'BETTER']
const NOT_HELD =
  'improvement seen in 2 of 3 pairs, not counted against the case'

export const VerdictRowSchema = z.object({
  suite: z.string(),
  label: z.string(),
  arms: z.object({
    base: z.array(z.string()),
    candidate: z.array(z.string()),
  }),
  possible: z.number().int().nonnegative(),
})

export type VerdictRow = z.infer<typeof VerdictRowSchema>

// Whether the two arms serve the same code as far as this suite can tell.
export type ArmsAgree = 'same' | 'differs' | 'unknown'

export const RunSchema = z.object({
  run: z.number().int().positive(),
  label: z.string().nullable(),
  possible: z.number().int().nonnegative(),
  counted: z.boolean(),
  // Why a run was not counted.
  note: z.string().optional(),
  base: z.array(z.string()),
  candidate: z.array(z.string()),
  // What the grader read on a counted run that was not a clean tie.
  reasons: z.array(z.string()),
  // Each improvement the judge confirmed, and how many first-pass pairs read it.
  improvements: z.array(
    z.object({
      criterion: z.string(),
      pairs: z.number().int().nonnegative(),
    }),
  ),
})

export type StabilityRun = z.infer<typeof RunSchema>

export const CaseVerdictSchema = z.enum(['stable', 'flaky', 'unchecked'])

export type CaseVerdict = z.infer<typeof CaseVerdictSchema>

export const CaseReportSchema = z.object({
  suite: z.string(),
  caseId: z.string(),
  verdict: CaseVerdictSchema,
  why: z.string(),
  tally: z.string(),
  runs: z.array(RunSchema),
})

export type CaseReport = z.infer<typeof CaseReportSchema>

export const StabilityReportSchema = z.object({
  requiredRuns: z.number().int().positive(),
  extraRuns: z.number().int().nonnegative(),
  passed: z.boolean(),
  cases: z.array(CaseReportSchema),
})

export type StabilityReport = z.infer<typeof StabilityReportSchema>

const served = (commits: readonly string[]): string[] =>
  commits.filter((commit) => commit !== UNREADABLE)

const short = (commit: string): string => commit.slice(0, 7)

// Undefined when the run counts. `caseRan` is false when the suite failed
// before the case started, or ran other cases with it, so its verdict is not
// this case's alone.
export const whyNotCounted = ({
  row,
  caseRan,
  armsAgree,
}: {
  row: VerdictRow | undefined
  caseRan: boolean
  armsAgree: ArmsAgree
}): string | undefined => {
  if (row === undefined) return 'the run wrote no verdict'
  if (!caseRan) return 'the case did not run on its own'
  if (!COUNTED_LABELS.includes(row.label)) return row.label
  for (const [arm, commits] of [
    ['base', row.arms.base],
    ['candidate', row.arms.candidate],
  ] as const) {
    const commitsServed = served(commits)
    if (commitsServed.length === 0) return `the ${arm} commit was never read`
    if (commitsServed.length > 1)
      return `the ${arm} changed mid-run: ${commitsServed.map(short).join(' → ')}`
  }
  if (armsAgree === 'differs')
    return 'the base and candidate served different code for this suite'
  if (armsAgree === 'unknown')
    return 'could not compare the base and candidate commits'
  return undefined
}

// Nothing re-checks a BETTER, and on identical code nearly every one the judge
// confirms holds in only 2 of 3 first-pass pairs, so only an improvement that
// held in all 3 counts against a new case.
export const isBetterNotHeld = (run: StabilityRun): boolean =>
  run.counted &&
  run.label === 'BETTER' &&
  run.improvements.length > 0 &&
  run.improvements.every(({ pairs }) => pairs < ATTEMPTS_PER_PASS)

export const countsAgainst = (run: StabilityRun): boolean =>
  run.counted && run.label !== TIE && !isBetterNotHeld(run)

export const caseVerdict = (
  runs: readonly StabilityRun[],
  required = REQUIRED_RUNS,
): CaseVerdict => {
  if (runs.some(countsAgainst)) return 'flaky'
  return runs.filter((run) => run.counted).length >= required
    ? 'stable'
    : 'unchecked'
}

// A flaky case can stop at once, and so can one that cannot reach the count
// inside the allowance: neither more runs nor more spend would change it.
export const shouldRunAgain = (
  runs: readonly StabilityRun[],
  required = REQUIRED_RUNS,
): boolean => {
  if (caseVerdict(runs, required) !== 'unchecked') return false
  const counted = runs.filter((run) => run.counted).length
  const left = required + EXTRA_RUNS - runs.length
  return left > 0 && counted + left >= required
}

export const tallyOf = (runs: readonly StabilityRun[]): string => {
  const counted = runs.filter((run) => run.counted)
  const byLabel = COUNTED_LABELS.map(
    (label) =>
      [label, counted.filter((run) => run.label === label).length] as const,
  ).filter(([, count]) => count > 0)
  const withPossible = counted.filter((run) => run.possible > 0).length
  const notHeld = runs.filter(isBetterNotHeld).length
  const notCounted = runs.length - counted.length
  return [
    byLabel.length > 0
      ? byLabel.map(([label, count]) => `${count} ${label}`).join(', ')
      : 'no counted runs',
    withPossible > 0 ? `${withPossible} with a possible regression` : undefined,
    notHeld > 0 ? `${notHeld} with an ${NOT_HELD}` : undefined,
    notCounted > 0 ? `${notCounted} not counted` : undefined,
  ]
    .filter((part) => part !== undefined)
    .join('; ')
}

// `stopped` is why the check gave up on the case before its runs were used up,
// such as arms that differ in code the suite reaches.
export const caseReport = ({
  suite,
  caseId,
  runs,
  required = REQUIRED_RUNS,
  stopped,
}: {
  suite: string
  caseId: string
  runs: StabilityRun[]
  required?: number
  stopped?: string
}): CaseReport => {
  const verdict = caseVerdict(runs, required)
  const counted = runs.filter((run) => run.counted).length
  const ties = runs.filter((run) => run.counted && run.label === TIE).length
  const notHeld = runs.filter(isBetterNotHeld).length
  const firstAgainst = runs.find(countsAgainst)
  const why =
    verdict === 'stable'
      ? `${ties} of ${required} counted runs read ${TIE}.` +
        (notHeld > 0 ? ` ${notHeld} read BETTER on an ${NOT_HELD}.` : '')
      : verdict === 'flaky' && firstAgainst !== undefined
        ? `Run ${firstAgainst.run} read ${firstAgainst.label} on identical code.`
        : stopped !== undefined
          ? `Stopped: ${stopped}.`
          : `${counted} counted runs of the ${required} needed after ${runs.length} runs.`
  return { suite, caseId, verdict, why, tally: tallyOf(runs), runs }
}

export const stabilityReport = (
  cases: CaseReport[],
  required = REQUIRED_RUNS,
): StabilityReport => ({
  requiredRuns: required,
  extraRuns: EXTRA_RUNS,
  passed: cases.every((report) => report.verdict === 'stable'),
  cases,
})

// Grader and run text goes in a fenced block so nothing in it renders as a
// link, a mention or HTML; a backtick in it could close the fence.
const fenced = (lines: readonly string[]): string[] => [
  '```text',
  ...lines.map((line) => line.replaceAll('`', "'")),
  '```',
]

export const renderMarkdown = (report: StabilityReport): string => {
  const { cases, requiredRuns } = report
  if (cases.length === 0)
    return [
      '## Case stability',
      '',
      'No new cases in this change, so there is nothing to check.',
      '',
    ].join('\n')
  const details = cases.flatMap(({ suite, caseId, verdict, why, runs }) => {
    const nonTies = runs.filter((run) => run.counted && run.label !== TIE)
    const notCounted = runs.filter((run) => !run.counted)
    return [
      `### \`${suite}\` > \`${caseId}\`: ${verdict}`,
      '',
      why,
      '',
      ...nonTies.flatMap((run) => [
        `Run ${run.run}: ${run.label}${isBetterNotHeld(run) ? `, ${NOT_HELD}` : ''}${run.possible > 0 ? `, ${run.possible} possible regression(s)` : ''}`,
        '',
        ...fenced(
          run.reasons.length > 0 ? run.reasons : ['No reason recorded.'],
        ),
        '',
      ]),
      ...(notCounted.length > 0
        ? [
            'Not counted:',
            '',
            ...fenced(
              notCounted.map((run) => `Run ${run.run}: ${run.note ?? ''}`),
            ),
            '',
          ]
        : []),
    ]
  })
  return [
    '## Case stability',
    '',
    `A new case joins its suite once it reads ${TIE} on identical code ${requiredRuns} times.`,
    '',
    '| Suite | Case | Verdict | Runs |',
    '| --- | --- | --- | --- |',
    ...cases.map(
      ({ suite, caseId, verdict, tally }) =>
        `| \`${suite}\` | \`${caseId}\` | ${verdict} | ${tally} |`,
    ),
    '',
    ...details,
  ].join('\n')
}
