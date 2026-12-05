import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { z } from 'zod'
import { GP_API_SECRET_KEYS } from './gp-api-secret-keys'

const keyNames = z.array(z.string())
const declaration = z.object({ dev: keyNames, prod: keyNames })
type Declaration = z.infer<typeof declaration>
type Environment = keyof Declaration

// `gh api` shapes. Only identifiers cross this boundary: the inventory holds
// key names, and values are never read.
const workflowRuns = z.object({
  workflow_runs: z.array(z.object({ id: z.number(), run_number: z.number() })),
})
const artifacts = z.array(
  z.object({
    artifacts: z.array(
      z.object({
        expired: z.boolean(),
        workflow_run: z.object({ id: z.number() }),
      }),
    ),
  }),
)

export type GhRunner = (...args: string[]) => string

export type InventorySource = {
  repo: string
  gh: GhRunner
  download: (runId: string, artifactName: string) => string[] | undefined
}

export const artifactName = (env: Environment) =>
  `gp-api-secret-key-names-${env}`

export const checkSecretKeyAdditions = (
  base: Record<Environment, readonly string[]>,
  merged: Record<Environment, readonly string[]>,
  loadInventory: (env: Environment) => string[] | undefined,
) => {
  const errors: string[] = []
  for (const env of ['dev', 'prod'] as const) {
    const additions = merged[env].filter((key) => !base[env].includes(key))
    if (additions.length === 0) continue

    const secret = `GP_API_${env.toUpperCase()}`
    const inventory = loadInventory(env)
    if (!inventory) {
      errors.push(
        `No main release key inventory for ${secret}. ` +
          `Wait for a release to observe these keys: ${additions.join(', ')}.`,
      )
      continue
    }

    const missing = additions.filter((key) => !inventory.includes(key))
    if (missing.length > 0) {
      errors.push(
        `The latest main release key inventory for ${secret} lacks: ` +
          `${missing.join(', ')}. Provision the keys and wait for a release ` +
          'to observe them, or remove the declarations.',
      )
    }
  }
  return errors
}

export const selectInventoryRun = (
  mainReleaseRuns: string[],
  runsWithInventory: string[],
) => mainReleaseRuns.find((id) => id && runsWithInventory.includes(id))

export const listMainReleaseRuns = (gh: GhRunner, repo: string) =>
  workflowRuns
    .parse(
      JSON.parse(
        gh(
          'api',
          `repos/${repo}/actions/workflows/release.yml/runs` +
            '?branch=main&event=push&per_page=100',
        ),
      ),
    )
    .workflow_runs.sort((a, b) => b.run_number - a.run_number)
    .map((run) => String(run.id))

// An empty listing is no inventory, not a crash: a repository with no release
// yet answers with nothing at all.
export const listRunsWithInventory = (
  gh: GhRunner,
  repo: string,
  env: Environment,
) => {
  const listing = gh(
    'api',
    '--paginate',
    '--slurp',
    `repos/${repo}/actions/artifacts?name=${artifactName(env)}&per_page=100`,
  )
  if (listing.trim() === '') return []
  return artifacts
    .parse(JSON.parse(listing))
    .flatMap((page) => page.artifacts)
    .filter((artifact) => !artifact.expired)
    .map((artifact) => String(artifact.workflow_run.id))
}

export const evaluateSecretKeyAdditions = (
  base: Record<Environment, readonly string[]>,
  merged: Record<Environment, readonly string[]>,
  source: InventorySource,
) => {
  let mainReleaseRuns: string[] | undefined
  return checkSecretKeyAdditions(base, merged, (env) => {
    mainReleaseRuns ??= listMainReleaseRuns(source.gh, source.repo)
    const runId = selectInventoryRun(
      mainReleaseRuns,
      listRunsWithInventory(source.gh, source.repo, env),
    )
    return runId ? source.download(runId, artifactName(env)) : undefined
  })
}

// The run and artifact listings arrive as whole API objects, a few hundred
// kilobytes for the 100-per-page limits below, so the default 1 MB buffer is
// not enough.
const gh: GhRunner = (...args) =>
  execFileSync('gh', args, {
    encoding: 'utf8',
    timeout: 30_000,
    maxBuffer: 64 * 1024 * 1024,
  }).trim()

const downloadInventory = (repo: string) => (runId: string, name: string) => {
  const dir = mkdtempSync(join(tmpdir(), 'gp-api-secret-key-names-'))
  try {
    gh('run', 'download', runId, '--repo', repo, '--name', name, '--dir', dir)
    return keyNames.parse(
      JSON.parse(
        readFileSync(join(dir, 'gp-api-secret-key-names.json'), 'utf8'),
      ),
    )
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

export const runSecretKeyCheck = async (
  args: { repo?: string; baseFile?: string },
  writeError: (text: string) => void,
): Promise<number> => {
  const { repo, baseFile } = args
  if (!repo || !baseFile) {
    writeError('Expected GITHUB_REPOSITORY and a base declaration file.')
    return 1
  }

  const baseModule: { GP_API_SECRET_KEYS: Declaration } = await import(
    pathToFileURL(baseFile).href
  )
  const errors = evaluateSecretKeyAdditions(
    declaration.parse(baseModule.GP_API_SECRET_KEYS),
    GP_API_SECRET_KEYS,
    { repo, gh, download: downloadInventory(repo) },
  )
  if (errors.length === 0) return 0
  errors.forEach(writeError)
  return 1
}

if (require.main === module) {
  void runSecretKeyCheck(
    { repo: process.env.GITHUB_REPOSITORY, baseFile: process.argv[2] },
    (text) => console.error(text),
  ).then((code) => {
    if (code !== 0) process.exitCode = code
  })
}
