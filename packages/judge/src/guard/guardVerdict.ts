import type { ArmsSeen } from '../armVersion'
import type { BaseChange } from './baseDrift'
import {
  failsCheck,
  mapGuardOutcome,
  worstOutcome,
  type GuardCheckResult,
  type GuardOutcome,
} from './resultMapping'

export interface SuiteVerdictRow {
  readonly suite: string
  readonly label: string
  readonly arms: ArmsSeen
  readonly possible?: number
  // Which side left pairs unjudged: an arm that did not answer, the judge that
  // could not grade, or attempts a stop never ran.
  readonly notJudgedBy?: {
    base: number
    candidate: number
    grader: number
    notRun: number
    // How the grader's last try ended on each pair it could not grade.
    graderLastTry?: Record<string, number>
  }
  // Present when the run stopped itself: which side failed, on which case, and
  // a fixed phrase per cause. Never a credential or a case input.
  readonly stopped?: { side: string; caseId: string; reason: string }
}

const LABEL_TO_OUTCOME: Readonly<Record<string, GuardOutcome>> = {
  BETTER: 'BETTER',
  'NO DIFFERENCE FOUND': 'NO DIFFERENCE FOUND',
  WORSE: 'WORSE',
  VOID: 'VOID',
  "CAN'T JUDGE": "CAN'T JUDGE",
}

export interface GuardVerdict extends GuardCheckResult {
  readonly outcome: GuardOutcome
  // Suites whose own outcome fails the check. Read per suite, not from the
  // headline, so a crash or a slow preview elsewhere cannot hide a WORSE.
  readonly worseSuites: readonly string[]
}

// A commit comes from the candidate's own /v1/version, which the PR controls,
// and lands in a PR comment, so anything but a hex SHA is not echoed.
const short = (commit: string): string =>
  /^[0-9a-f]{7,40}$/.test(commit)
    ? commit.slice(0, 7)
    : commit === 'unreadable'
      ? 'unreadable'
      : 'not a commit'

const commits = (seen: readonly string[]): string =>
  seen.length > 0 ? seen.map(short).join(' → ') : 'not read'

const baseNote = (change: BaseChange | undefined): string => {
  switch (change?.kind) {
    case undefined:
    case 'steady':
      return ''
    case 'moved_elsewhere':
      return ` Dev moved from ${short(change.from)} to ${short(change.to)} mid-run; that change does not reach this suite, so the verdict stands.`
    case 'moved_under_suite':
      return ` Dev moved from ${short(change.from)} to ${short(change.to)} mid-run, and that change reaches this suite.`
    case 'unknown':
      return ` Dev moved from ${short(change.from)} to ${short(change.to)} mid-run, and git could not say what changed.`
  }
}

type NotJudgedBy = NonNullable<SuiteVerdictRow['notJudgedBy']>

const times = (count: number, noun: string) =>
  `${count} ${noun}${count === 1 ? '' : 's'}`

// The AI SDK's finish reasons and the reporter's own words are lowercase
// words; anything else is not echoed into the comment.
const lastTry = (endings: Record<string, number> | undefined): string => {
  const read = Object.entries(endings ?? {}).filter(
    ([ending, count]) => /^[a-z][a-z -]*$/.test(ending) && count > 0,
  )
  return read.length
    ? ` (last try: ${read.map(([ending, count]) => `${count} ${ending}`).join(', ')})`
    : ''
}

// The guard's base is always dev and its candidate this PR's preview, so the
// causes are named for what they are. A build that failed to answer is a
// finding about that build; the judge failing to grade is not.
const causes = (by: NotJudgedBy): string[] =>
  [
    by.candidate > 0 &&
      `this PR's preview failed to answer ${times(by.candidate, 'attempt')}`,
    by.base > 0 &&
      `dev (the base) failed to answer ${times(by.base, 'attempt')}`,
    by.grader > 0 &&
      `the judge failed to grade ${times(by.grader, 'pair')} after retries${lastTry(by.graderLastTry)}`,
    by.notRun > 0 &&
      `${times(by.notRun, 'attempt')} never ran because the run stopped`,
  ].filter((cause): cause is string => cause !== false)

const sentence = (parts: readonly string[]): string => {
  const text = parts.join('; ')
  return `${text.charAt(0).toUpperCase()}${text.slice(1)}.`
}

const voidsSuite = (change: BaseChange | undefined): boolean =>
  change?.kind === 'moved_under_suite' || change?.kind === 'unknown'

