'use client'

import { useEffect, useRef, useState } from 'react'
import { useRouter } from 'next/navigation'
import { useQueryClient } from '@tanstack/react-query'
import { MessageSquareOffIcon } from '@styleguide/components/ui/icons'
import {
  CalendarIcon,
  ChannelCard,
  GiftIcon,
  Tooltip,
  TooltipContent,
  TooltipTrigger,
  cn,
} from '@styleguide'
import { OUTREACH_TYPES } from 'app/dashboard/outreach/constants'
import { EVENTS, trackEvent } from 'helpers/analyticsHelper'
import type { OutreachType } from 'gpApi/types/outreach.types'
import type { RecommendedListVariant } from '@goodparty_org/contracts'
import { voterPackQueryOptions } from 'app/dashboard/door-knocking/native/useVoterPack'
import {
  SMS_CUTOFF_COPY,
  formatSmsCutoffDate,
} from 'app/dashboard/campaign-verification/verificationCopy'
import { useSmsCompliance } from 'app/dashboard/shared/smsCutoff/useSmsCompliance'
import { SmsCutoffNoticeDialog } from 'app/dashboard/shared/smsCutoff/SmsCutoffNoticeDialog'
import { FREE_OFFER_BADGE } from 'app/dashboard/shared/robocallFreeOffer/freeOfferCopy'
import { useRobocallFreeOffer } from 'app/dashboard/shared/robocallFreeOffer/useRobocallFreeOffer'
import { CHANNEL_META } from './channelMeta'
import { TILE_PRICES, CENTS_TILE_PRICES } from './channelPrices'
import { OutreachCreditBalance } from './OutreachCreditBalance'
import { useCampaign } from '@shared/hooks/useCampaign'
import { useBadgePlan } from 'app/dashboard/shared/plan/useBadgePlan'
import { ProLockedLockup } from 'app/dashboard/shared/plan/ProLockedLockup'
import { useWinPerCampaignPricingFlag } from '@shared/experiments/winPerCampaignPricingFlag'
import type { AudiencePreselect } from './audiencePreselect'

interface ChannelTileGridProps {
  // `?listId=` / `?recommended=` off the voter data page, one or the other.
  preselectedListId?: number
  preselectedRecommendedVariant?: RecommendedListVariant
  onCreateSocial: () => void
  // Every audience-taking tile receives the carried audience on open; a
  // channel that does not spend it (social) takes no argument.
  onCreateSms: (preselect?: AudiencePreselect) => void
  onCreateRobocall: (preselect?: AudiencePreselect) => void
  onCreatePhoneBanking: (preselect?: AudiencePreselect) => void
  // Undefined while `win-email-outreach` is off or resolving, which keeps
  // the tile out of the grid.
  onCreateEmail?: () => void
}

const toPreselect = (
  listId: number | undefined,
  recommendedVariant: RecommendedListVariant | undefined,
): AudiencePreselect | undefined =>
  listId !== undefined
    ? { listId }
    : recommendedVariant !== undefined
      ? { recommendedVariant }
      : undefined

// One string per distinct arrival, so the prop-sync below can tell "the same
// arrival, re-rendered" from "a new deep link while mounted".
const preselectKey = (
  listId: number | undefined,
  recommendedVariant: RecommendedListVariant | undefined,
): string => `${listId ?? ''}|${recommendedVariant ?? ''}`

const tilePrice = (type: OutreachType, planPricing: boolean): string => {
  const prices = planPricing ? CENTS_TILE_PRICES : TILE_PRICES
  if (type === OUTREACH_TYPES.text) return prices.text
  if (type === OUTREACH_TYPES.robocall) return prices.robocall
  return TILE_PRICES.free
}

const SMS_TILE_CLOSED_COPY = 'Not available for this campaign'

// Hub tile order: social first (unlocked for everyone), then the Pro-locked
// channels. Pricing sub-copy comes from OUTREACH_OPTIONS until phase 2 moves
// pricing server-side.
const PRO_TILE_ORDER: OutreachType[] = [
  OUTREACH_TYPES.text,
  OUTREACH_TYPES.robocall,
  OUTREACH_TYPES.phoneBanking,
  OUTREACH_TYPES.doorKnocking,
]
const TILE_ORDER: OutreachType[] = [
  OUTREACH_TYPES.socialMedia,
  ...PRO_TILE_ORDER,
]

