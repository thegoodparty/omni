'use client'

import { useEffect, useMemo, useState } from 'react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { LuTrophy } from 'react-icons/lu'
import { ClockIcon, HeartIcon } from '@styleguide/components/ui/icons'
import { IS_PREVIEW } from 'appEnv'
import { FeatureFlagsContext } from '@shared/experiments/FeatureFlagsProvider'
import { OrganizationProvider } from '@shared/organization-picker'
import { UserContext, type UserContextValue } from '@shared/user/UserProvider'
import { SnackbarProvider } from '@shared/utils/Snackbar'
import DashboardLayout from '../../dashboard/shared/DashboardLayout'
import DashboardContent from '../../dashboard/chief-of-staff/components/DashboardContent'
import { ElectionResultHeader } from '../../dashboard/election-result/components/ElectionResultHeader'
import ResultOptionButton from '../../dashboard/election-result/components/ResultOptionButton'
import {
  ASK_COPY,
  electionDayLabel,
} from '../../dashboard/election-result/electionResultCopy'
import { WarmWelcomeGate } from '../../serve/onboarding/warmWelcome/WarmWelcomeFlow'
import { showWelcomeBackdrop } from '../../serve/onboarding/warmWelcome/welcomeBackdrop'
import Deck, { DECK_AFTER_DEMO } from './Deck'
import {
  CAMPAIGN_ORG,
  DEMO_USER,
  ELECTION_DATE,
  installDemoApi,
  OFFICE_ORG,
  POSITION_NAME,
  seedDemoHome,
} from './demoApi'

// Local demo only: the Win to Serve experience from "Did you win?" to the
// Chief of Staff home, on sample data. The screens are the real ones. It
// opens on the slides; the right arrow on the home brings up the last one.
// ?start=ask, welcome or home skips the slides and opens partway through,
// and ?start=summary opens on the slide that follows the demo.
// It also runs on a pull request's preview build, so it can be shared by
// link. It is never meant to merge.

const DEMO_ON = process.env.NODE_ENV === 'development' || IS_PREVIEW

if (DEMO_ON) installDemoApi()

type Stage = 'ask' | 'welcome' | 'home'

const FLAGS_ON = ['serve-warm-welcome', 'serve-citizen-panels']

const FLAGS: React.ContextType<typeof FeatureFlagsContext> = {
  ready: true,
  failed: false,
  variant: (key) => ({ value: FLAGS_ON.includes(key) ? 'on' : 'off' }),
  all: () => Object.fromEntries(FLAGS_ON.map((key) => [key, { value: 'on' }])),
  exposure: () => undefined,
  refresh: async () => undefined,
  clear: () => undefined,
}

const USER: UserContextValue = [DEMO_USER, () => undefined, false]

const ANSWERS = [
  {
    key: 'won',
    label: ASK_COPY.won,
    icon: <LuTrophy size={24} className="text-primary" />,
  },
  {
    key: 'lost',
    label: ASK_COPY.lost,
    icon: <HeartIcon size={24} className="text-muted-foreground" />,
  },
  {
    key: 'not-final',
    label: ASK_COPY.notFinal,
    icon: <ClockIcon size={24} className="text-muted-foreground" />,
  },
]

// The election result page's question, drawn with its own parts and copy.
const Ask = ({ onWon }: { onWon: () => void }): React.JSX.Element => {
  const [picked, setPicked] = useState<string | null>(null)
  return (
    <div className="min-h-screen bg-white md:bg-muted">
      <div className="flex flex-col">
        <ElectionResultHeader onClose={() => undefined} />
        <main className="flex-1 pb-24 md:pb-0">
          <section className="mx-auto max-w-screen-md bg-white p-4 sm:p-8 md:mt-12 md:rounded-xl md:border md:border-slate-200 lg:p-16">
            <div className="flex flex-col items-center md:justify-center">
              <div className="mx-auto max-w-[450px] pt-4 pb-4">
                <h1
                  id="election-results-heading"
                  className="w-full text-left text-2xl font-semibold md:text-center md:text-4xl"
                >
                  {ASK_COPY.title(POSITION_NAME)}
                </h1>
                <p className="mt-3 w-full text-left text-lg font-normal text-muted-foreground md:text-center">
                  {ASK_COPY.description(electionDayLabel(ELECTION_DATE))}
                </p>
                <div
                  className="mt-8 flex flex-col gap-3"
                  role="radiogroup"
                  aria-labelledby="election-results-heading"
                >
                  {ANSWERS.map((option) => (
                    <ResultOptionButton
                      key={option.key}
                      option={option}
                      selected={picked === option.key}
                      submitting={picked !== null}
                      quiet
                      onSelect={(key) => {
                        if (key !== 'won') return
                        setPicked(key)
                        showWelcomeBackdrop()
                        onWon()
                      }}
                    />
                  ))}
                </div>
              </div>
            </div>
          </section>
        </main>
      </div>
    </div>
  )
}

interface NavigateEventLike extends Event {
  destination: { url: string }
}

