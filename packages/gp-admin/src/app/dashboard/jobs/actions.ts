'use server'

import { auth } from '@clerk/nextjs/server'
import type { DispatchableJobs } from '@goodparty_org/contracts'
import { ROLES } from '@/lib/permissions'
import { extractApiErrorMessage } from '@/lib/utils/sdkError'
import { SdkError } from '@/shared/gpApi'
import { gpAction } from '@/shared/util/gpClient.util'

export type DispatchJobResult = { jobId: string; error: string | null }

const requireAdmin = async (action: string): Promise<void> => {
  const { has } = await auth()
  if (!has?.({ role: ROLES.ADMIN })) {
    throw new Error(`Only admins can ${action}`)
  }
}

export const listDispatchableJobs = async (): Promise<DispatchableJobs> => {
  await requireAdmin('run jobs')
  return gpAction((client) => client.adminJobs.list())
}

export const dispatchJob = async (
  name: string,
  data: object
): Promise<DispatchJobResult> => {
  try {
    await requireAdmin('run jobs')
    const { jobId } = await gpAction((client) =>
      client.adminJobs.dispatch(name, data)
    )
    return { jobId, error: null }
  } catch (error) {
    return {
      jobId: '',
      error:
        error instanceof SdkError
          ? extractApiErrorMessage(error, 'Failed to queue the job')
          : error instanceof Error
            ? error.message
            : 'Failed to queue the job',
    }
  }
}
