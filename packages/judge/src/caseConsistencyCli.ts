import { readFileSync } from 'node:fs'
import path from 'node:path'
import { z } from 'zod'
import { UNREADABLE } from './armVersion'
import { HandledSchema, type HandledValue } from './grade'

// Only what this reads from the reporter's results file. Unknown fields are
// dropped, so a newer reporter's file still reads.
const ResultsSchema = z.array(
  z.object({
    suite: z.string(),
    arms: z.object({
      base: z.array(z.string()),
      candidate: z.array(z.string()),
    }),
    cases: z.array(
      z.object({
        case: z.string(),
        attempts: z.array(
          z.object({
            orders: z.array(
              z.object({
                handledWhen: z
                  .object({ base: HandledSchema, candidate: HandledSchema })
                  .nullable(),
              }),
            ),
          }),
        ),
      }),
    ),
  }),
)

type Results = z.infer<typeof ResultsSchema>

export type CaseConsistency = {
  suite: string
  caseId: string
  attempts: number
  passRule: boolean
  replies: number
  met: number
  partly: number
  notMet: number
  mixed: number
}

export const parseResults = (text: string, file: string): Results => {
  let parsed: ReturnType<typeof ResultsSchema.safeParse>
  try {
    parsed = ResultsSchema.safeParse(JSON.parse(text))
  } catch (err) {
    throw new Error(`${file} is not JSON: ${String(err)}`)
  }
  if (!parsed.success)
    throw new Error(
      `${file} is not a judge results file: ${parsed.error.message}`,
    )
  return parsed.data
}

const replyValue = (
  first: HandledValue,
  second: HandledValue,
): HandledValue | 'mixed' => (first === second ? first : 'mixed')

export const tallyConsistency = (
  files: ReadonlyArray<Results>,
): CaseConsistency[] => {
  const tallies = new Map<string, CaseConsistency>()
  for (const suites of files)
    for (const { suite, arms, cases } of suites) {
      // Two arms on different code (a guard run: dev against a PR preview)
      // would read a clean regression as an inconsistent assistant, so only
      // dev, the deployed assistant, is counted. An arm with no readable
      // commit counts as different, as the stability check reads it.
      const base = arms.base.filter((commit) => commit !== UNREADABLE)
      const candidate = arms.candidate.filter((commit) => commit !== UNREADABLE)
      const sameCode =
        base.length > 0 && JSON.stringify(base) === JSON.stringify(candidate)
      const replyArms = sameCode
        ? (['base', 'candidate'] as const)
        : (['base'] as const)
      for (const { case: caseId, attempts } of cases) {
        // Every results file lists every case in its suite; a case the run
        // did not select has no attempts and says nothing about the assistant.
        if (attempts.length === 0) continue
        const key = JSON.stringify([suite, caseId])
        const tally = tallies.get(key) ?? {
          suite,
          caseId,
          attempts: 0,
          passRule: false,
          replies: 0,
          met: 0,
          partly: 0,
          notMet: 0,
          mixed: 0,
        }
        tallies.set(key, tally)
        for (const { orders } of attempts) {
          tally.attempts += 1
          const [first, second] = orders.map(({ handledWhen }) => handledWhen)
          if (first || second) tally.passRule = true
          // A reply's reading needs both orders: one order cannot agree or
          // disagree with itself.
          if (orders.length !== 2 || !first || !second) continue
          for (const arm of replyArms) {
            tally.replies += 1
            const value = replyValue(first[arm], second[arm])
            if (value === 'yes') tally.met += 1
            else if (value === 'partly') tally.partly += 1
            else if (value === 'no') tally.notMet += 1
            else tally.mixed += 1
          }
        }
      }
    }
  const metShare = ({ met, replies }: CaseConsistency): number =>
    replies === 0 ? 0 : met / replies
  return [...tallies.values()].sort(
    (left, right) =>
      metShare(left) - metShare(right) ||
      left.suite.localeCompare(right.suite) ||
      left.caseId.localeCompare(right.caseId),
  )
}

export const renderConsistency = (
  cases: ReadonlyArray<CaseConsistency>,
  fileCount: number,
): string => {
  const withRule = cases.filter(({ passRule }) => passRule)
  const withoutRule = cases.filter(({ passRule }) => !passRule)
  return [
    '## How consistently each case meets its pass rule',
    '',
    `Read from ${fileCount} results file${fileCount === 1 ? '' : 's'}. Both grading orders of a pair read both replies against the case's \`handledWhen\` rule. Met, partly and not met count the replies both orders read the same way (yes, partly or no); mixed counts the replies they read differently. Base and candidate replies are pooled when both arms served the same commits; when they differ (a guard run), only base replies, from dev, are counted.`,
    '',
    'Sorted by the share of replies that met the rule, lowest first: cases that never meet it, then cases that meet it only some of the time, then cases that always meet it.',
    '',
    ...(withRule.length
      ? [
          '| Suite | Case | Replies read | Met | Partly | Not met | Mixed |',
          '| --- | --- | ---: | ---: | ---: | ---: | ---: |',
          ...withRule.map(
            (row) =>
              `| ${row.suite} | ${row.caseId} | ${row.replies} | ${row.met} | ${row.partly} | ${row.notMet} | ${row.mixed} |`,
          ),
        ]
      : ['No case with a pass rule ran in these files.']),
    '',
    ...(withoutRule.length
      ? [
          '### No pass rule',
          '',
          'These cases ran but have no `handledWhen`, so there is nothing to count.',
          '',
          '| Suite | Case | Attempts |',
          '| --- | --- | ---: |',
          ...withoutRule.map(
            (row) => `| ${row.suite} | ${row.caseId} | ${row.attempts} |`,
          ),
          '',
        ]
      : []),
  ].join('\n')
}

const main = (): void => {
  const files = process.argv.slice(2)
  if (files.length === 0) {
    console.error(
      'Usage: npm run eval:consistency -w packages/judge -- <results.json> [<results.json>...]',
    )
    process.exit(1)
  }
  // `npm run -w` runs from the package directory; INIT_CWD is where the
  // command was typed, which is what a relative path means to whoever typed it.
  const cwd = process.env.INIT_CWD ?? process.cwd()
  const results = files.map((file) => {
    const resolved = path.resolve(cwd, file)
    return parseResults(readFileSync(resolved, 'utf8'), resolved)
  })
  console.log(renderConsistency(tallyConsistency(results), files.length))
}

if (require.main === module) main()