interface Start {
  stage: Stage
  deckOpen: boolean
  deckAt: number
}

const startOf = (): Start => {
  const start = new URLSearchParams(window.location.search).get('start')
  if (start === 'summary') {
    return { stage: 'home', deckOpen: true, deckAt: DECK_AFTER_DEMO }
  }
  if (start === 'ask' || start === 'welcome' || start === 'home') {
    return { stage: start, deckOpen: false, deckAt: DECK_AFTER_DEMO }
  }
  return { stage: 'ask', deckOpen: true, deckAt: 0 }
}

const isTyping = (target: EventTarget | null): boolean =>
  target instanceof HTMLElement &&
  (target.isContentEditable ||
    ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName))

const DevWinToServe = (): React.JSX.Element | null => {
  const [stage, setStage] = useState<Stage | null>(null)
  const [deckOpen, setDeckOpen] = useState(false)
  const [deckAt, setDeckAt] = useState(0)
  const client = useMemo(
    () =>
      new QueryClient({
        defaultOptions: { queries: { retry: false } },
      }),
    [],
  )

  useEffect(() => {
    const start = startOf()
    if (start.stage === 'home') seedDemoHome()
    setDeckAt(start.deckAt)
    setDeckOpen(start.deckOpen)
    setStage(start.stage)
  }, [])

  // After the demo, the right arrow on the home brings up Summing Up.
  useEffect(() => {
    if (stage !== 'home' || deckOpen) return
    const onKey = (event: KeyboardEvent): void => {
      if (event.key !== 'ArrowRight' && event.key !== 'PageDown') return
      if (isTyping(event.target)) return
      event.preventDefault()
      setDeckOpen(true)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [stage, deckOpen])

  // Done sends the browser to the real Chief of Staff page. The demo stops
  // that page load and shows the home here instead.
  useEffect(() => {
    const navigation = (window as typeof window & { navigation?: EventTarget })
      .navigation
    if (!navigation) return
    const onNavigate = (event: Event): void => {
      const { pathname } = new URL((event as NavigateEventLike).destination.url)
      if (pathname.startsWith('/dev/win-to-serve')) return
      if (!event.cancelable) return
      event.preventDefault()
      if (pathname.startsWith('/dashboard/chief-of-staff')) {
        client.clear()
        setStage('home')
      }
    }
    navigation.addEventListener('navigate', onNavigate)
    return () => navigation.removeEventListener('navigate', onNavigate)
  }, [client])

  // A link into the rest of the app would leave the demo for a page that
  // needs a session, so those clicks do nothing here.
  useEffect(() => {
    const onClick = (event: MouseEvent): void => {
      const link =
        event.target instanceof Element ? event.target.closest('a[href]') : null
      if (!link || link.hasAttribute('download')) return
      if (link.getAttribute('target') === '_blank') return
      const url = new URL(link.getAttribute('href') ?? '', window.location.href)
      if (url.origin !== window.location.origin) return
      if (url.pathname.startsWith('/dev/win-to-serve')) return
      event.preventDefault()
      event.stopPropagation()
    }
    document.addEventListener('click', onClick, true)
    return () => document.removeEventListener('click', onClick, true)
  }, [])

  if (!DEMO_ON) {
    return <p className="p-8">Not available in production.</p>
  }
  if (!stage) return null

  return (
    <QueryClientProvider client={client}>
      {/* Hides the Next.js dev badge, which sits over the welcome's Back. */}
      <style>{'nextjs-portal { display: none; }'}</style>
      <Deck
        open={deckOpen}
        startAt={deckAt}
        onDemo={() => setDeckOpen(false)}
      />
      <UserContext.Provider value={USER}>
        <FeatureFlagsContext.Provider value={FLAGS}>
          <OrganizationProvider
            key={stage === 'ask' ? 'campaign' : 'office'}
            initialOrganizations={[CAMPAIGN_ORG, OFFICE_ORG]}
            initialSlug={stage === 'ask' ? CAMPAIGN_ORG.slug : OFFICE_ORG.slug}
          >
            <SnackbarProvider>
              <div className="contents" inert={deckOpen}>
                {stage === 'ask' && (
                  <Ask
                    onWon={() =>
                      window.setTimeout(() => setStage('welcome'), 900)
                    }
                  />
                )}
                {stage === 'welcome' && (
                  <WarmWelcomeGate fallback={null} opensWelcome />
                )}
                {stage === 'home' && (
                  <DashboardLayout
                    pathname="/dashboard/chief-of-staff"
                    showAlert={false}
                    wrapperClassName="!p-0"
                    navHeader={{ icon: 'sparkles', label: 'Chief of Staff' }}
                  >
                    <DashboardContent />
                  </DashboardLayout>
                )}
              </div>
            </SnackbarProvider>
          </OrganizationProvider>
        </FeatureFlagsContext.Provider>
      </UserContext.Provider>
    </QueryClientProvider>
  )
}

export default DevWinToServe
