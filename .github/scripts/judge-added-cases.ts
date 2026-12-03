// The pairwise eval cases a change adds, for judge-case-stability.yml.
//
// Usage: npx tsx .github/scripts/judge-added-cases.ts <base commit>
// Prints a JSON array of { suite, case }: every case id in a pairwise suite at
// HEAD that the same file did not have at <base commit>. A case that was only
// edited is not new, and a suite the change deleted has nothing to add.
//
// Ids are read with the case scout's own reader, which its tests check against
// the TypeScript AST of the chat suites; it has no imports, so it runs here
// without gp-api's build.
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { readSuiteCases } from '../../packages/gp-api/src/caseScout/util/suiteCases.util'

const NAME = /^[A-Za-z0-9_-]+$/

const git = (args: readonly string[]): string =>
  execFileSync('git', args, { encoding: 'utf8' })

const base = process.argv[2]
if (base === undefined || base === '') {
  console.error('Usage: judge-added-cases.ts <base commit>')
  process.exit(2)
}

const files = git([
  'diff',
  '--name-only',
  '--diff-filter=AM',
  base,
  'HEAD',
  '--',
  'packages/gp-api/src/*.eval.ts',
])
  .split('\n')
  .filter((file) => file.length > 0)

const added = files.flatMap((file) => {
  const head = readFileSync(file, 'utf8')
  if (!head.includes('definePairwiseAgentEvalSuite')) return []
  const suite = path.posix.basename(file, '.eval.ts')
  if (!NAME.test(suite)) throw new Error(`Unexpected suite name: ${file}`)
  let before = ''
  try {
    before = git(['show', `${base}:${file}`])
  } catch {
    // A new suite file: every case in it is new.
  }
  const existing = new Set(
    readSuiteCases(before).cases.map(({ caseId }) => caseId),
  )
  return readSuiteCases(head)
    .cases.map(({ caseId }) => caseId)
    .filter((caseId) => !existing.has(caseId))
    .map((caseId) => ({ suite, case: caseId }))
})

process.stdout.write(`${JSON.stringify(added)}\n`)
