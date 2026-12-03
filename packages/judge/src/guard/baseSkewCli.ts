import { execFileSync } from 'node:child_process'
import { appendFileSync, readFileSync } from 'node:fs'
import { z } from 'zod'
import { planForBaseSkew } from './baseDrift'
import { CODE_MAP } from './codeMap'
import { suiteDirectoriesFrom } from './reach'

const EnvSchema = z.object({
  GUARD_SUITES: z.string().default(''),
  GUARD_DEV_COMMIT: z.string().default(''),
  GUARD_SERVED_COMMIT: z.string().default(''),
  GUARD_HEAD_SHA: z.string().min(1),
  GUARD_EVAL_FILES_FILE: z.string().min(1),
  GITHUB_OUTPUT: z.string().min(1),
})

const SHA = /^[0-9a-f]{7,40}$/

const git = (args: readonly string[]): string | undefined => {
  try {
    return execFileSync('git', args, {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    }).trim()
  } catch {
    return undefined
  }
}

// GitHub may refuse a commit no ref points at any more (a merge commit
// refs/pull/N/merge has moved past), so a failed fetch is not an error: the
// commit may already be here, and if it is not, the caller says so.
const haveCommit = (sha: string): boolean => {
  if (!SHA.test(sha)) return false
  if (git(['cat-file', '-e', `${sha}^{commit}`]) !== undefined) return true
  git(['fetch', '--no-tags', '--quiet', 'origin', sha])
  return git(['cat-file', '-e', `${sha}^{commit}`]) !== undefined
}

export const gitChangedPathsBetween = (
  from: string,
  to: string,
): readonly string[] | undefined => {
  if (!haveCommit(from) || !haveCommit(to)) return undefined
  const out = git(['diff', '--name-only', from, to])
  return out === undefined
    ? undefined
    : out.split('\n').filter((line) => line.length > 0)
}

// gp-api tags a preview with the merge of the PR head onto main, so the main
// the candidate was built on is that commit's first parent. A preview serving
// the head itself was built on the merge base; that includes a head that is
// itself a merge of main into the branch, whose first parent is the branch.
const previewMain = (served: string, head: string): string | undefined => {
  if (served !== head && haveCommit(served)) {
    const parents = git(['rev-list', '--parents', '-n', '1', served])?.split(
      ' ',
    )
    if (parents !== undefined && parents.length > 2) return parents[1]
  }
  return git(['merge-base', head, 'origin/main'])
}

const writeOutput = (file: string, key: string, value: string): void => {
  const delimiter = `ghadelim_${Math.random().toString(36).slice(2)}`
  appendFileSync(file, `${key}<<${delimiter}\n${value}\n${delimiter}\n`, 'utf8')
}

export const main = (): void => {
  const env = EnvSchema.parse(process.env)
  const planned = env.GUARD_SUITES.split(',').filter((s) => s.length > 0)
  const evalFiles = readFileSync(env.GUARD_EVAL_FILES_FILE, 'utf8')
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line.length > 0)
  const builtOn = previewMain(env.GUARD_SERVED_COMMIT, env.GUARD_HEAD_SHA)
  const paths =
    builtOn === undefined || env.GUARD_DEV_COMMIT === ''
      ? undefined
      : gitChangedPathsBetween(builtOn, env.GUARD_DEV_COMMIT)
  const plan = planForBaseSkew(planned, paths, {
    suiteDirectories: suiteDirectoriesFrom(evalFiles),
    codeMap: CODE_MAP,
  })

  writeOutput(env.GITHUB_OUTPUT, 'suites', plan.suites.join(','))
  writeOutput(env.GITHUB_OUTPUT, 'skew_note', plan.note)
  console.log(
    `::notice::guard base check: preview main=${builtOn ?? 'unknown'} ` +
      `dev=${env.GUARD_DEV_COMMIT || 'unknown'} ` +
      `run=${plan.suites.join(',') || '(none)'} ` +
      `skipped=${plan.skipped.join(',') || '(none)'}`,
  )
}

if (require.main === module) {
  try {
    main()
  } catch (err: unknown) {
    console.error(err)
    process.exit(1)
  }
}
