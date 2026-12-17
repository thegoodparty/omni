// Cases that have repeated a regression on runs where nothing changed, keyed
// `suite/case`. Each entry's two GitHub Actions runs are in its note: a steady
// difference between dev and a preview passes any number of re-checks, so only
// a record of "this also happens when nothing changed" stops it from reading
// WORSE.
//
// The bar for adding an entry: the same case regressed on two runs whose diff
// could not reach the suite. Keep the list short, because every entry is a case
// the judge is blind to.
//
// It lives here and not in the eval files: an edit to an eval file puts its
// suite on the guard's floor and buys a run.

export const NOISE_LIST: ReadonlySet<string> = new Set([
  // Runs 45657285593 and 46463105985.
  'top_community_issues/a1-baseline',
])

export const isNoisyCase = (suite: string, caseId: string): boolean =>
  NOISE_LIST.has(`${suite}/${caseId}`)
