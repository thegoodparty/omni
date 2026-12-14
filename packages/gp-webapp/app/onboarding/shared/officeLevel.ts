import { BallotReadyPositionLevel } from '@goodparty_org/contracts'

const BALLOT_READY_LEVELS = new Set<string>(
  Object.values(BallotReadyPositionLevel),
)

/**
 * A lean `races-by-year` row carries the display office level ('City',
 * 'Judicial', …) while `details.ballotLevel` is validated against the
 * BallotReady enum ('CITY', …), so a picker that hands a lean row over without
 * hydrating has to translate it. A display level the enum has no member for
 * (`Judicial`) yields nothing: an unset level is readable, a rejected campaign
 * update is not.
 */
export const toBallotReadyPositionLevel = (
  level: string | undefined,
): string | undefined => {
  const upper = level?.toUpperCase()
  return upper && BALLOT_READY_LEVELS.has(upper) ? upper : undefined
}
