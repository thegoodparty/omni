import { addMinutes } from 'date-fns'
import { defineAgent } from '@/agents/defineAgent'
import type { Prisma } from '@/generated/prisma'
import { SlackService } from '@/vendors/slack/services/slack.service'
import { SlackChannel } from '@/vendors/slack/slackService.types'
import {
  COMPLIANCE_SETUP_MODEL,
  COMPLIANCE_SETUP_PROMPT,
} from './complianceSetup.prompt'
import {
  ComplianceSetupInputSchema,
  ComplianceSetupOutputSchema,
  MAX_COMPLIANCE_RESUMES,
} from './complianceSetup.schema'
import { complianceSetupTools } from './complianceSetup.tools'

const RESUME_EXHAUSTED = 'Compliance setup exhausted its resumes'
const WAIT_MINUTES = {
  dns_propagation: 30,
  vercel_verification: 15,
  transient: 5,
}

const transferFiling = async (
  runId: string,
  nextRunId: string,
  tx: Prisma.TransactionClient,
) => {
  await tx.tcrCompliance.updateMany({
    where: { agenticRunId: runId },
    data: { agenticRunId: nextRunId },
  })
}

export const complianceSetupAgent = defineAgent({
  allowDeadLetterRedrive: false,
  input: ComplianceSetupInputSchema,
  output: ComplianceSetupOutputSchema,
  model: COMPLIANCE_SETUP_MODEL,
  prompt: COMPLIANCE_SETUP_PROMPT,
  tools: complianceSetupTools,
  validateRun: async (input, { get, runId, phase }) => {
    const { CampaignTcrComplianceService } =
      await import('../services/campaignTcrCompliance.service.js')
    await get(CampaignTcrComplianceService).assertComplianceRunEligible(input, {
      runId,
      phase,
    })
  },
  onArtifact: () => Promise.resolve(),
  onContinuation: transferFiling,
  onSuperseded: transferFiling,
  completion: (artifact, input) => {
    if (artifact.outcome === 'blocked') {
      return { status: 'failed', error: artifact.reason }
    }
    if (artifact.outcome !== 'wait') return
    if (input.resumeAttempts >= MAX_COMPLIANCE_RESUMES) {
      return {
        status: 'failed',
        error: `${RESUME_EXHAUSTED}: ${artifact.reason}`,
      }
    }
    return {
      status: 'continue',
      input: { ...input, resumeAttempts: input.resumeAttempts + 1 },
      startAfter: addMinutes(new Date(), WAIT_MINUTES[artifact.reason]),
    }
  },
  onFailure: async ({ runId, input, error }, { get }) => {
    const { CampaignTcrComplianceService } =
      await import('../services/campaignTcrCompliance.service.js')
    await get(CampaignTcrComplianceService).clearFailedUnpaidKickoff(
      input,
      runId,
    )
    if (!error?.startsWith(`${RESUME_EXHAUSTED}:`)) return
    await get(SlackService).errorMessage(
      { message: `${error}; campaignId=${input.campaignId} runId=${runId}` },
      SlackChannel.bot10DlcCompliance,
    )
  },
})
