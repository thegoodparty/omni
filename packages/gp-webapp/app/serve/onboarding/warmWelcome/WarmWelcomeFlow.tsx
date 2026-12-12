import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react'
import { useRouter } from 'next/navigation'
import { queryOptions, useQuery } from '@tanstack/react-query'
import { startOfDay } from 'date-fns'
import { Button, Spinner } from '@styleguide'
import {
  Alert,
  AlertAction,
  AlertDescription,
} from '@styleguide/components/ui/alert'
import { InfoIcon } from '@styleguide/components/ui/icons'
import {
  MANAGED_PANEL_FIRST_SEND_MAX_DAYS,
  MANAGED_PANEL_PLAN_MAX_DAYS,
} from '@goodparty_org/contracts'
import { clientRequest } from 'gpApi/typed-request'
import type {
  ElectedOffice,
  MyElectedOffice,
  Organization,
} from 'gpApi/api-endpoints'
import { setCookie } from 'helpers/cookieHelper'
import { useSnackbar } from 'helpers/useSnackbar'
import { ORG_SLUG_COOKIE } from '@shared/organizations/constants'
import { useUser } from '@shared/hooks/useUser'
import { useIsImpersonating } from '@shared/hooks/useIsImpersonating'
import { reportClientError } from '@shared/observability/reportClientError'
import { dismissElectionResult } from 'app/dashboard/election-result/dismissal'
import { servePlaceOf } from 'app/dashboard/contacts/citizens-panel/managedPanelCopy'
import { useServeWarmWelcomeFlag } from '@shared/experiments/serveWarmWelcomeFlag'
import {
  composeManagedInvite,
  MANAGED_INVITE_GREETING,
} from 'app/dashboard/outreach/v2/sms/smsCompose.util'
import { onboardingDistrictStatsQueryOptions } from 'app/onboarding/components/VoterDemographicsStep'
import { grammarizeOfficeName } from 'app/polls/onboarding/utils/grammarizeOfficeName'
import {
  SERVE_ONBOARDING_EVENTS,
  trackServeOnboarding,
  WARM_WELCOME_EVENTS,
} from '../serveOnboardingAnalytics'
import { campaignParty } from '../winParty'
import { BriefingStep } from './BriefingStep'
import {
  firstMeetingFrom,
  parseDay,
  toDayString,
  toTimeString,
  type CalendarId,
  type FirstMeeting,
} from './firstMeeting'
import { cardsReady, isRated, useShownFocus } from './focusCards'
import { FOCUS_POLL_LIMIT_MS, FOCUS_POLL_MS } from './focusTiming'
import { MeetingStep, type MeetingAnswer } from './MeetingStep'
import { canSendOn, readyWeekLabel, sendDayLong } from './panelDays'
import { PrioritiesStep } from './PrioritiesStep'
import { RecapStep, type RecapRow } from './RecapStep'
import { prefersReducedMotion } from './Reveal'
import {
  ResidentsStep,
  type PanelOffer,
  type PanelSetup,
} from './ResidentsStep'
import { WarmWelcomeShell } from './WarmWelcomeShell'
import { WelcomeWait } from './WelcomeWait'
import { rememberResidentsFirst, tookResidentsFirst } from './visitOrder'
import { hideWelcomeBackdrop } from './welcomeBackdrop'
import { WonStep } from './WonStep'
import {
  inviteChunk,
  isWarmWelcomeOffice,
  nextWarmWelcomeStep,
  officeWords,
  resumeWarmWelcomeStep,
  WARM_WELCOME_COPY,
  warmWelcomeSteps,
  type WarmWelcomeStepId,
} from './warmWelcomeConfig'
import './warmWelcome.css'

// The office the warm welcome opens for, with what its screens name.
export interface WarmWelcomeOffice {
  office: ElectedOffice
  party: string
  // The place the office serves ("Northampton"), when its district names one.
  place: string | null
  // The office as the product names it ("Northampton City Council").
  positionName: string | null
  positionId: string | undefined
}

