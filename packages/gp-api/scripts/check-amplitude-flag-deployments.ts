/**
 * Read-only check that every active Amplitude flag is attached to the
 * current gp-api deployment in its project.
 *
 * Amplitude recreates a deployment with a new id without copying flags, so a
 * flag that is active at 100% can evaluate empty until the new deployment is
 * attached. Resolve the deployment by label, list every active flag and fail
 * naming the ones missing the current gp-api deployment.
 *
 * Usage:
 *   npx tsx packages/gp-api/scripts/check-amplitude-flag-deployments.ts
 *
 * Required env vars:
 *   AMPLITUDE_MANAGEMENT_API_KEY — Experiment > Management API in Amplitude.
 */

import { z } from 'zod'

const API_ROOT = 'https://experiment.amplitude.com/api/1'
const GP_API_DEPLOYMENT_LABEL = 'gp-api'

const PROJECTS = [
  { label: 'dev', projectId: '703396' },
  { label: 'prod', projectId: '694490' },
] as const

const DeploymentSchema = z.object({
  id: z.union([z.string(), z.number()]).transform((value) => String(value)),
  label: z.string(),
  projectId: z
    .union([z.string(), z.number()])
    .transform((value) => String(value)),
  deleted: z.boolean().optional().default(false),
})

const DeploymentPageSchema = z.object({
  deployments: z.array(DeploymentSchema).default([]),
  nextCursor: z.string().nullable().optional(),
})

const FlagSchema = z.object({
  id: z.union([z.string(), z.number()]).transform((value) => String(value)),
  key: z.string(),
  projectId: z
    .union([z.string(), z.number()])
    .transform((value) => String(value)),
  enabled: z.boolean().default(false),
  deleted: z.boolean().optional().default(false),
  deployments: z
    .array(
      z.union([z.string(), z.number()]).transform((value) => String(value)),
    )
    .default([]),
})

const FlagPageSchema = z.object({
  flags: z.array(FlagSchema).default([]),
  nextCursor: z.string().nullable().optional(),
})

export type Deployment = z.infer<typeof DeploymentSchema>
export type Flag = z.infer<typeof FlagSchema>

export const findGpApiDeploymentId = (
  deployments: Deployment[],
  projectId: string,
): string | undefined => {
  const matches = deployments.filter(
    (deployment) =>
      deployment.projectId === projectId &&
      deployment.label === GP_API_DEPLOYMENT_LABEL &&
      !deployment.deleted,
  )
  if (matches.length > 1) {
    throw new Error(
      `Project ${projectId} has ${matches.length} active gp-api deployments ` +
        `(${matches.map((deployment) => deployment.id).join(', ')}); ` +
        'expected exactly one.',
    )
  }
  return matches[0]?.id
}

export const findActiveFlagsMissingDeployment = (
  flags: Flag[],
  projectId: string,
  gpApiDeploymentId: string,
): Flag[] =>
  flags.filter(
    (flag) =>
      flag.projectId === projectId &&
      flag.enabled &&
      !flag.deleted &&
      !flag.deployments.includes(gpApiDeploymentId),
  )

const getJsonText = async (path: string, apiKey: string): Promise<string> => {
  const response = await fetch(`${API_ROOT}${path}`, {
    headers: {
      Authorization: `Bearer ${apiKey}`,
      Accept: 'application/json',
    },
  })
  const body = await response.text()
  if (!response.ok) {
    throw new Error(`GET ${path} -> ${response.status}: ${body}`)
  }
  return body
}

const fetchDeployments = async (apiKey: string): Promise<Deployment[]> => {
  const deployments: Deployment[] = []
  let cursor: string | undefined
  for (;;) {
    const query = cursor ? `?cursor=${encodeURIComponent(cursor)}` : ''
    const page = DeploymentPageSchema.parse(
      JSON.parse(await getJsonText(`/deployments${query}`, apiKey)),
    )
    deployments.push(...page.deployments)
    if (!page.nextCursor) return deployments
    cursor = page.nextCursor
  }
}

const fetchFlags = async (
  projectId: string,
  apiKey: string,
): Promise<Flag[]> => {
  const flags: Flag[] = []
  let cursor: string | undefined
  for (;;) {
    const params = new URLSearchParams({ projectId })
    if (cursor) params.set('cursor', cursor)
    const page = FlagPageSchema.parse(
      JSON.parse(await getJsonText(`/flags?${params.toString()}`, apiKey)),
    )
    flags.push(...page.flags)
    if (!page.nextCursor) return flags
    cursor = page.nextCursor
  }
}

const main = async (): Promise<void> => {
  const apiKey = process.env.AMPLITUDE_MANAGEMENT_API_KEY
  if (!apiKey) {
    throw new Error(
      'AMPLITUDE_MANAGEMENT_API_KEY is not set. Create one under Experiment > ' +
        'Management API in Amplitude; the deployment key will not work.',
    )
  }

  const deployments = await fetchDeployments(apiKey)
  let failures = 0
  for (const project of PROJECTS) {
    const gpApiDeploymentId = findGpApiDeploymentId(
      deployments,
      project.projectId,
    )
    if (!gpApiDeploymentId) {
      console.error(
        `${project.label} (project ${project.projectId}): ` +
          'no active gp-api deployment found',
      )
      failures += 1
      continue
    }

    const flags = await fetchFlags(project.projectId, apiKey)
    const activeCount = flags.filter(
      (flag) =>
        flag.projectId === project.projectId && flag.enabled && !flag.deleted,
    ).length
    const missing = findActiveFlagsMissingDeployment(
      flags,
      project.projectId,
      gpApiDeploymentId,
    )
    console.log(
      `${project.label} (project ${project.projectId}): gp-api deployment ` +
        `${gpApiDeploymentId}, ${activeCount} active flag(s), ` +
        `${missing.length} missing it`,
    )
    for (const flag of missing) {
      console.error(
        `  ${flag.key} (id ${flag.id}) is missing deployment ` +
          `${gpApiDeploymentId}`,
      )
      failures += 1
    }
  }

  if (failures > 0) {
    throw new Error(
      `${failures} active flag deployment attachment check(s) failed.`,
    )
  }
}

if (process.argv[1]?.includes('check-amplitude-flag-deployments')) {
  main().catch((error) => {
    console.error(error instanceof Error ? error.message : error)
    process.exit(1)
  })
}
