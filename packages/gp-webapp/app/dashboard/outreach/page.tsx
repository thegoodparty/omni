import pageMetaData from 'helpers/metadataHelper'
import { OutreachHubPage } from './v2/OutreachHubPage'
import candidateAccess from '../shared/candidateAccess'
import { fetchUserCampaign } from 'app/onboarding/shared/getCampaign'
import { parsePositiveListId } from 'app/dashboard/outreach/util/parsePositiveListId.util'
import { parseRecommendedListVariant } from 'app/dashboard/outreach/util/parseRecommendedListVariant.util'
import { noCampaignOutreachHref } from 'app/dashboard/shared/outreachRoutes'
import { serverFetch } from 'gpApi/serverFetch'
import { apiRoutes } from 'gpApi/routes'
import { redirect } from 'next/navigation'
import { Outreach } from './hooks/OutreachContext'
import { TcrCompliance } from 'helpers/types'

const fetchOutreaches = async (): Promise<Outreach[]> => {
  const response = await serverFetch<Outreach[]>(apiRoutes.outreach.list)
  if (!response.ok) {
    if (response.status === 404) {
      return []
    }
    throw new Error('Failed to fetch outreach data')
  }
  return response.data || []
}

const meta = pageMetaData({
  title: 'Outreach | GoodParty.org',
  description: 'Manage your voter outreach.',
  slug: '/dashboard/outreach',
})
export const metadata = meta
export const dynamic = 'force-dynamic'

interface PageParams {
  searchParams: Promise<{
    listId?: string
    recommended?: string
    outreachId?: string
  }>
}

export default async function Page({
  searchParams,
}: PageParams): Promise<React.JSX.Element> {
  await candidateAccess()
  const campaign = await fetchUserCampaign()

  if (!campaign) {
    // A Serve org has no campaign by design, so "no campaign" is not the same
    // answer as "not a customer" (ENG-11900). `?outreachId=` is not carried:
    // an elected official's sends open from their own hub links.
    const electedOffice = await serverFetch(apiRoutes.electedOffice.current)
    redirect(noCampaignOutreachHref(electedOffice.ok))
  }

  const { listId, recommended, outreachId } = await searchParams
  // ENG-10762: carries the saved list's id from a CRM "Send outreach" link.
  // Anything that isn't a positive integer (missing, malformed) is ignored
  // so the page behaves exactly as it did before the listId param existed.
  const preselectedListId = parsePositiveListId(listId)
  // A voter data page recommended card that is not a saved list yet. Same
  // stance: an unknown variant is ignored, never an error.
  const preselectedRecommendedVariant = parseRecommendedListVariant(recommended)
  // ENG-10769: carries a campaign's id from the activity feed's "View
  // outreach" link so the table can scroll to and highlight its row. Same
  // positive-integer rule (the parser is id-agnostic despite its name).
  const highlightOutreachId = parsePositiveListId(outreachId)

  const [outreaches, tcrComplianceResponse] = await Promise.all([
    fetchOutreaches(),
    serverFetch<TcrCompliance>(apiRoutes.campaign.tcrCompliance.fetch),
  ])

  const tcrCompliance: TcrCompliance | undefined = tcrComplianceResponse.ok
    ? tcrComplianceResponse.data
    : undefined

  return (
    <OutreachHubPage
      {...{
        pathname: '/dashboard/outreach',
        campaign,
        outreaches,
        tcrCompliance,
        preselectedListId,
        preselectedRecommendedVariant,
        initialOutreachId: highlightOutreachId,
      }}
    />
  )
}
