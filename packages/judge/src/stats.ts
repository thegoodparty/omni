import type { SuiteStop } from './stop'

// The verdict, read case by case rather than pooled. A suite compares two
// builds of one agent, so the evidence for a change is a case whose behavior
// moved the same way more than once. Nothing here is a significance test: two
// attempts of one case agreeing on one criterion is the bar for a change, and
// a regression must then repeat on a re-check of the same case. The bar is
// about repetition of an observed behavior, not about a p-value.

export type ChangeDirection = 'better' | 'worse'

// One attempt's reading of one criterion, already oriented to the arms: the
// direction is about the candidate, and it is only present when both grading
// orders read the same change.
export type PairChange = {
  criterion: string
  direction: ChangeDirection
  // One line per grading order, naming what each saw.
  evidence: readonly string[]
}

// The part of a pair the verdict reads. Kept structural so this module never
// depends on `grade.ts`: a test builds them directly.
export type PairReading = {
  attempt: number
  changes: readonly PairChange[]
  // Criteria the two orders read in opposite directions, or one order read a
  // change and the other read none. Not a change, and not a tie either.
  disagreements: readonly string[]
}

// A change two or more attempts of one case agreed on.
export type ConfirmedChange = {
  caseId: string
  criterion: string
  direction: ChangeDirection
  // One entry per attempt that read it, with both orders' evidence for it.
  attempts: { attempt: number; evidence: string[] }[]
}

// The fewest attempts of one case that confirm a change. Two of three: a single
// attempt cannot tell a repeated behavior from one reading that happened to
// move, and requiring all three would let one flaky attempt bury a defect.
export const CONFIRMING_ATTEMPTS = 2

// Attempts of one case in one pass, on each arm.
export const ATTEMPTS_PER_PASS = 3

// Of the six attempts across a case's two passes, the fewest that must read a
// regression worse, with none reading it better. A plain repeat (two of three,
// twice) still left about one no-change suite in eight WORSE in the noise
// audit; five of six is the per-case test that data supports.
export const REPEAT_ATTEMPTS = 5

export type CaseVerdictLabel = 'BETTER' | 'WORSE' | 'NO DIFFERENCE FOUND'

export type RecheckOutcome =
  | 'confirmed'
  | 'not_repeated'
  | 'weak'
  | 'known_noisy'
  | 'not_rechecked'

export type RecheckSkip =
  | 'over_cap'
  | 'base_changed'
  | 'base_unreadable'
  | 'candidate_changed'
  | 'too_few_pairs'
  // The run stopped itself before pass 2. Not a per-case reason, so the suite's
  // CAN'T JUDGE comes from the stop, not from an unanswered re-check.
  | 'stopped'

// A regression pass 1 confirmed that the re-check did not: shown, never WORSE.
export type PossibleRegression = ConfirmedChange & {
  outcome: Exclude<RecheckOutcome, 'confirmed'>
  betterAttempts: number
  // The attempts behind the counts: three when pass 2 never ran, else six.
  outOf: number
  reason?: RecheckSkip
}

export type CaseRecheck = {
  outcome: RecheckOutcome
  reason?: RecheckSkip
  second?: CaseTally
}

export type CaseTally = {
  caseId: string
  verdict: CaseVerdictLabel
  // Pairs that reached the grader, and attempts of this case that did not.
  // Pass 1 only, so a re-check never moves the CAN'T JUDGE threshold.
  judged: number
  notJudged: number
  confirmed: ConfirmedChange[]
  possible: PossibleRegression[]
  // Both orders read no material change on any criterion.
  ties: number
  // Attempts where the two orders disagreed, by criterion.
  disagreements: { attempt: number; criteria: string[] }[]
  // Present only when pass 1 confirmed a regression.
  recheck?: CaseRecheck
}

const changeKey = (criterion: string, direction: ChangeDirection) =>
  `${direction}\u0000${criterion}`

const verdictOf = (confirmed: readonly ConfirmedChange[]): CaseVerdictLabel =>
  confirmed.some(({ direction }) => direction === 'worse')
    ? 'WORSE'
    : confirmed.some(({ direction }) => direction === 'better')
      ? 'BETTER'
      : 'NO DIFFERENCE FOUND'

const tallyOf = (
  caseId: string,
  readings: readonly PairReading[],
): Map<string, ConfirmedChange> => {
  const byKey = new Map<string, ConfirmedChange>()
  for (const reading of readings)
    for (const { criterion, direction, evidence } of reading.changes) {
      const key = changeKey(criterion, direction)
      const confirmed = byKey.get(key) ?? {
        caseId,
        criterion,
        direction,
        attempts: [],
      }
      if (confirmed.attempts.some(({ attempt }) => attempt === reading.attempt))
        continue
      confirmed.attempts.push({
        attempt: reading.attempt,
        evidence: [...evidence],
      })
      byKey.set(key, confirmed)
    }
  return byKey
}

