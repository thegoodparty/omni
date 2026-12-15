'use client'

import Link from 'next/link'
import { useQuery } from '@tanstack/react-query'
import {
  Alert,
  AlertDescription,
  AlertTitle,
  ArrowRightIcon,
  Skeleton,
} from '@styleguide'
import { InfoIcon } from '@styleguide/components/ui/icons'
import { useOrganization } from '@shared/organization-picker'
import { useServeCitizenPanelsFlag } from '@shared/experiments/serveCitizenPanelsFlag'
import { useContactsTable } from '../../crm/ContactsTableProvider'
import {
  civicPanelHref,
  SERVE_CITIZENS_PANEL_COPY as COPY,
} from '../citizensPanelCopy'
import {
  civicPanelSummaryQueryOptions,
  managedCivicPanelQueryOptions,
} from '../civicPanelSummary.query'
import { useServePlace } from '../managedPanelCopy'
import { CitizensPanelEmpty } from './CitizensPanelStats'
import { BubbleShareMap, placeMapItems } from './BubbleShareMap'

export const CitizensPanelSection = () => {
  const { isWinContext, isWinContextReady } = useContactsTable()
  const flag = useServeCitizenPanelsFlag()
  const orgSlug = useOrganization()?.slug
  const show = isWinContextReady && !isWinContext && flag.ready && flag.enabled

  const query = useQuery({
    ...civicPanelSummaryQueryOptions(orgSlug),
    enabled: show && Boolean(orgSlug),
  })
  const managed = useQuery({
    ...managedCivicPanelQueryOptions(orgSlug),
    enabled: show && Boolean(orgSlug),
  })
  const place = useServePlace()

  if (!show) return null

  // Who is on the panel by place, from the same summary read as the panel
  // page.
  const composition = query.data?.composition ?? null
  // Like the panel page, no chart before anyone joins.
  const hasMembers = (query.data?.members ?? 0) > 0
  const placeItems = composition
    ? placeMapItems(composition, place ?? COPY.yourDistrict)
    : []
  const bubbles = query.data?.bubbles ?? []
  // The bubbles are counted apart from the composition, so they show even
  // when no tract or precinct holds a major share.
  const placeKind = composition?.placeKind ?? 'tract'

  const body =
    query.status === 'pending' ? (
      <Skeleton
        className="h-40 w-full rounded-lg"
        data-testid="citizens-panel-loading"
      />
    ) : query.status === 'error' ? (
      <p className="text-sm text-muted-foreground">{COPY.loadError}</p>
    ) : query.data.members === 0 ? (
      <CitizensPanelEmpty />
    ) : (
      // Who is behind and the members' numbers live on the civic panel
      // page, so the section stays short on a phone.
      <Link
        href={civicPanelHref('contacts')}
        className="flex items-center gap-1 self-start text-sm font-semibold text-link no-underline hover:underline"
      >
        {COPY.seePanel}
        <ArrowRightIcon className="size-4" aria-hidden />
      </Link>
    )

  return (
    <section className="flex flex-col gap-4" aria-labelledby="citizens-panel">
      <div>
        <h2 id="citizens-panel" className="text-lg font-semibold">
          {COPY.title}
        </h2>
        <p className="text-sm text-muted-foreground">{COPY.caption}</p>
      </div>
      {/* The civic panel page's headline count, so the two never disagree.
          The petals below compare shares, never counts. */}
      {hasMembers && query.data ? (
        <p
          className="text-base font-semibold text-foreground"
          data-testid="citizens-panel-joined"
        >
          {COPY.joinedOfGoal(query.data.members, query.data.progress.goal)}
        </p>
      ) : null}
      {hasMembers && managed.data?.status === 'exhausted' ? (
        <Alert
          variant="info"
          icon={<InfoIcon className="size-4" />}
          data-testid="citizens-panel-short-of-goal"
        >
          <AlertTitle>{COPY.shortOfGoal.title}</AlertTitle>
          <AlertDescription>{COPY.shortOfGoal.line(place)}</AlertDescription>
        </Alert>
      ) : null}
      {hasMembers && (placeItems.length > 0 || bubbles.length > 0) ? (
        <section
          className="flex flex-col gap-3 rounded-xl border border-border bg-background p-5"
          data-testid="civic-panel-places"
        >
          <h3 className="text-base font-semibold text-foreground">
            {COPY.placesTitle}
          </h3>
          <BubbleShareMap
            items={placeItems}
            bubbles={bubbles}
            captions={{
              map: COPY.placesMapCaption,
              list: COPY.placesCaption[placeKind],
            }}
            label={COPY.placesMapLabel}
            peopleText={COPY.bubbleMembers}
            testId="civic-panel-places-map"
          />
        </section>
      ) : null}
      {body}
    </section>
  )
}
