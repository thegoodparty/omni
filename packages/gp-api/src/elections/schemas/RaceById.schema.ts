import { createZodDto } from 'nestjs-zod'
import { z } from 'zod'

export class RaceByIdSchema extends createZodDto(
  z.object({
    // The elections-database race id, which is what GET /v1/elections/races-by-year
    // returns as `RaceListItem.id`. Not the BallotReady race hash.
    raceId: z.uuid(),
  }),
) {}
