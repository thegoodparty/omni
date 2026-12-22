import { appendFileSync } from 'node:fs'
import { defineExpectedResultEvalSuite } from '@goodparty_org/judge'
import { expect } from 'vitest'
import { z } from 'zod'
import {
  designFindingKinds,
  designReviewer,
  designReviewInstructions,
  designReviewRules,
} from '../src/design'
import { modelId, reviewModel } from '../src/model'
import { runReview, type Finding, type ReviewResult } from '../src/runner'
import { git, snapshot } from '../src/snapshot'
import fixtures from './design-review.cases.json'
import { runDispositionReplays } from './design-review.dispositions'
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
const outputFormat =
  process.env.DESIGN_REVIEW_EVAL_FORMAT === 'prompted' ? 'prompted' : 'native'
const citationMode =
  process.env.DESIGN_REVIEW_EVAL_CITATIONS === 'source' ? 'source' : 'quoted'
const nativeModel = preflight ? undefined : reviewModel()
const model =
  nativeModel && outputFormat === 'prompted'
    ? withPromptedJson(nativeModel)
    : nativeModel
const reportPath = process.env.DESIGN_REVIEW_EVAL_REPORT
const comparison = process.env.DESIGN_REVIEW_EVAL_COMPARISON === '1'
const dispositions = process.env.DESIGN_REVIEW_EVAL_DISPOSITIONS === '1'

type EvalCase = (typeof cases)[number]
type EvalOutput = Pick<ReviewResult, 'verdict'> & {
  findings: (Finding & { source: string })[]
}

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

export default defineExpectedResultEvalSuite<
  (typeof cases)[number],
  EvalOutput
>('design_review', {
  run: async (input: EvalCase, { annotate }) => {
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
    const { addedLines, files } = snapshot(
      refs,
      roots,
      includesPath,
      scopePatch,
    )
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

    if (!model) {
      expect(addedLines.size > 0).toBe(input.verdict !== 'out_of_scope')
      return { verdict: input.verdict, findings: [] }
    }

    const instructions = designReviewInstructions(rules, reviewDate)
    const result = await runReview(
      { ...designReviewer, instructions: () => instructions },
      refs,
      model,
      citationMode,
    )
    const metadata = {
      pr: input.pr,
      ...refs,
      rulesSha,
      reviewDate,
      reviewerSha: process.env.GITHUB_SHA,
      model: `bedrock/${modelId}`,
      effort: model.providerOptions.bedrock.effort,
      outputFormat,
      citationMode,
      expectedVerdict: input.verdict,
    }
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
        ...((comparison || dispositions) && { variant: 'ci' }),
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
  cases: cases.map((input) => ({
    id: `${input.pr}-${input.head.slice(0, 12)}`,
    input,
    check: ({ output }) => {
      expect(output.verdict, input.why).toBe(input.verdict)
      if (!model) return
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
})
