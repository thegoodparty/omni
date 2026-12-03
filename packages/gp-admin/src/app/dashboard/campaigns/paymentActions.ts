'use server'

import { auth } from '@clerk/nextjs/server'
import { PERMISSIONS } from '@/lib/permissions'
import { extractApiErrorMessage } from '@/lib/utils/sdkError'
import { gpAction } from '@/shared/util/gpClient.util'
import type { AdminCampaignPayments } from '@/shared/gpApi'

export type CampaignPaymentsResult =
  | { data: AdminCampaignPayments; error: null }
  | { data: null; error: string }

// Returned, not thrown, so a Stripe outage (gp-api's 502) shows as a message
// in the Payments card instead of taking down the whole campaign page.
export const getCampaignPayments = async (
  campaignId: number
): Promise<CampaignPaymentsResult> => {
  const { has } = await auth()
  if (!has?.({ permission: PERMISSIONS.READ_CAMPAIGNS })) {
    return { data: null, error: 'Missing read_campaigns permission' }
  }
  try {
    const data = await gpAction((client) =>
      client.campaigns.listPayments(campaignId)
    )
    return { data, error: null }
  } catch (error) {
    return {
      data: null,
      error: extractApiErrorMessage(error, "Couldn't load payments"),
    }
  }
}
