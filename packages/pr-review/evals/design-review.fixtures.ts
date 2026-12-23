import { z } from 'zod'
import { designFindingKinds, designReviewer } from '../src/design'
import type { ReviewResult } from '../src/runner'
import { git, snapshot } from '../src/snapshot'
import caseData from './design-review.cases.json'

export const revision = z.string().regex(/^[a-f0-9]{40}$/)
export const originalRulebook = '58b28de80574f5c26d19f9f96c7a21f326c17784'
const text = z.string().trim().min(1)
const anchor = { file: text, code: z.string().min(1) }
const location = {
  file: text,
  line: z.number().int().positive(),
}
export const caseId = ({
  pr,
  slice,
}: {
  pr: number
  slice?: { id: string }
}) => (slice ? `${pr}-${slice.id}` : String(pr))
export const casesSchema = z
  .array(
    z.strictObject({
      pr: z.number().int().positive(),
      head: revision,
      base: revision.optional(),
      referenceSha: revision.optional(),
      verdict: z.enum(['would_block', 'would_allow', 'out_of_scope']),
      why: text,
      slice: z
        .object({
          id: z.string().regex(/^[a-z][a-z0-9-]*$/),
          ...location,
          previous: z.object(location).optional(),
        })
        .optional(),
      mustFind: z
        .array(
          z.object({
            finding: text,
            ...anchor,
            kind: z.enum(designFindingKinds),
          }),
        )
        .default([]),
    }),
  )
  .refine(
    (items) => new Set(items.map(caseId)).size === items.length,
    'Design review case IDs must be unique',
  )

export type EvalCase = z.infer<typeof casesSchema>[number]
export const cases = casesSchema.parse(caseData)
export type EvalOutput = Pick<ReviewResult, 'verdict'> & {
  findings: (ReviewResult['findings'][number] & { source: string })[]
}

const project = (
  full: ReturnType<typeof snapshot>,
  { base, head }: { base: string; head: string },
  slice: NonNullable<EvalCase['slice']>,
) => {
  const matches = [...full.addedLines].filter(
    ([, { path, line }]) =>
      path.endsWith(`/${slice.file}`) && line === slice.line,
  )
  if (matches.length !== 1)
    throw new Error(
      `Expected one eligible added line for ${slice.id}: ${slice.file}:${slice.line}`,
    )
  const [id, { path, line }] = matches[0]
  const excerpt = (
    ref: string,
    path: string,
    center: number,
    lineId?: string,
  ) => {
    const lines = git(['show', `${ref}:${path}`]).split('\n')
    if (center > lines.length) throw new Error(`No source at ${path}:${center}`)
    const start = Math.max(1, center - 8)
    return lines
      .slice(start - 1, center + 8)
      .map((code, index) =>
        start + index === center && lineId
          ? `+[${lineId}] ${code}`
          : ` ${code}`,
      )
      .join('\n')
  }
  const other = slice.previous
  if (other && !designReviewer.includesPath(other.file))
    throw new Error(
      `Previous source for ${slice.id} must be a production webapp file`,
    )
  const context = other
    ? `\n\nBefore the change (${other.file}:${other.line}; context only):\n${excerpt(base, other.file, other.line)}`
    : ''
  return {
    addedLines: new Map(matches),
    files: [
      {
        path,
        patch: `Selected head excerpt; only the marked addition is under review:\n${excerpt(head, path, line, id)}${context}`,
      },
    ],
  }
}

export const loadCase = ({ head, base, pr, slice }: EvalCase) => {
  const refs = { base: base ?? git(['rev-parse', `${head}^1`]).trim(), head }
  const { roots, includesPath, scopePatch } = designReviewer
  const full = snapshot(refs, roots, includesPath, scopePatch)
  const change = slice ? project(full, refs, slice) : full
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
  const verdictMatch = verdict === input.verdict
  return {
    pass: verdictMatch && !missing.length,
    verdictMatch,
    missing,
    wrongKind: missing.filter((expected) => matches(expected)),
    excerptsMatchingSource: findings.filter(
      ({ source, evidence }) => evidence && source.includes(evidence),
    ).length,
  }
}
