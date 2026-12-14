import { z } from 'zod'

export const RaceListItemSchema = z.object({
  // The elections-database race id. Not the BallotReady race hash — see
  // `brHashId` for that.
  id: z.string(),
  // The BallotReady race hash for this row (`Race.br_hash_id`), which is what
  // gp-api readers key `campaign.details.raceId` on. Nullable upstream, and
  // nullish here for the same deploy-ordering window as `isPrimary` below: a
  // gp-api can call an election-api still running older code that predates the
  // field. The onboarding office picker hands it over when a hydration fails
  // instead of the row `id`, which no reader resolves as a race hash.
  brHashId: z.string().nullish(),
  brPositionId: z.string(),
  position: z.object({
    name: z.string(),
    level: z.string(),
    state: z.string(),
    normalizedPosition: z.object({ name: z.string() }).optional(),
  }),
  election: z.object({
    electionDay: z.string(),
  }),
  // Optional only to survive a deploy-ordering window: gp-api validates the
  // election-api response against this schema, and a given gp-api can call an
  // election-api still running older code that predates these fields (notably a
  // PR preview, whose gp-api targets the dev election-api until this PR merges
  // and dev redeploys). election-api populates them from Race.isPrimary/isRunoff
  // via the positionId join — this just tolerates the environment that lags.
  isPrimary: z.boolean().nullish(),
  isRunoff: z.boolean().nullish(),
  city: z.string().nullable().optional(),
  district: z.string().nullable().optional(),
})

export const RaceListItemArraySchema = z.array(RaceListItemSchema)
export type RaceListItem = z.infer<typeof RaceListItemSchema>
