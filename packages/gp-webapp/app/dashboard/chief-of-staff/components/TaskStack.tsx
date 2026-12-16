'use client'

import { useEffect, useRef, useState } from 'react'
import Link from 'next/link'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useOrganization } from '@shared/organization-picker'
import { useUser } from '@shared/hooks/useUser'
import { usePositionName } from '@shared/hooks/usePositionName'
import { EVENTS, trackEvent } from 'helpers/analyticsHelper'
import {
  CIVIC_PANEL_PAGE_HREF,
  DASHBOARD_CARD_SNOOZE_DAYS,
  isGoodReadReportBackCard,
  isManagedCivicPanelCard,
  isManagedCivicPanelHeadsUpCard,
  managedCivicPanelCardContent,
  managedCivicPanelHeadsUpCardContent,
  managedCivicPanelHeadsUpPost,
  managedPanelProgressPhase,
  MANAGED_CIVIC_PANEL_EXHAUSTED_MESSAGE,
  START_MANAGED_CIVIC_PANEL_MESSAGE,
  type ManagedPanelProgressPhase,
} from '@goodparty_org/contracts'
import { format, parseISO } from 'date-fns'
import {
  Button,
  CalendarIcon,
  Card,
  CheckIcon,
  ConfettiBurst,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
  EmptyState,
  ExternalLinkIcon,
  MessagesSquareIcon,
  cn,
} from '@styleguide'
import {
  useCompleteCard,
  useCompleteOnboardingCard,
  useDashboardCards,
  useDismissCard,
  useOnboardingCards,
  useSkipOnboardingCard,
  useSnoozeCard,
} from '../data/use-dashboard'
import {
  ONBOARDING_CARDS,
  ONBOARDING_CARD_ORDER,
} from './onboardingCardsConfig'
import type { DashboardCardType, OnboardingCardKey } from '../data/contracts'
import { civicPanelHref } from '../../contacts/citizens-panel/citizensPanelCopy'
import {
  MANAGED_PANEL_COPY,
  useServePlace,
} from '../../contacts/citizens-panel/managedPanelCopy'
import { ManagedPanelSeats } from '../../contacts/citizens-panel/components/ManagedPanelSeats'
import { civicPanelSummaryQueryOptions } from '../../contacts/citizens-panel/civicPanelSummary.query'
import {
  SERVE_SOCIAL_SURFACE,
  SocialFlow,
} from '../../outreach/v2/social/SocialFlow'

// Same timing as the Campaign Manager's stack: the confetti bursts, then a
// done card lifts off the top while a skipped one drops down and out.
const CELEBRATE_MS = 500
const EXIT_MS = 300

const PRIMARY_ON_PHONE = 'w-full sm:w-auto'
// Grows from its own width rather than sharing the row equally, so a row with
// three quiet buttons wraps inside the card on a phone instead of running
// off its edge.
const QUIET_ON_PHONE =
  'max-sm:grow max-sm:h-8 max-sm:px-4 max-sm:py-2 max-sm:text-sm'
const QUIET_ROW_CLASS =
  'flex flex-wrap items-center gap-2 max-sm:mt-2 sm:contents'

type DeckKind = 'onboarding' | DashboardCardType

type DeckCard = {
  id: string
  kind: DeckKind
  title: string
  summary: string
  dueDate: string | null
  ctaLabel: string
  // Onboarding cards open the chat instead of navigating.
  ctaHref: string | null
  onboardingKey: OnboardingCardKey | null
  // The managed panel's cards: same headline, and they follow the meet card.
  peopleFirst: boolean
  // A report back on a priority with a good read: it leads the panel cards.
  leadsPanel: boolean
  // The card that offers the civic panel GoodParty builds: its button opens
  // the Chief of Staff on the setup, and the seats fill above it.
  managedPanel: boolean
  // The approved managed panel's card: filling up, ready, or out of
  // residents to text, whose button opens the Chief of Staff on where it
  // stands.
  managedProgress: ManagedPanelProgressPhase | null
  // The heads-up post before the first invites go out: its button opens the
  // social flow on the post, and its date is a real deadline.
  headsUp: boolean
  // Tells the civic_panel cards apart in analytics.
  variant: CardVariant
  // A report back's priority, for analytics.
  priorityId: string | null
}

