'use client'

import { useEffect, useRef, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Button, IconButton, Skeleton } from '@styleguide'
import { Alert, AlertAction, AlertTitle } from '@styleguide/components/ui/alert'
import {
  ChartColumnIncreasingIcon,
  FileTextIcon,
  LockIcon,
  StarIcon,
  TriangleAlertIcon,
} from '@styleguide/components/ui/icons'
import { clientRequest } from 'gpApi/typed-request'
import { EVENTS, trackEvent } from 'helpers/analyticsHelper'
import { useOrganization } from '@shared/organization-picker'
import { useCampaign } from '@shared/hooks/useCampaign'
import { ProLockedLockup } from 'app/dashboard/shared/plan/ProLockedLockup'
import { ProPitchDialog } from 'app/dashboard/shared/membership/ProPitchDialog'
import type { OpponentGateTrigger } from 'app/dashboard/outreach/v2/gate/gateCopy'
import type { RaceFieldCandidate } from '@goodparty_org/contracts'
import OpponentOverviewCard from './OpponentOverviewCard'

const initialsFor = (name: string): string =>
  name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((part) => part[0]?.toUpperCase() ?? '')
    .join('') || '?'

// Every row says what Pro gives; each one is something the Pro report or its
// manual entry form ships today (race-opponent/AGENTS.md).
const PRO_BENEFITS: ReadonlyArray<{
  icon: React.ComponentType<{ className?: string }>
  label: string
  description: string
}> = [
  {
    icon: FileTextIcon,
    label: 'A brief on every opponent',
    description:
      "Their background, issues and why they're running, with sources, even before they file.",
  },
  {
    icon: ChartColumnIncreasingIcon,
    label: 'A threat level for each',
    description: 'Know who to spend against and who to ignore.',
  },
  {
    icon: StarIcon,
    label: 'Ways to stand out',
    description: 'Actions that help you show voters where you stand out.',
  },
]

const FieldLoading = (): React.JSX.Element => (
  <section
    className="flex flex-col gap-4"
    aria-busy="true"
    data-testid="opponent-field-loading"
  >
    <div className="flex flex-col gap-2">
      <Skeleton className="h-6 w-2/3" />
      <Skeleton className="h-4 w-1/2" />
    </div>
    <div className="flex flex-col gap-3">
      {[0, 1, 2].map((key) => (
        <div
          key={key}
          className="flex items-center gap-3 rounded-xl border border-border bg-card px-3 py-2.5 md:px-4 md:py-3"
        >
          <Skeleton className="size-12 shrink-0 rounded-full" />
          <div className="flex flex-1 flex-col gap-2">
            <Skeleton className="h-4 w-1/2" />
            <Skeleton className="h-3 w-1/3" />
          </div>
        </div>
      ))}
    </div>
  </section>
)

const FieldList = ({
  candidates,
  onRead,
}: {
  candidates: RaceFieldCandidate[]
  onRead: () => void
}): React.JSX.Element => (
  <section className="flex flex-col gap-4">
    <div className="flex flex-col gap-0.5">
      <h2 className="text-base font-semibold text-foreground">
        {candidates.length}{' '}
        {candidates.length === 1 ? 'candidate' : 'candidates'} filed for this
        seat
      </h2>
      <p className="text-sm text-muted-foreground">
        {candidates.length === 1
          ? 'Join Pro to read a brief on them.'
          : 'Join Pro to read a brief on each of them.'}
      </p>
    </div>
    <ul className="flex list-none flex-col gap-3 pl-0">
      {candidates.map((candidate, index) => (
        // The whole row opens the gate: the button's after: overlay covers
        // the row, so it stays one real button for keyboards and readers.
        // On a phone that button is just a lock, so the name and descriptor
        // keep the width; only one of the two is ever displayed.
        <li
          key={`${candidate.name}-${index}`}
          className="relative flex items-center gap-3 rounded-xl border border-border bg-card px-3 py-2.5 transition-all hover:border-foreground/30 md:px-4 md:py-3"
        >
          <OpponentOverviewCard
            name={candidate.name}
            initials={initialsFor(candidate.name)}
            party={candidate.party}
            isIncumbent={candidate.isIncumbent}
          />
          <IconButton
            variant="ghostMuted"
            size="small"
            className="after:absolute after:inset-0 md:hidden"
            aria-label={`Join Pro to read ${candidate.name}'s brief`}
            onClick={onRead}
          >
            <LockIcon className="size-4" aria-hidden />
          </IconButton>
          <Button
            variant="outline"
            size="small"
            className="hidden after:absolute after:inset-0 md:inline-flex"
            aria-label={`Join Pro to read ${candidate.name}'s brief`}
            onClick={onRead}
          >
            Join Pro to read
          </Button>
        </li>
      ))}
    </ul>
  </section>
)

const StandoutLocked = ({
  onUpgrade,
}: {
  onUpgrade: () => void
}): React.JSX.Element => (
  <section className="flex flex-col gap-4">
    <div className="flex flex-col gap-0.5">
      <h2 className="text-lg font-semibold text-foreground">
        Ways to stand out
      </h2>
      <p className="text-sm text-muted-foreground">
        These actions will help you show voters where you stand out against the
        opposition.
      </p>
    </div>
    <div className="flex flex-col items-start gap-3 rounded-2xl border border-dashed border-border bg-card px-4 py-6">
      <ProLockedLockup />
      <p className="text-sm text-muted-foreground">
        Upgrade to see the moves that set you apart from your opponents.
      </p>
      <Button size="small" onClick={onUpgrade}>
        Upgrade
      </Button>
    </div>
  </section>
)

