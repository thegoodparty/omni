import { z } from 'zod'
import { designFindingKinds, designReviewer } from '../src/design'
import type { ReviewResult } from '../src/runner'
import { git, snapshot } from '../src/snapshot'
import fixtures from './design-review.cases.json'

export const revision = z.string().regex(/^[a-f0-9]{40}$/)
export const originalRulebook = '58b28de80574f5c26d19f9f96c7a21f326c17784'
const text = z.string().trim().min(1)
const anchor = { file: text, code: z.string().min(1) }
export const casesSchema = z
  .array(
    z.object({
      pr: z.number().int().positive(),
      head: revision,
      base: revision.optional(),
      referenceSha: revision.optional(),
      verdict: z.enum(['would_block', 'would_allow', 'out_of_scope']),
      why: text,
      mustFind: z
        .array(
          z.object({
            finding: text,
            ...anchor,
            kind: z.enum(designFindingKinds),
          }),
        )
        .default([]),
      mustIgnore: z.array(z.object({ why: text, ...anchor })).default([]),
    }),
  )
  .refine(
    (items) => new Set(items.map(({ pr }) => pr)).size === items.length,
    'PR numbers must be unique',
  )

export const cases = casesSchema.parse(fixtures)
export type EvalCase = (typeof cases)[number]
export type EvalOutput = Pick<ReviewResult, 'verdict'> & {
  findings: (ReviewResult['findings'][number] & { source: string })[]
}

export const loadCase = ({ head, base, pr }: EvalCase) => {
  const refs = { base: base ?? git(['rev-parse', `${head}^1`]).trim(), head }
  const { roots, includesPath, scopePatch } = designReviewer
  const change = snapshot(refs, roots, includesPath, scopePatch)
  const lines = [...change.addedLines.values()]
  const matchesFile = (path: string, file: string) => path.endsWith(`/${file}`)
  const sourceAt = (path: string, line: number) =>
    lines.find((anchor) => anchor.path === path && anchor.line === line)
      ?.source ?? ''
  const checkAnchors = (test: EvalCase) => {
    if ((lines.length === 0) !== (test.verdict === 'out_of_scope'))
      throw new Error(`Fixture scope disagrees with #${pr}'s expected verdict`)
    for (const { file, code } of test.mustFind) {
      if (
        !lines.some(
          ({ path, source }) =>
            matchesFile(path, file) && source.includes(code),
        )
      )
        throw new Error(`#${pr} expected anchor missing: ${file}: ${code}`)
    }
    for (const { file, code } of test.mustIgnore) {
      if (
        !change.files.some(
          ({ path, patch }) =>
            matchesFile(path, file) &&
            patch
              .split('\n')
              .some(
                (line) =>
                  /^\+\[(?:L\d+|unchanged)\] /.test(line) &&
                  line.slice(line.indexOf('] ') + 2).includes(code),
              ),
        )
      )
        throw new Error(`#${pr} excluded anchor missing: ${file}: ${code}`)
    }
  }
  const withSource = (
    review: Pick<ReviewResult, 'verdict' | 'findings'>,
  ): EvalOutput => ({
    verdict: review.verdict,
    findings: review.findings.map((finding) => ({
      ...finding,
      source: sourceAt(finding.path, finding.line),
    })),
  })
  return { refs, change, sourceAt, checkAnchors, withSource }
}

export const grade = (input: EvalCase, { verdict, findings }: EvalOutput) => {
  const matches = (
    { file, code }: { file: string; code: string },
    kind?: string,
  ) =>
    findings.some(
      (finding) =>
        (!kind || finding.kind === kind) &&
        finding.path.endsWith(`/${file}`) &&
        finding.source.includes(code),
    )
  const missing = input.mustFind.filter(
    (expected) => !matches(expected, expected.kind),
  )
  const unexpected = input.mustIgnore.filter((expected) => matches(expected))
  const verdictMatch = verdict === input.verdict
  return {
    pass: verdictMatch && !missing.length && !unexpected.length,
    verdictMatch,
    missing,
    unexpected,
    wrongKind: missing.filter((expected) => matches(expected)),
    excerptsMatchingSource: findings.filter(
      ({ source, evidence }) => evidence && source.includes(evidence),
    ).length,
  }
}
