import {
  appendFileSync,
  existsSync,
  readdirSync,
  readFileSync,
  writeFileSync,
} from 'node:fs'
import path from 'node:path'
import { z } from 'zod'
import {
  caseReport,
  REQUIRED_RUNS,
  renderMarkdown,
  stabilityReport,
  StabilityReportSchema,
  type CaseReport,
} from './stability'

// judge-case-stability.yml runs one job per case; this folds their summaries
// into the one report the PR comment and the check read. A case whose job left
// no summary is unchecked, never skipped.
const MARKER = '<!-- case-stability -->'

const EnvSchema = z.object({
  STABILITY_EXPECTED: z.string().min(1),
  STABILITY_ARTIFACTS_DIR: z.string().min(1),
  STABILITY_OUT: z.string().min(1),
  STABILITY_MISSING_REASON: z
    .string()
    .default('')
    .transform(
      (reason) => reason || 'its job left no summary; see the workflow run',
    ),
  GITHUB_OUTPUT: z.string().min(1),
})

const ExpectedSchema = z.array(
  z.object({ suite: z.string(), case: z.string() }),
)

const main = (): void => {
  const env = EnvSchema.parse(process.env)
  const expected = ExpectedSchema.parse(JSON.parse(env.STABILITY_EXPECTED))
  const found: CaseReport[] = []
  let required = REQUIRED_RUNS
  if (existsSync(env.STABILITY_ARTIFACTS_DIR))
    for (const entry of readdirSync(env.STABILITY_ARTIFACTS_DIR, {
      recursive: true,
      encoding: 'utf8',
    })) {
      if (path.basename(entry) !== 'summary.json') continue
      const parsed = StabilityReportSchema.safeParse(
        JSON.parse(
          readFileSync(path.join(env.STABILITY_ARTIFACTS_DIR, entry), 'utf8'),
        ),
      )
      if (!parsed.success) continue
      required = parsed.data.requiredRuns
      found.push(...parsed.data.cases)
    }
  const cases = expected.map(
    ({ suite, case: caseId }) =>
      found.find(
        (report) => report.suite === suite && report.caseId === caseId,
      ) ??
      caseReport({
        suite,
        caseId,
        runs: [],
        required,
        stopped: env.STABILITY_MISSING_REASON,
      }),
  )
  const report = stabilityReport(cases, required)
  const markdown = renderMarkdown(report)
  // A backtick inside the JSON could close its fence; ` is the same
  // character to a JSON parser.
  const json = JSON.stringify(report, null, 2).replaceAll('`', '\\u0060')
  writeFileSync(path.join(env.STABILITY_OUT, 'summary.md'), markdown)
  writeFileSync(
    path.join(env.STABILITY_OUT, 'summary.json'),
    `${JSON.stringify(report, null, 2)}\n`,
  )
  writeFileSync(
    path.join(env.STABILITY_OUT, 'comment.md'),
    [
      MARKER,
      markdown,
      '<details><summary>Machine-readable summary</summary>',
      '',
      '```json',
      json,
      '```',
      '',
      '</details>',
      '',
    ].join('\n'),
  )
  appendFileSync(env.GITHUB_OUTPUT, `passed=${report.passed}\n`)
  console.log(markdown)
}

if (require.main === module) main()
