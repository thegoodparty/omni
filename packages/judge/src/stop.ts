import { APICallError, LoadAPIKeyError } from 'ai'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import type { ArmName } from './arm'

// A run that could not judge is not a run that found nothing. A credential the
// provider refuses, or a case that produced no pair at all, says the harness
// broke, so every further attempt, test user and grading call is spend that
// cannot change the answer. Once a run is in that state it stops scheduling
// work instead of finishing the sweep.
//
// Only a refused grader credential or a first pass with no judgments stops the
// invocation. A partial case fails its suite but does not stop later work, and
// a regression a case repeats is a real finding, not grounds to stop.

// Which side failed. An arm is not one of them: a 401 at test-user setup is
// Clerk's per-instance budget far more often than it is a bad secret, so it is
// not a positively identified failure. An arm that fails every first-pass attempt
// still stops the run because the case judged no pair, and the not-judged table
// names the arm and its error.
export type StopSide = 'grader' | 'suite'

export type SuiteStop = {
  side: StopSide
  // The case whose failure stopped the invocation.
  caseId: string
  // Safe to print: one fixed phrase per cause, never a prompt, a case input, an
  // artifact or a credential.
  reason: string
}

const REFUSED = new Set([401, 403])

// The failures that are configuration rather than the moment's. The provider's
// own message is never carried through: an auth error can quote the credential
// it rejected, and this reason reaches a job summary and a PR comment.
export const readStop = (
  error: unknown,
  caseId: string,
): SuiteStop | undefined => {
  if (LoadAPIKeyError.isInstance(error))
    return {
      side: 'grader',
      caseId,
      reason: 'the grader could not load its provider API key',
    }
  // A refused credential. The SDK retries only what a provider marks retryable,
  // so an error that arrives here has already survived its retries, and a 401
  // or 403 is still the credential's answer: another attempt meets it too.
  if (
    APICallError.isInstance(error) &&
    error.statusCode !== undefined &&
    REFUSED.has(error.statusCode)
  )
    return {
      side: 'grader',
      caseId,
      reason: `the grader's provider refused its credentials (${error.statusCode})`,
    }
  return undefined
}

const NO_PAIR_CAUSES: Record<ArmName | 'grader', string> = {
  base: 'the base failed to answer',
  candidate: 'the candidate failed to answer',
  grader: 'the grader failed to grade',
}

// `sides` are the sides that failed this case's attempts. Naming them tells a
// build that did not answer from a judge that could not grade, also in a
// suite that learns of the stop only through `JUDGE_STOP_FILE`.
export const noPairsStop = (
  caseId: string,
  sides: readonly (ArmName | 'grader')[] = [],
): SuiteStop => {
  const causes = (['base', 'candidate', 'grader'] as const)
    .filter((side) => sides.includes(side))
    .map((side) => NO_PAIR_CAUSES[side])
  return {
    side: 'suite',
    caseId,
    reason:
      causes.length === 0
        ? 'no pair could be judged for this case'
        : `no pair could be judged for this case (${causes.join(', ')})`,
  }
}

export const stopMessage = (suite: string, stop: SuiteStop): string =>
  `${suite}: CAN'T JUDGE. ${stop.side} failed on case ${stop.caseId}: ${stop.reason}.`

// One invocation, one stop: the first failure to identify itself is the one a
// reader acts on, and it is not undone by a later reading. Process scope rather
// than per-suite, because a rejected credential is not a per-suite fact: a
// suite that registers after one stopped starts nothing either.
let stopped: SuiteStop | undefined

export const suiteStopped = (): SuiteStop | undefined => stopped

export const stopRun = (stop: SuiteStop): void => {
  if (stopped !== undefined) return
  stopped = stop
  // Written the moment the cause is identified, not at `afterAll`: this worker
  // still has attempts in flight, and a sibling's queued file reads this file at
  // registration, which can happen before `afterAll` runs. A failed write is not
  // worth losing the run's own report over; the label is unaffected.
  const path = process.env.JUDGE_STOP_FILE
  if (!path) return
  try {
    writeFileSync(path, `${JSON.stringify(stop)}\n`)
  } catch {
    // The sibling file starts its own work; nothing else changes.
  }
}

// A Vitest run can hold several suites, and only a deployed invocation may stop
// one. A test calls this between runs so one test's stop cannot leak into the
// next.
export const forgetStop = (): void => {
  stopped = undefined
}

// Each suite file is its own process, so a stop inside one cannot be told to a
// sibling directly: the reason a file leaves in this file is how the next worker
// finds out, before it starts an arm run of its own. A file the runner had
// already queued is still collected later, and reads this then.
export const readStopFile = (path: string): SuiteStop | undefined => {
  if (!existsSync(path)) return undefined
  try {
    const parsed = JSON.parse(readFileSync(path, 'utf8')) as SuiteStop
    return typeof parsed?.reason === 'string' &&
      typeof parsed?.side === 'string'
      ? parsed
      : undefined
  } catch {
    return undefined
  }
}
