import { z } from 'zod'
import {
  codeSourceRequired,
  OrdinanceArtifactSchema,
  OrdinanceCodeSourceSchema,
} from '../schemas/ordinanceArtifact.schema'

// The manifest's input_schema in gp-api's names, plus the run's owner. The
// manifest declares `additionalProperties: false`, so every optional field is
// nullable rather than omitted: the dispatcher sends the keys it has, and the
// route's snake_case conversion drops a key it does not.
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

// The manifest's output_schema minus the three fields gp-api knows:
// organization_slug and generated_for_run_id are the run's, and generated_at is
// the artifact's own clock (the model cannot know it). `findExistingOrdinancesArtifact`
// adds all three back, so both engines publish one shape.
export const FindExistingOrdinancesOutputSchema = z
  .object({
    schema_version: z.literal(1),
    jurisdiction: z.object({
      state: z.string().min(1),
      place: z.string().min(1).max(128),
      verified_evidence: z.string().min(1).max(1000),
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
    // The PMF Engine's run shipped an access kit for a future agent to reuse
    // its already-fetched work: files the runner uploaded from the workspace, a
    // saved Municode TOC, page snapshots. gp-api's engine has no workspace and
    // uploads nothing, so the field stays in the contract at its honest value
    // for that engine — nothing saved — and `note` says why.
    code_capture: z.object({
      saved: z.literal(false),
      files: z.array(z.never()).max(0),
      note: z.string().max(500).nullish(),
    }),
  })
  .superRefine(codeSourceRequired)
  // A no-data conclusion is not a high-confidence one. The judge found a run
  // return `not_found` with `confidence: high`, which reads as a claim the
  // absence was proven; the honest ceiling is medium, and anything that found
  // nothing at all is low. Enforced here so a wrong pairing is refused at
  // submit rather than published.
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
  // A thin result still owes the reader what it checked. The judge found runs
  // that concluded "no city website" and handed over no pointer at all, which
  // leaves an official with nothing to follow up; the honest thin artifact
  // carries the best official page it verified, even at low confidence.
  .superRefine((output, ctx) => {
    const thin =
      !output.code_found ||
      output.data_quality === 'not_found' ||
      output.data_quality === 'uncodified' ||
      output.data_quality === 'ambiguous'
    if (!thin || output.code_source !== null) return
    if (output.jurisdiction.verified_evidence.trim().length === 0) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['code_source'],
        message:
          'a thin result with no code_source must say in verified_evidence ' +
          'what was checked, so the reader can tell work from absence',
      })
    }
  })
export type FindExistingOrdinancesOutput = z.infer<
  typeof FindExistingOrdinancesOutputSchema
>

export const CODE_CAPTURE_NOT_SAVED_NOTE =
  'No files could be saved: this run reads the code in place and keeps no ' +
  'workspace. The code_source pointer is the retrieval path.'

// The artifact either engine publishes, so the ingest path and the judge read
// one shape from either. The output schema is OrdinanceArtifactSchema without
// these three fields.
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
