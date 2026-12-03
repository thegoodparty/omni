import { UNREADABLE } from '../armVersion'
import type { CodeMapRow, SuiteDirectory } from './codeMap'
import { suitesReachedByPaths } from './reach'

export type ChangedPathsBetween = (
  from: string,
  to: string,
) => readonly string[] | undefined

export interface DriftContext {
  readonly suiteDirectories: readonly SuiteDirectory[]
  readonly codeMap: readonly CodeMapRow[]
}

export type BaseChange =
  | { readonly kind: 'steady' }
  | {
      readonly kind: 'moved_elsewhere'
      readonly from: string
      readonly to: string
    }
  | {
      readonly kind: 'moved_under_suite'
      readonly from: string
      readonly to: string
    }
  | { readonly kind: 'unknown'; readonly from: string; readonly to: string }

// Dev redeploys about every 40 minutes and a suite runs 25 to 85, so most runs
// see the base move. Only a move whose diff reaches the suite voids it
// (design D6). An unreadable reading in between is a restart, not a new
// commit: attempts it killed already count as not judged.
export const classifyBaseChange = (
  suite: string,
  commits: readonly string[],
  changedPathsBetween: ChangedPathsBetween,
  ctx: DriftContext,
): BaseChange => {
  const real = commits.filter((commit) => commit !== UNREADABLE)
  const from = real[0]
  const to = real[real.length - 1]
  if (from === undefined || to === undefined || real.length < 2)
    return { kind: 'steady' }
  const paths: string[] = []
  for (let i = 1; i < real.length; i++) {
    const step = changedPathsBetween(real[i - 1] ?? '', real[i] ?? '')
    if (step === undefined) return { kind: 'unknown', from, to }
    paths.push(...step)
  }
  const reached = suitesReachedByPaths(paths, ctx)
  return reached.byDirectory.has(suite) || reached.byRow.has(suite)
    ? { kind: 'moved_under_suite', from, to }
    : { kind: 'moved_elsewhere', from, to }
}

export interface SkewPlan {
  readonly suites: readonly string[]
  readonly skipped: readonly string[]
  readonly cautioned: readonly string[]
  readonly note: string
}

const names = (suites: readonly string[]): string =>
  suites.map((suite) => `\`${suite}\``).join(', ')

// The candidate is main at the preview's build plus this PR; the base is
// whatever dev serves. `paths` is the diff between those two mains. A planned
// suite whose own directory is in it would be judged on someone else's
// merged change, so it does not run. `paths` undefined means git could not
// answer, and everything runs with that said.
export const planForBaseSkew = (
  planned: readonly string[],
  paths: readonly string[] | undefined,
  ctx: DriftContext,
): SkewPlan => {
  if (paths === undefined) {
    return {
      suites: planned,
      skipped: [],
      cautioned: [],
      note:
        'Could not compare dev with the main this preview was built on, ' +
        "so any difference may include changes that are not this PR's.",
    }
  }
  const reached = suitesReachedByPaths(paths, ctx)
  const skipped = planned.filter((suite) => reached.byDirectory.has(suite))
  const cautioned = planned.filter(
    (suite) => !reached.byDirectory.has(suite) && reached.byRow.has(suite),
  )
  const lines = [
    skipped.length > 0
      ? `Not run, because dev and this preview differ under the suite's own ` +
        `code: ${names(skipped)}. Update the branch, or wait for dev to ` +
        'deploy main.'
      : '',
    cautioned.length > 0
      ? `Caution: dev and this preview differ in shared code that ` +
        `${names(cautioned)} can reach, so part of a difference may not be ` +
        "this PR's."
      : '',
  ].filter((line) => line.length > 0)
  return {
    suites: planned.filter((suite) => !skipped.includes(suite)),
    skipped,
    cautioned,
    note: lines.join(' '),
  }
}
