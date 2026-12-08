export const GuardOutcomes = [
  'no_suite_reached',
  'BETTER',
  'NO DIFFERENCE FOUND',
  'WORSE',
  'VOID',
  "CAN'T JUDGE",
  'preview not ready',
  'judge crashed',
] as const
export type GuardOutcome = (typeof GuardOutcomes)[number]

export interface GuardCheckResult {
  readonly note: string
}

export const mapGuardOutcome = (outcome: GuardOutcome): GuardCheckResult => {
  switch (outcome) {
    case 'no_suite_reached':
      return { note: 'No suite reached.' }
    case 'BETTER':
      return { note: 'BETTER.' }
    case 'NO DIFFERENCE FOUND':
      return { note: 'NO DIFFERENCE FOUND.' }
    case 'WORSE':
      return {
        note: 'WORSE: a case repeated a regression, so this check fails.',
      }
    case 'VOID':
      return {
        note: 'VOID: an arm changed under this suite while it ran, so nothing was compared.',
      }
    case "CAN'T JUDGE":
      return {
        note: "CAN'T JUDGE: not every pair the suite needed was judged.",
      }
    case 'preview not ready':
      return {
        note: "The PR's preview did not serve this commit within 10 minutes, so nothing was judged.",
      }
    case 'judge crashed':
      return { note: 'The judge crashed or reported no verdict.' }
  }
}

export const worseSteps = (runId: string, resultsUploaded: boolean): string =>
  [
    '**What to do next:**',
    '',
    resultsUploaded
      ? `1. Save the evidence before you push anything else. Every push re-runs the guard and overwrites the PR comment: \`gh run download ${runId} -n guard-results -D /tmp/guard-${runId}\`.`
      : `1. Save the evidence before you push anything else. Every push re-runs the guard and overwrites the PR comment. This run uploaded no results file, so save its job log: \`gh run view ${runId} --log > /tmp/guard-${runId}.log\`.`,
    "2. Can you point to the line in this PR's diff that produces the behavior the evidence quotes?",
    '   - Yes: it is a real regression. Fix the code, or, if the behavior change is intended, update or retire the case in this PR.',
    '   - No: stop. Do not edit or retire the case, do not add it to the noise list (`packages/judge/src/noiseList.ts`), and do not push to re-roll the guard. Hand a person the suite, the case and the evidence; it is their call. The check stays red until they decide.',
  ].join('\n')

// A required guard blocks a PR on a regression a case repeated, never on a run
// that could not compare: CAN'T JUDGE, VOID, a crash or a slow preview is about
// the run, not the PR. Read per suite, so the headline cannot hide a WORSE.
export const failsCheck = (outcome: GuardOutcome): boolean =>
  outcome === 'WORSE'

// Several suites can run at once and the check is one check for the PR, so
// their outcomes collapse to the worst one.
const SEVERITY: readonly GuardOutcome[] = [
  'judge crashed',
  'preview not ready',
  'WORSE',
  'VOID',
  "CAN'T JUDGE",
  'NO DIFFERENCE FOUND',
  'BETTER',
  'no_suite_reached',
]

export const worstOutcome = (
  outcomes: readonly GuardOutcome[],
): GuardOutcome => {
  if (outcomes.length === 0) return 'no_suite_reached'
  for (const candidate of SEVERITY) {
    if (outcomes.includes(candidate)) return candidate
  }
  throw new Error('worstOutcome: no outcome matched the severity table')
}