type CardVariant =
  | 'managed_offer'
  | 'managed_heads_up'
  | `managed_${ManagedPanelProgressPhase}`
  | 'priority_next_step'
  | 'report_back'
  | 'other'

export const cardVariant = (
  card: Parameters<typeof managedPanelProgressPhase>[0],
): CardVariant => {
  if (isManagedCivicPanelCard(card)) return 'managed_offer'
  if (isManagedCivicPanelHeadsUpCard(card)) return 'managed_heads_up'
  const phase = managedPanelProgressPhase(card)
  if (phase) return `managed_${phase}`
  if (card.type === 'civic_panel') return 'priority_next_step'
  if (card.type === 'report_back') return 'report_back'
  return 'other'
}

const HEADLINES: Record<DeckKind, string> = {
  onboarding: 'Start here',
  briefing: 'Get ready for your next meeting',
  agenda_item: 'Know what is on the agenda',
  community_issue: 'Hear what your community is saying',
  civic_panel: 'Next steps on your priorities',
  report_back: 'Tell people what you heard',
  results_ready: 'See what people told you',
}

// The managed panel's cards share their type with the per-priority panel
// cards, and sit between the two get-started cards.
const BUILD_PANEL_HEADLINE = 'People first'

const isExternalHref = (href: string): boolean =>
  /^(https?:)?\/\//.test(href) ||
  href.startsWith('mailto:') ||
  href.startsWith('tel:')

const formatDueDate = (iso: string | null): string | null => {
  if (!iso) return null
  try {
    return format(parseISO(iso), 'EEEE, MMMM d')
  } catch {
    return null
  }
}

// Sent as the official's first message, so the chief of staff answers about
// this task instead of opening on its greeting. Same shape as the Campaign
// Manager's discussTaskMessage.
const discussCardMessage = (card: DeckCard, dueLine: string | null): string =>
  [
    `Help me with this task from my dashboard: "${card.title}".`,
    card.summary,
    dueLine ? `It is due ${dueLine}.` : '',
  ]
    .filter(Boolean)
    .join(' ')

/**
 * The Serve home's one thing to do: the get-started cards, then the week's
 * task cards by due date, as a stack with only the front card actionable.
 */
