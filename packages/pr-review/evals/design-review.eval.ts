import { defineExpectedResultEvalSuite } from '@goodparty_org/judge'
import { expect } from 'vitest'
import { z } from 'zod'
import { designFindingKinds, designReviewer } from '../src/design'
import { modelId, reviewModel } from '../src/model'
import { runReview, type Finding, type ReviewResult } from '../src/runner'
import { git, snapshot } from '../src/snapshot'
import fixtures from './design-review.cases.json'

const sha = z.string().regex(/^[a-f0-9]{40}$/)
const cases = z
  .array(
    z.object({
      pr: z.number().int().positive(),
      head: sha,
      base: sha.optional(),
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
const model = preflight ? undefined : reviewModel()

type EvalOutput = Pick<ReviewResult, 'verdict'> & {
  findings: (Finding & { source: string })[]
}

export default defineExpectedResultEvalSuite<
  (typeof cases)[number],
  EvalOutput
>('design_review', {
  run: async (input: (typeof cases)[number], { annotate }) => {
    const { head } = input
    const base = input.base ?? git(['rev-parse', `${head}^1`]).trim()
    const refs = { base, head }
    const { roots, includesPath, scopePatch } = designReviewer
    const files = snapshot(refs, roots, includesPath, scopePatch)
    const matches = (file: { path: string }, suffix: string) =>
      file.path.endsWith(`/${suffix}`)
    for (const [suffix, code] of [...input.mustFind, ...input.mustIgnore]) {
      expect(
        files.some(
          (file) =>
            matches(file, suffix) &&
            [...file.added.values()].some((line) => line.includes(code)),
        ),
        `Fixture anchor missing: ${suffix}: ${code}`,
      ).toBe(true)
    }

    if (!model) {
      expect(files.some(({ added }) => added.size > 0)).toBe(
        input.verdict !== 'out_of_scope',
      )
      return { verdict: input.verdict, findings: [] }
    }

    const result = await runReview(designReviewer, refs, model)
    const diagnostics = result.outputDiagnostics
      ? ` · ${JSON.stringify(result.outputDiagnostics)}`
      : ''
    await annotate(
      `bedrock/${modelId} · ${head} · ${result.reason ?? result.verdict}${diagnostics} · ${result.durationMs}ms · ${JSON.stringify(result.usage ?? {})}`,
      'review-run',
    )
    const filesByPath = new Map(files.map((file) => [file.path, file]))
    const findings = result.findings.map((finding) => ({
      ...finding,
      source: filesByPath.get(finding.path)?.added.get(finding.line) ?? '',
    }))
    return { ...result, findings }
  },
  cases: cases.map((input) => ({
    id: `${input.pr}-${input.head.slice(0, 12)}`,
    input,
    check: ({ output }) => {
      expect(output.verdict, input.why).toBe(input.verdict)
      if (!model) return
      for (const [file, code, kind] of input.mustFind) {
        expect(
          output.findings.some(
            (finding) =>
              finding.kind === kind &&
              finding.path.endsWith(`/${file}`) &&
              finding.source.includes(code),
          ),
          `Missing ${kind}: ${file}: ${code}`,
        ).toBe(true)
      }
      for (const [file, code] of input.mustIgnore) {
        expect(
          output.findings.some(
            (finding) =>
              finding.path.endsWith(`/${file}`) &&
              finding.source.includes(code),
          ),
          `Unexpected finding: ${file}: ${code}`,
        ).toBe(false)
      }
    },
  })),
})
