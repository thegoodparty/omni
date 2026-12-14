'use client'

import { Button, Card, CardContent } from '@styleguide'
import {
  CalendarCheckIcon,
  TargetIcon,
  UsersRoundIcon,
  WandSparklesIcon,
} from '@styleguide/components/ui/icons'
import { useRouter } from 'next/navigation'
import { useCallback, useEffect, useRef, useState } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import {
  createCampaignWithOffice,
  onboardingStep,
  updateCampaign,
} from 'app/onboarding/shared/ajaxActions'

const ONBOARDING_STEP_COMPLETE = 'onboarding-complete'
import { useCampaign } from '@shared/hooks/useCampaign'
import { useSmsCompliance } from 'app/dashboard/shared/smsCutoff/useSmsCompliance'
import { CAMPAIGN_QUERY_KEY } from '@shared/hooks/CampaignProvider'
import { useUser } from '@shared/hooks/useUser'
import { clientRequest } from 'gpApi/typed-request'
import { clientFetch } from 'gpApi/clientFetch'
import { apiRoutes } from 'gpApi/routes'
import { setCookie } from 'helpers/cookieHelper'
import { ORG_SLUG_COOKIE } from '@shared/organizations/constants'
import { EVENTS, trackEvent } from 'helpers/analyticsHelper'
import { identifyUser } from '@shared/utils/analytics'
import { reportClientError } from '@shared/observability/reportClientError'
import { useSnackbar } from 'helpers/useSnackbar'
import { numberFormatter } from 'helpers/numberHelper'
import type { Campaign } from 'helpers/types'
import { prewarmStrategicLandscape } from '../success/hooks/useStrategicLandscape'
import {
  ONBOARDING_STEPS,
  firstOnboardingStepId,
  isStoryStepId,
} from './onboardingConfig'
import { getVisibleOnboardingSteps } from './onboardingHelpers'
import { OfficeSelectionStep } from './OfficeSelectionStep'
import { ManualOfficeEntryStep } from './ManualOfficeEntryStep'
import { PathToVictoryStep } from './PathToVictoryStep'
import { PledgeStep } from './PledgeStep'
import OnboardingTopBar from '../shared/OnboardingTopBar'
import { WhyThisMatters } from './WhyThisMatters'
import { localNewsQueryOptions } from './LocalNewsSourcesSection'
import StoryIntakeCard from './StoryIntakeCard'
import StoryIssuesCard from './StoryIssuesCard'
import {
  STORY_WHY_CARD_TITLE,
  STORY_BACKGROUND_CARD_TITLE,
  WHY_EXAMPLE_PLACEHOLDER,
  BACKGROUND_EXAMPLE_PLACEHOLDER,
} from './storyStepCopy'
import {
  useOnboardingStoryDraft,
  type OnboardingStoryDraft,
} from './useOnboardingStoryDraft'
import { RadioCardGroup, type RadioCardOption } from './RadioCardGroup'
import { MajorPartyBlockedAlert } from '../shared/partisanParty'
import type {
  BallotStatus,
  ManualOfficeForm,
  NonEmptyArray,
  OfficePickerGiveUpContext,
  OnboardingStepConfig,
  OnboardingAnswers,
  OnboardingStepId,
  PartyAffiliation,
  SelectedOffice,
  SignupGoal,
} from './onboardingTypes'
import { FIRST_LANDING_PARAM } from 'app/dashboard/campaign-manager/homeHeadlines'

type OnboardingUpdateAttribute = {
  key: string
  value: string | number | boolean | OnboardingAnswers | null | undefined
}

const ballotStatusOptions: ReadonlyArray<RadioCardOption<BallotStatus>> = [
  {
    value: 'on-ballot',
    title: "I'm officially on the ballot",
    description: 'Filing accepted by your local elections office.',
  },
  {
    value: 'qualified-not-filed',
    title: "I've qualified but haven't filed",
    description: 'You meet residency/age/petition requirements.',
  },
  {
    value: 'considering',
    title: "I'm seriously considering running",
    description: "We'll help you understand what it takes.",
  },
  {
    value: 'testing',
    title: "I'm just testing out the product",
    description: 'Poke around with sample data — no commitment required.',
  },
]

const partyAffiliationOptions: ReadonlyArray<
  RadioCardOption<PartyAffiliation>
> = [
  {
    value: 'nonpartisan',
    title: 'Nonpartisan race',
    description:
      'The race itself is officially nonpartisan (most local seats).',
  },
  {
    value: 'independent-or-non-major',
    title: 'Independent / Non-major party',
    description: 'Running independent of both major parties.',
  },
  {
    value: 'democrat',
    title: 'Democrat',
    description: 'Running as a Democrat.',
  },
  {
    value: 'republican',
    title: 'Republican',
    description: 'Running as a Republican.',
  },
]

const signupGoalOptions: ReadonlyArray<RadioCardOption<SignupGoal>> = [
  {
    value: 'voter-data',
    title: 'I need voter data for my campaign',
    description: 'Who your voters are and where they live.',
  },
  {
    value: 'voter-outreach',
    title: 'I want to reach voters',
    description: 'Texting, door-knocking and robocalls.',
  },
  {
    value: 'campaign-strategy',
    title: 'I want help with campaign strategy',
    description: 'Your win number and what to do next.',
  },
  {
    value: 'templates-resources',
    title: 'I want templates and resources',
    description: 'Scripts, letters and materials you can make your own.',
  },
  {
    value: 'exploring',
    title: "I'm just exploring",
    description: 'Look around and see what is here.',
  },
]

const signupGoalOptionsSmsClosed: ReadonlyArray<RadioCardOption<SignupGoal>> =
  signupGoalOptions.map((option) =>
    option.value === 'voter-outreach'
      ? {
          ...option,
          description: 'Door-knocking, robocalls and phone banking.',
        }
      : option,
  )

// The Segment property is the selected option's own title, so the event reads
// the same as the screen did. Derived from the options rather than a second
// copy of the strings, which would drift the moment one is reworded.
const signupGoalLabel = (value: SignupGoal): string =>
  signupGoalOptions.find((option) => option.value === value)?.title ?? value

const isMajorPartyAffiliation = (
  value: PartyAffiliation | undefined,
): boolean => value === 'democrat' || value === 'republican'

const partyAffiliationToCampaignParty: Record<PartyAffiliation, string> = {
  nonpartisan: 'nonpartisan',
  'independent-or-non-major': 'independent',
  democrat: 'democrat',
  republican: 'republican',
}

const ballotStatusToCandidateStage: Record<
  BallotStatus,
  'FILED' | 'QUALIFIED' | 'CONSIDERING' | 'TESTING'
> = {
  'on-ballot': 'FILED',
  'qualified-not-filed': 'QUALIFIED',
  considering: 'CONSIDERING',
  testing: 'TESTING',
}

