'use client'

import {
  Button,
  FilterPill,
  FilterPillGroup,
  Input,
  InputWithButton,
  RadioCardItem,
  RadioGroup,
  Skeleton,
} from '@styleguide'
import { useQuery } from '@tanstack/react-query'
import Fuse, { type IFuseOptions } from 'fuse.js'
import { SearchIcon } from '@styleguide/components/ui/icons'
import { useMemo, useState, useEffect, useRef } from 'react'
import { clientFetch } from 'gpApi/clientFetch'
import { clientRequest } from 'gpApi/typed-request'
import { apiRoutes } from 'gpApi/routes'
import { reportClientError } from '@shared/observability/reportClientError'
import { useSnackbar } from 'helpers/useSnackbar'
import type { Race } from '../[slug]/[step]/components/ballotOffices/types'
import { toBallotReadyPositionLevel } from '../shared/officeLevel'
import type {
  OfficePickerGiveUpContext,
  SelectedOffice,
} from './onboardingTypes'

interface OfficeSelectionStepProps {
  zip: string | undefined
  selected: SelectedOffice | undefined
  onZipChange: (zip: string) => void
  onSelect: (office: SelectedOffice | undefined) => void
  onCantFindOffice: (context: OfficePickerGiveUpContext) => void
  onHydratingChange?: (isHydrating: boolean) => void
}

interface FilterOption {
  label: string
  value: string
  count: number
}

const FILTER_PRIORITY: Record<string, number> = {
  'City Council': 0,
  Mayor: 1,
  'School Board': 2,
  // Both chambers share a tier, so they sort together (alphabetically, via the
  // sortFilters tiebreak) rather than one landing far from the other.
  'State Senate': 3,
  'State House': 3,
  'State Assembly': 3,
  'House of Delegates': 3,
  Sheriff: 4,
  Judge: 5,
  Other: 6,
}

const DEPRIORITIZED_CATEGORIES = new Set(['Judge', 'Other'])

const FILTER_BUCKETS: ReadonlyArray<{
  label: string
  match: (race: Race) => boolean
}> = [
  {
    label: 'City Council',
    match: (race) => /city council/i.test(race.position?.name ?? ''),
  },
  {
    label: 'Mayor',
    match: (race) => /mayor/i.test(race.position?.name ?? ''),
  },
  {
    label: 'School Board',
    match: (race) => /school/i.test(race.position?.name ?? ''),
  },
  {
    label: 'State Senate',
    match: (race) => /state senate/i.test(race.position?.name ?? ''),
  },
  // Lower chamber, split by the name each state actually uses, so a candidate
  // sees their own term. Only the bucket matching their state's races produces a
  // chip, because the options are built from the races on hand. Without these,
  // every state-house race in the country falls through to `Other`, which
  // DEPRIORITIZED_CATEGORIES pushes to the bottom of both the chips and the list.
  {
    label: 'State House',
    // Congressional seats are named "U.S. House of Representatives - …", so
    // they have to be excluded or they land in a state-chamber bucket.
    match: (race) =>
      /house of representatives/i.test(race.position?.name ?? '') &&
      !/u\.?\s?s\.?\s+house/i.test(race.position?.name ?? ''),
  },
  {
    // Requires the chamber word: a "Borough Assembly" or "Municipal Assembly"
    // is a local council, not a state legislature.
    label: 'State Assembly',
    match: (race) =>
      /(state|general) assembly/i.test(race.position?.name ?? ''),
  },
  {
    label: 'House of Delegates',
    match: (race) => /house of delegates/i.test(race.position?.name ?? ''),
  },
  {
    label: 'Sheriff',
    match: (race) => /sheriff/i.test(race.position?.name ?? ''),
  },
  {
    label: 'Judge',
    match: (race) => /judge|justice/i.test(race.position?.name ?? ''),
  },
]

const getBucketLabel = (race: Race): string => {
  const matched = FILTER_BUCKETS.find((bucket) => bucket.match(race))
  return matched?.label ?? 'Other'
}

const sortFilters = (filters: FilterOption[]): FilterOption[] =>
  [...filters].sort((a, b) => {
    const pa = FILTER_PRIORITY[a.label] ?? 7
    const pb = FILTER_PRIORITY[b.label] ?? 7
    return pa !== pb ? pa - pb : a.label.localeCompare(b.label)
  })

const isZipValid = (value: string): boolean => /^\d{5}$/.test(value.trim())

