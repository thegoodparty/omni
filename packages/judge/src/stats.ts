// The verdict, read case by case rather than pooled. A suite compares two
// builds of one agent, so the evidence for a change is a case whose behavior
// moved the same way more than once. Nothing here is a significance test: two
// attempts of one case agreeing on a preference is the bar for a regression,
// which must then repeat on a re-check of the same case, and all three
// first-pass attempts are the bar for an improvement. The bar is about
// repetition of an observed behavior, not about a p-value.

export type ChangeDirection = 'better' | 'worse'

export type PairPreference = 'base' | 'candidate' | 'same'

// One attempt's preference, already oriented to the arms: "base" means the
// candidate was read worse.
export type PairReading = {
  attempt: number
  preference: PairPreference
  reason?: string
}

export type ConfirmedChange = {
  caseId: string
  direction: ChangeDirection
  attempts: { attempt: number; reason: string }[]
}

// The fewest attempts of one case that confirm a regression. Two of three: a
// single attempt cannot tell a repeated behavior from one reading that happened
// to move, and requiring all three would let one flaky attempt bury a defect.
export const CONFIRMING_ATTEMPTS = 2

// Attempts of one case in one pass, on each arm. Also the fewest first-pass
// attempts that confirm an improvement: nothing re-checks one, and on identical
// code about one Campaign Assistant run in ten read BETTER on two of three.
export const ATTEMPTS_PER_PASS = 3

// Of the six attempts across a case's two passes, the fewest that must read a
// regression worse, with none reading it better. A plain repeat (two of three,
// twice) still left about one no-change suite in eight WORSE in the noise
// audit; five of six is the per-case test that data supports.
export const REPEAT_ATTEMPTS = 5

export type CaseVerdictLabel = 'BETTER' | 'WORSE' | 'NO DIFFERENCE FOUND'

export type RecheckSkip = 'over_cap'

export type RecheckOutcome = 'confirmed' | 'not_repeated' | 'not_rechecked'

export type CaseRecheck = {
  outcome: RecheckOutcome
  reason?: RecheckSkip
  second?: CaseTally
}

export type CaseTally = {
  caseId: string
  verdict: CaseVerdictLabel
  // Judged pairs and attempts of this case that went unjudged, for this pass.
  judged: number
  notJudged: number
  confirmed: ConfirmedChange[]
  // Attempts the grader read as no material difference.
  ties: number
  // Present only when pass 1 confirmed a regression.
  recheck?: CaseRecheck
}

const confirmedAttempts = (
  caseId: string,
  direction: ChangeDirection,
  readings: readonly PairReading[],
): ConfirmedChange => ({
  caseId,
  direction,
  attempts: readings.map(({ attempt, reason }) => ({
    attempt,
    reason: reason ?? '',
  })),
})

const verdictOf = (confirmed: readonly ConfirmedChange[]): CaseVerdictLabel =>
  confirmed.some(({ direction }) => direction === 'worse')
    ? 'WORSE'
    : confirmed.some(({ direction }) => direction === 'better')
      ? 'BETTER'
      : 'NO DIFFERENCE FOUND'

// A case's verdict, from the preferences its own attempts read. A confirmed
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
  const worse = readings.filter(({ preference }) => preference === 'base')
  const better = readings.filter(({ preference }) => preference === 'candidate')
  const confirmed: ConfirmedChange[] = []
  if (worse.length >= CONFIRMING_ATTEMPTS)
    confirmed.push(confirmedAttempts(caseId, 'worse', worse))
  else if (better.length >= ATTEMPTS_PER_PASS)
    confirmed.push(confirmedAttempts(caseId, 'better', better))
  return {
    caseId,
    verdict: verdictOf(confirmed),
    judged: readings.length,
    notJudged,
    confirmed,
    ties: readings.filter(({ preference }) => preference === 'same').length,
  }
}

