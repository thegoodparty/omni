import { redirect } from 'next/navigation'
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
  // Texting is Pro, and Account settings only offers the list to Pro.
  const campaign = await fetchUserCampaign()
  if (!campaign?.isPro) {
    redirect('/dashboard/account')
  }
  return <TextOptOutListPage />
}

export default Page