// A case's verdict, from the changes its own attempts agreed on. A confirmed
// regression wins outright: an improvement in the same case, or in any other,
// does not cancel it.
export const readCaseVerdict = ({
  caseId,
  readings,
  notJudged = 0,
}: {
  caseId: string
  readings: readonly PairReading[]
  notJudged?: number
}): CaseTally => {
  const tally = tallyOf(caseId, readings)
  const confirmed = [...tally.values()]
    .filter(({ attempts }) => attempts.length >= CONFIRMING_ATTEMPTS)
    .sort((left, right) => left.criterion.localeCompare(right.criterion))
  return {
    caseId,
    verdict: verdictOf(confirmed),
    judged: readings.length,
    notJudged,
    confirmed,
    possible: [],
    ties: readings.filter(
      (reading) =>
        reading.changes.length === 0 && reading.disagreements.length === 0,
    ).length,
    disagreements: readings
      .filter((reading) => reading.disagreements.length > 0)
      .map((reading) => ({
        attempt: reading.attempt,
        criteria: [...reading.disagreements],
      })),
  }
}

// The attempts of one case that read a criterion in one direction, with both
// orders' evidence for it.
const attemptsReading = (
  readings: readonly PairReading[],
  criterion: string,
  direction: ChangeDirection,
): ConfirmedChange['attempts'] => {
  const attempts = new Map<number, string[]>()
  for (const reading of readings) {
    const change = reading.changes.find(
      (candidate) =>
        candidate.criterion === criterion && candidate.direction === direction,
    )
    if (change && !attempts.has(reading.attempt))
      attempts.set(reading.attempt, [...change.evidence])
  }
  return [...attempts].map(([attempt, evidence]) => ({ attempt, evidence }))
}

// A case after its re-check. `first` and `second` are the two passes'
// readings, pass 2's attempts numbered after pass 1's; `second` is absent when
// pass 2 never ran, and `skipped` says why it did not run or does not count.
// `noisy` is the noise list's criteria for this case.
//
// Each regression pass 1 confirmed stays confirmed only when pass 2 confirms
// the same criterion, at least REPEAT_ATTEMPTS of the six attempts read it
// worse, none reads it better, and it is not on the noise list. Every other one
// moves to `possible`, and the case verdict is read again from what is left.
export const readRecheckedCase = ({
  caseId,
  first,
  second,
  noisy,
  notJudged = 0,
  secondNotJudged = 0,
  skipped,
}: {
  caseId: string
  first: readonly PairReading[]
  second?: readonly PairReading[]
  noisy: readonly string[]
  notJudged?: number
  secondNotJudged?: number
  skipped?: RecheckSkip
}): CaseTally => {
  const tally = readCaseVerdict({ caseId, readings: first, notJudged })
  const regressions = tally.confirmed.filter(
    ({ direction }) => direction === 'worse',
  )
  if (regressions.length === 0) return tally
  const counted = skipped === undefined ? second : undefined
  const secondTally =
    counted === undefined
      ? undefined
      : readCaseVerdict({
          caseId,
          readings: counted,
          notJudged: secondNotJudged,
        })
  const reason =
    skipped ??
    (secondTally === undefined || secondTally.judged < CONFIRMING_ATTEMPTS
      ? 'too_few_pairs'
      : undefined)
  const readings = [...first, ...(counted ?? [])]
  const outOf =
    counted === undefined ? ATTEMPTS_PER_PASS : 2 * ATTEMPTS_PER_PASS
  const kept: ConfirmedChange[] = []
  const possible: PossibleRegression[] = []
  for (const regression of regressions) {
    const worse = attemptsReading(readings, regression.criterion, 'worse')
    const betterAttempts = attemptsReading(
      readings,
      regression.criterion,
      'better',
    ).length
    const repeated =
      secondTally?.confirmed.some(
        ({ criterion, direction }) =>
          criterion === regression.criterion && direction === 'worse',
      ) ?? false
    const outcome: RecheckOutcome =
      reason !== undefined
        ? 'not_rechecked'
        : !repeated
          ? 'not_repeated'
          : worse.length < REPEAT_ATTEMPTS || betterAttempts > 0
            ? 'weak'
            : noisy.includes(regression.criterion)
              ? 'known_noisy'
              : 'confirmed'
    const change = { ...regression, attempts: worse }
    if (outcome === 'confirmed') kept.push(change)
    else
      possible.push({
        ...change,
        outcome,
        betterAttempts,
        outOf,
        ...(reason === undefined ? {} : { reason }),
      })
  }
  const confirmed = [
    ...kept,
    ...tally.confirmed.filter(({ direction }) => direction === 'better'),
  ].sort((left, right) => left.criterion.localeCompare(right.criterion))
  const outcome: RecheckOutcome =
    reason !== undefined
      ? 'not_rechecked'
      : kept.length > 0
        ? 'confirmed'
        : ((['known_noisy', 'weak'] as const).find((candidate) =>
            possible.some((entry) => entry.outcome === candidate),
          ) ?? 'not_repeated')
  return {
    ...tally,
    verdict: verdictOf(confirmed),
    confirmed,
    possible,
    recheck: {
      outcome,
      ...(reason === undefined ? {} : { reason }),
      ...(secondTally === undefined ? {} : { second: secondTally }),
    },
  }
}