const FUSE_OPTIONS: IFuseOptions<Race> = {
  keys: ['position.name'],
  threshold: 0.3,
  ignoreLocation: true,
  minMatchCharLength: 1,
  shouldSort: true,
  findAllMatches: true,
  isCaseSensitive: false,
}

const fetchRaces = async (zip: string): Promise<Race[]> => {
  const resp = await clientFetch<Race[]>(
    apiRoutes.elections.racesByYear,
    { zipcode: zip, timeframe: 'future' },
    { revalidate: 3600 },
  )
  if (!resp.ok) {
    throw new Error(
      `racesByYear returned ${resp.status} ${resp.statusText}`.trim(),
    )
  }
  // A candidate runs in the general, so collapse each position's races down to
  // its general election — the payload now also carries primaries and runoffs.
  return Array.isArray(resp.data)
    ? resp.data.filter((race) => !race.isPrimary && !race.isRunoff)
    : []
}

const formatElectionDate = (date?: string): string => {
  if (!date) return 'Election date unavailable'
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(date)
  const parsed = match
    ? new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3]))
    : new Date(date)
  if (Number.isNaN(parsed.getTime())) return `Election date: ${date}`
  return `Election date: ${parsed.toLocaleDateString('en-US', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
  })}`
}

const getElectionYear = (date?: string): string => {
  if (!date) return 'Unknown year'
  const year = date.slice(0, 4)
  return /^\d{4}$/.test(year) ? year : 'Unknown year'
}

const groupByYear = (races: Race[]): Map<string, Race[]> => {
  const groups = new Map<string, Race[]>()
  for (const race of races) {
    const year = getElectionYear(race.election?.electionDay)
    const group = groups.get(year) ?? []
    group.push(race)
    groups.set(year, group)
  }
  return new Map([...groups.entries()].sort(([a], [b]) => a.localeCompare(b)))
}

const calcTerm = (position: Race['position']): string | undefined => {
  const frequency = position?.electionFrequencies?.[0]?.frequency
  return typeof frequency === 'number' ? `${frequency} years` : undefined
}

const toSelectedOffice = (race: Race): SelectedOffice => {
  const filingPeriod = race.filingPeriods?.[0]
  return {
    // `details.raceId` is the BallotReady race hash, which every gp-api reader
    // looks up as `Race.br_hash_id` (strategy context, filing fee, milestones,
    // elected-office term). A race with no BallotReady counterpart has none, and
    // this row's elections-db uuid must never be saved in its place.
    raceId: race.brHashId ?? undefined,
    // Lean RaceListItem carries the BR position id at the top level
    // (`brPositionId`); the hydrated RaceFull surfaces it as `position.id`.
    // Priority matches `rowKey` below so `selectedRowKey` and `rowKey` always
    // resolve to the same string for the same race — otherwise the radio
    // loses its highlight after hydration when both fields exist with
    // different values.
    positionId: race.brPositionId ?? race.position?.id,
    positionName: race.position?.name ?? '',
    level: toBallotReadyPositionLevel(race.position?.level),
    city: race.city ?? undefined,
    electionDay: race.election?.electionDay,
    electionId: race.election?.id,
    // A lean row's election has no state; its position does.
    state: race.election?.state ?? race.position?.state,
    partisanType: race.position?.partisanType,
    hasPrimary: race.position?.hasPrimary,
    primaryElectionDate: race.election?.primaryElectionDate,
    primaryElectionId: race.election?.primaryElectionId,
    officeTermLength: calcTerm(race.position),
    filingPeriodsStart: filingPeriod?.startOn,
    filingPeriodsEnd: filingPeriod?.endOn,
  }
}

// Composite (brPositionId, electionDay) key used ONLY to restore the highlight
// from a persisted `selected` on mount — both fields exist on the lean
// RaceListItem and on a persisted SelectedOffice, so it survives the
// optimistic→hydrated transition. It is deliberately NOT the row's React key or
// radio value: election-api can return several Race rows sharing this pair (a
// stale + fresh BallotReady PositionElection), so it is not unique. Rows key off
// the unique `race.id` instead; this only picks which row a restore highlights.
const rowKey = (race: Race): string =>
  `${race.brPositionId ?? race.position?.id ?? ''}|${
    race.election?.electionDay ?? ''
  }`

const selectedRowKey = (selected: SelectedOffice | undefined): string =>
  selected ? `${selected.positionId ?? ''}|${selected.electionDay ?? ''}` : ''

