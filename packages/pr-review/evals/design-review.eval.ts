import { randomUUID } from 'node:crypto'
import { appendFileSync, readFileSync } from 'node:fs'
import {
  defineExpectedResultEvalSuite,
  type ExpectedResultCheckContext,
  type ExpectedResultRunContext,
} from '@goodparty_org/judge'
import { describe, expect, it } from 'vitest'
import {
  designReviewer,
  designReviewInstructions,
  designReviewRules,
} from '../src/design'
import { designSource } from '../src/design-source'
import { modelId, reviewModel } from '../src/model'
import {
  reviewLimits,
  runSnapshotReview,
  type ReviewDraft,
} from '../src/runner'
import { git } from '../src/snapshot'
import {
  caseId,
  cases,
  grade,
  loadCase,
  originalRulebook,
  type EvalCase,
  type EvalOutput,
} from './design-review.fixtures'
import { discoveryBatches, runDiscoveryReplay } from './design-review.discovery'
import { runDispositionReplays } from './design-review.dispositions'
import { evidencePackets, runEvidenceReplays } from './design-review.evidence'
import { withPromptedJson } from './design-review.format'
import { runSkillReview, skillRef } from './design-review.skill'

const preflight = process.env.DESIGN_REVIEW_PREFLIGHT === '1'
const focus = process.env.DESIGN_REVIEW_EVAL_FOCUS
if (
  focus &&
  focus !== 'evidence' &&
  focus !== 'discovery' &&
  focus !== 'source'
)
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
const historical = process.env.DESIGN_REVIEW_EVAL_HISTORICAL === '1'
const focusCases = {
  evidence: [3478, 4119, 4154],
  discovery: [4194],
  source: [3478, 4119, 4154, 4194],
}

type EvidenceOutput = {
  evidence: { variant: string; status: string; reason?: string }[]
}
type RunOutput = EvalOutput | EvidenceOutput | { preflight: true }

const reviewerSha = git(['rev-parse', 'HEAD']).trim()
const reviewDateNow = new Date().toISOString().slice(0, 10)

const suite = {
  run: async (
    input: EvalCase,
    { annotate }: ExpectedResultRunContext,
    trial?: number,
  ): Promise<RunOutput> => {
    const { head } = input
    const referenceSha = input.referenceSha ?? head
    const historicalPolicy =
      focus === 'evidence' || focus === 'discovery' || historical
    const rulesSha = historicalPolicy ? originalRulebook : reviewerSha
    const rules = designReviewRules(
      (path) =>
        preflight && !historicalPolicy
          ? readFileSync(new URL(`../../../${path}`, import.meta.url), 'utf8')
          : git(['show', `${rulesSha}:${path}`]),
      (path) => git(['show', `${referenceSha}:${path}`]),
      historicalPolicy,
    )
    const reviewDate = historicalPolicy
      ? new Date(git(['show', '-s', '--format=%cI', rulesSha]).trim())
          .toISOString()
          .slice(0, 10)
      : reviewDateNow
    const {
      refs,
      change: reviewSnapshot,
      checkAnchors,
      sourceAt,
      withSource,
    } = loadCase(input)
    checkAnchors(input)
    const { addedLines, files } = reviewSnapshot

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

    if (!model) return { preflight: true }

    const instructions = designReviewInstructions(rules, reviewDate)
    const reviewer = { ...designReviewer, instructions: () => instructions }
    const metadata = {
      pr: input.pr,
      caseId: caseId(input),
      slice: input.slice,
      ...refs,
      rulesSha,
      referenceSha,
      reviewDate,
      reviewerSha,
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
    const result = await runSnapshotReview(
      reviewer,
      () => reviewSnapshot,
      model,
      {
        citationMode,
        source:
          !focus && outputFormat === 'native' && citationMode === 'quoted'
            ? () => designSource(refs)
            : undefined,
        onDraft: batches
          ? (response) => {
              draft = response
            }
          : undefined,
      },
    )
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
    if (focus === 'source') {
      const review = await runSnapshotReview(
        reviewer,
        () => reviewSnapshot,
        model,
        { source: () => designSource(refs) },
      )
      const scored = grade(input, withSource(review))
      if (reportPath)
        appendFileSync(
          reportPath,
          `${JSON.stringify({ ...metadata, variant: 'source', ...review, grade: scored })}\n`,
        )
      await annotate(
        `${review.reason ?? review.verdict} · ${scored.pass ? 'match' : 'mismatch'} · ${review.sourceLookup?.calls ?? 0} source calls · ${review.durationMs}ms`,
        'source',
      )
    }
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
          ({ file, code }) =>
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
    .filter(
      ({ slice }) =>
        !slice || !(focus || historical || comparison || dispositions),
    )
    .map((input) => ({
      id: `${caseId(input)}-${input.head.slice(0, 12)}`,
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
        const { missing } = grade(input, output)
        expect(missing, `Missing finding: ${missing[0]?.finding}`).toHaveLength(
          0,
        )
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
