'use server'

import { auth } from '@clerk/nextjs/server'
import { ResubmitComplianceOutputSchema } from '@goodparty_org/contracts'
import {
  extractApiErrorMessage,
  isPreviewMissingPostRoute,
} from '@/lib/utils/sdkError'
import { SdkError } from '@/shared/gpApi'
import { PERMISSIONS } from '@/lib/permissions'
import { gpAction } from '@/shared/util/gpClient.util'
import {
  buildAgentRunsQuery,
  SearchAgentRunsParams,
  SearchAgentRunsResult,
} from './types'

export const searchAgentRuns = async (
  params: SearchAgentRunsParams
): Promise<SearchAgentRunsResult> => {
  const { has } = await auth()
  if (!has({ permission: PERMISSIONS.READ_AGENT_RUNS })) {
    throw new Error('Missing read_agent_runs permission')
  }
  return gpAction(async (client) => {
    const result = await client.adminAgentRuns.list(buildAgentRunsQuery(params))
    return {
      data: result.data ?? [],
      meta: result.meta,
    }
  })
}

export const retryComplianceRun = async (campaignId: number, runId: string) => {
  const { has } = await auth()
  if (!has?.({ permission: PERMISSIONS.WRITE_AGENT_RUNS })) {
    return { error: 'Missing write_agent_runs permission' }
  }
  try {
    const result = await gpAction(async (client) => {
      try {
        return ResubmitComplianceOutputSchema.safeParse(
          await client.campaigns.retryComplianceRun(campaignId, runId)
        )
      } catch (error) {
        if (!(error instanceof SdkError) || !isPreviewMissingPostRoute(error)) {
          throw error
        }
        return ResubmitComplianceOutputSchema.pick({ runId: true }).safeParse(
          await client.adminAgentRuns.retry(runId)
        )
      }
    })
    return result.success
      ? { runId: result.data.runId }
      : { error: 'No run was confirmed. Check the compliance run list.' }
  } catch (error) {
    return {
      error:
        error instanceof SdkError
          ? extractApiErrorMessage(error, 'Failed to retry compliance run')
          : error instanceof Error
            ? error.message
            : 'Failed to retry compliance run',
    }
  }
}