const PLEDGE_VERSION = 1

// Per-story-step funnel analytics: the `Completed` event fired when the
// candidate Continues that step, and the label used for the single
// `Onboarding Skipped` event's `step` property when they Skip it.
const STORY_STEP_ANALYTICS: Record<
  string,
  { completed: string; skipStep: string }
> = {
  'campaign-story-why': {
    completed: EVENTS.OnboardingV2.WhyAreYouRunningCompleted,
    skipStep: 'Why Are You Running',
  },
  'campaign-story-background': {
    completed: EVENTS.OnboardingV2.BackgroundCompleted,
    skipStep: "What's Your Background",
  },
  'campaign-story-issues': {
    completed: EVENTS.OnboardingV2.IssuesCompleted,
    skipStep: 'What Issues Do You Want To Solve',
  },
}

interface PartyAffiliationStepProps {
  value: PartyAffiliation | undefined
  onChange: (value: PartyAffiliation) => void
}

const PartyAffiliationStep = ({
  value,
  onChange,
}: PartyAffiliationStepProps): React.JSX.Element => {
  return (
    <div className="space-y-4">
      {isMajorPartyAffiliation(value) ? <MajorPartyBlockedAlert /> : null}
      <RadioCardGroup
        name="party-affiliation"
        value={value}
        onChange={onChange}
        options={partyAffiliationOptions}
      />
    </div>
  )
}

const welcomeCards = [
  {
    title: 'Know how many votes you need to win',
    description:
      "We use real voter data and historical local turnout to project the number of votes you'll need to win.",
    Icon: TargetIcon,
  },
  {
    title: 'Learn what issues matter to your voters',
    description:
      'We analyze your local voter data to surface and rank their top issues and concerns.',
    Icon: UsersRoundIcon,
  },
  {
    title: 'Get a powerful outreach plan & materials',
    description:
      'We create personalized stump speeches, door-knocking scripts, fundraising emails, social posts, all drafted from your profile and platform.',
    Icon: WandSparklesIcon,
  },
  {
    title: 'Plan with a budget and calendar of tasks',
    description:
      'We provide you with a minimum resources budget and an interactive weekly plan of tasks & actions that give you the best chances of winning.',
    Icon: CalendarCheckIcon,
  },
]

interface StepBodyProps {
  activeStep: OnboardingStepConfig
  answers: OnboardingAnswers
  updateAnswers: (answers: Partial<OnboardingAnswers>) => void
  onCantFindOffice: (context: OfficePickerGiveUpContext) => void
  onOfficeHydratingChange: (isHydrating: boolean) => void
  liveCampaign: Campaign | null
  onP2vLoadingChange: (loading: boolean) => void
  onP2vMetricsResolved: NonNullable<
    React.ComponentProps<typeof PathToVictoryStep>['onMetricsResolved']
  >
  p2vOfficeName: string | null
  skipP2vReveal: boolean
  storyDraft: OnboardingStoryDraft
  onStoryDictationActiveChange: (active: boolean) => void
}

const StepBody = ({
  activeStep,
  answers,
  updateAnswers,
  onCantFindOffice,
  onOfficeHydratingChange,
  liveCampaign,
  onP2vLoadingChange,
  onP2vMetricsResolved,
  p2vOfficeName,
  skipP2vReveal,
  storyDraft,
  onStoryDictationActiveChange,
}: StepBodyProps): React.JSX.Element | null => {
  const { smsCompliance } = useSmsCompliance()

  if (activeStep.id === 'welcome') {
    return (
      <div className="space-y-8">
        <div className="grid gap-4 sm:grid-cols-2">
          {welcomeCards.map(({ title, description, Icon }) => (
            <Card
              key={title}
              className="rounded-xl border-base-border text-left shadow-none"
            >
              <CardContent className="space-y-4">
                <span className="flex size-10 items-center justify-center rounded-lg bg-blue-100 text-blue-700">
                  <Icon className="size-5" aria-hidden="true" />
                </span>
                <div className="space-y-2">
                  <h2 className="text-base font-semibold text-foreground">
                    {title}
                  </h2>
                  <p className="text-sm text-muted-foreground">{description}</p>
                </div>
              </CardContent>
            </Card>
          ))}
        </div>
        <p className="text-center text-sm text-muted-foreground">
          Ready? Hit{' '}
          <span className="font-semibold text-foreground">Continue</span> to get
          started.
        </p>
      </div>
    )
  }

  if (activeStep.id === 'ballot-status') {
    return (
      <RadioCardGroup
        name="ballot-status"
        value={answers.ballotStatus}
        onChange={(value) => updateAnswers({ ballotStatus: value })}
        options={ballotStatusOptions}
      />
    )
  }

  if (activeStep.id === 'party-affiliation') {
    return (
      <PartyAffiliationStep
        value={answers.partyAffiliation}
        onChange={(value) => updateAnswers({ partyAffiliation: value })}
      />
    )
  }

  if (activeStep.id === 'office-selection') {
    return (
      <OfficeSelectionStep
        zip={answers.officeZip}
        selected={answers.structuredOffice}
        onZipChange={(zip) => updateAnswers({ officeZip: zip })}
        onSelect={(office) =>
          updateAnswers({
            structuredOffice: office,
            officePath: office ? 'structured' : undefined,
            manualOffice: office ? false : undefined,
            unmatchedOffice: office ? false : undefined,
          })
        }
        onCantFindOffice={onCantFindOffice}
        onHydratingChange={onOfficeHydratingChange}
      />
    )
  }

  if (activeStep.id === 'manual-office-entry') {
    return (
      <ManualOfficeEntryStep
        value={answers.manualOfficeForm}
        onChange={(form) => updateAnswers({ manualOfficeForm: form })}
      />
    )
  }

  if (activeStep.id === 'path-to-victory') {
    return (
      <PathToVictoryStep
        campaign={liveCampaign}
        officeName={p2vOfficeName}
        onLoadingChange={onP2vLoadingChange}
        onMetricsResolved={onP2vMetricsResolved}
        skipReveal={skipP2vReveal}
      />
    )
  }

  if (isStoryStepId(activeStep.id)) {
    if (storyDraft.isError) {
      return (
        <p className="text-sm text-destructive">
          We couldn&apos;t load your saved story. Check your connection and
          refresh the page to try again.
        </p>
      )
    }
    if (!storyDraft.isReady) {
      return (
        <p className="text-sm text-muted-foreground">Loading your story…</p>
      )
    }
    if (activeStep.id === 'campaign-story-why') {
      return (
        <StoryIntakeCard
          question={STORY_WHY_CARD_TITLE}
          examplePlaceholder={WHY_EXAMPLE_PLACEHOLDER}
          value={storyDraft.why}
          onChange={storyDraft.setWhy}
          rewriteField="why"
          analyticsLabel="onboarding_story_why"
          onDictationActiveChange={onStoryDictationActiveChange}
        />
      )
    }
    if (activeStep.id === 'campaign-story-background') {
      return (
        <StoryIntakeCard
          question={STORY_BACKGROUND_CARD_TITLE}
          examplePlaceholder={BACKGROUND_EXAMPLE_PLACEHOLDER}
          value={storyDraft.background}
          onChange={storyDraft.setBackground}
          rewriteField="background"
          analyticsLabel="onboarding_story_background"
          onDictationActiveChange={onStoryDictationActiveChange}
        />
      )
    }
    return (
      <StoryIssuesCard
        issues={storyDraft.issues}
        onChange={storyDraft.setIssues}
        onDictationActiveChange={onStoryDictationActiveChange}
      />
    )
  }

  if (activeStep.id === 'signup-goal') {
    return (
      <RadioCardGroup
        name="signup-goal"
        value={answers.signupGoal}
        onChange={(value) => updateAnswers({ signupGoal: value })}
        options={
          smsCompliance === 'closed'
            ? signupGoalOptionsSmsClosed
            : signupGoalOptions
        }
      />
    )
  }

  if (activeStep.id === 'pledge') {
    return <PledgeStep />
  }

  return null
}

