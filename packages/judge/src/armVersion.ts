import axios from 'axios'
import { vercelBypassHeaders } from '@goodparty_org/test-users'
import { z } from 'zod'
import { probeTimeoutMs, resolveApiRoot } from './apiRoot'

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