export const ChannelTileGrid = ({
  preselectedListId,
  preselectedRecommendedVariant,
  onCreateSocial,
  onCreateSms,
  onCreateRobocall,
  onCreatePhoneBanking,
  onCreateEmail,
}: ChannelTileGridProps) => {
  const router = useRouter()
  const queryClient = useQueryClient()
  // gp-api's texting window, read off the campaign: once it is closed the
  // text tile opens the cutoff notice, never the flow.
  const { smsCompliance, smsCutoffDate } = useSmsCompliance()
  const smsClosed = smsCompliance === 'closed'
  const [showSmsCutoffNotice, setShowSmsCutoffNotice] = useState(false)
  const { offer: freeOffer } = useRobocallFreeOffer()
  const { enabled: planPricing } = useWinPerCampaignPricingFlag(false)
  const [campaign] = useCampaign()
  const plan = useBadgePlan()
  // Held until the campaign loads, so a Pro campaign never flashes the locks.
  const freePlan = !!campaign && plan === 'free'
  const groupByPlan = planPricing && freePlan
  // The Pro/compliance gate lives inside the text, robocall and phone-banking
  // flows, so the tiles never refuse a click.

  // Consume-once preselected audience (ENG-10762 conventions): the deep-link
  // strip's router.replace re-runs the force-dynamic page's server render
  // without the param, reverting the props to undefined — state on this
  // instance survives that pass. Spent as soon as a consuming channel has
  // taken it, so a later-opened flow starts clean: on hand-off for the flows
  // the hub mounts, on navigation for door knocking, which applies it on the
  // page it goes to. Every audience-taking tile spends it; social alone has
  // no audience and leaves it for the next tile. The ref tracks the last PROP
  // arrival already pulled in so spending can't get re-synced back from an
  // unchanged prop.
  const [pendingPreselect, setPendingPreselect] = useState(
    toPreselect(preselectedListId, preselectedRecommendedVariant),
  )
  const lastSyncedPreselectKeyRef = useRef(
    preselectKey(preselectedListId, preselectedRecommendedVariant),
  )
  useEffect(() => {
    const next = toPreselect(preselectedListId, preselectedRecommendedVariant)
    const key = preselectKey(preselectedListId, preselectedRecommendedVariant)
    if (next !== undefined && key !== lastSyncedPreselectKeyRef.current) {
      lastSyncedPreselectKeyRef.current = key
      setPendingPreselect(next)
    }
  }, [preselectedListId, preselectedRecommendedVariant])
  const spendPreselect = (): AudiencePreselect | undefined => {
    const spent = pendingPreselect
    setPendingPreselect(undefined)
    lastSyncedPreselectKeyRef.current = preselectKey(undefined, undefined)
    return spent
  }

  const handleTileClick = (type: OutreachType) => {
    // Not a create: the notice fires its own events, and the carried
    // audience is left for the channel the candidate picks instead.
    if (type === OUTREACH_TYPES.text && smsClosed) {
      setShowSmsCutoffNotice(true)
      return
    }
    trackEvent(EVENTS.Outreach.ClickCreate, { type })

    if (type === OUTREACH_TYPES.socialMedia) {
      onCreateSocial()
      return
    }
    if (type === OUTREACH_TYPES.text) {
      onCreateSms(spendPreselect())
      return
    }
    if (type === OUTREACH_TYPES.phoneBanking) {
      // Consumed on hand-off, like door knocking: PhoneBankingFlow is
      // mounted by the hub, not here, so the audience travels through the
      // open callback — and spending it now is what keeps a later SMS/robocall
      // tile click from inheriting a list chosen for phone banking.
      onCreatePhoneBanking(spendPreselect())
      return
    }

    if (type === OUTREACH_TYPES.robocall) {
      onCreateRobocall(spendPreselect())
      return
    }
    if (type === OUTREACH_TYPES.doorKnocking) {
      // The one tile that navigates instead of opening a flow here, so the
      // preselected audience travels in the URL — `?listId=` or
      // `?recommended=`, the same params the voter data page's "Send
      // outreach" links use to reach this hub. The door-knocking page parses
      // them with the same rules and ignores anything else, so a stale value
      // costs the preselection and nothing more.
      //
      // `?create=1` because this tile asks to START a walk, not to look at
      // the map. Landing on the rail and making the candidate find Create
      // list was a step the other channels don't charge — pressing Email
      // opens the email flow, so pressing Door knocking opens this one.
      //
      // Consumed on the way out, exactly as the flows that close do it: this
      // channel is now one of the ones that APPLIES the preselect, and the
      // instance can outlive the navigation in the App Router's soft-nav
      // cache. Left set, a Back to this hub would hand the same id to
      // whichever tile was pressed next — a text campaign silently aimed at a
      // list the candidate chose for a walk.
      const preselect = spendPreselect()
      // Start the district download here rather than on the far side of the
      // navigation. The pack is the slowest read the product has (p50 4.5s,
      // p95 33.6s in prod) and everything the create flow counts is derived
      // from it, so every millisecond it can be given ahead of the first step
      // is a millisecond the candidate does not spend on a dead Continue. The
      // route transition and the map chunk are that head start; the flow's own
      // purpose and who steps are the rest of it.
      //
      // Prefetch and not fetch: a district this org cannot resolve answers 400
      // and the page's own `isUnresolvable` branch already speaks for that
      // case, so a rejection here must not surface as anything.
      void queryClient.prefetchQuery(voterPackQueryOptions)
      router.push(
        preselect?.listId !== undefined
          ? `/dashboard/door-knocking?create=1&source=outreach_page&listId=${preselect.listId}`
          : preselect?.recommendedVariant !== undefined
            ? `/dashboard/door-knocking?create=1&source=outreach_page&recommended=${preselect.recommendedVariant}`
            : '/dashboard/door-knocking?create=1&source=outreach_page',
      )
      return
    }
  }

  const renderTile = (type: OutreachType) => {
    const meta = CHANNEL_META[type]
    const isText = type === OUTREACH_TYPES.text
    const textClosed = isText && smsClosed
    const smsCountdown =
      isText && smsCompliance === 'closing' && smsCutoffDate
        ? SMS_CUTOFF_COPY.countdownTag(formatSmsCutoffDate(smsCutoffDate))
        : null
    const hasFreeOffer = type === OUTREACH_TYPES.robocall && !!freeOffer
    // One tag per tile.
    const tag = smsCountdown ? (
      <>
        <CalendarIcon />
        {smsCountdown}
      </>
    ) : hasFreeOffer ? (
      <>
        <GiftIcon />
        {FREE_OFFER_BADGE}
      </>
    ) : undefined
    const card = (
      <ChannelCard
        key={type}
        icon={textClosed ? <MessageSquareOffIcon /> : meta.icon}
        iconClassName={textClosed ? 'bg-grayscale-200' : meta.iconTint}
        label={meta.label}
        tag={tag}
        tagTone={hasFreeOffer && !smsCountdown ? 'info' : 'muted'}
        subCopy={
          textClosed ? SMS_TILE_CLOSED_COPY : tilePrice(type, planPricing)
        }
        className={cn(textClosed && 'bg-muted opacity-70 hover:border-border')}
        onClick={() => handleTileClick(type)}
      />
    )
    return textClosed ? (
      <Tooltip key={type}>
        <TooltipTrigger asChild>{card}</TooltipTrigger>
        <TooltipContent>
          {SMS_CUTOFF_COPY.closedReason(
            smsCutoffDate ? formatSmsCutoffDate(smsCutoffDate) : null,
          )}
        </TooltipContent>
      </Tooltip>
    ) : (
      card
    )
  }

  const emailTile = onCreateEmail && (
    <ChannelCard
      icon={CHANNEL_META.email.icon}
      iconClassName={CHANNEL_META.email.iconTint}
      label={CHANNEL_META.email.label}
      subCopy={planPricing ? CENTS_TILE_PRICES.email : TILE_PRICES.email}
      onClick={() => {
        trackEvent(EVENTS.Outreach.ClickCreate, { type: 'email' })
        onCreateEmail()
      }}
    />
  )

  return (
    <section className="space-y-3">
      <div className="flex flex-col gap-1 sm:flex-row sm:items-end sm:justify-between sm:gap-4">
        <div>
          <h2 className="text-lg font-semibold text-foreground">
            Send outreach
          </h2>
          <p className="text-sm text-muted-foreground">
            Pick a channel to draft and send.
          </p>
        </div>
        <OutreachCreditBalance />
      </div>
      {groupByPlan ? (
        <div className="flex flex-col gap-8 lg:flex-row">
          {/* Sized so the social tile matches a Pro tile across the wider gap:
              (width - gap between groups - gaps inside the Pro row) / tiles. */}
          <div
            className={cn(
              'flex flex-col gap-2 lg:w-[calc((100%-68px)/5)] lg:flex-none',
              onCreateEmail && 'lg:w-[calc((100%-80px)/6)]',
            )}
          >
            <div className="flex h-6 items-center gap-3">
              <p className="text-sm font-medium text-muted-foreground">Free</p>
              <div
                aria-hidden
                className="hidden h-px flex-1 bg-base-border lg:block"
              />
            </div>
            <div className="grid flex-1">
              {renderTile(OUTREACH_TYPES.socialMedia)}
            </div>
          </div>
          <div className="flex min-w-0 flex-1 flex-col gap-2">
            <div className="flex h-6 items-center gap-3">
              <ProLockedLockup />
              <div
                aria-hidden
                className="hidden h-px flex-1 bg-base-border lg:block"
              />
            </div>
            <div
              className={cn(
                'grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4',
                onCreateEmail && 'lg:grid-cols-5',
              )}
            >
              {PRO_TILE_ORDER.map(renderTile)}
              {emailTile}
            </div>
          </div>
        </div>
      ) : (
        <div
          className={cn(
            'grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5',
            onCreateEmail && 'xl:grid-cols-6',
          )}
        >
          {TILE_ORDER.map(renderTile)}
          {emailTile}
        </div>
      )}
      {showSmsCutoffNotice && (
        <SmsCutoffNoticeDialog
          open
          onOpenChange={setShowSmsCutoffNotice}
          surface="text_tile"
        />
      )}
    </section>
  )
}
