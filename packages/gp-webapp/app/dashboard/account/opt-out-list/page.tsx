import { redirect } from 'next/navigation'
import { apiRoutes } from 'gpApi/routes'
import { serverFetch } from 'gpApi/serverFetch'
import pageMetaData from 'helpers/metadataHelper'
import { fetchUserCampaign } from 'app/onboarding/shared/getCampaign'
import candidateAccess from '../../shared/candidateAccess'
import { TextOptOutListPage } from './TextOptOutListPage'

export const metadata = pageMetaData({
  title: 'Texting opt-out list | GoodParty.org',
  description: "People here won't receive your text messages.",
  slug: '/dashboard/account/opt-out-list',
})

export const dynamic = 'force-dynamic'

const Page = async (): Promise<React.JSX.Element> => {
  await candidateAccess()
  // An elected official has no Win texting, whatever their campaign holds,
  // so they go home before the Pro check sends them to Account settings.
  const electedOfficeResp = await serverFetch(apiRoutes.electedOffice.current)
  if (electedOfficeResp?.ok && electedOfficeResp?.data) {
    return redirect('/dashboard/chief-of-staff')
  }
  // Texting is Pro, and Account settings only offers the list to Pro.
  const campaign = await fetchUserCampaign()
  if (!campaign?.isPro) {
    return redirect('/dashboard/account')
  }
  return <TextOptOutListPage />
}

export default Page