// A case after its re-check. `first` and `second` are the two passes'
// readings, pass 2's attempts numbered after pass 1's; `second` is absent when
// pass 2 never ran, and `skipped` says why it did not run. `noisy` is whether
// the case is on the noise list.
//
// A regression pass 1 confirmed stays confirmed only when pass 2 confirms it
// too, at least REPEAT_ATTEMPTS of the six attempts read it worse, none reads
// the candidate better, and the case is not on the noise list. Improvements are
// pass 1's alone: pass 2's tally is kept in `recheck.second` for the record and
// never read for one.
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
  noisy: boolean
  notJudged?: number
  secondNotJudged?: number
  skipped?: RecheckSkip
}): CaseTally => {
  const tally = readCaseVerdict({ caseId, readings: first, notJudged })
  if (!tally.confirmed.some(({ direction }) => direction === 'worse'))
    return tally
  const counted = skipped === undefined ? second : undefined
  const secondTally =
    counted === undefined
      ? undefined
      : readCaseVerdict({
          caseId,
          readings: counted,
          notJudged: secondNotJudged,
        })
  const readings = [...first, ...(counted ?? [])]
  const worseAttempts = readings.filter(
    ({ preference }) => preference === 'base',
  )
  const betterAttempts = readings.filter(
    ({ preference }) => preference === 'candidate',
  )
  const repeated =
    secondTally?.confirmed.some(({ direction }) => direction === 'worse') ===
      true &&
    worseAttempts.length >= REPEAT_ATTEMPTS &&
    betterAttempts.length === 0 &&
    !noisy
  const outcome: RecheckOutcome =
    skipped !== undefined
      ? 'not_rechecked'
      : secondTally === undefined
        ? 'not_rechecked'
        : repeated
          ? 'confirmed'
          : 'not_repeated'
  const confirmed = repeated
    ? [confirmedAttempts(caseId, 'worse', worseAttempts)]
    : []
  return {
    ...tally,
    verdict: verdictOf(confirmed),
    confirmed,
    recheck: {
      outcome,
      ...(skipped === undefined ? {} : { reason: skipped }),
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
  // Every confirmed change the run found, regressions first: this is the
  // evidence a reader acts on, and it names the case.
  confirmed: ConfirmedChange[]
  cases: CaseTally[]
  judged: number
  // Pairs that did not receive a grade, across both passes.
  notJudged: number
}

const bySeverity = (left: ConfirmedChange, right: ConfirmedChange) =>
  left.direction === right.direction
    ? left.caseId.localeCompare(right.caseId)
    : left.direction === 'worse'
      ? -1
      : 1

// A run with any unjudged pair is CAN'T JUDGE before it considers quality.
// The report keeps the evidence but the suite is incomplete. That is an
// execution status about the run, never a statement about quality.
//
// Otherwise WORSE if any case confirmed a regression on both passes. A re-check
// that could not run is CAN'T JUDGE: a flagged case was left unanswered. Only
// the re-check cap is exempt, because it is a spend bound the suite chose, not
// a failure.
//
// Otherwise BETTER if some case confirmed an improvement in all three
// first-pass attempts — no confirmed regression exists by this point — and NO
// DIFFERENCE FOUND when nothing was confirmed. Neither direction pools votes
// across cases.
export const readVerdict = ({
  cases,
  notJudged,
}: {
  cases: readonly CaseTally[]
  notJudged: number
}): SuiteVerdict => {
  const judged = cases.reduce(
    (total, tally) =>
      total + tally.judged + (tally.recheck?.second?.judged ?? 0),
    0,
  )
  const confirmed = cases.flatMap((tally) => tally.confirmed).sort(bySeverity)
  const unanswered = cases.some(
    ({ recheck }) =>
      recheck?.outcome === 'not_rechecked' && recheck.reason !== 'over_cap',
  )
  const label: SuiteVerdictLabel =
    notJudged > 0
      ? "CAN'T JUDGE"
      : confirmed.some(({ direction }) => direction === 'worse')
        ? 'WORSE'
        : unanswered || judged === 0
          ? "CAN'T JUDGE"
          : confirmed.some(({ direction }) => direction === 'better')
            ? 'BETTER'
            : 'NO DIFFERENCE FOUND'
  return {
    label,
    confirmed,
    cases: [...cases],
    judged,
    notJudged,
  }
}
