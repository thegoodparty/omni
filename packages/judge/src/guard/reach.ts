import path from 'node:path'
import type { CodeMapRow, SuiteDirectory } from './codeMap'

// What packages/gp-api/deploy/Dockerfile copies into the image a PR preview
// serves. A path outside these cannot change the candidate arm, so it can add
// no suite. Kept by hand: a new COPY there needs an entry here, or the
// picker can never reach a suite through it.
export const PREVIEW_BUILD_INPUTS = [
  'packages/gp-api/',
  'packages/contracts/',
  'packages/nest-common/',
  'patches/',
  'package.json',
  'package-lock.json',
] as const

// A `suite_dir` path has an empty menu because the floor already runs its
// directory's suites; only a code map row can carry it further.
export type PathKind = 'outside' | 'inert' | 'suite_dir' | 'mapped' | 'unmapped'

export interface PathReach {
  readonly path: string
  readonly kind: PathKind
  readonly menu: readonly string[]
  readonly row?: CodeMapRow
}

export interface ReachContext {
  readonly suiteDirectories: readonly SuiteDirectory[]
  readonly codeMap: readonly CodeMapRow[]
  readonly runnableSuites: readonly string[]
}

export const isPreviewBuildInput = (file: string): boolean =>
  PREVIEW_BUILD_INPUTS.some((input) =>
    input.endsWith('/') ? file.startsWith(input) : file === input,
  )

const INERT_SUFFIXES = ['.test.ts', '.test.tsx', '.md', '.eval.ts'] as const

const isInert = (file: string): boolean =>
  INERT_SUFFIXES.some((suffix) => file.endsWith(suffix)) ||
  file.startsWith('packages/gp-api/test/')

const longestRow = (
  file: string,
  codeMap: readonly CodeMapRow[],
): CodeMapRow | undefined =>
  codeMap
    .filter((row) => file.startsWith(row.path))
    .reduce<
      CodeMapRow | undefined
    >((best, row) => (best === undefined || row.path.length > best.path.length ? row : best), undefined)

const suitesUnderDirectories = (
  file: string,
  suiteDirectories: readonly SuiteDirectory[],
): readonly string[] =>
  suiteDirectories
    .filter((dir) => file.startsWith(dir.path))
    .flatMap((dir) => dir.suites)

export const reachOfPath = (file: string, ctx: ReachContext): PathReach => {
  if (!isPreviewBuildInput(file))
    return { path: file, kind: 'outside', menu: [] }
  if (isInert(file)) return { path: file, kind: 'inert', menu: [] }
  const runnable = new Set(ctx.runnableSuites)
  const row = longestRow(file, ctx.codeMap)
  if (row !== undefined) {
    return {
      path: file,
      kind: 'mapped',
      menu: row.suites.filter((suite) => runnable.has(suite)),
      row,
    }
  }
  if (suitesUnderDirectories(file, ctx.suiteDirectories).length > 0) {
    return { path: file, kind: 'suite_dir', menu: [] }
  }
  return { path: file, kind: 'unmapped', menu: [...ctx.runnableSuites] }
}

// For the base skew check and the void rule: no model, so only the floor's
// directory rule and the code map rows count. An unmapped path reaches nothing
// here, on purpose (design D6: dev moves too often to void on every change).
export const suitesReachedByPaths = (
  files: readonly string[],
  ctx: Pick<ReachContext, 'suiteDirectories' | 'codeMap'>,
): { byDirectory: ReadonlySet<string>; byRow: ReadonlySet<string> } => {
  const byDirectory = new Set<string>()
  const byRow = new Set<string>()
  for (const file of files) {
    if (!isPreviewBuildInput(file) || isInert(file)) continue
    for (const suite of suitesUnderDirectories(file, ctx.suiteDirectories))
      byDirectory.add(suite)
    for (const suite of longestRow(file, ctx.codeMap)?.suites ?? [])
      byRow.add(suite)
  }
  return { byDirectory, byRow }
}

export const suiteOfEvalFile = (evalFile: string): string =>
  path.posix.basename(evalFile, '.eval.ts')

export const suiteDirectoriesFrom = (
  evalFiles: readonly string[],
): readonly SuiteDirectory[] => {
  const byPath = new Map<string, string[]>()
  for (const file of evalFiles) {
    const dir = `${path.posix.dirname(file)}/`
    byPath.set(dir, [...(byPath.get(dir) ?? []), suiteOfEvalFile(file)])
  }
  return [...byPath].map(([dir, suites]) => ({ path: dir, suites }))
}
