import { Metadata } from 'next'
import { notFound } from 'next/navigation'
import { SdkError } from '@/shared/gpApi'
import {
  getCampaign,
  type EnrichedCampaign,
} from '@/app/dashboard/campaigns/actions'
import { getOrganization } from '@/app/dashboard/organizations/actions'
import { getCampaignPayments } from '@/app/dashboard/campaigns/paymentActions'
import { Flex } from '@radix-ui/themes'
import { CampaignPaymentsCard } from '../../components/CampaignPaymentsCard'
import { CampaignSection } from '../../components/CampaignSection'
import { ViewLayout } from '../../components/ViewLayout'
import { status } from '@poppanator/http-constants'
import { validateNumericParams } from '@/shared/util/validateNumericParams.util'

export const metadata: Metadata = {
  title: 'Campaign Detail | GP Admin',
  description: 'View campaign detail',
}

interface CampaignDetailPageProps {
  params: Promise<{ id: string; campaignId: string }>
}

export default async function CampaignDetailPage({
  params,
}: CampaignDetailPageProps) {
  const { id, campaignId } = await params
  const [, campaignIdNum] = validateNumericParams(id, campaignId)

  let campaign: EnrichedCampaign
  try {
    campaign = await getCampaign(campaignIdNum)
  } catch (error) {
    if (error instanceof SdkError && error.status === status.NotFound) {
      notFound()
    }
    throw error
  }

  const [organization, payments] = await Promise.all([
    getOrganization(`campaign-${campaign.id}`),
    getCampaignPayments(campaign.id),
  ])

  return (
    <ViewLayout>
      <Flex direction="column" gap="6">
        <CampaignSection
          campaign={campaign}
          district={organization?.district ?? null}
        />
        <CampaignPaymentsCard result={payments} />
      </Flex>
    </ViewLayout>
  )
}
