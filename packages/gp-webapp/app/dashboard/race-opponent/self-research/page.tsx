import { fetchUserCampaign } from 'app/onboarding/shared/getCampaign'
import pageMetaData from 'helpers/metadataHelper'
import { redirect } from 'next/navigation'
import { serverRequest } from 'gpApi/server-request'
import candidateAccess from '../../shared/candidateAccess'
import DashboardLayout from '../../shared/DashboardLayout'
import SelfResearch from '../components/SelfResearch'

const meta = pageMetaData({
  title: 'Research yourself | GoodParty.org',
  description: 'A private report of what opponents can find on you',
  slug: '/dashboard/race-opponent/self-research',
})
export const metadata = meta
export const dynamic = 'force-dynamic'

export default async function Page(): Promise<React.JSX.Element> {
  await candidateAccess()

  const campaign = await fetchUserCampaign()
  // A free campaign's deep link lands on the main page, which shows who
  // filed for the seat with the research behind the Pro gate.
  if (!campaign?.isPro) {
    redirect('/dashboard/race-opponent')
  }

  const { data } = await serverRequest(
    'GET /v1/campaigns/mine/race-opponent/self-research/status',
    {},
  )

  const fullName = [campaign.firstName, campaign.lastName]
    .filter((part): part is string => Boolean(part))
    .join(' ')

  return (
    <DashboardLayout
      pathname="/dashboard/race-opponent/self-research"
      showAlert={false}
      wrapperClassName="!p-0"
    >
      <SelfResearch
        initialStatus={data}
        intakeDefaults={{
          fullName,
          office: campaign.details?.normalizedOffice ?? '',
          district: campaign.details?.district ?? '',
        }}
      />
    </DashboardLayout>
  )
}