export type SuiteVerdictLabel =
  | 'BETTER'
  | 'WORSE'
  | 'NO DIFFERENCE FOUND'
  | "CAN'T JUDGE"

export type SuiteVerdict = {
  label: SuiteVerdictLabel
  // Present when the run stopped itself. Nothing it read stands: the label is
  // CAN'T JUDGE however good or bad the pairs already graded were.
  stopped?: SuiteStop
  // Every confirmed change the run found, regressions first: this is the
  // evidence a reader acts on, and it names the case and criterion.
  confirmed: ConfirmedChange[]
  // Regressions pass 1 confirmed and the re-check did not. Never WORSE, and
  // never a pass either: each is a reading to look at.
  possible: PossibleRegression[]
  cases: CaseTally[]
  judged: number
  // Pairs a failed run kept from the grader. Never a vote, and enough of them
  // can decide that nothing was measured.
  notJudged: number
}

// A suite whose pairs mostly never reached the grader has measured nothing: its
// readings are the minority of its attempts, and calling it BETTER or NO
// DIFFERENCE FOUND claims more than the run saw. Zero judged pairs cannot even
// reach NO DIFFERENCE FOUND, which would say the arms looked alike.
export const cannotJudge = (judged: number, notJudged: number): boolean =>
  judged === 0 || notJudged > judged

const bySeverity = (left: ConfirmedChange, right: ConfirmedChange) =>
  left.direction === right.direction
    ? `${left.caseId} ${left.criterion}`.localeCompare(
        `${right.caseId} ${right.criterion}`,
      )
    : left.direction === 'worse'
      ? -1
      : 1

// WORSE if any case confirmed a regression on both passes, whatever else the
// run found and however much of it did not run.
//
// A run that stopped itself is CAN'T JUDGE before any of that: a credential the
// provider refused, or a case that produced no pair at all, means the harness
// failed, and whatever it had graded by then is not a comparison of two builds.
//
// Otherwise inadequate coverage is a CAN'T JUDGE, not a quiet pass: a suite that
// mostly did not run cannot say the candidate is better or that it is the same.
// That is an execution status about the run, never a statement about quality.
// A re-check that could not run is the same: a flagged case was left
// unanswered. Only the re-check cap is exempt, because it is a spend bound the
// suite chose, not a failure.
//
// Otherwise BETTER if some case confirmed an improvement — no confirmed
// regression exists by this point — and NO DIFFERENCE FOUND when nothing was
// confirmed. Neither direction pools votes across cases.
export const readVerdict = ({
  cases,
  notJudged,
  stopped,
}: {
  cases: readonly CaseTally[]
  notJudged: number
  stopped?: SuiteStop
}): SuiteVerdict => {
  const judged = cases.reduce((total, tally) => total + tally.judged, 0)
  const confirmed = cases.flatMap((tally) => tally.confirmed).sort(bySeverity)
  const possible = cases
    .flatMap((tally) => tally.possible)
    .sort((left, right) =>
      `${left.caseId} ${left.criterion}`.localeCompare(
        `${right.caseId} ${right.criterion}`,
      ),
    )
  const unanswered = cases.some(
    ({ recheck }) =>
      recheck?.outcome === 'not_rechecked' &&
      recheck.reason !== 'over_cap' &&
      recheck.reason !== 'stopped',
  )
  const label: SuiteVerdictLabel = stopped
    ? "CAN'T JUDGE"
    : confirmed.some(({ direction }) => direction === 'worse')
      ? 'WORSE'
      : unanswered ||
          cases.some((tally) => tally.judged === 0) ||
          cannotJudge(judged, notJudged)
        ? "CAN'T JUDGE"
        : confirmed.some(({ direction }) => direction === 'better')
          ? 'BETTER'
          : 'NO DIFFERENCE FOUND'
  return {
    label,
    ...(stopped === undefined ? {} : { stopped }),
    confirmed,
    possible,
    cases: [...cases],
    judged,
    notJudged,
  }
}
