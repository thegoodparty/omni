import { randomUUID } from 'node:crypto'
import { appendFileSync } from 'node:fs'
import {
  defineExpectedResultEvalSuite,
  type ExpectedResultCheckContext,
  type ExpectedResultRunContext,
} from '@goodparty_org/judge'
import { describe, expect, it } from 'vitest'
import { z } from 'zod'
import {
  designFindingKinds,
  designReviewer,
  designReviewInstructions,
  designReviewRules,
} from '../src/design'
import { modelId, reviewModel } from '../src/model'
import {
  reviewLimits,
  runReview,
  runSnapshotReview,
  type Finding,
  type ReviewDraft,
  type ReviewResult,
} from '../src/runner'
import { git, snapshot } from '../src/snapshot'
import fixtures from './design-review.cases.json'
import { discoveryBatches, runDiscoveryReplay } from './design-review.discovery'
import { runDispositionReplays } from './design-review.dispositions'
import { evidencePackets, runEvidenceReplays } from './design-review.evidence'
import { withPromptedJson } from './design-review.format'
import { runSkillReview, skillRef } from './design-review.skill'

const sha = z.string().regex(/^[a-f0-9]{40}$/)
const cases = z
  .array(
    z.object({
      pr: z.number().int().positive(),
      head: sha,
      base: sha.optional(),
      rulesSha: sha,
      verdict: z.enum(['would_block', 'would_allow', 'out_of_scope']),
      why: z.string().min(1),
      mustFind: z
        .array(
          z.tuple([
            z.string().min(1),
            z.string().min(1),
            z.enum(designFindingKinds),
          ]),
        )
        .default([]),
      mustIgnore: z
        .array(z.tuple([z.string().min(1), z.string().min(1)]))
        .default([]),
    }),
  )
  .parse(fixtures)

const preflight = process.env.DESIGN_REVIEW_PREFLIGHT === '1'
const focus = process.env.DESIGN_REVIEW_EVAL_FOCUS
if (focus && focus !== 'evidence' && focus !== 'discovery')
  throw new Error(`Unknown focused design replay: ${focus}`)
const outputFormat =
  !focus && process.env.DESIGN_REVIEW_EVAL_FORMAT === 'prompted'
    ? 'prompted'
    : 'native'
const citationMode =
  !focus && process.env.DESIGN_REVIEW_EVAL_CITATIONS === 'source'
    ? 'source'
    : 'quoted'
const nativeModel = preflight ? undefined : reviewModel()
const model =
  nativeModel && outputFormat === 'prompted'
    ? withPromptedJson(nativeModel)
    : nativeModel
const reportPath = process.env.DESIGN_REVIEW_EVAL_REPORT
const comparison = !focus && process.env.DESIGN_REVIEW_EVAL_COMPARISON === '1'
const dispositions =
  !focus && process.env.DESIGN_REVIEW_EVAL_DISPOSITIONS === '1'
const focusCases = {
  evidence: [3478, 4119, 4154],
  discovery: [4194],
}

type EvalCase = (typeof cases)[number]
type EvalOutput = Pick<ReviewResult, 'verdict'> & {
  findings: (Finding & { source: string })[]
}
type EvidenceOutput = {
  evidence: { variant: string; status: string; reason?: string }[]
}
type RunOutput = EvalOutput | EvidenceOutput | { preflight: true }

const grade = (input: EvalCase, { verdict, findings }: EvalOutput) => {
  const matches = (file: string, code: string, kind?: Finding['kind']) =>
    findings.some(
      (finding) =>
        (!kind || finding.kind === kind) &&
        finding.path.endsWith(`/${file}`) &&
        finding.source.includes(code),
    )
  const missing = input.mustFind.filter(
    ([file, code, kind]) => !matches(file, code, kind),
  )
  const unexpected = input.mustIgnore.filter(([file, code]) =>
    matches(file, code),
  )
  const verdictMatch = verdict === input.verdict
  return {
    pass: verdictMatch && !missing.length && !unexpected.length,
    verdictMatch,
    missing,
    unexpected,
    wrongKind: missing.filter(([file, code]) => matches(file, code)),
    excerptsMatchingSource: findings.filter(
      ({ source, evidence }) => evidence && source.includes(evidence),
    ).length,
  }
}

