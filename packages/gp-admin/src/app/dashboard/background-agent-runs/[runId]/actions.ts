'use server'

import { auth } from '@clerk/nextjs/server'
import { ResubmitComplianceOutputSchema } from '@goodparty_org/contracts'
import { PERMISSIONS } from '@/lib/permissions'
import {
  extractApiErrorMessage,
  isPreviewMissingPostRoute,
} from '@/lib/utils/sdkError'
import { SdkError } from '@/shared/gpApi'
import { gpAction } from '@/shared/util/gpClient.util'

export const retryComplianceRun = async (campaignId: number, runId: string) => {
  const { has } = await auth()
  if (!has?.({ permission: PERMISSIONS.WRITE_AGENT_RUNS })) {
    return { error: 'Missing write_agent_runs permission' }
  }
  try {
    const result = await gpAction(async (client) =>
      ResubmitComplianceOutputSchema.safeParse(
        await client.campaigns.retryComplianceRun(campaignId, runId)
      )
    )
    return result.success
      ? { runId: result.data.runId }
      : { error: 'No run was confirmed. Check the agent run list.' }
  } catch (error) {
    if (error instanceof SdkError && isPreviewMissingPostRoute(error)) {
      return {
        error:
          'This preview points at a gp-api build without the run-scoped ' +
          'retry route. Use Override hold & resubmit or Edit filing link to ' +
          'resubmit, or retry from a preview built from current main.',
      }
    }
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
