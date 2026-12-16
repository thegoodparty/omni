'use client'
import RaceCard from './RaceCard'
import { useState, ReactNode } from 'react'
import { LoaderCircleIcon } from '@styleguide/components/ui/icons'
import {
  createCampaignWithOffice,
  onboardingStep,
  updateCampaign,
} from 'app/onboarding/shared/ajaxActions'
import H3 from '@shared/typography/H3'
import CantFindRaceModal from './CantFindRaceModal'
import { useRouter } from 'next/navigation'
import { clientFetch } from 'gpApi/clientFetch'
import { clientRequest } from 'gpApi/typed-request'
import { apiRoutes } from 'gpApi/routes'
import { EVENTS, trackEvent } from 'helpers/analyticsHelper'
import Body2 from '@shared/typography/Body2'
import Fuse, { IFuseOptions } from 'fuse.js'
import { useQuery } from '@tanstack/react-query'
import { Campaign } from 'helpers/types'
import { Race } from './types'
import { useSnackbar } from 'helpers/useSnackbar'
import { reportClientError } from '@shared/observability/reportClientError'
import { FetchError } from 'ofetch'
import { dateUsHelper } from 'helpers/dateHelper'
import { Button } from '@styleguide'

interface BallotRacesCampaign extends Campaign {
  currentStep?: number
}

interface SelectedOffice {
  id?: string | number
  election?: { id?: string | number | null; electionDay?: string }
  brPositionId?: string
}

interface BallotRacesProps {
  campaign?: BallotRacesCampaign
  onSelect: (race: Race | false) => void
  selectedOffice?: SelectedOffice | false
  step?: number
  updateCallback?: () => void
  zip?: string
  level?: string
  fuzzyFilter?: string
}

const FUSE_OPTIONS: IFuseOptions<Race> = {
  keys: ['position.name'],
  threshold: 0.3,
  ignoreLocation: true,
  minMatchCharLength: 1,
  shouldSort: true,
  findAllMatches: true,
  includeScore: true,
  useExtendedSearch: true,
  isCaseSensitive: false,
}

const fetchRaces = async (zipcode: string, level?: string): Promise<Race[]> => {
  const cleanLevel =
    level === 'Local/Township/City'
      ? 'Local'
      : level === 'County/Regional'
        ? 'County'
        : level

  const payload = {
    zipcode,
    timeframe: 'future',
    ...(cleanLevel
      ? {
          level: cleanLevel,
        }
      : {}),
  }

  const resp = await clientFetch<Race[]>(
    apiRoutes.elections.racesByYear,
    payload,
    {
      revalidate: 3600,
    },
  )

  // A candidate runs in the general, so collapse each position's races down to
  // its general election — the payload now also carries primaries and runoffs.
  return (resp.data ?? []).filter((race) => !race.isPrimary && !race.isRunoff)
}

const getHighlightedText = (text: string, searchTerm: string): ReactNode => {
  if (!searchTerm) return text

  const parts = text.split(new RegExp(`(${searchTerm})`, 'gi'))
  return parts.map((part, index) =>
    part.toLowerCase() === searchTerm.toLowerCase() ? (
      <strong className="text-blue-600" key={index}>
        {part}
      </strong>
    ) : (
      part
    ),
  )
}

// A saved office whose race the list no longer offers, and the listed race that
// most likely replaced it: the same position, on the nearest election day.
// BallotReady sometimes moves a race to a new election (a city shifting its
// elections to even years), and the office search stops listing the old one.
//
// Compared on ids both sides really share: the campaign saves the race's
// BallotReady hash as `details.raceId` and the elections-db position id as
// `organization.positionId`, and the list carries both as `brHashId` and
// `positionId`. (The list's `brPositionId` is BallotReady's position id, which
// the campaign does not store, so it cannot be used here.)
//
// The list only holds races from today to SEARCH_HORIZON_YEARS out (gp-api's
// `future` timeframe), so a saved race outside that window is never listed:
// one whose election has passed simply took place. Those are not judged, and
// neither is a list from a gp-api that predates `brHashId`.
const SEARCH_HORIZON_YEARS = 3

export interface SavedOffice {
  raceId?: string | null
  electionDay?: string | null
  positionId?: string | null
}

export const findMissingSavedOffice = (
  races: Race[],
  saved: SavedOffice,
  now: Date = new Date(),
): { replacement: Race | null } | null => {
  const { raceId, electionDay, positionId } = saved
  if (!raceId || !electionDay || races.length === 0) return null
  if (!races.some((race) => race.brHashId)) return null
  const today = now.toISOString().slice(0, 10)
  const horizon = new Date(now)
  horizon.setUTCFullYear(horizon.getUTCFullYear() + SEARCH_HORIZON_YEARS)
  if (electionDay < today || electionDay > horizon.toISOString().slice(0, 10)) {
    return null
  }
  // A campaign saved before the office-picker fix holds the list row's `id`
  // instead of the BallotReady hash.
  if (races.some((race) => race.brHashId === raceId || race.id === raceId)) {
    return null
  }
  if (!positionId) return { replacement: null }
  const distance = (race: Race) =>
    Math.abs(
      new Date(race.election?.electionDay ?? '').getTime() -
        new Date(electionDay).getTime(),
    )
  const sameOffice = races
    .filter(
      (race) => race.positionId === positionId && race.election?.electionDay,
    )
    .sort((a, b) => distance(a) - distance(b))
  return { replacement: sameOffice[0] ?? null }
}

