import { writeFileSync } from 'node:fs'
import { stripVTControlCharacters } from 'node:util'
import type { Reporter } from 'vitest/node'
import type { CaseResult } from './case'

const cell = (text: string) =>
  stripVTControlCharacters(text)
    .replace(/\s+/gu, ' ')
    .trim()
    .replace(/[&<>|`[\]@#\\*_]/gu, (char) => `&#${char.charCodeAt(0)};`)
    .replaceAll('//', '&#47;&#47;')
    .replace(/www\./giu, 'www&#46;')

export const renderCaseResults = (
  cases: { name: string; result: CaseResult }[],
) => {
  const rows = cases.map(({ name, result }) => {
    const status = result.pass ? 'Pass' : 'Fail'
    const verdict = result.verdict ?? '-'
    const reason =
      result.reason.length > 240
        ? `${result.reason.slice(0, 240)}…`
        : result.reason
    return `| ${cell(name)} | ${status} | ${verdict} | ${cell(reason)} |`
  })
  return [
    '| Case | Result | Verdict | Why |',
    '| --- | --- | --- | --- |',
    ...rows,
    '',
  ].join('\n')
}

export default class PairwiseCaseReporter implements Reporter {
  onTestRunEnd: NonNullable<Reporter['onTestRunEnd']> = (modules) => {
    const cases = modules.flatMap((module) =>
      [...module.children.allTests()].flatMap((test) => {
        const { pairwiseCase } = test.meta() as { pairwiseCase?: CaseResult }
        return pairwiseCase
          ? [{ name: test.fullName, result: pairwiseCase }]
          : []
      }),
    )
    const table = cases.length
      ? renderCaseResults(cases)
      : 'No pairwise cases ran.\n'
    process.stdout.write(`\n${table}`)
    const path = process.env.JUDGE_PAIRWISE_REPORT
    if (path) writeFileSync(path, table, { mode: 0o600 })
  }
}