// Null when the user has no office the warm welcome is for, which sends
// them to the stepper onboarding. The office is picked the way that
// onboarding picks it, so both open the same one.
export const warmWelcomeOfficeQueryOptions = queryOptions({
  queryKey: ['serve-warm-welcome-office'] as const,
  staleTime: Infinity,
  retry: false,
  queryFn: async (): Promise<WarmWelcomeOffice | null> => {
    const [currentRes, mineRes] = await Promise.all([
      clientRequest(
        'GET /v1/elected-office/current',
        {},
        { ignoreResponseError: true },
      ),
      clientRequest(
        'GET /v1/elected-office/mine',
        {},
        { ignoreResponseError: true },
      ),
    ])
    const current = currentRes.ok ? (currentRes.data as ElectedOffice) : null
    const mine = mineRes.ok ? (mineRes.data as MyElectedOffice[]) : []
    const onboardable = mine.filter((office) => !office.prepared)
    const office =
      current ??
      onboardable.find((candidate) => !candidate.onboardingCompletedAt) ??
      onboardable[0] ??
      null
    if (!office) return null
    const party = office.party ?? (await campaignParty(office)) ?? null
    if (party === null || !isWarmWelcomeOffice(office, party)) return null

    setCookie(ORG_SLUG_COOKIE, `eo-${office.id}`)
    const orgRes = await clientRequest(
      'GET /v1/organizations/:slug',
      { slug: `eo-${office.id}` },
      { ignoreResponseError: true },
    )
    const org = orgRes.ok ? (orgRes.data as Organization) : null
    return {
      office,
      party,
      place: servePlaceOf(org?.district?.l2Name),
      positionName: org?.positionName ?? null,
      positionId: org?.position?.brPositionId ?? undefined,
    }
  },
})

const Loading = (): React.JSX.Element => (
  <div className="flex min-h-[60vh] items-center justify-center">
    <Spinner />
  </div>
)

// What the first screen and the breadcrumb need is worth a short wait, not
// a long one. Anything slower joins the flow when it lands.
const FIRST_PAINT_WAIT_MS = 4000
// gp-api counts the limit from the Pacific calendar day, which can be a day
// behind this browser's, so the last day it allows is left off here.
const PANEL_MAX_DAYS_OUT = MANAGED_PANEL_FIRST_SEND_MAX_DAYS - 1
// Invites go out at 11 am in the district's own zone.
const PANEL_SEND_HOUR = 11
// Done fades everything on screen out over this long (the stylesheet's
// --s-end) before home loads.
const END_MS = 240
// The words the official agrees to by pressing "Set it up" under the invite
// they just read. gp-api stores it with the approval.
const PANEL_CONSENT_VERSION = 'warm-welcome-set-it-up-2026-11-25'

// The invite as gp-api sends it, composed as the Civic Panel page composes
// its own: the greeting with the first name as the merge field, the part the
// official can change, then the two locked lines.
const composeInvite = (chunk: string): string =>
  composeManagedInvite(`${MANAGED_INVITE_GREETING}${chunk.trim()}`)

// The phrase that names a focus mid-sentence. gp-api answers a title where
// a card has no phrase of its own, and a title does not read there. A
// priority reused for the pick can carry an older title than its card, so
// the phrase is checked against both.
const focusPhrase = (recapLine: string, titles: string[]): string | null =>
  titles.includes(recapLine) ? null : recapLine

