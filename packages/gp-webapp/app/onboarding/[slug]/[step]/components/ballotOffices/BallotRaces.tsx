'use client'
import RaceCard from './RaceCard'
import { useRef, useState, ReactNode } from 'react'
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
import { toBallotReadyPositionLevel } from 'app/onboarding/shared/officeLevel'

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

// Composite (brPositionId, electionDay) match when available; id fallback
// for legacy UUID-format raceIds persisted before the office-picker fix.
// partisanType is intentionally not part of the composite — the lean list
// from /races-by-year doesn't carry it, so including it would diverge from
// the hydrated shape and drop the radio's highlight after hydration.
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
  const [hydratingId, setHydratingId] = useState<string | null>(null)
  // Which click owns the in-flight hydrate, so a late result cannot overwrite a
  // newer choice.
  const lastClickRef = useRef(0)

  const router = useRouter()
  const { errorSnackbar } = useSnackbar()

  if (!zip) {
    return <div>No valid zip</div>
  }

  const hydrateRace = async (race: Race): Promise<Race | null> => {
    // Hydrate from the race row the list came from. Asking BallotReady for the
    // office again by position and date could fail for an office the list
    // offered, which left the click doing nothing and invited a retry that
    // could never work (ENG-11899).
    const attempts = [
      () => clientRequest('GET /v1/elections/race-by-id', { raceId: race.id }),
    ]
    if (race.brPositionId && race.election?.electionDay) {
      // The position lookup is a second attempt, not the primary one: a gp-api
      // revision that predates `race-by-id` (the deploy window, or a preview
      // pairing this app with dev gp-api) answers exactly as a race the
      // snapshot no longer has.
      const { brPositionId, election } = race
      attempts.push(() =>
        clientRequest('GET /v1/elections/race-by-position', {
          brPositionId,
          zip: zip as string,
          electionDate: election.electionDay,
        }),
      )
    }
    let lastError: unknown
    for (const attempt of attempts) {
      try {
        // The hydrated race is passed through unchanged so its BallotReady race
        // hash ends up on the selected race. The card-selected check uses
        // `matchesSelected`, which compares via (brPositionId, electionDay), so
        // dropping the previous `id: race.id` override no longer breaks the UI.
        const { data } = await attempt()
        return data
      } catch (error) {
        lastError = error
      }
    }
    reportClientError(lastError, {
      context: 'onboarding.ballotRaces.hydrateRace',
      raceId: race.id,
      brPositionId: race.brPositionId,
      electionDate: race.election?.electionDay,
      zip,
    })
    return null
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
    setHydratingId(race.id)
    const clickToken = ++lastClickRef.current
    const hydrated = await hydrateRace(matchedRace)
    // A slower earlier click must not replace the choice made since.
    if (clickToken !== lastClickRef.current) return
    setHydratingId(null)
    // A failed hydrate still hands over the listed row, but only with its
    // BallotReady race hash on `id`: OfficeStep saves that as
    // `details.raceId`, and every gp-api reader looks that value up as a hash,
    // so the row's elections-db uuid must never be saved in its place. A row
    // with no hash has no BallotReady race to hand over, so it stays the
    // blocking error it was (ENG-11899).
    // OfficeStep saves this row straight onto the campaign, so it has to be in
    // the shape the campaign schema takes: the list row's display level is
    // title-case and its election carries no state.
    const fallback = matchedRace.brHashId
      ? {
          ...matchedRace,
          id: matchedRace.brHashId,
          position: {
            ...matchedRace.position,
            level: toBallotReadyPositionLevel(matchedRace.position?.level),
          },
          election: {
            ...matchedRace.election,
            state: matchedRace.election?.state ?? matchedRace.position?.state,
          },
        }
      : null
    const chosen = hydrated ?? fallback
    if (!chosen) {
      errorSnackbar('Could not load this office. Please try a different one.')
      return
    }
    if (!hydrated) {
      errorSnackbar(
        'Could not load every detail for this office. You can continue with it as it is.',
      )
    }
    setSelected(chosen)
    onSelect(chosen)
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
                isHydrating={hydratingId === race.id}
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