const RaceListSkeleton = () => (
  <div aria-label="Loading offices" className="space-y-6" role="status">
    <div className="flex flex-wrap gap-2">
      <Skeleton className="h-10 w-32 rounded-full" />
      <Skeleton className="h-10 w-24 rounded-full" />
      <Skeleton className="h-10 w-28 rounded-full" />
    </div>
    <div className="space-y-3">
      <Skeleton className="h-4 w-20 rounded-md" />
      <Skeleton className="h-19.5 w-full rounded-md" />
      <Skeleton className="h-19.5 w-full rounded-md" />
    </div>
  </div>
)

const EmptyState = ({ message }: { message: string }) => (
  <p className="rounded-xl border border-base-border px-4 py-8 text-center text-sm text-muted-foreground">
    {message}
  </p>
)

export const OfficeSelectionStep = ({
  zip,
  selected,
  onZipChange,
  onSelect,
  onCantFindOffice,
  onHydratingChange,
}: OfficeSelectionStepProps): React.JSX.Element => {
  const [zipInput, setZipInput] = useState(zip ?? '')
  const [submittedZip, setSubmittedZip] = useState<string | undefined>(zip)
  const [nameFilter, setNameFilter] = useState('')
  const [activeFilter, setActiveFilter] = useState<string>('')
  // Which lean row is highlighted, tracked by its unique `race.id`. Kept local
  // (not derived from `selected`) because `selected.raceId` flips from the lean
  // row id to the BallotReady race hash after hydration, and because duplicate
  // rows share (brPositionId, electionDay) so `selected` alone can't say which
  // one was clicked.
  const [selectedRaceId, setSelectedRaceId] = useState<string>('')
  const { errorSnackbar } = useSnackbar()

  const canSearch = isZipValid(zipInput)

  const query = useQuery({
    queryKey: ['onboarding-races', submittedZip],
    queryFn: () => fetchRaces(submittedZip as string),
    enabled: Boolean(submittedZip && isZipValid(submittedZip)),
  })

  useEffect(() => {
    if (!query.error) return
    reportClientError(query.error, {
      context: 'onboarding.officeSelection.fetchRaces',
      zip: submittedZip,
    })
  }, [query.error, submittedZip])

  const races = useMemo(() => query.data ?? [], [query.data])

  // Restore the highlight from a persisted/external selection (page reload,
  // returning candidate). Additive only — it never clears; every deselect path
  // resets `selectedRaceId` explicitly. Duplicates share (brPositionId,
  // electionDay), so on restore the first matching row wins.
  useEffect(() => {
    if (!selected || selectedRaceId) return
    const match = races.find(
      (race) => rowKey(race) === selectedRowKey(selected),
    )
    if (match) setSelectedRaceId(match.id)
  }, [selected, selectedRaceId, races])

  const categoryCounts = useMemo(() => {
    const counts = new Map<string, number>()
    for (const race of races) {
      const label = getBucketLabel(race)
      counts.set(label, (counts.get(label) ?? 0) + 1)
    }
    return counts
  }, [races])

  const filterOptions = useMemo<FilterOption[]>(() => {
    const opts: FilterOption[] = Array.from(categoryCounts.entries()).map(
      ([label, count]) => ({ label, value: label, count }),
    )
    return sortFilters(opts)
  }, [categoryCounts])

  const filteredRaces = useMemo(() => {
    let working = races
    if (activeFilter) {
      working = working.filter((race) => getBucketLabel(race) === activeFilter)
    }
    if (nameFilter.trim()) {
      const fuse = new Fuse(working, FUSE_OPTIONS)
      working = fuse.search(nameFilter.trim()).map((result) => result.item)
    }
    const rank = (label: string): [number, number] => {
      const deprioritized = DEPRIORITIZED_CATEGORIES.has(label) ? 1 : 0
      const count = categoryCounts.get(label) ?? 0
      return [deprioritized, -count]
    }
    return [...working].sort((a, b) => {
      const [da, ca] = rank(getBucketLabel(a))
      const [db, cb] = rank(getBucketLabel(b))
      if (da !== db) return da - db
      if (ca !== cb) return ca - cb
      return getBucketLabel(a).localeCompare(getBucketLabel(b))
    })
  }, [races, activeFilter, nameFilter, categoryCounts])

  const officesByYear = useMemo(
    () => groupByYear(filteredRaces),
    [filteredRaces],
  )

  const handleSearch = () => {
    if (!canSearch) return
    const cleaned = zipInput.trim()
    setSubmittedZip(cleaned)
    setActiveFilter('')
    setNameFilter('')
    setSelectedRaceId('')
    hydratedRacesRef.current.clear()
    pendingHydrationRaceIdRef.current = null
    onZipChange(cleaned)
    onSelect(undefined)
    onHydratingChange?.(false)
  }

  const handleSubmit = (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    handleSearch()
  }

  const hydratedRacesRef = useRef<Map<string, Race>>(new Map())
  // Tracks the most recently clicked race so an in-flight hydration result
  // for a previously clicked race can detect that it's stale and bail.
  // Updated synchronously inside the click handler so it doesn't depend on
  // the parent feeding the new `selected` prop back through a re-render.
  const pendingHydrationRaceIdRef = useRef<string | null>(null)

  const hydrateRace = async (race: Race): Promise<Race | null> => {
    // Hydrate from the race row the list came from. Asking BallotReady for the
    // office again by position and date could fail for an office the list
    // offered, which cleared the selection and told the candidate to retry
    // something that could never work (ENG-11899).
    const attempts = [
      () => clientRequest('GET /v1/elections/race-by-id', { raceId: race.id }),
    ]
    if (race.brPositionId && race.election?.electionDay) {
      // The position lookup is a second attempt, not the primary one: a gp-api
      // revision that predates `race-by-id` (the deploy window, or a preview
      // pairing this app with dev gp-api) answers exactly as a race the
      // snapshot no longer has.
      const { brPositionId, election } = race
      attempts.push(async () => {
        const response = await clientRequest(
          'GET /v1/elections/race-by-position',
          {
            brPositionId,
            zip: submittedZip ?? '',
            electionDate: election.electionDay,
          },
        )
        // A live read's `id` is itself the BallotReady race hash, and that route
        // never carried it separately, so name it here: `toSelectedOffice` saves
        // `brHashId` and nothing else as `details.raceId`.
        return {
          ...response,
          data: { ...response.data, brHashId: response.data.id },
        }
      })
    }
    let lastError: unknown
    for (const attempt of attempts) {
      try {
        // The hydrated race is passed through unchanged so the BallotReady race
        // hash ends up on `selected.raceId`. The radio's selection state
        // doesn't depend on race-row id any more — it's keyed on
        // (brPositionId, electionDay) via `rowKey` — so dropping the previous
        // `id: race.id` override no longer breaks the picker.
        const { data } = await attempt()
        return data
      } catch (error) {
        lastError = error
      }
    }
    reportClientError(lastError, {
      context: 'onboarding.officeSelection.hydrateRace',
      raceId: race.id,
      brPositionId: race.brPositionId,
      electionDate: race.election?.electionDay,
      zip: submittedZip,
    })
    errorSnackbar(
      'Could not load every detail for this office. You can continue with it as it is.',
    )
    return null
  }

  const handleSelectRace = async (race: Race) => {
    if (selectedRaceId === race.id) {
      pendingHydrationRaceIdRef.current = null
      setSelectedRaceId('')
      onSelect(undefined)
      onHydratingChange?.(false)
      return
    }

    // Cached hydration: previous click on this race already enriched it.
    const cached = hydratedRacesRef.current.get(race.id)
    if (cached) {
      pendingHydrationRaceIdRef.current = null
      setSelectedRaceId(race.id)
      onSelect(toSelectedOffice(cached))
      onHydratingChange?.(false)
      return
    }

    // Optimistic select so the radio reflects the click immediately.
    pendingHydrationRaceIdRef.current = race.id
    setSelectedRaceId(race.id)
    onSelect(toSelectedOffice(race))
    onHydratingChange?.(true)
    const zipAtClick = submittedZip
    const hydrated = await hydrateRace(race)

    // The user may have clicked a different race, deselected, or changed zip
    // while we were hydrating. If so, bail — the newer handler owns state.
    if (pendingHydrationRaceIdRef.current !== race.id) {
      // Only cache if the zip context still matches; otherwise this result
      // belongs to a previous zip and would poison cache for the new one.
      if (hydrated && submittedZip === zipAtClick) {
        hydratedRacesRef.current.set(race.id, hydrated)
      }
      return
    }

    pendingHydrationRaceIdRef.current = null
    if (hydrated) {
      hydratedRacesRef.current.set(race.id, hydrated)
      onSelect(toSelectedOffice(hydrated))
    }
    // A failed hydrate leaves the optimistically-selected list row in place:
    // the row already carries the office, the date and the position id, so the
    // step stays completable instead of clearing the selection (ENG-11899).
    onHydratingChange?.(false)
  }

  const showResults = Boolean(submittedZip) && query.isSuccess
  const totalOffices = races.length
  const filteredCount = filteredRaces.length

  return (
    <>
      <div className="space-y-6 text-left">
        <form noValidate onSubmit={handleSubmit}>
          <InputWithButton
            label="ZIP code"
            inputMode="numeric"
            maxLength={5}
            pattern="[0-9]{5}"
            placeholder="Enter your ZIP code"
            value={zipInput}
            onChange={(event) =>
              setZipInput(event.target.value.replace(/\D/g, ''))
            }
            aria-invalid={
              query.isError || (Boolean(zipInput) && !canSearch) || undefined
            }
            buttonLabel="Search"
            buttonProps={{
              type: 'submit',
              disabled: !canSearch || query.isFetching,
              loading: query.isFetching,
            }}
          />
        </form>

        {!submittedZip && !query.isFetching ? (
          <EmptyState message="Enter your ZIP code above to see available offices." />
        ) : null}

        {query.isFetching ? <RaceListSkeleton /> : null}

        {query.isError ? (
          <EmptyState message="We couldn't load offices for that ZIP code. Try again." />
        ) : null}

        {showResults ? (
          <div className="space-y-4">
            {submittedZip && isZipValid(submittedZip) ? (
              <Input
                icon={<SearchIcon />}
                aria-label="Search by office name"
                placeholder="Search by office name"
                value={nameFilter}
                onChange={(event) => setNameFilter(event.target.value)}
                className="bg-base-surface"
              />
            ) : null}

            {filterOptions.length > 0 ? (
              <FilterPillGroup
                value={activeFilter}
                onValueChange={(value) => {
                  setActiveFilter(value)
                  pendingHydrationRaceIdRef.current = null
                  setSelectedRaceId('')
                  onSelect(undefined)
                  onHydratingChange?.(false)
                }}
              >
                {filterOptions.map((option) => (
                  <FilterPill key={option.value} value={option.value}>
                    {option.label} ({option.count})
                  </FilterPill>
                ))}
              </FilterPillGroup>
            ) : null}

            {filteredCount === 0 ? (
              <EmptyState
                message={
                  totalOffices === 0
                    ? "We couldn't find any offices for that ZIP code. Try a different ZIP code or enter your office manually below."
                    : activeFilter || nameFilter.trim()
                      ? 'No offices match that filter. Try clearing filters or another office type.'
                      : 'No offices available right now. Please try again or enter your office manually below.'
                }
              />
            ) : (
              <RadioGroup
                aria-label="Available offices"
                className="flex flex-col"
                value={selectedRaceId}
                onValueChange={(id) => {
                  const race = races.find((r) => r.id === id)
                  if (race) void handleSelectRace(race)
                }}
              >
                <p className="text-sm text-muted-foreground">
                  {`${filteredCount} office${
                    filteredCount === 1 ? '' : 's'
                  } showing. Please select yours.`}
                </p>
                {Array.from(officesByYear.entries()).map(
                  ([year, yearRaces]) => (
                    <div
                      className="flex flex-col gap-3"
                      data-testid={`race-form-year-section-${year}`}
                      data-year={year}
                      key={year}
                    >
                      <div className="flex items-center gap-3">
                        <span
                          className="shrink-0 text-sm text-muted-foreground"
                          data-testid="race-form-year-header"
                        >
                          {year}
                        </span>
                        <div className="h-px flex-1 bg-base-border" />
                      </div>
                      {yearRaces.map((race) => {
                        const positionName = race.position?.name ?? 'Office'
                        const cityLabel = race.city ? ` — ${race.city}` : ''
                        return (
                          <RadioCardItem
                            key={race.id}
                            value={race.id}
                            id={`race-${race.id}`}
                            title={`${positionName}${cityLabel}`}
                            description={formatElectionDate(
                              race.election?.electionDay,
                            )}
                          />
                        )
                      })}
                    </div>
                  ),
                )}
              </RadioGroup>
            )}
          </div>
        ) : null}

        {showResults || query.isError ? (
          <div className="text-center">
            <Button
              type="button"
              variant="link"
              size="small"
              onClick={() =>
                onCantFindOffice({
                  officeZip: submittedZip,
                  searchQuery: nameFilter.trim(),
                  categoryFilter: activeFilter,
                  totalOffices,
                  filteredCount,
                  searchErrored: query.isError,
                })
              }
            >
              I don&apos;t see my office
            </Button>
          </div>
        ) : null}
      </div>
    </>
  )
}