const suite = {
  run: async (
    input: EvalCase,
    { annotate }: ExpectedResultRunContext,
    trial?: number,
  ): Promise<RunOutput> => {
    const { head, rulesSha } = input
    const base = input.base ?? git(['rev-parse', `${head}^1`]).trim()
    const refs = { base, head }
    const rules = designReviewRules((path) =>
      git(['show', `${rulesSha}:${path}`]),
    )
    const reviewDate = new Date(
      git(['show', '-s', '--format=%cI', rulesSha]).trim(),
    )
      .toISOString()
      .slice(0, 10)
    const { roots, includesPath, scopePatch } = designReviewer
    const reviewSnapshot = snapshot(refs, roots, includesPath, scopePatch)
    const { addedLines, files } = reviewSnapshot
    const lines = [...addedLines.values()]
    for (const [suffix, code] of input.mustFind) {
      expect(
        lines.some(
          ({ path, source }) =>
            path.endsWith(`/${suffix}`) && source.includes(code),
        ),
        `Fixture anchor missing: ${suffix}: ${code}`,
      ).toBe(true)
    }
    for (const [suffix, code] of input.mustIgnore) {
      expect(
        files.some(
          ({ path, patch }) =>
            path.endsWith(`/${suffix}`) &&
            patch
              .split('\n')
              .some(
                (line) =>
                  /^\+\[(?:L\d+|unchanged)\] /.test(line) &&
                  line.slice(line.indexOf('] ') + 2).includes(code),
              ),
        ),
        `Fixture anchor missing: ${suffix}: ${code}`,
      ).toBe(true)
    }

    const packets =
      focus === 'evidence'
        ? evidencePackets(input.pr, refs, reviewSnapshot)
        : undefined
    if (focus === 'evidence' && !packets)
      throw new Error(`Missing evidence packets: #${input.pr}`)
    const batches =
      focus === 'discovery' ? discoveryBatches(reviewSnapshot) : undefined
    if (batches) {
      const batchedIds = batches.flatMap(({ snapshot }) => [
        ...snapshot.addedLines.keys(),
      ])
      expect(batches.length).toBeGreaterThan(1)
      expect(batchedIds.sort()).toEqual([...addedLines.keys()].sort())
    }

    if (!model) {
      expect(addedLines.size > 0).toBe(input.verdict !== 'out_of_scope')
      return { preflight: true }
    }

    const instructions = designReviewInstructions(rules, reviewDate)
    const reviewer = { ...designReviewer, instructions: () => instructions }
    const metadata = {
      pr: input.pr,
      ...refs,
      rulesSha,
      reviewDate,
      reviewerSha:
        process.env.GITHUB_SHA ??
        (focus ? git(['rev-parse', 'HEAD']).trim() : undefined),
      model: `bedrock/${modelId}`,
      effort: model.providerOptions.bedrock.effort,
      outputFormat,
      citationMode,
      expectedVerdict: input.verdict,
      ...(focus && { replayId: randomUUID(), trial, limits: reviewLimits }),
    }
    if (packets) {
      const orderedPackets =
        trial === 2 ? ([packets[1], packets[0]] as const) : packets
      const reviews = await runEvidenceReplays(
        orderedPackets,
        model,
        instructions,
      )
      for (const [index, review] of reviews.entries()) {
        if (reportPath) {
          appendFileSync(
            reportPath,
            `${JSON.stringify({ ...metadata, armOrder: index + 1, ...review })}\n`,
          )
        }
        await annotate(
          `${review.reason ?? review.status} · ${review.candidates.length} leads · ${review.provenance.sourceLines} lines of evidence · ${review.durationMs}ms`,
          review.variant,
        )
      }
      return {
        evidence: reviews.map(({ variant, status, reason }) => ({
          variant,
          status,
          reason,
        })),
      }
    }

    let draft: ReviewDraft | undefined
    const result = batches
      ? await runSnapshotReview(reviewer, () => reviewSnapshot, model, {
          onDraft: (response) => {
            draft = response
          },
        })
      : await runReview(reviewer, refs, model, citationMode)
    const sourceAt = (path: string, line: number) =>
      lines.find((anchor) => anchor.path === path && anchor.line === line)
        ?.source ?? ''
    const withSource = (
      review: Pick<ReviewResult, 'verdict' | 'findings'>,
    ): EvalOutput => ({
      verdict: review.verdict,
      findings: review.findings.map((finding) => ({
        ...finding,
        source: sourceAt(finding.path, finding.line),
      })),
    })
    if (reportPath) {
      const record = {
        ...metadata,
        ...((comparison || dispositions || focus) && { variant: 'ci' }),
        ...(batches && { armOrder: 1, draft }),
        grade: grade(input, withSource(result)),
        ...result,
      }
      appendFileSync(reportPath, `${JSON.stringify(record)}\n`)
    }
    const diagnostics = result.outputDiagnostics
      ? ` · ${JSON.stringify(result.outputDiagnostics)}`
      : ''
    await annotate(
      `bedrock/${modelId} · ${head} · ${result.reason ?? result.verdict}${diagnostics} · ${result.durationMs}ms · ${JSON.stringify(result.usage ?? {})}`,
      'review-run',
    )
    if (batches) {
      const order = trial === 2 ? [true, false] : [false, true]
      for (const [index, seeded] of order.entries()) {
        const variant = seeded ? 'seeded-batches' : 'batches'
        const review = await runDiscoveryReplay(
          batches,
          reviewer,
          model,
          seeded,
        )
        const scored = grade(input, withSource(review))
        if (reportPath) {
          appendFileSync(
            reportPath,
            `${JSON.stringify({ ...metadata, variant, armOrder: index + 2, ...review, grade: scored })}\n`,
          )
        }
        await annotate(
          `${review.reason ?? review.verdict} · ${scored.pass ? 'match' : 'mismatch'} · ${review.batches.filter(({ verdict }) => verdict !== 'not_evaluated').length}/${review.batches.length} batches completed · ${review.durationMs}ms`,
          variant,
        )
      }
    }
    if (comparison) {
      const skill = await runSkillReview(refs, files, model, {
        rules,
        reviewDate,
      })
      if (reportPath) {
        const record = { ...metadata, variant: 'skill', skillRef, ...skill }
        appendFileSync(reportPath, `${JSON.stringify(record)}\n`)
      }
      await annotate(
        `${skill.verdict} · ${skill.sourceReads} source reads · ${skill.durationMs}ms`,
        'skill-review',
      )
    }
    if (dispositions) {
      const { onePass, twoPass } = await runDispositionReplays(
        { files, addedLines },
        model,
        instructions,
      )
      for (const [variant, review] of [
        ['dispositions', onePass],
        ['verified', twoPass],
      ] as const) {
        const scored = grade(input, withSource(review))
        const unraisedAnchors = input.mustFind.filter(
          ([file, code]) =>
            !review.candidates.some(
              ({ path, line }) =>
                path.endsWith(`/${file}`) &&
                sourceAt(path, line).includes(code),
            ),
        )
        if (reportPath) {
          appendFileSync(
            reportPath,
            `${JSON.stringify({ ...metadata, variant, ...review, grade: { ...scored, unraisedAnchors } })}\n`,
          )
        }
        await annotate(
          `${review.reason ?? review.verdict} · ${scored.pass ? 'match' : 'mismatch'} · ${review.candidates.length} candidates · ${review.durationMs}ms`,
          variant,
        )
      }
    }
    return withSource(result)
  },
  cases: cases
    .filter(({ pr }) => !focus || focusCases[focus].includes(pr))
    .map((input) => ({
      id: `${input.pr}-${input.head.slice(0, 12)}`,
      input,
      check: ({
        output,
      }: Pick<ExpectedResultCheckContext<RunOutput>, 'output'>) => {
        if ('preflight' in output) return
        if ('evidence' in output) {
          for (const { variant, status, reason } of output.evidence)
            expect(status, `${variant}: ${reason ?? status}`).toBe('complete')
          return
        }
        expect(output.verdict, input.why).toBe(input.verdict)
        const { missing, unexpected } = grade(input, output)
        const [file, code, kind] = missing[0] ?? []
        expect(missing, `Missing ${kind}: ${file}: ${code}`).toHaveLength(0)
        const [ignoredFile, ignoredCode] = unexpected[0] ?? []
        expect(
          unexpected,
          `Unexpected finding: ${ignoredFile}: ${ignoredCode}`,
        ).toHaveLength(0)
      },
    })),
}

if (focus) {
  describe('design_review', () => {
    for (const { id, input, check } of suite.cases) {
      for (let trial = 1; trial <= (preflight ? 1 : 3); trial++) {
        it(`${id} trial ${trial}`, async (context) => {
          const output = await suite.run(
            input,
            {
              annotate: async (message, type) => {
                await context.annotate(message, type)
              },
            },
            trial,
          )
          check({ output })
        })
      }
    }
  })
}

export default focus
  ? undefined
  : defineExpectedResultEvalSuite('design_review', suite)