export default function OnboardingFlow({
  campaign: initialCampaign = null,
}: {
  campaign?: Campaign | null
} = {}): React.JSX.Element {
  const router = useRouter()
  const { errorSnackbar } = useSnackbar()
  const [contextCampaign] = useCampaign()
  const campaign = contextCampaign ?? initialCampaign
  const [user] = useUser()
  const effectiveSteps: NonEmptyArray<OnboardingStepConfig> = ONBOARDING_STEPS
  // Only hydrate from campaign if explicitly resuming (not on first onboarding visit)
  // If the router has ?resume=1 or similar, you could use that; for now, always start fresh
  const [answers, setAnswers] = useState<OnboardingAnswers>({})
  const [activeStepId, setActiveStepId] = useState<OnboardingStepId>(
    firstOnboardingStepId,
  )
  const [isSavingOffice, setIsSavingOffice] = useState(false)
  const [isSavingSignupGoal, setIsSavingSignupGoal] = useState(false)
  const [isHydratingOffice, setIsHydratingOffice] = useState(false)
  // The three story steps share one in-memory draft; nothing persists until the
  // final step's Continue. Gated on the flag AND on actually being on a story
  // step: a new candidate's campaign is created mid-onboarding (office step), so
  // fetching the story earlier (e.g. on the welcome step) would 404/allow no
  // campaign and leave the draft stuck in its error state by the time they
  // arrive. Fetching on entry to the first story step mirrors the old
  // mount-time fetch.
  const storyDraft = useOnboardingStoryDraft(isStoryStepId(activeStepId))
  const [isPersistingStory, setIsPersistingStory] = useState(false)
  // True while a story card is mid-dictation; blocks Continue so advancing
  // can't persist before an in-flight transcript lands.
  const [storyDictationActive, setStoryDictationActive] = useState(false)
  const isAdvancingRef = useRef(false)
  const partyDesignationBlockedFiredRef = useRef(false)
  // Guards against a double-fire of the strategic-landscape pre-warm (e.g. a
  // rapid double-click of Continue). Generation fires at most once ever, on
  // first completion.
  const storyGenFiredRef = useRef(false)
  // Which story questions the candidate answered (Continued with content) this
  // session — a ref so it updates synchronously within a single Continue/Skip,
  // avoiding the stale state a derived value would read mid-handler. Drives the
  // Completed-vs-Skipped decision when leaving the story.
  const storyAnsweredRef = useRef({
    why: false,
    background: false,
    issues: false,
  })
  const [liveCampaign, setLiveCampaign] = useState<Campaign | null>(
    initialCampaign,
  )
  const [isP2vLoading, setIsP2vLoading] = useState(true)
  const [resolvedP2vOfficeKey, setResolvedP2vOfficeKey] = useState<
    string | null
  >(null)
  const queryClient = useQueryClient()

  // Tracking the resolved office (rather than a boolean) lets the
  // path-to-victory effect re-run when the user goes back and changes
  // zip/office, so the new race's metrics replace the previous one.
  // `||` (not `??`) so an empty-string id falls through to the next option
  // instead of being treated as a valid identity.
  const officeIdentityKey =
    answers.structuredOffice?.positionId ||
    answers.structuredOffice?.raceId ||
    (answers.manualOfficeForm
      ? `manual:${answers.manualOfficeForm.state}:${answers.manualOfficeForm.city}:${answers.manualOfficeForm.office}`
      : null)
  const hasResolvedPathToVictory =
    Boolean(officeIdentityKey) && resolvedP2vOfficeKey === officeIdentityKey

  const visibleSteps = getVisibleOnboardingSteps(effectiveSteps, answers)
  const activeIndex = Math.max(
    0,
    visibleSteps.findIndex((step) => step.id === activeStepId),
  )
  const activeStep = visibleSteps[activeIndex] ?? visibleSteps[0]
  const previousStep = activeIndex > 0 ? visibleSteps[activeIndex - 1] : null
  const nextStep = visibleSteps[activeIndex + 1] ?? null
  const activeStepNumber = activeIndex + 1
  const isActiveStepValid = activeStep.isValid?.({ answers }) ?? true
  const isP2vBlocking = activeStep.id === 'path-to-victory' && isP2vLoading
  const isOfficeHydrationBlocking =
    activeStep.id === 'office-selection' && isHydratingOffice
  const isStoryStep = isStoryStepId(activeStep.id)
  const isSignupGoalStep = activeStep.id === 'signup-goal'
  // Continue requires content on every story step: an empty field can only be
  // passed with Skip, which preserves any existing saved value (Continue would
  // otherwise persist the empty field and clear a returning candidate's data).
  const storyStepEmpty =
    (activeStep.id === 'campaign-story-why' &&
      storyDraft.why.trim().length === 0) ||
    (activeStep.id === 'campaign-story-background' &&
      storyDraft.background.trim().length === 0) ||
    (activeStep.id === 'campaign-story-issues' &&
      storyDraft.issues.length === 0)
  const p2vOfficeName =
    answers.structuredOffice?.positionName ||
    liveCampaign?.positionName ||
    liveCampaign?.organization?.customPositionName ||
    liveCampaign?.office ||
    null
  const canContinue =
    isActiveStepValid &&
    !isSavingOffice &&
    !isP2vBlocking &&
    !isOfficeHydrationBlocking

  const handleP2vLoadingChange = useCallback((loading: boolean) => {
    setIsP2vLoading(loading)
  }, [])

  const handleP2vMetricsResolved = useCallback<
    NonNullable<
      React.ComponentProps<typeof PathToVictoryStep>['onMetricsResolved']
    >
  >(
    (result) => {
      const campaignId = liveCampaign?.id ?? campaign?.id
      if (result.status === 'success') {
        if (officeIdentityKey) {
          setResolvedP2vOfficeKey(officeIdentityKey)
        }
        trackEvent(EVENTS.OnboardingV2.VotesNeededCalculated, {
          campaignId,
          projectedTurnout: result.projectedTurnout,
          winNumber: result.winNumber,
          voterContactGoal: liveCampaign?.raceTargetMetrics?.voterContactGoal,
          totalRegisteredVoters: result.totalRegisteredVoters,
          source: 'ballot_ready',
          modelVersion: 1,
        })
        if (user?.id) {
          void identifyUser(user.id, { hasWinNumber: true })
        }
      } else {
        trackEvent(EVENTS.OnboardingV2.VotesNeededFailed, {
          campaignId,
          reason: result.reason,
        })
      }
    },
    [liveCampaign, campaign, user?.id, officeIdentityKey],
  )

  useEffect(() => {
    window.scrollTo(0, 0)
  }, [activeStepId])

  // V2 step-funnel `Viewed` events: fire once per step, the first time it is
  // entered. The seen-set ref dedupes so neither a re-render nor back-and-forth
  // navigation re-fires.
  const viewedStepsFiredRef = useRef<Set<OnboardingStepId>>(new Set())
  const giveUpContextRef = useRef<OfficePickerGiveUpContext | undefined>(
    undefined,
  )
  useEffect(() => {
    // Wait for the user, then attach email directly. SegmentIdentify sets the
    // shared email global, but it mounts after the page content (PageWrapper),
    // so an on-mount event races ahead of it and would otherwise be email-less.
    if (!user) return
    const viewedEventByStep: Partial<Record<OnboardingStepId, string>> = {
      welcome: EVENTS.OnboardingV2.WelcomeViewed,
      'ballot-status': EVENTS.OnboardingV2.BallotStatusViewed,
      'party-affiliation': EVENTS.OnboardingV2.PartyDesignationViewed,
      'office-selection': EVENTS.OnboardingV2.OfficeViewed,
      'manual-office-entry': EVENTS.OnboardingV2.ManualOfficeViewed,
      'path-to-victory': EVENTS.OnboardingV2.VotesNeededViewed,
      // Per-step story funnel `Viewed` events (one per story screen), fired
      // once each on first entry like every other step here.
      'campaign-story-why': EVENTS.OnboardingV2.WhyAreYouRunningViewed,
      'campaign-story-background': EVENTS.OnboardingV2.BackgroundViewed,
      'campaign-story-issues': EVENTS.OnboardingV2.IssuesViewed,
      'signup-goal': EVENTS.OnboardingV2.SignupGoalViewed,
      pledge: EVENTS.OnboardingV2.PledgeViewed,
    }
    const viewedEvent = viewedEventByStep[activeStepId]
    if (viewedEvent && !viewedStepsFiredRef.current.has(activeStepId)) {
      viewedStepsFiredRef.current.add(activeStepId)
      // The manual step is only ever reached by giving up on the picker, so it
      // carries what the picker had on screen at that moment. Undefined when a
      // resumed session lands straight on the step, which is itself the signal
      // that this view is a resume rather than a fresh give-up.
      const giveUp =
        activeStepId === 'manual-office-entry'
          ? giveUpContextRef.current
          : undefined
      // Listed out rather than spread: the property set an analytics event
      // carries should be readable at the fire site, and spreading whatever
      // the caller handed over is how a stray object ends up in Amplitude.
      trackEvent(viewedEvent, {
        campaignId: campaign?.id,
        email: user.email,
        ...(giveUp
          ? {
              officeZip: giveUp.officeZip,
              searchQuery: giveUp.searchQuery,
              categoryFilter: giveUp.categoryFilter,
              totalOffices: giveUp.totalOffices,
              filteredCount: giveUp.filteredCount,
              searchErrored: giveUp.searchErrored,
            }
          : {}),
      })
    }
    // campaign?.id intentionally omitted from deps: the seen-set guards the
    // single fire, and the id resolving mid-step must not re-trigger it.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeStepId, user])

  useEffect(() => {
    if (activeStepId !== 'office-selection') setIsHydratingOffice(false)
  }, [activeStepId])

  const handleOfficeHydratingChange = useCallback((hydrating: boolean) => {
    setIsHydratingOffice(hydrating)
  }, [])

  useEffect(() => {
    if (activeStepId !== 'path-to-victory') return
    if (hasResolvedPathToVictory) return
    let cancelled = false
    setIsP2vLoading(true)
    void (async () => {
      try {
        const res = await clientRequest('GET /v1/campaigns/mine', {})
        if (!cancelled && res.data) {
          setLiveCampaign(res.data)
        }
      } catch (error) {
        if (!cancelled) {
          reportClientError(error, {
            context: 'onboarding.fetchLiveCampaign',
            activeStepId,
          })
        }
      }
    })()
    return () => {
      cancelled = true
    }
  }, [activeStepId, hasResolvedPathToVictory])

  useEffect(() => {
    if (activeStepId !== 'path-to-victory') return
    const city = answers.structuredOffice?.city
    const state = answers.structuredOffice?.state
    const office = answers.structuredOffice?.positionName
    if (state && office) {
      void queryClient.prefetchQuery(
        localNewsQueryOptions({ city, state, office }),
      )
    }
  }, [
    activeStepId,
    answers.structuredOffice?.city,
    answers.structuredOffice?.state,
    answers.structuredOffice?.positionName,
    queryClient,
  ])

  // V2 disqualification event: selecting a major party shows the blocking
  // alert (there is no Continue). Dedupe to once per session via a ref so
  // toggling between Democrat and Republican does not spam the event.
  useEffect(() => {
    if (
      isMajorPartyAffiliation(answers.partyAffiliation) &&
      !partyDesignationBlockedFiredRef.current
    ) {
      partyDesignationBlockedFiredRef.current = true
      trackEvent(EVENTS.OnboardingV2.PartyDesignationBlocked, {
        campaignId: campaign?.id,
        partyAffiliation: answers.partyAffiliation,
      })
    }
  }, [answers.partyAffiliation, campaign?.id])

  const updateAnswers = (answerPatch: Partial<OnboardingAnswers>) => {
    setAnswers((currentAnswers) => ({ ...currentAnswers, ...answerPatch }))
  }

  // The earliest story step still missing an answer — where a candidate should
  // resume. All-answered falls back to the last story step.
  const firstUnansweredStoryStepId = (): OnboardingStepId => {
    if (!storyDraft.why.trim()) return 'campaign-story-why'
    if (!storyDraft.background.trim()) return 'campaign-story-background'
    return 'campaign-story-issues'
  }

  const goBack = () => {
    // Skipping jumps straight from a story step to signup-goal (the story
    // block's successor), so Back from there must return to the story question
    // the candidate left unanswered — not step them back through each story
    // question one at a time. Back from the pledge is ordinary: signup-goal is
    // its previous visible step.
    if (activeStep.id === 'signup-goal') {
      setActiveStepId(firstUnansweredStoryStepId())
      return
    }
    if (previousStep) {
      setActiveStepId(previousStep.id)
    }
  }

  const buildEarlyAnswerAttrs = (): OnboardingUpdateAttribute[] => {
    const attrs: OnboardingUpdateAttribute[] = []
    if (answers.partyAffiliation) {
      attrs.push({
        key: 'details.party',
        value: partyAffiliationToCampaignParty[answers.partyAffiliation],
      })
    }
    if (answers.ballotStatus) {
      attrs.push({ key: 'ballotStatus', value: answers.ballotStatus })
    }
    return attrs
  }

  const persistStructuredOffice = async (
    office: SelectedOffice,
  ): Promise<boolean> => {
    const attr = [
      { key: 'details.electionId', value: office.electionId },
      // Null, not omitted: a race the picker could not identify has to clear a
      // previous office's raceId rather than leave it to look current.
      { key: 'details.raceId', value: office.raceId ?? null },
      { key: 'details.state', value: office.state },
      { key: 'details.city', value: office.city },
      { key: 'details.district', value: '' },
      { key: 'details.officeTermLength', value: office.officeTermLength },
      { key: 'details.ballotLevel', value: office.level },
      {
        key: 'details.primaryElectionDate',
        value: office.primaryElectionDate,
      },
      { key: 'details.electionDate', value: office.electionDay },
      { key: 'details.partisanType', value: office.partisanType },
      { key: 'details.primaryElectionId', value: office.primaryElectionId },
      { key: 'details.hasPrimary', value: office.hasPrimary },
      { key: 'details.filingPeriodsStart', value: office.filingPeriodsStart },
      { key: 'details.filingPeriodsEnd', value: office.filingPeriodsEnd },
      // Persist the office-picker ZIP onto the campaign so HubSpot's Company
      // sync sends it (candidate_zip) and Peerly line rental can derive the
      // DID area code — without it, new candidates end up with no area code
      // and can't rent a robocall number (ENG-10618).
      ...(answers.officeZip
        ? [{ key: 'details.zip', value: answers.officeZip }]
        : []),
    ]

    const trackingProperties = {
      officeState: office.state,
      officeMunicipality: office.city ?? 'Unavailable',
      officeName: office.positionName,
      officeElectionDate: office.electionDay,
    }

    const resolvedOrgSlug = campaign ? `campaign-${campaign.id}` : undefined

    if (resolvedOrgSlug && office.positionId) {
      try {
        await clientRequest('PATCH /v1/organizations/:slug', {
          slug: resolvedOrgSlug,
          ballotReadyPositionId: office.positionId,
          customPositionName: null,
        })
      } catch (error) {
        reportClientError(error, {
          context: 'onboarding.persistStructuredOffice.patchOrganization',
          campaignId: liveCampaign?.id ?? campaign?.id,
        })
        return false
      }
    }

    if (campaign) {
      const updated = await updateCampaign(attr)
      if (updated === false) return false
      await identifyUser(user?.id, {
        ...trackingProperties,
        officeType: office.level,
      })
      trackEvent(EVENTS.OnboardingV2.OfficeCompleted, {
        campaignId: campaign.id,
        officeName: office.positionName,
        officeLevel: office.level,
        officePath: 'structured',
        officeState: office.state,
        electionDate: office.electionDay,
      })
      return true
    }

    const createAttr = [
      ...attr,
      ...buildEarlyAnswerAttrs(),
      {
        key: 'data.currentStep',
        value: nextStep?.id ?? onboardingStep(undefined, 1),
      },
      { key: 'data.onboarding', value: answers },
      { key: 'ballotReadyPositionId', value: office.positionId },
    ]
    const newCampaign = await createCampaignWithOffice(createAttr)
    if (!newCampaign) return false
    setCookie(ORG_SLUG_COOKIE, `campaign-${newCampaign.id}`)
    setLiveCampaign(newCampaign)
    // CampaignProvider cached the prior 404 (no campaign yet) for this
    // session. POST /campaigns returns the bare campaign without
    // raceTargetMetrics — those are only computed by GET /campaigns/mine —
    // so we invalidate instead of seeding the cache, forcing the next read
    // to refetch the fully-hydrated record.
    void queryClient.invalidateQueries({ queryKey: CAMPAIGN_QUERY_KEY })
    await identifyUser(user?.id, {
      ...trackingProperties,
      officeType: office.level,
    })
    trackEvent(EVENTS.OnboardingV2.OfficeCompleted, {
      campaignId: newCampaign.id,
      officeName: office.positionName,
      officeLevel: office.level,
      officePath: 'structured',
      officeState: office.state,
      electionDate: office.electionDay,
    })
    return true
  }

  const persistManualOffice = async (
    form: ManualOfficeForm,
  ): Promise<boolean> => {
    const baseAttr = [
      { key: 'details.raceId', value: null },
      { key: 'details.electionId', value: null },
      { key: 'details.ballotOffice', value: null },
      { key: 'details.partisanType', value: null },
      { key: 'details.primaryElectionDate', value: '' },
      { key: 'details.primaryElectionId', value: null },
      { key: 'details.hasPrimary', value: null },
      { key: 'details.filingPeriodsStart', value: null },
      { key: 'details.filingPeriodsEnd', value: null },
      { key: 'details.state', value: form.state },
      { key: 'details.city', value: form.city },
      { key: 'details.district', value: form.district },
      { key: 'details.officeTermLength', value: form.officeTermLength },
      { key: 'details.electionDate', value: form.electionDate },
      // The 10DLC compliance flows derive the office level from
      // details.ballotLevel; leaving it unset silently treated manual-entry
      // federal candidates as local (ENG-11043). The step's isValid gates
      // Continue on a valid BallotReadyPositionLevel value.
      { key: 'details.ballotLevel', value: form.level },
      // Manual entry doesn't collect ZIP directly — the office-picker step
      // required a valid ZIP before "I don't see my office" was clickable, so
      // reuse that. Persist so HubSpot / Peerly get an area code (ENG-10618).
      ...(answers.officeZip
        ? [{ key: 'details.zip', value: answers.officeZip }]
        : []),
    ]
    const customPositionName = form.office

    const trackingProperties = {
      officeState: form.state,
      officeMunicipality: form.city,
      officeName: form.office,
      officeElectionDate: form.electionDate,
    }

    if (campaign) {
      const updated = await updateCampaign(baseAttr)
      if (updated === false) return false
      try {
        await clientRequest('PATCH /v1/organizations/:slug', {
          slug: `campaign-${campaign.id}`,
          ballotReadyPositionId: null,
          customPositionName,
        })
      } catch (error) {
        reportClientError(error, {
          context: 'onboarding.persistManualOffice.patchOrganization',
          campaignId: campaign.id,
        })
        return false
      }
      await identifyUser(user?.id, {
        ...trackingProperties,
        officeType: 'manual',
      })
      // officeLevel carries the BallotReady level the candidate picked on the
      // form, never the string 'manual'. How they got here is officePath's job;
      // overloading the level field put a bogus fifth value into every
      // group-by and threw away the level we do know (DATA-2525).
      trackEvent(EVENTS.OnboardingV2.OfficeCompleted, {
        campaignId: campaign.id,
        officeName: form.office,
        officeLevel: form.level,
        officePath: 'manual',
        officeState: form.state,
        electionDate: form.electionDate,
      })
      return true
    }

    const createAttr = [
      ...baseAttr,
      ...buildEarlyAnswerAttrs(),
      {
        key: 'data.currentStep',
        value: nextStep?.id ?? onboardingStep(undefined, 1),
      },
      { key: 'data.onboarding', value: answers },
      { key: 'customPositionName', value: customPositionName },
    ]
    const newCampaign = await createCampaignWithOffice(createAttr)
    if (!newCampaign) return false
    setCookie(ORG_SLUG_COOKIE, `campaign-${newCampaign.id}`)
    setLiveCampaign(newCampaign)
    void queryClient.invalidateQueries({ queryKey: CAMPAIGN_QUERY_KEY })
    await identifyUser(user?.id, {
      ...trackingProperties,
      officeType: 'manual',
    })
    trackEvent(EVENTS.OnboardingV2.OfficeCompleted, {
      campaignId: newCampaign.id,
      officeName: form.office,
      officeLevel: form.level,
      officePath: 'manual',
      officeState: form.state,
      electionDate: form.electionDate,
    })
    return true
  }

  const persistPartyAffiliation = async (
    affiliation: PartyAffiliation,
  ): Promise<boolean> => {
    const party = partyAffiliationToCampaignParty[affiliation]
    if (campaign) {
      const updated = await updateCampaign([
        { key: 'details.party', value: party },
      ])
      if (updated === false) return false
    }
    trackEvent(EVENTS.OnboardingV2.PartyDesignationCompleted, {
      campaignId: campaign?.id,
      partyAffiliation: affiliation,
    })
    if (user?.id) {
      await identifyUser(user.id, { affiliation: party, party })
    }
    return true
  }

  const persistPledgeAndComplete = async (): Promise<boolean> => {
    const effectiveCampaignId = liveCampaign?.id ?? campaign?.id
    // Pre-flight click signal — fires before updateCampaign/launchCampaign, so
    // it can fire even if the pledge ultimately fails. Not a completion signal.
    trackEvent(EVENTS.OnboardingV2.PledgeSubmitClicked, {
      campaignId: effectiveCampaignId,
    })
    const updated = await updateCampaign([
      { key: 'details.pledged', value: true },
      { key: 'data.currentStep', value: ONBOARDING_STEP_COMPLETE },
      { key: 'data.onboarding', value: answers },
    ])
    if (updated === false) return false
    try {
      const launchResp = await clientFetch(apiRoutes.campaign.launch)
      if (!launchResp.ok) {
        reportClientError(
          new Error(
            `campaign.launch returned ${launchResp.status} ${launchResp.statusText}`,
          ),
          {
            context: 'onboarding.persistPledgeAndComplete.launchCampaign',
            status: launchResp.status,
            campaignId: effectiveCampaignId,
          },
        )
        return false
      }
    } catch (error) {
      reportClientError(error, {
        context: 'onboarding.persistPledgeAndComplete.launchCampaign',
        campaignId: effectiveCampaignId,
      })
      return false
    }
    // Launch flips isActive + recomputes raceTargetMetrics on the next read.
    // Invalidate so /dashboard's CampaignProvider refetches the hydrated
    // campaign instead of serving the stale (or missing-metrics) entry that
    // was cached earlier in this session.
    void queryClient.invalidateQueries({ queryKey: CAMPAIGN_QUERY_KEY })
    trackEvent(EVENTS.OnboardingV2.PledgeCompleted, {
      campaignId: effectiveCampaignId,
      pledgeVersion: PLEDGE_VERSION,
    })
    if (user?.id) {
      await identifyUser(user.id, {
        pledgeCompleted: true,
        onboardingCompleted: true,
      })
    }
    return true
  }

  const goNext = async () => {
    if (!canContinue || isAdvancingRef.current) return
    isAdvancingRef.current = true
    try {
      await runGoNext()
    } finally {
      isAdvancingRef.current = false
    }
  }

  const runGoNext = async () => {
    if (activeStep.id === 'welcome') {
      trackEvent(EVENTS.OnboardingV2.WelcomeCompleted, {
        campaignId: campaign?.id,
      })
    }
    if (activeStep.id === 'path-to-victory' && (liveCampaign || campaign)) {
      const trackedCampaign = liveCampaign ?? campaign
      trackEvent(EVENTS.OnboardingV2.VotesNeededCompleted, {
        campaignId: trackedCampaign?.id,
        winNumber: trackedCampaign?.raceTargetMetrics?.winNumber ?? 0,
      })
    }
    if (
      activeStep.id === 'office-selection' &&
      answers.structuredOffice &&
      !isSavingOffice
    ) {
      setIsSavingOffice(true)
      try {
        // campaignId is undefined for new users — the campaign is created
        // inside persist*Office below. Intentional: this is a click signal.
        trackEvent(EVENTS.OnboardingV2.OfficeNextClicked, {
          campaignId: liveCampaign?.id ?? campaign?.id,
          officePath: 'structured',
        })
        const ok = await persistStructuredOffice(answers.structuredOffice)
        if (!ok) return
        router.refresh()
      } finally {
        setIsSavingOffice(false)
      }
    }
    if (
      activeStep.id === 'manual-office-entry' &&
      answers.manualOfficeForm &&
      !isSavingOffice
    ) {
      setIsSavingOffice(true)
      try {
        // campaignId is undefined for new users — the campaign is created
        // inside persist*Office below. Intentional: this is a click signal.
        // Both branches fire the same next-click event, so without officePath
        // the two are indistinguishable once they reach Amplitude.
        trackEvent(EVENTS.OnboardingV2.OfficeNextClicked, {
          campaignId: liveCampaign?.id ?? campaign?.id,
          officePath: 'manual',
        })
        const ok = await persistManualOffice(answers.manualOfficeForm)
        if (!ok) return
        router.refresh()
      } finally {
        setIsSavingOffice(false)
      }
    }
    if (activeStep.id === 'ballot-status' && answers.ballotStatus) {
      if (campaign) {
        const updated = await updateCampaign([
          { key: 'ballotStatus', value: answers.ballotStatus },
        ])
        if (updated === false) return
      }
      const candidateStage = ballotStatusToCandidateStage[answers.ballotStatus]
      trackEvent(EVENTS.OnboardingV2.BallotStatusCompleted, {
        campaignId: campaign?.id,
        ballotStatus: answers.ballotStatus,
      })
      if (user?.id) {
        await identifyUser(user.id, {
          candidateStage: candidateStage.toLowerCase(),
          hasNotYetFiled: candidateStage !== 'FILED' ? true : undefined,
        })
      }
    }
    if (activeStep.id === 'party-affiliation' && answers.partyAffiliation) {
      const ok = await persistPartyAffiliation(answers.partyAffiliation)
      if (!ok) return
    }
    if (activeStep.id === 'pledge') {
      const effectiveCampaign = campaign ?? liveCampaign
      if (!effectiveCampaign) return
      const ok = await persistPledgeAndComplete()
      if (!ok) return
      // Lands on the Campaign Manager home with the chat closed; it opens
      // only from the home's cards or the footer chat box. The marker tells
      // Home this is the first landing, so it greets the candidate once.
      router.push(`/dashboard?${FIRST_LANDING_PARAM}=1`)
      return
    }
    if (nextStep) {
      if (campaign) {
        const updated = await updateCampaign([
          { key: 'data.currentStep', value: nextStep.id },
          { key: 'data.onboarding', value: answers },
        ])
        if (updated === false) return
      }
      setActiveStepId(nextStep.id)
    }
  }

  // Moves to a fixed step out of the story / signup-goal block, recording it as
  // the resumable currentStep. currentStep is navigation state only, so a
  // failed update mustn't block the move.
  const advanceTo = async (stepId: OnboardingStepId): Promise<void> => {
    if (campaign) {
      await updateCampaign([
        { key: 'data.currentStep', value: stepId },
        { key: 'data.onboarding', value: answers },
      ])
    }
    setActiveStepId(stepId)
  }

  // Advance to the next story step, recording it as the resumable currentStep.
  const advanceToNextStoryStep = async (): Promise<void> => {
    if (!nextStep) return
    if (campaign) {
      const updated = await updateCampaign([
        { key: 'data.currentStep', value: nextStep.id },
        { key: 'data.onboarding', value: answers },
      ])
      if (updated === false) return
    }
    setActiveStepId(nextStep.id)
  }

  // Leaving the story (from the final issues step) for signup-goal, the story
  // block's successor. Persistence and the per-step funnel events already
  // happened in advanceStory; here we only kick off plan generation, once.
  //
  // Deliberately NOT gated on the story being answered. The story sharpens a
  // plan, it does not qualify a candidate for one, and gating here was the
  // reason a candidate who skipped these steps finished signup with nothing
  // generated and had to go press a button on the plan tab to get started.
  // They get a generic plan now, and completing the story later regenerates
  // it.
  const leaveStory = async (): Promise<void> => {
    if (!storyGenFiredRef.current) {
      storyGenFiredRef.current = true
      // Fire-and-forget: the endpoint 400s for manual-office campaigns (no
      // raceId) and prewarmStrategicLandscape swallows that, so a candidate
      // is never blocked from reaching the pledge.
      void prewarmStrategicLandscape()
    }
    await advanceTo('signup-goal')
  }

  // Continue persists the selection and fires Completed; Skip persists nothing
  // and fires the shared Onboarding Skipped. Both leave for the pledge, so a
  // candidate is never held here by a question they don't want to answer.
  const advanceSignupGoal = async (skip: boolean): Promise<void> => {
    if (isAdvancingRef.current) return
    isAdvancingRef.current = true
    try {
      const campaignId = liveCampaign?.id ?? campaign?.id
      if (skip) {
        trackEvent(EVENTS.OnboardingV2.OnboardingSkipped, {
          step: 'Signup Goal',
          campaignId,
        })
      } else {
        const goal = answers.signupGoal
        if (!goal) return
        if (campaign) {
          setIsSavingSignupGoal(true)
          try {
            const updated = await updateCampaign([
              { key: 'signupGoal', value: goal },
            ])
            if (updated === false) {
              errorSnackbar('Could not save your answer. Please try again.')
              return
            }
          } finally {
            setIsSavingSignupGoal(false)
          }
        }
        trackEvent(EVENTS.OnboardingV2.SignupGoalCompleted, {
          campaignId,
          signupGoal: goal,
          signupGoalLabel: signupGoalLabel(goal),
        })
        if (user?.id) {
          await identifyUser(user.id, { signupGoal: goal })
        }
      }
      await advanceTo('pledge')
    } finally {
      isAdvancingRef.current = false
    }
  }

  // Continue and Skip both move one story step at a time. Continue persists the
  // current field right away (writing its value verbatim — an emptied field
  // clears the stored value) and records it as answered if it has content; Skip
  // persists nothing and marks the question unanswered, so it never counts
  // toward completion (a returning candidate whose story is seeded from the DB
  // can't skip every step and still trip generation). On the final issues step
  // both leave for the pledge.
  const advanceStory = async (skip: boolean): Promise<void> => {
    if (isAdvancingRef.current) return
    isAdvancingRef.current = true
    try {
      const answered = storyAnsweredRef.current
      if (activeStep.id === 'campaign-story-why') {
        if (skip) {
          answered.why = false
        } else if (!(await persistStoryField(storyDraft.persistWhy))) {
          return
        } else {
          answered.why = storyDraft.why.trim().length > 0
        }
      } else if (activeStep.id === 'campaign-story-background') {
        if (skip) {
          answered.background = false
        } else if (!(await persistStoryField(storyDraft.persistBackground))) {
          return
        } else {
          answered.background = storyDraft.background.trim().length > 0
        }
      } else {
        if (skip) {
          answered.issues = false
        } else if (!(await persistStoryField(storyDraft.persistIssues))) {
          return
        } else {
          answered.issues = storyDraft.issues.length > 0
        }
      }

      // Per-step story funnel events. Reached only after a successful persist
      // (a failed save returns above), so Completed marks a genuine advance;
      // Skip fires the single Onboarding Skipped with the step it left.
      const stepAnalytics = STORY_STEP_ANALYTICS[activeStep.id]
      if (stepAnalytics) {
        const campaignId = liveCampaign?.id ?? campaign?.id
        if (skip) {
          trackEvent(EVENTS.OnboardingV2.OnboardingSkipped, {
            step: stepAnalytics.skipStep,
            campaignId,
          })
        } else {
          trackEvent(stepAnalytics.completed, { campaignId })
        }
      }

      if (activeStep.id === 'campaign-story-issues') {
        await leaveStory()
      } else {
        await advanceToNextStoryStep()
      }
    } finally {
      isAdvancingRef.current = false
    }
  }

  // Runs a field's persist with the saving spinner + a shared error toast.
  const persistStoryField = async (
    persist: () => Promise<boolean>,
  ): Promise<boolean> => {
    setIsPersistingStory(true)
    try {
      const ok = await persist()
      if (!ok) errorSnackbar('Could not save your answer. Please try again.')
      return ok
    } finally {
      setIsPersistingStory(false)
    }
  }

  const handleStoryContinue = (): Promise<void> => advanceStory(false)
  const handleStorySkip = (): Promise<void> => advanceStory(true)

  const handleCantFindOffice = (context: OfficePickerGiveUpContext) => {
    // Stashed rather than put on `answers`: `answers` is persisted to
    // data.onboarding, and this is analytics-only. The step advance below
    // re-runs the viewed-event effect, which reads the ref on the way through.
    giveUpContextRef.current = context
    setAnswers((current) => ({
      ...current,
      officePath: 'manual',
      manualOffice: true,
      unmatchedOffice: true,
      structuredOffice: undefined,
    }))
    const visibleAfter = getVisibleOnboardingSteps(effectiveSteps, {
      ...answers,
      officePath: 'manual',
    })
    const currentIndex = visibleAfter.findIndex(
      (step) => step.id === activeStepId,
    )
    const next = visibleAfter[currentIndex + 1]
    if (next) {
      setActiveStepId(next.id)
    }
  }

  return (
    <div className="min-h-screen bg-base-surface pb-28 text-foreground">
      <OnboardingTopBar
        currentStep={activeStepNumber}
        totalSteps={visibleSteps.length}
      />
      <main className="mx-auto w-full max-w-4xl px-4 pt-24 pb-6 sm:px-8 sm:pt-28 sm:pb-8">
        <div>
          <div
            className={`grid grid-cols-1 gap-8${
              activeStep.whyThisMatters && !isP2vBlocking
                ? ' md:grid-cols-[minmax(0,1fr)_280px] md:items-start'
                : ''
            }`}
          >
            <section
              className={`space-y-8${
                activeStep.id === 'welcome' ? ' text-center' : ''
              }`}
            >
              {isP2vBlocking ? null : (
                <div className="space-y-4">
                  <h1 className="text-4xl font-bold text-foreground sm:text-5xl">
                    {activeStep.title}
                  </h1>
                  <p className="text-lg text-muted-foreground sm:text-base">
                    {activeStep.description}
                  </p>
                </div>
              )}

              <StepBody
                activeStep={activeStep}
                answers={answers}
                updateAnswers={updateAnswers}
                onCantFindOffice={handleCantFindOffice}
                onOfficeHydratingChange={handleOfficeHydratingChange}
                liveCampaign={liveCampaign}
                onP2vLoadingChange={handleP2vLoadingChange}
                onP2vMetricsResolved={handleP2vMetricsResolved}
                p2vOfficeName={p2vOfficeName}
                skipP2vReveal={hasResolvedPathToVictory}
                storyDraft={storyDraft}
                onStoryDictationActiveChange={setStoryDictationActive}
              />
            </section>

            {activeStep.whyThisMatters && !isP2vBlocking ? (
              <aside
                className="md:fixed md:top-28 md:w-[280px]"
                style={{
                  right: 'max(2rem, calc((100vw - 56rem) / 2 + 2rem))',
                }}
              >
                {activeStep.id === 'path-to-victory' ? (
                  <WhyThisMatters title="You can do this!">
                    Most candidates think they need to convince{' '}
                    <em>everyone</em>. You don&apos;t. You need to find{' '}
                    {liveCampaign?.raceTargetMetrics?.winNumber
                      ? `${numberFormatter(
                          liveCampaign.raceTargetMetrics.winNumber,
                        )} people`
                      : 'your win number'}
                    , talk to them, and make sure they vote. We&apos;ll show you
                    exactly what that takes.
                  </WhyThisMatters>
                ) : (
                  <WhyThisMatters
                    title={isStoryStep ? 'Why we ask' : undefined}
                    text={activeStep.whyThisMatters}
                  />
                )}
              </aside>
            ) : null}
          </div>
        </div>
      </main>

      <div className="fixed inset-x-0 bottom-0 bg-base-surface">
        <div className="mx-auto flex h-20 w-full max-w-4xl items-center justify-between px-4 sm:px-8 border-t border-base-border">
          <Button
            type="button"
            variant="ghost"
            size="large"
            onClick={goBack}
            disabled={!previousStep}
          >
            Back
          </Button>
          {isStoryStep ? (
            // Each question is individually skippable: Continue and Skip both
            // move one step, and the answered fields are persisted on leaving
            // the story (the final issues step). Continue on that final step
            // requires ≥1 policy; Skip is the way past it empty (still saving
            // any why/background already entered). Generation fires only when
            // the whole story is answered. Continue waits for the draft to seed.
            <div className="flex items-center gap-3">
              <Button
                type="button"
                variant="ghost"
                size="large"
                onClick={() => void handleStorySkip()}
                disabled={isPersistingStory || storyDictationActive}
              >
                Skip
              </Button>
              <Button
                type="button"
                variant="default"
                size="large"
                onClick={() => void handleStoryContinue()}
                disabled={
                  !storyDraft.isReady ||
                  storyDraft.isError ||
                  isPersistingStory ||
                  storyDictationActive ||
                  storyStepEmpty
                }
              >
                Continue
              </Button>
            </div>
          ) : isSignupGoalStep ? (
            // Skippable like the story questions: Continue needs a selection,
            // Skip moves on without one. Both land on the pledge.
            <div className="flex items-center gap-3">
              <Button
                type="button"
                variant="ghost"
                size="large"
                onClick={() => void advanceSignupGoal(true)}
                disabled={isSavingSignupGoal}
              >
                Skip
              </Button>
              <Button
                type="button"
                variant="default"
                size="large"
                onClick={() => void advanceSignupGoal(false)}
                disabled={!canContinue || isSavingSignupGoal}
              >
                Continue
              </Button>
            </div>
          ) : (
            <Button
              type="button"
              variant="default"
              size="large"
              onClick={goNext}
              disabled={!canContinue}
            >
              {nextStep
                ? 'Continue'
                : activeStep.id === 'pledge'
                  ? 'Meet your campaign manager'
                  : 'Complete'}
            </Button>
          )}
        </div>
      </div>
    </div>
  )
}
