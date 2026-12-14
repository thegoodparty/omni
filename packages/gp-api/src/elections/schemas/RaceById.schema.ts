import { createZodDto } from 'nestjs-zod'
import { z } from 'zod'

export class RaceByIdSchema extends createZodDto(
  z.object({
    // The elections-database race id, which is what GET /v1/elections/races-by-year
    // returns as `RaceListItem.id`. Not the BallotReady race hash.
    //
    // `z.guid()`, not `z.uuid()`: the column is `@db.Uuid`, which accepts ids
    // whose version or variant digits are not RFC-shaped, and `z.uuid()` would
    // answer 400 for those before the lookup ran (see src/jobs/AGENTS.md).
    raceId: z.guid(),
  }),
) {}
