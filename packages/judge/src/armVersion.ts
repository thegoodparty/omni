import axios from 'axios'
import { vercelBypassHeaders } from '@goodparty_org/test-users'
import { z } from 'zod'
import { probeTimeoutMs, resolveApiRoot } from './apiRoot'
import type { ArmName } from './arm'

export const UNREADABLE = 'unreadable'

const VersionSchema = z.object({ commit: z.string().min(1) })

const readOnce = async (baseUrl: string): Promise<string | undefined> => {
  try {
    const root = await resolveApiRoot(baseUrl)
    const response = await axios.get(`${root}/v1/version`, {
      timeout: probeTimeoutMs,
      headers: vercelBypassHeaders(),
    })
    const parsed = VersionSchema.safeParse(response.data)
    if (!parsed.success || parsed.data.commit === 'unknown') return undefined
    return parsed.data.commit
  } catch {
    return undefined
  }
}

export const readArmCommit = async (
  baseUrl: string,
  retryAfterMs = 2_000,
): Promise<string | undefined> => {
  const first = await readOnce(baseUrl)
  if (first !== undefined) return first
  await new Promise((resolve) => setTimeout(resolve, retryAfterMs))
  return readOnce(baseUrl)
}

export interface ArmsSeen {
  readonly base: readonly string[]
  readonly candidate: readonly string[]
}

export interface ArmWatch {
  start(): Promise<void>
  observe(arm: ArmName): Promise<string | undefined>
  seen(): ArmsSeen
  candidateMoved(): boolean
}

// The candidate is this PR's preview: a new commit there means a push or a
// merge landed mid-run, so whatever ran before it was a different candidate.
// A candidate whose commit was readable at the start and is not now counts as
// moved, because a preview that stops answering is being replaced. The base
// is only recorded: whether its change matters is the guard's call, made with
// git (guard/baseDrift.ts).
export const createArmWatch = (
  urls: Readonly<Record<ArmName, string>>,
  read: (baseUrl: string) => Promise<string | undefined> = readArmCommit,
): ArmWatch => {
  const seen: Record<ArmName, string[]> = { base: [], candidate: [] }
  let candidateStart: string | undefined
  let moved = false
  const record = (arm: ArmName, commit: string | undefined) => {
    const value = commit ?? UNREADABLE
    if (!seen[arm].includes(value)) seen[arm].push(value)
    if (
      arm === 'candidate' &&
      candidateStart !== undefined &&
      value !== candidateStart
    )
      moved = true
  }
  return {
    start: async () => {
      const [base, candidate] = await Promise.all([
        read(urls.base),
        read(urls.candidate),
      ])
      candidateStart = candidate
      record('base', base)
      record('candidate', candidate)
    },
    observe: async (arm) => {
      const commit = await read(urls[arm])
      record(arm, commit)
      return commit
    },
    seen: () => ({ base: [...seen.base], candidate: [...seen.candidate] }),
    candidateMoved: () => moved,
  }
}
