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

const gh = (...args: string[]) =>
  execFileSync('gh', args, { encoding: 'utf8', timeout: 30_000 }).trim()

const run = async () => {
  const { GITHUB_REPOSITORY: repo } = process.env
  const baseFile = process.argv[2]
  if (!repo || !baseFile) {
    throw new Error('Expected GITHUB_REPOSITORY and a base declaration file.')
  }
  const baseModule: { GP_API_SECRET_KEYS: Declaration } = await import(
    pathToFileURL(baseFile).href
  )
  const base = declaration.parse(baseModule.GP_API_SECRET_KEYS)
  let mainReleaseRuns: string[] | undefined
  const errors = checkSecretKeyAdditions(base, GP_API_SECRET_KEYS, (env) => {
    mainReleaseRuns ??= gh(
      'api',
      `repos/${repo}/actions/workflows/release.yml/runs?branch=main&event=push&per_page=100`,
      '--jq',
      '.workflow_runs | sort_by(.run_number) | reverse | .[].id',
    ).split('\n')
    const name = `gp-api-secret-key-names-${env}`
    const runsWithInventory = gh(
      'api',
      '--paginate',
      `repos/${repo}/actions/artifacts?name=${name}&per_page=100`,
      '--jq',
      '.artifacts[] | select(.expired == false) | .workflow_run.id',
    ).split('\n')
    const runId = selectInventoryRun(mainReleaseRuns, runsWithInventory)
    if (!runId) return undefined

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
  })

  if (errors.length > 0) {
    console.error(errors.join('\n'))
    process.exitCode = 1
  }
}

if (require.main === module) {
  void run().catch((error: Error) => {
    console.error(error.message)
    process.exitCode = 1
  })
}
