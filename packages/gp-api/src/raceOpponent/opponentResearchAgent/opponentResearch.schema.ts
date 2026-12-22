import { formatISO } from 'date-fns'
import { z } from 'zod'

const OpponentResearchRaceContextSchema = z.object({
  officeName: z
    .string()
    .min(1)
    .describe(
      'Readable office the opponent is running for (e.g. "Fayetteville ' +
        'City Council").',
    ),
  state: z
    .string()
    .regex(/^[A-Z]{2}$/)
    .describe('2-letter state code (e.g. NC).'),
  city: z.string().min(1).nullish(),
  electionDate: z.string().nullable().optional(),
})
export const OpponentResearchInputSchema = z.strictObject({
  organizationSlug: z.string().min(1),
  opponent: z.strictObject({
    fullName: z
      .string()
      .min(1)
      .describe(
        "The opponent's full name. Used for source discovery via webSearch " +
          'and to confirm a fetched page is about this person, not a ' +
          'same-named one.',
      ),
    websiteUrl: z
      .string()
      .min(1)
      .nullish()
      .describe(
        "Optional hint: the opponent's campaign website. Fetch it directly " +
          'when present; discover it via webSearch when null.',
      ),
    socialUrls: z
      .array(z.string().min(1))
      .default([])
      .describe("Optional hints: the opponent's public social profiles."),
    isIncumbent: z
      .boolean()
      .nullish()
      .describe(
        'true if known to be the incumbent, false if known not to be, null ' +
          'if unknown.',
      ),
  }),
  raceContext: OpponentResearchRaceContextSchema,
  candidatePlatform: z
    .strictObject({
      background: z.string().nullish(),
      issues: z.string().nullish(),
    })
    .nullish()
    .describe(
      "The candidate's own platform, for context only: it frames which " +
        'contrasts matter. Never research the candidate here, and never let ' +
        'it change an opponent finding.',
    ),
})
export type OpponentResearchInput = z.infer<typeof OpponentResearchInputSchema>

const OpponentFindingSchema = z.strictObject({
  claim: z
    .string()
    .min(1)
    .describe(
      'The vulnerability stated plainly: what the candidate could draw a ' +
        "contrast on, grounded in the opponent's own public conduct.",
    ),
  source_url: z
    .url({ protocol: /^https?$/ })
    .describe(
      'The source actually read: the finalUrl returned after any redirect.',
    ),
  source_extract: z
    .string()
    .min(1)
    .describe(
      'A verbatim passage from the fetched page that substantiates the ' +
        'claim. It MUST appear literally in the page text this run read.',
    ),
  category: z
    .enum(['record', 'statements', 'funding', 'conflicts', 'narrative'])
    .describe('Which vulnerability category this finding belongs to.'),
  source_title: z.string().min(1).optional(),
  occurred_at: z.iso
    .date()
    .nullish()
    .describe(
      'The day the event itself happened, as the page states it. Not the ' +
        'retrieval date, and absent when the page dates nothing.',
    ),
})

export const OpponentResearchOutputSchema = z
  .strictObject({
    generated_at: z.iso.datetime({ offset: true }).optional(),
    residency_data: z.literal('unavailable'),
    findings: z.array(OpponentFindingSchema),
  })
  .overwrite((output) => ({
    ...output,
    generated_at: output.generated_at ?? formatISO(new Date()),
  }))
export type OpponentResearchOutput = z.infer<
  typeof OpponentResearchOutputSchema
>
