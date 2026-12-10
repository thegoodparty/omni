import { fetchUserCampaign } from 'app/onboarding/shared/getCampaign'
import pageMetaData from 'helpers/metadataHelper'
import { serverRequest } from 'gpApi/server-request'
import candidateAccess from '../shared/candidateAccess'
import DashboardLayout from '../shared/DashboardLayout'
import { NAV_LABELS } from '../shared/navLabels'
import RaceOpponentList from './components/RaceOpponentList'
import OpponentFreePreview from './components/OpponentFreePreview'
import type { RaceOpponentResponse } from 'gpApi/api-endpoints'

const EMPTY_RACE_OPPONENT: RaceOpponentResponse = {
  opponents: [],
  lastCollectedAt: null,
  collectionStatus: 'idle',
}

const racePlaceFor = (
  office: string | undefined,
  district: string | undefined,
): string | undefined => {
  const place = [office, district].filter(Boolean).join(', ')
  return place || undefined
}

const raceContextFor = (
  place: string | undefined,
  electionDate: string | undefined,
): string | undefined => {
  const parts: string[] = []
  if (place) {
    parts.push(place)
  }
  if (electionDate) {
    const date = new Date(electionDate)
    if (!Number.isNaN(date.getTime())) {
      parts.push(
        `Election ${date.toLocaleDateString('en-US', {
          month: 'long',
          day: 'numeric',
          year: 'numeric',
          timeZone: 'UTC',
        })}`,
      )
    }
  }
  return parts.length > 0 ? parts.join(' · ') : undefined
}

const meta = pageMetaData({
  title: 'Know your opponent | GoodParty.org',
  description: 'Collected research on your opponents',
  slug: '/dashboard/race-opponent',
})
export const metadata = meta
export const dynamic = 'force-dynamic'

export default async function Page(): Promise<React.JSX.Element> {
  await candidateAccess()

  const campaign = await fetchUserCampaign()
  // A free campaign sees who filed for its seat, with the research behind the
  // Pro gate. The preview reads the filings in the browser.
  if (!campaign?.isPro) {
    return (
      <DashboardLayout
        pathname="/dashboard/race-opponent"
        showAlert={false}
        wrapperClassName="flex flex-col !p-0"
        // The shared title bar every main nav page uses (the Voter Data page is
        // the reference), so the icon + name match the sidebar tab exactly.
        // This replaced the feature-local PageHeader bar.
        navHeader={{ icon: 'flag', label: NAV_LABELS.knowYourOpponent }}
      >
        <div className="flex-1 px-4 pt-8 pb-32 lg:px-6">
          <OpponentFreePreview />
        </div>
      </DashboardLayout>
    )
  }

  // serverRequest only returns { ok: false } on non-2xx with
  // ignoreResponseError; without it ofetch.raw throws a FetchError on any
  // non-2xx and the RSC render 500s instead of showing the empty state. On a
  // non-ok response `data` is the error body, not a RaceOpponentResponse, so
  // fall back to an empty shape rather than reading .opponents off it.
  const raceOpponentResult = await serverRequest(
    'GET /v1/campaigns/mine/race-opponent',
    {},
    { ignoreResponseError: true },
  )
  const initialData: RaceOpponentResponse = raceOpponentResult.ok
    ? raceOpponentResult.data
    : EMPTY_RACE_OPPONENT

  // racePlace (office + district) feeds the field-header subtitle;
  // raceContext (place + election date) keeps feeding the PDF export header.
  const racePlace = racePlaceFor(
    campaign.details?.normalizedOffice ?? campaign.positionName ?? undefined,
    campaign.details?.district,
  )
  const raceContext = raceContextFor(racePlace, campaign.details?.electionDate)

  return (
    <DashboardLayout
      pathname="/dashboard/race-opponent"
      showAlert={false}
      wrapperClassName="flex flex-col !p-0"
      // The report state's "Export brief" portals into the bar
      // (RaceOpponentList); the processing and empty states have no CTA, and the
      // bar tracks that itself.
      navHeader={{ icon: 'flag', label: NAV_LABELS.knowYourOpponent }}
    >
      <div className="flex-1 px-4 pt-8 pb-32 lg:px-6">
        <RaceOpponentList
          initialData={initialData}
          raceContext={raceContext}
          racePlace={racePlace}
        />
      </div>
    </DashboardLayout>
  )
}
