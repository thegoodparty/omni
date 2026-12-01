import { z } from 'zod'
import { codifierFamilyOf, officeTitleOnly } from './ordinanceJurisdiction'
import { marksCurrentCopy } from './codeDocumentEdition'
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
  // `.overwrite` keeps the type a plain string AND the generated JSON Schema
  // unchanged, so the run's manifest is identical; only the value a run starts
  // with differs. Trailing prose after a recognised office title is cut here, so
  // the native run's first message never carries it (a5).
  office: z
    .string()
    .min(1)
    .max(256)
    .overwrite((value) => officeTitleOnly(value)),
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
      // Trimmed: ".min(1)" alone accepts whitespace, and an evidence string of
      // spaces names nothing. This is the only evidence rule — a thin result is
      // allowed to carry the official page as its pointer, so there is no
      // separate thin-result refine.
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
  // `ok` claims you read the current consolidated code, and a body you never
  // opened cannot support it. The confidence rubric makes "medium" mean
  // snippet-verified behind a wall and "high" mean body-verified, so `ok` at
  // "medium" is the exact pairing the judge caught: a Cloudflare-walled
  // municipal.codes recorded as current law. A walled or snippet-only result is
  // `partial`. Refused at submit so a false "ok" is never published.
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
  // `host_type` is a claim about the URL, so the URL has to support it. The
  // judge caught `host_type: "encodeplus"` asserted over a URL with no such
  // evidence. A recognised codifier host must be labelled with its own family
  // (never `city_gov`/`other` on a codifier URL, never `encodeplus` on a
  // codepublishing one); an unrecognised host may only be `city_gov` or
  // `other`. The URL is right there, so this is checkable, not editorial.
  .superRefine((output, ctx) => {
    const source = output.code_source
    if (!source) return
    const family = codifierFamilyOf(source.url)
    const issue =
      family !== null
        ? source.host_type === family
          ? null
          : `this URL is on ${family}, so host_type must be "${family}", not ` +
            `"${source.host_type}"`
        : source.host_type === 'city_gov' || source.host_type === 'other'
          ? null
          : `host_type "${source.host_type}" needs that codifier's own URL; ` +
            'use "city_gov" or "other" for any other host'
    if (issue) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['code_source', 'host_type'],
        message: issue,
      })
    }
  })
  // A consolidated code published as a PDF on the town's own site is versioned:
  // a posted "November 2024" edition and a "June 2026" edition look alike and
  // read alike. Claiming `ok` — current law — therefore needs either the edition
  // it is current as of, or the town's own statement that this copy IS the
  // current one ("Current General Bylaws"). Neither is optional: without one,
  // there is nothing distinguishing this document from a superseded one, so the
  // honest quality is "partial" and `verified_evidence`/`code_capture.note` says
  // the edition is undated. This is the enforceable half of the a9 finding;
  // WHICH of two dated candidates is newer is `codeDocumentEdition`'s job.
  .superRefine((output, ctx) => {
    if (output.data_quality !== 'ok') return
    if (output.code_source?.host_type !== 'city_gov') return
    const edition = output.code_source.edition_or_date
    if (edition !== null && edition !== undefined && edition.trim() !== '') {
      return
    }
    if (
      marksCurrentCopy(
        `${output.jurisdiction.verified_evidence} ${output.code_capture?.note ?? ''}`,
      )
    ) {
      return
    }
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['code_source', 'edition_or_date'],
      message:
        'a city-hosted code recorded as "ok" must name its effective or ' +
        'edition date, or say the official site marks this copy as current; ' +
        'otherwise record data_quality "partial" and explain the edition is ' +
        'undated',
    })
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
