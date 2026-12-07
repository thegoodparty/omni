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
      return { note: 'WORSE. Read the job summary before merging.' }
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
