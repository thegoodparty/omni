import type { ArmsSeen } from '../armVersion'
import type { BaseChange } from './baseDrift'
import {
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
  if (!previewReady) {
    return {
      outcome: 'preview not ready',
      ...mapGuardOutcome('preview not ready'),
    }
  }
  if (requested.length === 0) {
    return { outcome: 'no_suite_reached', note: 'No suite ran.' }
  }
  if (rows === undefined || rows.length === 0) {
    return { outcome: 'judge crashed', ...mapGuardOutcome('judge crashed') }
  }
  const perSuite = requested.map((suite) => {
    const row = rows.find((r) => r.suite === suite)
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
    return {
      suite,
      outcome,
      stopped: row?.stopped !== undefined,
      line: `- \`${suite}\`: ${outcome}${arms}.${stoppedNote}${baseNote(change)}${possibleNote}`,
    }
  })
  // A stop is about the invocation, not the suite: a suite that finished WORSE
  // while another one could not judge still leaves the region the stopped suite
  // never reached uncompared, so the headline is CAN'T JUDGE rather than the
  // regression it happened to find first.
  const outcome = perSuite.some((s) => s.stopped)
    ? "CAN'T JUDGE"
    : worstOutcome(perSuite.map((s) => s.outcome))
  const mapped = mapGuardOutcome(outcome)
  return {
    outcome,
    note: `${mapped.note}\n\n${perSuite.map((s) => s.line).join('\n')}`,
  }
}