const WarmWelcomeFlow = ({
  data,
}: {
  data: WarmWelcomeOffice
}): React.JSX.Element => {
  const { office, party, place, positionName, positionId } = data
  const router = useRouter()
  const { errorSnackbar } = useSnackbar()
  const isImpersonating = useIsImpersonating()
  const [user] = useUser()
  const firstName = user?.firstName?.trim() || null
  const fullName =
    [user?.firstName, user?.lastName]
      .map((part) => part?.trim())
      .filter(Boolean)
      .join(' ') || null
  const officeTitle = positionName ? grammarizeOfficeName(positionName) : null
  const words = useMemo(
    () => officeWords(positionName, officeTitle),
    [positionName, officeTitle],
  )

  const meetingsQuery = useQuery({
    queryKey: ['serve-warm-welcome-meetings', office.id] as const,
    staleTime: Infinity,
    retry: false,
    queryFn: () =>
      clientRequest('GET /v1/meetings', {}).then((res) => res.data),
  })
  const statsQuery = useQuery(
    onboardingDistrictStatsQueryOptions({ orgPositionId: positionId }),
  )
  // Resident comments for the map. None, or a failed read, and the map is
  // left out.
  const voicesQuery = useQuery({
    queryKey: ['serve-warm-welcome-voices', office.id] as const,
    staleTime: Infinity,
    retry: false,
    queryFn: () =>
      clientRequest('GET /v1/resident-voices', {}).then((res) => res.data),
  })
  // The Civic Panel: whether one is already being built. An office that
  // cannot have one is not offered it, and the summary is read only for
  // that: where it answers 404 there is no offer.
  const panelQuery = useQuery({
    queryKey: ['serve-warm-welcome-panel', office.id] as const,
    staleTime: Infinity,
    retry: false,
    queryFn: async () => {
      const [, managed, planned] = await Promise.all([
        clientRequest('GET /v1/contacts/civic-panel', {}),
        clientRequest('GET /v1/contacts/civic-panel/managed', {}),
        clientRequest('GET /v1/contacts/civic-panel/managed/plan', {}),
      ])
      return {
        panel: managed.data.panel,
        plan: planned.data.plan,
      }
    },
  })

  // The issues to pick a focus from. The search that finds local ones and
  // rates the cards starts with the flow, so it is usually done by the time
  // the official gets to Priorities. The cards are read again for as long as
  // that search runs, and once more when the step comes on show, so the step
  // never shows cards as they were when the welcome opened. The reading has
  // a time limit, which does not apply while a step that is waiting on the
  // cards is on show: Priorities, and Residents where it came first.
  const [focusStartedAt] = useState(() => Date.now())
  const searchStart = useRef<Promise<void> | null>(null)
  const startSearch = useCallback((): Promise<void> => {
    const post = () => clientRequest('POST /v1/community-issues/onboarding', {})
    searchStart.current ??= post()
      .catch(post)
      .then(() => undefined)
      .catch((err: Error) =>
        reportClientError(err, { context: 'serveWarmWelcome.issueSearch' }),
      )
    return searchStart.current
  }, [])
  useEffect(() => {
    void startSearch()
  }, [startSearch])
  const watchingFocus = useRef(false)
  const focusQuery = useQuery({
    queryKey: ['serve-warm-welcome-focus', office.id] as const,
    retry: false,
    staleTime: 0,
    // Read once the search is queued, so `searchPending` is never a no that
    // only means the search has not been asked for yet.
    queryFn: async () => {
      await startSearch()
      const { data } = await clientRequest(
        'GET /v1/priorities/onboarding/focus',
        {},
      )
      return data
    },
    refetchInterval: (query) =>
      query.state.data?.searchPending &&
      !query.state.data.saved &&
      (watchingFocus.current ||
        Date.now() - focusStartedAt < FOCUS_POLL_LIMIT_MS)
        ? FOCUS_POLL_MS
        : false,
  })

  const [today] = useState(() => startOfDay(new Date()))
  const found = useMemo(
    () =>
      firstMeetingFrom(
        meetingsQuery.data?.meetings ?? [],
        parseDay(office.termStartDate),
        today,
      ),
    [meetingsQuery.data, office.termStartDate, today],
  )
  const [answer, setAnswer] = useState<MeetingAnswer | null>(null)
  const meeting: FirstMeeting | null = answer ? answer.meeting : found
  // A meeting the official stated on an earlier visit comes back from gp-api
  // as theirs, so it still counts as confirmed.
  const statedEarlier = found?.source === 'picked'
  // The day "After I'm sworn in" means for the invites: the term start on
  // file, else the first meeting they confirmed here, which they attend as
  // a member. It only picks a day to send on; it is never saved as a term.
  const confirmedDay = answer
    ? (answer.meeting?.day ?? null)
    : statedEarlier
      ? found.day
      : null
  const swornIn = parseDay(office.termStartDate) ?? confirmedDay

  const voices = voicesQuery.data?.voices ?? []
  const syntheticCount = voicesQuery.data?.syntheticCount ?? 0
  const offer: PanelOffer | null = panelQuery.data
    ? {
        sendHour: PANEL_SEND_HOUR,
        maxDaysOut: PANEL_MAX_DAYS_OUT,
        planMaxDaysOut: MANAGED_PANEL_PLAN_MAX_DAYS,
      }
    : null
  const builtPanel = panelQuery.data?.panel
  const [setUpDay, setSetUpDay] = useState<Date | null>(null)
  // The day they chose was further out than invites can be scheduled, so it
  // was saved as a plan they confirm later, not as a panel being built.
  const [plannedNow, setPlannedNow] = useState(false)
  const panelDay =
    setUpDay ??
    (builtPanel && builtPanel.status !== 'stopped'
      ? parseDay(builtPanel.progress.firstSendDate)
      : parseDay(panelQuery.data?.plan?.firstSendDate))

  const focus = focusQuery.data
  // A pick saved on an earlier visit keeps the sources it was picked with: the
  // cards are read again, and what a later search found is not the evidence
  // the official read when they chose. A saved card from before sources were
  // kept has none of its own, and falls back to the card on file.
  const options = useMemo(() => {
    const fresh = focus?.options ?? []
    const atPick = focus?.saved?.shown
    if (!atPick) return fresh
    return fresh.map((option) => {
      const saved = atPick.find((each) => each.key === option.key)
      return saved
        ? {
            ...option,
            residentInterest: saved.residentInterest,
            firstWin: saved.firstWin,
            citations: saved.citations,
          }
        : option
    })
  }, [focus])
  const hasResidents = voices.length > 0 || offer !== null
  // A search with no cards yet keeps Priorities in the flow. The time limit
  // is for a flow with no Residents step, where the wait is on Priorities
  // itself; with one, the wait is spent on Residents instead.
  const focusSearching =
    options.length === 0 &&
    (focusQuery.isLoading ||
      (focus?.searchPending === true &&
        (hasResidents || Date.now() - focusStartedAt < FOCUS_POLL_LIMIT_MS)))
  const [pickedKey, setPickedKey] = useState<string | null>(null)
  // The pick as this visit's save answered it: the recap's line, and the
  // phrase the Civic Panel ask names.
  const [savedNow, setSavedNow] = useState<{
    line: string
    phrase: string | null
  } | null>(null)
  const picked = pickedKey ?? focus?.saved?.focusKey ?? null

  const searchOver = focusQuery.isError || focus?.searchPending === false
  const focusSaved = savedNow !== null || !!focus?.saved

  const [step, setStep] = useState<WarmWelcomeStepId | null>(null)
  // The order this visit takes. Priorities comes before Residents unless its
  // cards were not ready when the winner got to it; then Residents goes
  // first and the visit keeps that order, through Back and a reload.
  const [cameResidentsFirst, setCameResidentsFirst] = useState(() =>
    tookResidentsFirst(office.id),
  )
  const residentsFirst = cameResidentsFirst && hasResidents
  const steps = warmWelcomeSteps({
    foundMeeting: found !== null,
    meetingKnown: meeting !== null,
    residents: hasResidents,
    // After Residents nobody waits on the search: the cards are there, or
    // the visit goes on without the step and does not bring it back from the
    // Recap. Only a reload on the step waits, for its first read.
    priorities: residentsFirst
      ? (options.length > 0 ||
          (focusQuery.isLoading &&
            (step === null || step === 'warm-priorities'))) &&
        (step !== 'warm-recap' || focusSaved)
      : options.length > 0 || focusSearching,
    residentsFirst,
  })

  const [waitOver, setWaitOver] = useState(false)
  useEffect(() => {
    const timer = setTimeout(() => setWaitOver(true), FIRST_PAINT_WAIT_MS)
    return () => clearTimeout(timer)
  }, [])

  // The cards the Priorities step has on screen. They are read again when
  // the step comes on show, and only a read made since then can say that
  // the search is over and nothing more is coming.
  const [prioritiesSince, setPrioritiesSince] = useState<number | null>(null)
  const refetchFocus = focusQuery.refetch
  useEffect(() => {
    const onPriorities = step === 'warm-priorities'
    watchingFocus.current =
      onPriorities || (residentsFirst && step === 'warm-residents')
    if (!watchingFocus.current) return
    if (onPriorities) setPrioritiesSince(Date.now())
    void refetchFocus()
  }, [step, residentsFirst, refetchFocus])
  const readSince =
    prioritiesSince !== null &&
    Math.max(focusQuery.dataUpdatedAt, focusQuery.errorUpdatedAt) >=
      prioritiesSince
  const cards = useShownFocus({
    options,
    active: step === 'warm-priorities',
    current: readSince,
    searchOver,
    saved: !!focus?.saved,
    waited: residentsFirst,
  })

  // Whether Priorities would open on its cards. Where it would open on
  // "Finding issues in your community" and Residents is still ahead,
  // Residents goes first.
  const focusReady =
    cards !== null ||
    (options.length > 0 &&
      (!!focus?.saved || searchOver || cardsReady(options, false)))
  const landing = (target: WarmWelcomeStepId): WarmWelcomeStepId => {
    if (
      target !== 'warm-priorities' ||
      residentsFirst ||
      focusReady ||
      !hasResidents
    ) {
      return target
    }
    setCameResidentsFirst(true)
    rememberResidentsFirst(office.id)
    return 'warm-residents'
  }

  // Chosen once, when the data the first screen needs is in: where to
  // resume, and which numbers the first step has to count to.
  const [start, setStart] = useState<{
    population: number | null
    votes: number | null
  } | null>(null)
  const settled =
    !statsQuery.isLoading &&
    !voicesQuery.isLoading &&
    !panelQuery.isLoading &&
    !focusQuery.isLoading
  const ready = !meetingsQuery.isLoading && (settled || waitOver)
  useEffect(() => {
    if (!ready || start) return
    setStart({
      population: statsQuery.data?.districtPopulation ?? null,
      votes: office.votesReceived ?? null,
    })
    setStep(landing(resumeWarmWelcomeStep(office.onboardingStep, steps)))
  })

  // A step that loses what it shows (the search found nothing) hands over
  // to the next one that is still in the flow.
  useEffect(() => {
    if (!step || steps.includes(step)) return
    setStep(nextWarmWelcomeStep(step, steps, residentsFirst))
  }, [step, steps, residentsFirst])

  useEffect(() => {
    if (!step) return
    trackServeOnboarding(WARM_WELCOME_EVENTS[step].viewed, {
      electedOfficeId: office.id,
    })
  }, [step, office.id])

  const [saving, setSaving] = useState(false)
  const [exiting, setExiting] = useState(false)
  const [residentsAt, setResidentsAt] = useState<'open' | 'see' | 'ask'>('open')
  const [prioritiesAt, setPrioritiesAt] = useState<'open' | 'see'>('open')

  const checkpoint = (next: WarmWelcomeStepId): void => {
    clientRequest('PUT /v1/elected-office/:id', {
      id: office.id,
      onboardingStep: next,
    }).catch((err: Error) =>
      reportClientError(err, { context: 'serveWarmWelcome.checkpoint' }),
    )
  }

  const advance = (
    from: WarmWelcomeStepId,
    properties: Record<string, string | number | boolean | null> = {},
  ): void => {
    if (step !== from) return
    // The Recap's row opened the ask, and the focus is picked: back to the
    // Recap, not through Priorities a second time.
    const ahead =
      from === 'warm-residents' && residentsAt === 'ask' && focusSaved
        ? 'warm-recap'
        : steps[steps.indexOf(from) + 1]
    if (!ahead) return
    const next = landing(ahead)
    trackServeOnboarding(WARM_WELCOME_EVENTS[from].completed, {
      electedOfficeId: office.id,
      ...properties,
    })
    if (next === 'warm-residents') setResidentsAt('open')
    if (next === 'warm-priorities') setPrioritiesAt('open')
    setStep(next)
    // The checkpoint is saved behind the move, so it never holds the motion.
    checkpoint(next)
  }

  // A date the official gives is saved, so their Meeting Briefing follows
  // it, and confirming one they gave on an earlier visit keeps it. Confirming
  // the date we found, or not knowing yet, clears one saved earlier.
  const [statedNow, setStated] = useState<boolean | null>(null)
  const stated = statedNow ?? statedEarlier
  const answerMeeting = async (next: MeetingAnswer): Promise<boolean> => {
    setSaving(true)
    try {
      if (next.meeting?.source === 'picked') {
        if (next.kind === 'corrected' || !stated) {
          await clientRequest('PUT /v1/meetings/first-meeting', {
            meetingDate: toDayString(next.meeting.day),
            meetingTime: toTimeString(next.meeting.startMinutes),
          })
        }
        setStated(true)
      } else if (stated) {
        await clientRequest('DELETE /v1/meetings/first-meeting', {})
        setStated(false)
      }
      setAnswer(next)
      return true
    } catch (err) {
      reportClientError(err, { context: 'serveWarmWelcome.firstMeeting' })
      errorSnackbar(WARM_WELCOME_COPY.meeting.saveFailed)
      return false
    } finally {
      setSaving(false)
    }
  }

  const remind = (): void => {
    clientRequest('PUT /v1/elected-office/:id', {
      id: office.id,
      briefingTextReminder: true,
    }).catch((err: Error) =>
      reportClientError(err, { context: 'serveWarmWelcome.reminder' }),
    )
  }

  const setUpPanel = async (setup: PanelSetup): Promise<boolean> => {
    setSaving(true)
    try {
      const approval = {
        inviteMessage: composeInvite(setup.chunk),
        consentVersion: PANEL_CONSENT_VERSION,
        firstSendDate: toDayString(setup.firstSend),
      }
      const reachable = canSendOn(setup.firstSend, today, PANEL_MAX_DAYS_OUT)
      await (reachable
        ? clientRequest('POST /v1/contacts/civic-panel/managed', approval)
        : clientRequest('PUT /v1/contacts/civic-panel/managed/plan', approval))
      setPlannedNow(!reachable)
      setSetUpDay(setup.firstSend)
      return true
    } catch (err) {
      reportClientError(err, { context: 'serveWarmWelcome.civicPanel' })
      errorSnackbar(WARM_WELCOME_COPY.residents.setUpFailed)
      return false
    } finally {
      setSaving(false)
    }
  }

  // What is saved and sent is what was on screen: a card shown without its
  // facts is not among `ratedKeys`, and its two values go out as null.
  const saveFocus = async (): Promise<void> => {
    const card = cards?.find((each) => each.key === picked)
    if (!cards || !card || saving) return
    setSaving(true)
    try {
      const { data: saved } = await clientRequest(
        'PUT /v1/priorities/onboarding/focus',
        {
          shownKeys: cards.map((each) => each.key),
          ratedKeys: cards.filter(isRated).map((each) => each.key),
          focusKey: card.key,
        },
      )
      setSavedNow({
        line: saved.recapLine,
        phrase: focusPhrase(saved.recapLine, [saved.title, card.title]),
      })
      advance('warm-priorities', {
        shown: cards.length,
        kind: focus?.kind ?? null,
        focusKind: card.kind,
        residentInterest: card.residentInterest,
        firstWin: card.firstWin,
      })
    } catch (err) {
      reportClientError(err, { context: 'serveWarmWelcome.focus' })
      errorSnackbar(WARM_WELCOME_COPY.priorities.saveFailed)
    } finally {
      setSaving(false)
    }
  }

  // Done is the completion save: it makes the office live, which starts
  // Meeting Briefings and the full community issues run. The welcome has no
  // term step and never sets a term; the dashboard asks them to confirm it.
  // No pledge was shown, so pledgedAt is left as it is.
  //
  // The fade starts on the press and the save runs under it. Home is loaded
  // directly, with the office's organization selected here, so no page shows
  // in between: the browser keeps this one, by then empty, on screen until
  // home paints.
  const finish = async (): Promise<void> => {
    setSaving(true)
    const still = prefersReducedMotion()
    if (!still) setExiting(true)
    const faded = new Promise<void>((resolve) => {
      setTimeout(resolve, still ? 0 : END_MS)
    })
    try {
      await clientRequest('PUT /v1/elected-office/:id', {
        id: office.id,
        party,
        onboardingCompletedAt: new Date().toISOString(),
        onboardingStep: 'warm-recap',
      })
      await trackServeOnboarding(WARM_WELCOME_EVENTS['warm-recap'].completed, {
        electedOfficeId: office.id,
      })
      await trackServeOnboarding(SERVE_ONBOARDING_EVENTS.Completed, {
        electedOfficeId: office.id,
        flow: 'warm_welcome',
      })
      setCookie(ORG_SLUG_COOKIE, `eo-${office.id}`)
      await faded
      window.location.href = '/dashboard/chief-of-staff'
    } catch (err) {
      setExiting(false)
      reportClientError(err, { context: 'serveWarmWelcome.finish' })
      errorSnackbar(WARM_WELCOME_COPY.recap.saveFailed)
      setSaving(false)
    }
  }

  if (!start || !step) return <WelcomeWait />

  const notice: ReactNode = isImpersonating ? (
    <Alert variant="info" icon={<InfoIcon />}>
      <AlertDescription>
        Impersonation mode: leave this without finishing it. It won&apos;t
        change the account, and they&apos;ll still see it next time.
      </AlertDescription>
      <AlertAction>
        <Button
          type="button"
          variant="alertFilled"
          size="small"
          onClick={() => {
            dismissElectionResult()
            router.push('/dashboard')
          }}
        >
          Dismiss
        </Button>
      </AlertAction>
    </Alert>
  ) : null

  const copy = WARM_WELCOME_COPY.recap
  const pickedCard = options.find((each) => each.key === picked)
  // What the ask names is the pick as it was saved, so a rating that lands
  // while they read does not rewrite the sentence.
  const askFocus = !pickedCard
    ? null
    : savedNow
      ? savedNow.phrase
      : focus?.saved
        ? focusPhrase(focus.saved.recapLine, [
            focus.saved.title,
            pickedCard.title,
          ])
        : null
  const recapRows: RecapRow[] = [
    meeting
      ? { key: 'meeting', icon: 'file', line: copy.briefing(meeting) }
      : { key: 'meeting', icon: 'calendar', line: copy.noMeeting },
    pickedCard
      ? {
          key: 'focus',
          icon: 'flag',
          line: copy.focus(
            savedNow?.line ?? pickedCard.recapLine ?? pickedCard.title,
          ),
        }
      : { key: 'focus', icon: 'spark', line: copy.serve },
    ...(offer
      ? [
          panelDay
            ? ({
                key: 'panel',
                icon: 'ear',
                line: copy.panelOn(
                  sendDayLong(panelDay),
                  readyWeekLabel(panelDay),
                ),
              } satisfies RecapRow)
            : ({
                key: 'panel',
                icon: 'ear',
                line: copy.panelAsk,
                onOpen: () => {
                  setResidentsAt('ask')
                  setStep('warm-residents')
                },
              } satisfies RecapRow),
        ]
      : []),
  ]

  return (
    <WarmWelcomeShell
      steps={steps}
      step={step}
      onGoTo={(id) => {
        if (id === 'warm-residents') setResidentsAt('see')
        if (id === 'warm-priorities') setPrioritiesAt('see')
        setStep(id)
      }}
      notice={notice}
      exiting={exiting}
    >
      {(id) => {
        if (id === 'warm-won') {
          return (
            <WonStep
              firstName={firstName}
              place={place}
              votes={start.votes}
              population={start.population}
              onNext={() =>
                advance('warm-won', {
                  hasPopulation: start.population !== null,
                  hasVotes: start.votes !== null,
                })
              }
            />
          )
        }
        if (id === 'warm-meeting' && found) {
          return (
            <MeetingStep
              found={found}
              words={words}
              town={place}
              saving={saving}
              onAnswer={answerMeeting}
              onNext={(calendar: CalendarId | null) =>
                advance('warm-meeting', {
                  meetingAnswer: answer?.kind ?? null,
                  calendar,
                })
              }
            />
          )
        }
        if (id === 'warm-briefing' && meeting) {
          return (
            <BriefingStep
              meeting={meeting}
              name={fullName}
              onRemind={remind}
              onNext={(reminder) =>
                advance('warm-briefing', { textReminder: reminder })
              }
            />
          )
        }
        if (id === 'warm-residents') {
          return (
            <ResidentsStep
              voices={voices}
              syntheticCount={syntheticCount}
              place={place}
              offer={offer}
              panelDay={panelDay}
              startAt={
                residentsFirst && residentsAt === 'open' ? 'see' : residentsAt
              }
              focus={askFocus}
              inviteChunk={(elect) =>
                inviteChunk({
                  name: fullName,
                  title: officeTitle,
                  place,
                  elect,
                })
              }
              swornIn={swornIn}
              saving={saving}
              onSetUp={setUpPanel}
              onNext={({ panel, sawComments, edited, choice }) =>
                advance('warm-residents', {
                  civicPanel:
                    panel === 'set_up' && plannedNow ? 'planned' : panel,
                  sawComments,
                  editedInvite: edited,
                  firstSendChoice: choice,
                })
              }
            />
          )
        }
        if (id === 'warm-priorities') {
          return (
            <PrioritiesStep
              cards={cards}
              tease={residentsFirst && prioritiesAt === 'open'}
              kind={focus?.kind ?? 'community'}
              place={place}
              words={words}
              saving={saving}
              picked={picked}
              onPick={setPickedKey}
              onNext={() => void saveFocus()}
            />
          )
        }
        if (id === 'warm-recap') {
          return (
            <RecapStep
              firstName={firstName}
              rows={recapRows}
              saving={saving}
              onDone={() => void finish()}
            />
          )
        }
        return null
      }}
    </WarmWelcomeShell>
  )
}

