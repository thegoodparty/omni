import { z } from 'zod'
import {
  OrdinanceArtifactSchema,
  OrdinanceCodeSourceSchema,
} from '../schemas/ordinanceArtifact.schema'

// The original input contract in gp-api's names, plus the run's owner. Every
// optional field is nullable rather than omitted, because the dispatcher sends
// the keys it has and the judge's route drops a key it does not.
export const FindExistingOrdinancesInputSchema = z.object({
  organizationSlug: z.string().min(1).max(128),
  state: z.string().regex(/^[A-Z]{2}$/),
  office: z.string().min(1).max(256),
  county: z.string().min(1).max(128).nullish(),
  userProvidedCodeUrl: z
    .string()
    .regex(/^https?:\/\//)
    .max(2048)
    .nullish(),
})
export type FindExistingOrdinancesInput = z.infer<
  typeof FindExistingOrdinancesInputSchema
>

const TocEntrySchema = z.object({
  title: z.string().min(1).max(512),
  number: z.string().min(1).max(32).optional(),
})

// The original output contract minus the three fields gp-api knows:
// organization_slug and generated_for_run_id are the run's, and generated_at is
// the artifact's own clock. `findExistingOrdinancesArtifact` adds them back, so
// both engines publish one shape.
export const FindExistingOrdinancesOutputSchema = z
  .object({
    schema_version: z.literal(1),
    jurisdiction: z.object({
      state: z.string().min(1),
      place: z.string().min(1).max(128),
      verified_evidence: z
        .string()
        .min(1)
        .max(1000)
        .refine((value) => value.trim().length > 0, {
          message: 'verified_evidence cannot be blank',
        }),
    }),
    code_found: z.boolean(),
    code_source: OrdinanceCodeSourceSchema.nullable(),
    confidence: z.enum(['high', 'medium', 'low']),
    data_quality: z.enum([
      'ok',
      'partial',
      'uncodified',
      'not_found',
      'ambiguous',
    ]),
    toc: z.array(TocEntrySchema).max(200).optional(),
    // The PMF Engine's run shipped an access kit of files from a workspace.
    // This engine has no workspace and uploads nothing, so the field stays in
    // the contract at its honest value and `note` carries what a future reader
    // needs instead.
    code_capture: z.object({
      saved: z.literal(false),
      files: z.array(z.never()).max(0),
      note: z.string().max(500).nullish(),
    }),
  })
  // A found result must carry the source it was found at, so a code_found:true
  // artifact with a null code_source is malformed, not an uncodified pointer.
  .superRefine((output, ctx) => {
    if (output.code_found && output.code_source === null) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['code_source'],
        message: 'code_found true requires a code_source',
      })
    }
  })
  // A no-data conclusion is not a high-confidence one: "not found" at high
  // confidence reads as a claim the absence was proven.
  .superRefine((output, ctx) => {
    if (output.code_found) return
    if (output.data_quality === 'not_found' && output.confidence === 'high') {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['confidence'],
        message:
          'not_found cannot be high confidence: a code you did not find is ' +
          'at most medium, and low when nothing tied to this place was found',
      })
    }
  })
  // "ok" claims the current consolidated code was read. A walled or
  // snippet-only verification is "partial", never "ok".
  .superRefine((output, ctx) => {
    if (output.data_quality !== 'ok' || output.confidence !== 'medium') return
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['data_quality'],
      message:
        'data_quality "ok" needs a body you read, which is confidence "high": ' +
        'a walled or snippet-only verification is "partial"',
    })
  })
  // A code published as a PDF on the town's own site is versioned, and "ok"
  // says this copy IS current law. Without the edition it is current as of,
  // nothing distinguishes it from a superseded edition.
  .superRefine((output, ctx) => {
    if (output.data_quality !== 'ok') return
    if (output.code_source?.host_type !== 'city_gov') return
    const edition = output.code_source.edition_or_date
    if (edition !== null && edition !== undefined && edition.trim() !== '') {
      return
    }
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['code_source', 'edition_or_date'],
      message:
        'a city-hosted code recorded as "ok" must name its effective or ' +
        'edition date; otherwise record data_quality "partial" and say the ' +
        'edition is undated',
    })
  })
export type FindExistingOrdinancesOutput = z.infer<
  typeof FindExistingOrdinancesOutputSchema
>

export const CODE_CAPTURE_NOT_SAVED_NOTE =
  'No files could be saved: this run reads the code in place and keeps no ' +
  'workspace. The code_source pointer is the retrieval path.'

// The artifact either engine publishes, so the ingest path and the judge read
// one shape from either.
export const findExistingOrdinancesArtifact = (
  output: FindExistingOrdinancesOutput,
  run: { runId: string; organizationSlug: string; generatedAt: string },
) =>
  OrdinanceArtifactSchema.parse({
    ...output,
    organization_slug: run.organizationSlug,
    generated_for_run_id: run.runId,
    generated_at: run.generatedAt,
  })