// Composite (brPositionId, electionDay) match when available; id fallback
// for legacy UUID-format raceIds persisted before the office-picker fix.
// partisanType is intentionally not part of the composite — the lean list
// from /races-by-year doesn't carry it, so including it would diverge from
// the detailed shape and drop the radio's highlight after loading details.
const matchesSelected = (
  race: Race,
  selected: Race | SelectedOffice | false,
): boolean => {
  if (!selected) return false
  const selectedAsRace = selected as Race
  const selectedBrPos =
    selectedAsRace.brPositionId ?? selectedAsRace.position?.id
  const selectedDay = selectedAsRace.election?.electionDay
  if (selectedBrPos && selectedDay) {
    const raceBrPos = race.brPositionId ?? race.position?.id
    return (
      raceBrPos === selectedBrPos && race.election?.electionDay === selectedDay
    )
  }
  return (
    'id' in selected && selected.id !== undefined && race.id === selected.id
  )
}

export default function BallotRaces({
  campaign,
  onSelect,
  selectedOffice,
  step,
  updateCallback,
  zip,
  level,
  fuzzyFilter,
}: BallotRacesProps): React.JSX.Element {
  const query = useQuery({
    queryKey: ['races', zip, level],
    queryFn: async () => {
      if (!zip) {
        return null
      }

      const initRaces = await fetchRaces(zip, level)
      if (!initRaces) {
        throw new Error(`Couldn't fetch races for zip ${zip}`)
      }
      const sortedRaces = initRaces.sort((a, b) => {
        const nameA = a?.position?.name || ''
        const nameB = b?.position?.name || ''
        return nameA.localeCompare(nameB)
      })

      const racesData = sortedRaces.map((race) => ({
        ...race,
        position: { ...race.position, name: race.position?.name || '' },
      }))

      const fuse = new Fuse(racesData, FUSE_OPTIONS)

      return { sortedRaces, fuse }
    },
  })

  const races = query.data?.sortedRaces || []

  const filteredRaces =
    query.data && fuzzyFilter
      ? query.data.fuse.search(fuzzyFilter).map((result) => result.item)
      : query.data?.sortedRaces || []
  const [selected, setSelected] = useState<Race | SelectedOffice | false>(
    selectedOffice || false,
  )
  const [showHelpModal, setShowHelpModal] = useState(false)
  const [loadingDetailsId, setLoadingDetailsId] = useState<string | null>(null)

  const router = useRouter()
  const { errorSnackbar } = useSnackbar()

  if (!zip) {
    return <div>No valid zip</div>
  }

  const fetchRaceDetails = async (race: Race): Promise<Race | null> => {
    if (!race.brPositionId || !race.election?.electionDay || !zip) {
      errorSnackbar('Could not load this office. Please try a different one.')
      return null
    }
    try {
      const { data } = await clientRequest(
        'GET /v1/elections/race-by-position',
        {
          brPositionId: race.brPositionId,
          zip,
          electionDate: race.election.electionDay,
        },
      )
      // Pass the detailed race through unchanged so `data.id` (the BallotReady
      // race hash) ends up on the selected race. The card-selected check uses
      // `matchesSelected` which compares via (brPositionId, electionDay), so
      // dropping the previous `id: race.id` override no longer breaks the UI.
      return data
    } catch (error) {
      // The list is served from our nightly copy of BallotReady while this read
      // is live, so a race BallotReady has since deleted or re-dated is listed
      // but answers 404. Retrying cannot fix that one; anything else (network,
      // 5xx, auth) may be transient, so it keeps the retry message.
      const isStale = error instanceof FetchError && error.status === 404
      reportClientError(error, {
        context: 'onboarding.ballotRaces.fetchRaceDetails',
        raceId: race.id,
        brPositionId: race.brPositionId,
        electionDate: race.election.electionDay,
        zip: zip,
        stale: isStale,
      })
      errorSnackbar(
        isStale
          ? 'This office isn\'t available right now. Pick another, or choose "I don\'t see my office".'
          : 'Could not load office details. Please try again.',
      )
      return null
    }
  }

  const handleSelect = async (race: { id: string }) => {
    const matchedRace = races.find(({ id }) => id === race.id)
    if (!matchedRace) {
      setSelected(false)
      onSelect(false)
      return
    }
    if (matchesSelected(matchedRace, selected)) {
      setSelected(false)
      onSelect(false)
      return
    }
    setLoadingDetailsId(race.id)
    const detailed = await fetchRaceDetails(matchedRace)
    setLoadingDetailsId(null)
    if (!detailed) return
    setSelected(detailed)
    onSelect(detailed)
  }

  const handleShowModal = () => {
    trackEvent(EVENTS.Onboarding.OfficeStep.ClickCantSeeOffice)
    setShowHelpModal(true)
  }

  const handleCloseModal = () => {
    setShowHelpModal(false)
  }

  const handleSaveCustomOffice = async (
    updated: Campaign & { currentStep?: number },
    officeName: string,
  ) => {
    const customPositionName = officeName || null

    const baseAttr = [
      { key: 'details.raceId', value: null },
      { key: 'details.electionId', value: null },
      { key: 'details.city', value: updated.details.city },
      { key: 'details.district', value: updated.details.district },
      {
        key: 'details.electionDate',
        value: updated.details.electionDate,
      },
      {
        key: 'details.officeTermLength',
        value: updated.details.officeTermLength,
      },
      { key: 'details.state', value: updated.details.state },
    ]

    if (step && !campaign) {
      const currentStep = onboardingStep(undefined, step)
      const attr = [
        { key: 'data.currentStep', value: currentStep },
        ...baseAttr,
        { key: 'customPositionName', value: customPositionName },
      ]
      const newCampaign = await createCampaignWithOffice(attr)
      if (newCampaign) {
        router.push(`/onboarding/${newCampaign.slug}/${step + 1}`)
      }
    } else if (step && campaign) {
      updated.currentStep = campaign.currentStep
        ? Math.max(campaign.currentStep, step)
        : step

      const attr = [
        { key: 'data.currentStep', value: updated.currentStep },
        ...baseAttr,
      ]
      await updateCampaign(attr)
      await clientRequest('PATCH /v1/organizations/:slug', {
        slug: `campaign-${campaign.id}`,
        customPositionName,
      })
      router.push(`/onboarding/${campaign.slug}/${step + 1}`)
    } else {
      await updateCampaign(baseAttr)
      if (campaign) {
        await clientRequest('PATCH /v1/organizations/:slug', {
          slug: `campaign-${campaign.id}`,
          customPositionName,
        })
      }
      if (updateCallback) {
        updateCallback()
      }
    }
  }

  const missingSavedOffice =
    !level && zip === campaign?.details?.zip
      ? findMissingSavedOffice(races, {
          raceId: campaign?.details?.raceId,
          electionDay: campaign?.details?.electionDate,
          positionId: campaign?.organization?.positionId,
        })
      : null
  const replacement = missingSavedOffice?.replacement ?? null

  const racesLength = filteredRaces?.length || 0
  const countMessage = `${racesLength} office${
    racesLength === 1 ? '' : 's'
  } found`

  return (
    <section className="mb-2">
      {query.isPending ? (
        <div className="mt-6 text-center">
          <LoaderCircleIcon className="inline size-8 animate-spin" />
          <br />
          <br />
          <H3>Loading offices</H3>
        </div>
      ) : (
        <Body2>
          {missingSavedOffice && (
            <div
              role="status"
              className="mb-4 rounded-lg border border-amber-300 bg-amber-50 p-4"
            >
              <p>
                Your saved office is no longer listed. Its election may have
                been moved or cancelled.
              </p>
              {replacement && (
                <p className="mt-2">
                  It may now be{' '}
                  <strong>
                    {replacement.position?.name},{' '}
                    {dateUsHelper(replacement.election?.electionDay)}
                  </strong>
                  .{' '}
                  <Button
                    type="button"
                    variant="link"
                    onClick={() => handleSelect(replacement)}
                  >
                    Select it
                  </Button>
                </p>
              )}
            </div>
          )}
          <span className="mb-4 block">{countMessage}</span>
          {racesLength === 0 ? (
            <div className="bg-white rounded-lg p-6 border border-gray-200 mt-4">
              <ol className="space-y-2">
                <li>1. Try a different Zip Code</li>
                <li>2. Select a different office level</li>
                <li>3. Try another office name</li>
                <li>4. Double check your candidacy papers</li>
              </ol>
            </div>
          ) : (
            filteredRaces.map((race, index) => (
              <RaceCard
                key={index}
                race={{
                  ...race,
                  position: {
                    ...race.position,
                    name: getHighlightedText(
                      race?.position?.name || '',
                      fuzzyFilter || '',
                    ),
                  },
                }}
                selected={matchesSelected(race, selected)}
                isLoadingDetails={loadingDetailsId === race.id}
                selectCallback={handleSelect}
              />
            ))
          )}
          <div className="my-8 text-center">
            <a
              onClick={handleShowModal}
              className="text-blue-600 hover:text-blue-700 cursor-pointer"
            >
              I don&apos;t see my office
            </a>
          </div>
        </Body2>
      )}
      {showHelpModal && (
        <CantFindRaceModal
          campaign={campaign}
          onClose={handleCloseModal}
          onSaveCustomOffice={handleSaveCustomOffice}
        />
      )}
    </section>
  )
}