// Opens the warm welcome for someone who just won, and the stepper
// onboarding (`fallback`) for every other office. With serve-warm-welcome
// off it is the stepper for everyone, and the office is not even read here,
// so the flag is settled before either shows.
//
// `opensWelcome` is the page's own read of the same rule, made on the server
// before anything is sent. It only picks what the wait looks like: the
// welcome's background for a winner, so no spinner comes before the welcome,
// and the spinner for everyone the stepper is for.
export const WarmWelcomeGate = ({
  fallback,
  opensWelcome = false,
}: {
  fallback: ReactNode
  opensWelcome?: boolean
}): React.JSX.Element => {
  const flag = useServeWarmWelcomeFlag()
  const { data, isPending } = useQuery({
    ...warmWelcomeOfficeQueryOptions,
    enabled: flag.enabled,
  })
  const stepper = flag.ready && (!flag.enabled || (!isPending && !data))
  useEffect(() => {
    // An "I won" that ends on the stepper after all still has the welcome's
    // background over the screen.
    if (stepper) hideWelcomeBackdrop()
  }, [stepper])
  const wait = opensWelcome ? <WelcomeWait /> : <Loading />
  if (!flag.ready) return wait
  if (!flag.enabled) return <>{fallback}</>
  if (isPending) return wait
  if (!data) return <>{fallback}</>
  return <WarmWelcomeFlow data={data} />
}
