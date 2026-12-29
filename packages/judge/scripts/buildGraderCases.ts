import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { parseArgs } from 'node:util'
import { z } from 'zod'

const CorpusRowSchema = z.object({
  id: z.string().min(1),
  agent: z.string().min(1),
  task: z.string().min(1),
  baseArtifact: z.string(),
  candidateArtifact: z.string(),
})

const LabelFileSchema = z.object({
  labeler: z.string().min(1),
  labels: z.array(
    z.object({
      id: z.string().min(1),
      expectedVerdict: z.enum(['base', 'candidate', 'tie']),
      reasoning: z.string().min(1),
    }),
  ),
})

const GraderCaseSchema = z.object({
  id: z.string().min(1),
  agent: z.string().min(1),
  task: z.string().min(1),
  base: z.string(),
  candidate: z.string(),
  expectedVerdict: z.enum(['base', 'candidate', 'tie']),
  reasoning: z.string().min(1),
})

export type GraderCase = z.infer<typeof GraderCaseSchema>

export type BuildIo = {
  out: (line: string) => void
  err: (line: string) => void
}

type Label = z.infer<typeof LabelFileSchema>['labels'][number] & {
  labeler: string
}

const readJsonl = (file: string): unknown[] =>
  readFileSync(file, 'utf8')
    .replace(/^\uFEFF/, '')
    .split(/\r?\n/)
    .flatMap((line, index) => {
      const trimmed = line.trim()
      if (!trimmed) return []
      try {
        return [JSON.parse(trimmed)]
      } catch (error) {
        throw new Error(
          `${file}:${index + 1}: invalid JSON: ${error instanceof Error ? error.message : String(error)}`,
        )
      }
    })

const readJson = (file: string): unknown => {
  try {
    return JSON.parse(readFileSync(file, 'utf8'))
  } catch (error) {
    throw new Error(
      `cannot read ${file}: ${error instanceof Error ? error.message : String(error)}`,
    )
  }
}

export const buildGraderCases = ({
  corpusPath,
  labelPaths,
  io,
}: {
  corpusPath: string
  labelPaths: string[]
  io: BuildIo
}): GraderCase[] => {
  const corpus = new Map<string, z.infer<typeof CorpusRowSchema>>()
  for (const row of readJsonl(corpusPath)) {
    const parsed = CorpusRowSchema.parse(row)
    if (corpus.has(parsed.id))
      throw new Error(`${corpusPath}: duplicate corpus id ${parsed.id}`)
    corpus.set(parsed.id, parsed)
  }

  const labelsById = new Map<string, Label[]>()
  for (const labelPath of labelPaths) {
    const parsed = LabelFileSchema.parse(readJson(labelPath))
    for (const label of parsed.labels) {
      labelsById.set(label.id, [
        ...(labelsById.get(label.id) ?? []),
        { ...label, labeler: parsed.labeler },
      ])
    }
  }

  const cases: GraderCase[] = []
  for (const [id, labels] of labelsById) {
    const score = corpus.get(id)
    if (!score) {
      io.err(`warning: label for unknown corpus id ${id}; dropped`)
      continue
    }
    const verdicts = new Set(labels.map((label) => label.expectedVerdict))
    if (verdicts.size > 1) {
      io.err(
        `warning: labelers disagree on ${id} (${labels
          .map((label) => `${label.labeler}=${label.expectedVerdict}`)
          .join(', ')}); dropped`,
      )
      continue
    }
    const [first] = labels
    if (!first) continue
    cases.push(
      GraderCaseSchema.parse({
        id,
        agent: score.agent,
        task: score.task,
        base: score.baseArtifact,
        candidate: score.candidateArtifact,
        expectedVerdict: first.expectedVerdict,
        reasoning: first.reasoning,
      }),
    )
  }

  const labeled = new Set(labelsById.keys())
  const unlabeled = [...corpus.keys()].filter((id) => !labeled.has(id))
  if (unlabeled.length > 0)
    io.out(`${unlabeled.length} corpus pairs have no label and are not written`)

  return cases
}

export const main = (
  argv: string[],
  io: BuildIo = {
    out: (line) => console.log(line),
    err: (line) => console.error(line),
  },
): number => {
  let values: {
    corpus?: string
    labels?: string[]
    out?: string
  }
  try {
    const parsed = parseArgs({
      args: argv,
      options: {
        corpus: { type: 'string' },
        labels: { type: 'string', multiple: true },
        out: { type: 'string' },
      },
    })
    values = parsed.values
  } catch (error) {
    io.err(error instanceof Error ? error.message : String(error))
    return 2
  }
  if (!values.corpus || !values.labels?.length || !values.out) {
    io.err(
      'usage: npx tsx scripts/buildGraderCases.ts --corpus <corpus.jsonl> --labels <label.json> [--labels <more.json>...] --out <cases.jsonl>',
    )
    return 2
  }
  const repoRoot = path.resolve(__dirname, '../../..')
  const outPath = path.resolve(values.out)
  if (outPath === repoRoot || outPath.startsWith(`${repoRoot}${path.sep}`)) {
    io.err(
      `refusing to write ${values.out} inside the repo: the cases are private prod data. Choose a path outside the repo.`,
    )
    return 1
  }

  const cases = buildGraderCases({
    corpusPath: values.corpus,
    labelPaths: values.labels,
    io,
  })
  mkdirSync(path.dirname(outPath), { recursive: true })
  writeFileSync(
    outPath,
    `${cases.map((theCase) => JSON.stringify(theCase)).join('\n')}\n`,
  )
  io.out(`wrote ${cases.length} grader cases to ${values.out}`)
  return 0
}

if (require.main === module) {
  process.exitCode = main(process.argv.slice(2))
}
