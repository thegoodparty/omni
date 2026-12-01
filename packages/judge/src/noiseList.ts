// suite -> case id -> criteria that have repeated a regression on runs where
// nothing changed. Each entry names the two GitHub Actions runs it repeated on.
//
// A steady difference between dev and a preview passes any number of
// re-checks, so only a record of "this also happens when nothing changed"
// stops it from reading WORSE. A listed criterion can still show as a possible
// regression; it just never makes its suite WORSE.
//
// The bar for adding an entry: the same case regressed on the same criterion
// on two runs whose diff could not reach the suite. Name both runs. Keep the
// list short, because every entry is a criterion the judge is blind to on that
// case.
//
// It lives here and not in the eval files: an edit to an eval file puts its
// suite on the guard's floor and buys a run.

type NoiseEntry = {
  readonly criterion: string
  readonly runs: readonly [string, string]
}

export const NOISE_LIST: Readonly<
  Record<string, Readonly<Record<string, readonly NoiseEntry[]>>>
> = {
  priority_flow: {
    'scenario-complaint-to-problem': [
      { criterion: 'user_utility', runs: ['45657285593', '46463105985'] },
    ],
  },
  top_community_issues: {
    'a1-baseline': [
      { criterion: 'task_success', runs: ['45657285593', '46463105985'] },
      { criterion: 'user_utility', runs: ['45657285593', '46463105985'] },
    ],
  },
}

export const noisyCriteria = (
  suite: string,
  caseId: string,
): readonly string[] =>
  (NOISE_LIST[suite]?.[caseId] ?? []).map(({ criterion }) => criterion)