const TaskStack = ({
  onOpenCard,
  onDiscussCard,
  briefingInFlight = false,
}: {
  onOpenCard: (key: OnboardingCardKey) => void
  // Opens a fresh chat seeded with a hidden first message: one about the
  // front card, or the build card's explain turn.
  onDiscussCard?: (message: string) => void
  // True while a briefing is generating, so the empty state stays hidden.
  briefingInFlight?: boolean
}): React.JSX.Element | null => {
  const cards = useDashboardCards('active')
  const place = useServePlace()
  const [user] = useUser()
  const office = usePositionName()
  const queryClient = useQueryClient()
  // The heads-up post's social flow, opened over the home by its card.
  const [postOpen, setPostOpen] = useState(false)
  const { data: onboarding } = useOnboardingCards()
  const dismissCard = useDismissCard()
  const completeCard = useCompleteCard()
  const snoozeCard = useSnoozeCard()
  const skipOnboarding = useSkipOnboardingCard()
  const completeOnboarding = useCompleteOnboardingCard()
  // The card just finished or skipped. It has already left the query data, so
  // it is held here and stays in front until it has finished leaving.
  const [leaving, setLeaving] = useState<{
    card: DeckCard
    stage: 'celebrate' | 'exit'
    direction: 'up' | 'down'
  } | null>(null)
  const [arriving, setArriving] = useState(false)

  useEffect(() => {
    if (!leaving) return
    const timer = window.setTimeout(
      () => {
        if (leaving.stage === 'celebrate') {
          setLeaving({ ...leaving, stage: 'exit' })
          return
        }
        setLeaving(null)
        setArriving(true)
      },
      leaving.stage === 'celebrate' ? CELEBRATE_MS : EXIT_MS,
    )
    return () => window.clearTimeout(timer)
  }, [leaving])

  const dashboardCards: DeckCard[] = (cards.data ?? []).map((card) => ({
    id: card.id,
    kind: card.type,
    // gp-api stores the managed card's words without the place; the home
    // names it.
    ...(isManagedCivicPanelCard(card)
      ? managedCivicPanelCardContent(place)
      : isManagedCivicPanelHeadsUpCard(card)
        ? managedCivicPanelHeadsUpCardContent(place)
        : { title: card.title, summary: card.summary }),
    dueDate: card.dueDate,
    ctaLabel: card.ctaLabel,
    ctaHref:
      card.ctaHref === CIVIC_PANEL_PAGE_HREF
        ? civicPanelHref('chief_of_staff_home')
        : card.ctaHref,
    onboardingKey: null,
    peopleFirst:
      isManagedCivicPanelCard(card) ||
      isManagedCivicPanelHeadsUpCard(card) ||
      managedPanelProgressPhase(card) !== null,
    leadsPanel: card.type === 'results_ready' || isGoodReadReportBackCard(card),
    managedPanel: isManagedCivicPanelCard(card),
    managedProgress: managedPanelProgressPhase(card),
    headsUp: isManagedCivicPanelHeadsUpCard(card),
    variant: cardVariant(card),
    priorityId: card.type === 'report_back' ? card.sourceExternalId : null,
  }))
  const onboardingCards: DeckCard[] = ONBOARDING_CARD_ORDER.filter((key) =>
    onboarding?.some((c) => c.key === key && c.status === 'active'),
  ).map((key) => ({
    id: `onboarding:${key}`,
    kind: 'onboarding' as const,
    title: ONBOARDING_CARDS[key].title,
    summary: ONBOARDING_CARDS[key].summary,
    dueDate: null,
    ctaLabel: ONBOARDING_CARDS[key].ctaLabel,
    ctaHref: null,
    onboardingKey: key,
    peopleFirst: false,
    leadsPanel: false,
    managedPanel: false,
    managedProgress: null,
    headsUp: false,
    variant: 'other' as const,
    priorityId: null,
  }))
  // A new official meets their Chief of Staff before anything else, then
  // builds the panel, then sets priorities. A report back on a good read
  // leads the panel cards: there is something real to tell the people who
  // answered. Before that it waits with the rest. Results that just came in
  // lead too, and come before any report back.
  const deck: DeckCard[] = [
    ...onboardingCards.filter((card) => card.onboardingKey === 'meet'),
    ...dashboardCards.filter((card) => card.kind === 'results_ready'),
    ...dashboardCards.filter(
      (card) => card.leadsPanel && card.kind !== 'results_ready',
    ),
    ...dashboardCards.filter((card) => card.peopleFirst),
    ...onboardingCards.filter((card) => card.onboardingKey !== 'meet'),
    ...dashboardCards.filter((card) => !card.peopleFirst && !card.leadsPanel),
  ]
  const stack = leaving
    ? [leaving.card, ...deck.filter((card) => card.id !== leaving.card.id)]
    : deck
  const front = stack[0]
  const layersBehind = Math.min(stack.length - 1, 2)

  // Task Viewed: once each time a card becomes the front of the deck. A
  // civic panel card waits for the panel's numbers so it can carry them.
  const deckFront = deck[0]
  const frontIsPanel = deckFront?.kind === 'civic_panel'
  const orgSlug = useOrganization()?.slug
  const panelSummary = useQuery({
    ...civicPanelSummaryQueryOptions(orgSlug),
    enabled: frontIsPanel && Boolean(orgSlug),
  })
  const viewedCardRef = useRef<string | null>(null)
  const decksSettled = !cards.isPending && onboarding !== undefined
  useEffect(() => {
    if (!decksSettled || !deckFront) return
    if (viewedCardRef.current === deckFront.id) return
    if (frontIsPanel && panelSummary.isLoading) return
    viewedCardRef.current = deckFront.id
    const panel = frontIsPanel ? panelSummary.data : undefined
    trackEvent(EVENTS.ChiefOfStaff.TaskViewed, {
      cardType: deckFront.kind,
      cardVariant: deckFront.variant,
      stackSize: deck.length,
      ...(panel
        ? { members: panel.members, goalMembers: panel.progress.goal }
        : {}),
      ...(deckFront.priorityId ? { priorityId: deckFront.priorityId } : {}),
    })
  }, [
    decksSettled,
    deckFront,
    deck.length,
    frontIsPanel,
    panelSummary.isLoading,
    panelSummary.data,
  ])

  if (cards.isPending || onboarding === undefined) {
    return (
      <p
        className="text-sm text-muted-foreground"
        data-testid="task-list-loading"
      >
        Loading your tasks...
      </p>
    )
  }

  if (cards.isError && !front) {
    return (
      <p className="text-sm text-muted-foreground">
        We could not load your tasks right now.
      </p>
    )
  }

  if (!front) {
    // The briefing banner sits above. A briefing generating IS work in
    // progress, so an empty state beside it reads as a contradiction.
    if (briefingInFlight) return null
    return (
      <EmptyState
        data-testid="task-list-empty"
        onAnimationEnd={(event) => {
          if (event.target === event.currentTarget) setArriving(false)
        }}
        className={cn(
          'rounded-2xl border-components-input-border',
          arriving &&
            'animate-in fade-in zoom-in-95 slide-in-from-bottom-2 duration-300 motion-reduce:animate-none',
        )}
        title="No tasks this week"
        message="Ask your chief of staff what is worth moving."
      />
    )
  }

  // A managed panel card's due date only keeps it from sitting forever; it is
  // not a deadline the official has. The heads-up post's is: the day the
  // first invites go out.
  const dueLine =
    front.peopleFirst && !front.headsUp ? null : formatDueDate(front.dueDate)

  const cardProps = {
    cardId: front.id,
    cardType: front.kind,
    cardVariant: front.variant,
    stackSize: deck.length,
  }
  const start = () =>
    trackEvent(EVENTS.ChiefOfStaff.TaskActionTaken, {
      ...cardProps,
      action: 'start',
      cta: front.ctaLabel,
    })
  const markDone = () => {
    trackEvent(EVENTS.ChiefOfStaff.TaskCompleted, cardProps)
    setLeaving({ card: front, stage: 'celebrate', direction: 'up' })
    completeCard.mutate(front.id)
  }
  const skip = (putOff = false) => {
    trackEvent(EVENTS.ChiefOfStaff.TaskActionTaken, {
      ...cardProps,
      action: 'skip',
      skipChoice: putOff ? 'snooze' : 'dismiss',
    })
    setLeaving({ card: front, stage: 'exit', direction: 'down' })
    if (front.onboardingKey) skipOnboarding.mutate(front.onboardingKey)
    else if (putOff) snoozeCard.mutate(front.id)
    else dismissCard.mutate(front.id)
  }
  const skipClassName = cn(QUIET_ON_PHONE, 'sm:ml-auto')
  const offersMarkDone = !front.onboardingKey && front.kind !== 'civic_panel'

  return (
    <section className="flex w-full flex-col gap-6">
      <h2 className="text-center text-2xl font-semibold text-foreground">
        {front.managedPanel
          ? MANAGED_PANEL_COPY.headline
          : front.managedProgress || front.headsUp
            ? MANAGED_PANEL_COPY.progressHeadline
            : front.peopleFirst
              ? BUILD_PANEL_HEADLINE
              : HEADLINES[front.kind]}
      </h2>
      <div
        className={cn(
          'relative w-full',
          layersBehind === 2 && 'pb-4',
          layersBehind === 1 && 'pb-2',
        )}
      >
        {layersBehind === 2 && (
          <Card
            aria-hidden
            className="absolute inset-x-6 top-4 bottom-0 rounded-2xl border-components-input-border py-0"
          />
        )}
        {layersBehind >= 1 && (
          <Card
            aria-hidden
            className={cn(
              'absolute inset-x-3 top-2 rounded-2xl border-components-input-border py-0',
              layersBehind === 2 ? 'bottom-2' : 'bottom-0',
            )}
          />
        )}
        <Card
          key={front.id}
          onAnimationEnd={(event) => {
            if (event.target === event.currentTarget) setArriving(false)
          }}
          className={cn(
            'relative min-h-20 gap-0 rounded-2xl border-components-input-border py-0',
            leaving && 'pointer-events-none',
            leaving?.stage === 'exit' &&
              'animate-out fade-out fill-mode-forwards duration-300 motion-reduce:animate-none',
            leaving?.stage === 'exit' &&
              (leaving.direction === 'up'
                ? 'slide-out-to-top-8'
                : 'slide-out-to-bottom-8'),
            !leaving &&
              arriving &&
              'animate-in fade-in zoom-in-95 slide-in-from-bottom-2 duration-300 motion-reduce:animate-none',
          )}
        >
          <div className="flex flex-col gap-1 px-6 py-5">
            {front.managedPanel ? (
              <ManagedPanelSeats
                place={place}
                className="mx-auto mb-4 md:max-w-[360px]"
              />
            ) : null}
            {/* No overline: the title leads. See design-memory learned.md. */}
            <h3 className="font-opensans text-lg font-medium text-card-foreground">
              {front.title}
            </h3>
            <p className="text-sm text-muted-foreground">{front.summary}</p>
            {dueLine && (
              <p className="mt-1 flex items-center gap-1.5 text-sm text-muted-foreground">
                <CalendarIcon className="size-4 shrink-0" aria-hidden />
                {dueLine}
              </p>
            )}
            <div className="flex flex-col gap-2 pt-5 sm:flex-row sm:flex-wrap sm:items-center">
              {front.onboardingKey ? (
                <Button
                  type="button"
                  size="medium"
                  className={PRIMARY_ON_PHONE}
                  onClick={() => {
                    start()
                    if (!front.onboardingKey) return
                    if (front.onboardingKey === 'meet') {
                      completeOnboarding.mutate('meet')
                    }
                    onOpenCard(front.onboardingKey)
                  }}
                >
                  {front.ctaLabel}
                </Button>
              ) : onDiscussCard && front.managedPanel ? (
                <Button
                  type="button"
                  size="medium"
                  className={PRIMARY_ON_PHONE}
                  onClick={() => {
                    start()
                    onDiscussCard(START_MANAGED_CIVIC_PANEL_MESSAGE)
                  }}
                >
                  {front.ctaLabel}
                </Button>
              ) : front.headsUp ? (
                <Button
                  type="button"
                  size="medium"
                  className={PRIMARY_ON_PHONE}
                  onClick={() => {
                    start()
                    setPostOpen(true)
                  }}
                >
                  {front.ctaLabel}
                </Button>
              ) : onDiscussCard && front.managedProgress === 'exhausted' ? (
                <Button
                  type="button"
                  size="medium"
                  className={PRIMARY_ON_PHONE}
                  onClick={() => {
                    start()
                    onDiscussCard(MANAGED_CIVIC_PANEL_EXHAUSTED_MESSAGE)
                  }}
                >
                  {front.ctaLabel}
                </Button>
              ) : (
                front.ctaHref && (
                  <Button asChild size="medium" className={PRIMARY_ON_PHONE}>
                    {isExternalHref(front.ctaHref) ? (
                      <a
                        href={front.ctaHref}
                        target="_blank"
                        rel="noreferrer"
                        onClick={start}
                      >
                        {front.ctaLabel}
                        <ExternalLinkIcon className="size-4" aria-hidden />
                      </a>
                    ) : (
                      <Link href={front.ctaHref} onClick={start}>
                        {front.ctaLabel}
                      </Link>
                    )}
                  </Button>
                )
              )}
              <div className={QUIET_ROW_CLASS} data-testid="task-card-actions">
                {/* Get-started and civic panel cards close themselves once
                    their goal is met (a priority card, once the priority is
                    resolved), so they offer no manual Mark done. */}
                {offersMarkDone && (
                  <Button
                    type="button"
                    variant="outline"
                    size="medium"
                    className={QUIET_ON_PHONE}
                    onClick={markDone}
                  >
                    <ConfettiBurst
                      play={
                        leaving?.card.id === front.id &&
                        leaving.direction === 'up'
                      }
                      style={{ width: 16, height: 16 }}
                    >
                      <CheckIcon className="size-4" aria-hidden />
                    </ConfettiBurst>
                    Mark done
                  </Button>
                )}
                {/* Get-started and civic panel cards already open a
                    conversation from their own button, but the managed
                    panel's button opens its setup, not a question. */}
                {onDiscussCard &&
                  !front.onboardingKey &&
                  !front.headsUp &&
                  (front.kind !== 'civic_panel' ||
                    front.managedPanel ||
                    front.managedProgress !== null) && (
                    <Button
                      type="button"
                      variant="ghost"
                      size="medium"
                      className={QUIET_ON_PHONE}
                      onClick={() => {
                        trackEvent(EVENTS.ChiefOfStaff.TaskActionTaken, {
                          ...cardProps,
                          action: 'ask',
                        })
                        onDiscussCard(discussCardMessage(front, dueLine))
                      }}
                    >
                      {/* On the narrowest phones a third quiet button leaves
                        no room for the icon. */}
                      <MessagesSquareIcon
                        className={cn(
                          'size-4',
                          offersMarkDone && 'max-[399px]:hidden',
                        )}
                        aria-hidden
                      />
                      Ask about this
                    </Button>
                  )}
                {/* New results are opened or marked done, never skipped:
                    they hold the priority's report back. */}
                {!leaving &&
                  front.kind !== 'results_ready' &&
                  (front.kind === 'civic_panel' ||
                  front.kind === 'report_back' ? (
                    <DropdownMenu>
                      <DropdownMenuTrigger asChild>
                        <Button
                          type="button"
                          variant="ghost"
                          size="medium"
                          className={skipClassName}
                        >
                          Skip
                        </Button>
                      </DropdownMenuTrigger>
                      <DropdownMenuContent align="end">
                        <DropdownMenuItem onSelect={() => skip(true)}>
                          Show in {DASHBOARD_CARD_SNOOZE_DAYS} days
                        </DropdownMenuItem>
                        <DropdownMenuItem onSelect={() => skip()}>
                          Not for me
                        </DropdownMenuItem>
                      </DropdownMenuContent>
                    </DropdownMenu>
                  ) : (
                    <Button
                      type="button"
                      variant="ghost"
                      size="medium"
                      className={skipClassName}
                      onClick={() => skip()}
                    >
                      Skip
                    </Button>
                  ))}
              </div>
            </div>
          </div>
        </Card>
      </div>
      {postOpen ? (
        <SocialFlow
          open
          onClose={() => {
            setPostOpen(false)
            // gp-api closes the card once a post is saved. Read on close
            // rather than on save, so the success screen is not unmounted
            // by the card it came from leaving the deck.
            void queryClient.invalidateQueries({
              queryKey: ['chief-of-staff', 'cards'],
            })
          }}
          onSaved={() => undefined}
          surface={SERVE_SOCIAL_SURFACE}
          prefill={{
            // The flow needs a purpose to write the posts and name them. It
            // still opens on the message.
            purpose: 'community_input',
            draftText: managedCivicPanelHeadsUpPost({
              place,
              name:
                [user?.firstName, user?.lastName].filter(Boolean).join(' ') ||
                null,
              office: office || null,
            }),
          }}
          source="deep_link"
          launchSource="chief_of_staff"
        />
      ) : null}
    </section>
  )
}

export default TaskStack