const FieldEmpty = ({
  onResearch,
}: {
  onResearch: () => void
}): React.JSX.Element => (
  <>
    {/* The filled page's structure with nobody in it: its header, then two
        outlined rows where candidates will appear. */}
    <section className="flex flex-col gap-4">
      <div className="flex flex-col gap-0.5">
        <h2 className="text-base font-semibold text-foreground">
          No one else has filed for this seat yet
        </h2>
        <p className="text-sm text-muted-foreground">
          Your opponents will show up here when they file.
        </p>
      </div>
      <div
        className="flex flex-col gap-3"
        aria-hidden="true"
        data-testid="opponent-field-placeholders"
      >
        {[
          ['w-40', 'w-30'],
          ['w-32', 'w-24'],
        ].map(([nameWidth, detailWidth]) => (
          <div
            key={nameWidth}
            className="flex items-center gap-3 rounded-xl border border-dashed border-border bg-card px-3 py-2.5 md:px-4 md:py-3"
          >
            <span className="size-12 shrink-0 rounded-full bg-muted" />
            <span className="flex flex-col gap-2">
              <span className={`h-3 rounded-md bg-muted ${nameWidth}`} />
              <span className={`h-2.5 rounded-md bg-muted ${detailWidth}`} />
            </span>
          </div>
        ))}
      </div>
    </section>
    <section
      aria-label="Research everyone running against you"
      className="flex flex-col items-start gap-4 rounded-2xl border border-dashed border-border bg-card p-6"
    >
      <ProLockedLockup />
      <h3 className="text-base font-semibold text-foreground">
        Research everyone running against you
      </h3>
      <ul className="flex list-none flex-col gap-4 pl-0">
        {PRO_BENEFITS.map(({ icon: Icon, label, description }) => (
          <li key={label} className="flex items-start gap-3">
            <span className="flex size-8 shrink-0 items-center justify-center rounded-full bg-grayscale-200 text-foreground">
              <Icon className="size-4" aria-hidden />
            </span>
            <span className="flex min-w-0 flex-col gap-0.5 text-sm">
              <span className="font-semibold text-foreground">{label}</span>
              <span className="text-muted-foreground">{description}</span>
            </span>
          </li>
        ))}
      </ul>
      <Button size="small" onClick={onResearch}>
        Unlock with Pro
      </Button>
    </section>
  </>
)

// What a free campaign sees on Know Your Opponent: who else filed for the
// seat (public filing data from the election database), with the research
// itself behind the Pro gate. No filings, no filing data and a race we can't
// match all read as the empty state, which nearly every free campaign sees
// while filing is open.
const OpponentFreePreview = (): React.JSX.Element => {
  const orgSlug = useOrganization()?.slug
  const [campaign] = useCampaign()
  const raceId = campaign?.details?.raceId ?? null
  const [gateOpen, setGateOpen] = useState(false)
  const [gateTrigger, setGateTrigger] = useState<OpponentGateTrigger>('brief')

  const query = useQuery({
    // Keyed on the race and never served stale: a candidate who changes
    // office, or comes back after a new filing, must not see the old list.
    queryKey: ['race-opponent-field', orgSlug, raceId],
    staleTime: 0,
    queryFn: async () => {
      const { data } = await clientRequest(
        'GET /v1/campaigns/mine/race-opponent/field',
        {},
      )
      return data
    },
    refetchOnWindowFocus: false,
  })
  const candidates = query.data?.candidates ?? []
  const previewState = query.isPending
    ? null
    : query.isError
      ? 'failed'
      : candidates.length > 0
        ? 'candidates'
        : 'empty'

  // The page is the upsell, so its first settled render is the funnel's
  // "saw the upgrade" step. Once per mount, after the read settles, so the
  // event says which version of the page the candidate saw.
  const viewedRef = useRef(false)
  useEffect(() => {
    if (previewState === null || viewedRef.current) return
    viewedRef.current = true
    trackEvent(EVENTS.RaceOpponent.UpgradeViewed, { previewState })
  }, [previewState])

  const openGate = (trigger: OpponentGateTrigger) => {
    setGateTrigger(trigger)
    setGateOpen(true)
  }

  return (
    <div className="mx-auto flex w-full max-w-[608px] flex-col gap-8">
      {query.isPending ? (
        <FieldLoading />
      ) : query.isError ? (
        <Alert variant="destructive" icon={<TriangleAlertIcon />}>
          <AlertTitle>We couldn&apos;t load who filed for this seat</AlertTitle>
          <AlertAction>
            <Button
              variant="outline"
              size="small"
              onClick={() => void query.refetch()}
              disabled={query.isFetching}
            >
              Try again
            </Button>
          </AlertAction>
        </Alert>
      ) : candidates.length > 0 ? (
        <>
          <FieldList candidates={candidates} onRead={() => openGate('brief')} />
          <StandoutLocked onUpgrade={() => openGate('standout')} />
        </>
      ) : (
        <FieldEmpty onResearch={() => openGate('research')} />
      )}
      <ProPitchDialog
        open={gateOpen}
        onOpenChange={setGateOpen}
        source="opponent_research"
        channel="opponent"
        opponentTrigger={gateTrigger}
      />
    </div>
  )
}

export default OpponentFreePreview