// `rows` is undefined when judge-eval never wrote its verdicts file. A
// requested suite with no row, or a label this map does not know, is a crash:
// reading it as a quiet pass would hide a run that judged nothing.
export const resolveGuardVerdict = (
  requested: readonly string[],
  rows: readonly SuiteVerdictRow[] | undefined,
  previewReady = true,
  baseChanges: ReadonlyMap<string, BaseChange> = new Map(),
): GuardVerdict => {
  const perSuite = requested.map((suite) => {
    const row = rows?.find((r) => r.suite === suite)
    const change = baseChanges.get(suite)
    const read = (row && LABEL_TO_OUTCOME[row.label]) ?? 'judge crashed'
    const outcome: GuardOutcome =
      read !== 'judge crashed' && voidsSuite(change) ? 'VOID' : read
    const arms =
      row === undefined
        ? ''
        : ` (base ${commits(row.arms.base)}, candidate ${commits(row.arms.candidate)})`
    const possible = row?.possible ?? 0
    const possibleNote =
      possible > 0
        ? ` ${possible} possible ${possible === 1 ? 'regression' : 'regressions'}: confirmed once, not by the re-check, so not WORSE.`
        : ''
    const stopped = row?.stopped
    const stoppedNote = stopped
      ? ` The run stopped at ${stopped.side} on \`${stopped.caseId}\`: ${stopped.reason}, so the rest of the invocation never ran.`
      : ''
    const notJudged = row?.notJudgedBy ? causes(row.notJudgedBy) : []
    const notJudgedNote = notJudged.length
      ? ` Not judged: ${notJudged.join('; ')}.`
      : ''
    return {
      suite,
      outcome,
      stopped: row?.stopped !== undefined,
      notJudgedBy: row?.notJudgedBy,
      line: `- \`${suite}\`: ${outcome}${arms}.${stoppedNote}${notJudgedNote}${baseNote(change)}${possibleNote}`,
    }
  })
  // A stop is about the invocation, not the suite: a suite that finished WORSE
  // while another one could not judge still leaves the region the stopped suite
  // never reached uncompared, so the headline is CAN'T JUDGE rather than the
  // regression it happened to find first, and the check stays green.
  const stopped = perSuite.some((s) => s.stopped)
  const worseSuites = stopped
    ? []
    : perSuite.filter((s) => failsCheck(s.outcome)).map((s) => s.suite)
  const failsNote =
    worseSuites.length > 0
      ? ` This check fails because ${worseSuites.map((s) => `\`${s}\``).join(', ')} ${worseSuites.length === 1 ? 'was' : 'were'} WORSE.`
      : ''
  if (!previewReady) {
    const mapped = mapGuardOutcome('preview not ready')
    return {
      outcome: 'preview not ready',
      worseSuites,
      note: `${mapped.note}${failsNote}`,
    }
  }
  if (requested.length === 0) {
    return { outcome: 'no_suite_reached', worseSuites, note: 'No suite ran.' }
  }
  if (rows === undefined || rows.length === 0) {
    return {
      outcome: 'judge crashed',
      worseSuites,
      ...mapGuardOutcome('judge crashed'),
    }
  }
  const outcome = stopped
    ? "CAN'T JUDGE"
    : worstOutcome(perSuite.map((s) => s.outcome))
  const mapped = mapGuardOutcome(outcome)
  // Reporting only: the outcome above is decided without these counts.
  const total = perSuite.reduce<NotJudgedBy>(
    (sum, { notJudgedBy }) => ({
      base: sum.base + (notJudgedBy?.base ?? 0),
      candidate: sum.candidate + (notJudgedBy?.candidate ?? 0),
      grader: sum.grader + (notJudgedBy?.grader ?? 0),
      notRun: sum.notRun + (notJudgedBy?.notRun ?? 0),
      graderLastTry: Object.entries(notJudgedBy?.graderLastTry ?? {}).reduce(
        (endings, [ending, count]) => ({
          ...endings,
          [ending]: (endings[ending] ?? 0) + count,
        }),
        sum.graderLastTry ?? {},
      ),
    }),
    { base: 0, candidate: 0, grader: 0, notRun: 0, graderLastTry: {} },
  )
  const why = outcome === "CAN'T JUDGE" ? causes(total) : []
  const headline = why.length ? `${mapped.note} ${sentence(why)}` : mapped.note
  return {
    outcome,
    worseSuites,
    note: `${headline}${outcome === 'WORSE' ? '' : failsNote}\n\n${perSuite.map((s) => s.line).join('\n')}`,
  }
}
