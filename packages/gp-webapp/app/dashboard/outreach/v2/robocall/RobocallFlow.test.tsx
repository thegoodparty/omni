import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react'
import type { Editor } from '@tiptap/react'
import userEvent from '@testing-library/user-event'
import { addDays, format } from 'date-fns'
import type {
  OutreachDetail,
  RobocallAuthorizeStatus,
  RobocallScriptDraftRequest,
} from '@goodparty_org/contracts'
import { ROBOCALL_SCRIPT_MAX_LENGTH } from '@goodparty_org/contracts'
import { http, HttpResponse } from 'msw'
import { render, testQueryClient } from 'helpers/test-utils/render'
import { outreachAudienceListsKey } from '../audience/useOutreachAudience'
import { api, mswServer } from 'helpers/test-utils/api-mocking'
import { EVENTS, trackEvent } from 'helpers/analyticsHelper'
import { RobocallFlow } from './RobocallFlow'
import type { OutreachGateState } from '../gate/useOutreachGate'
import { gateRef } from '../gate/testing/mockReactiveGate'

// The script field is a TokenField: its text lives in the editor TipTap
// hangs on the textbox, not in a `value`.
const scriptEditor = () =>
  (
    screen.getByRole('textbox', { name: 'Robocall script' }) as HTMLElement & {
      editor: Editor
    }
  ).editor
const scriptText = () => scriptEditor().getText({ blockSeparator: '\n' })

// The gate's own flag/membership plumbing has its own tests; here the flow's
// wiring is what's under test, so the hook is driven directly through the
// shared reactive stand-in (see mockReactiveGate for why it is a module
// singleton rather than a hoisted ref).
// The disclosure names the candidate until a committee is recorded, so
// the campaign carries a name. No state: the schedule cases read
// the time zone off its absence.
const campaignMock = {
  ownerName: 'Sarah Chen',
  positionName: 'City Council',
  details: {},
}
vi.mock('@shared/hooks/useCampaign', () => ({
  useCampaign: () => [campaignMock],
}))
vi.mock('@shared/hooks/useUser', () => ({
  useUser: () => [{ firstName: 'Sarah', lastName: 'Chen' }],
}))

vi.mock('../gate/useOutreachGate', async () => {
  const { useMockOutreachGate } =
    await import('../gate/testing/mockReactiveGate')
  return { useOutreachGate: useMockOutreachGate }
})

// Per-campaign pricing flag: off keeps the gate exactly as it was.
const planFlagRef = vi.hoisted(() => ({ enabled: false }))
vi.mock('@shared/experiments/winPerCampaignPricingFlag', () => ({
  useWinPerCampaignPricingFlag: () => ({
    ready: true,
    enabled: planFlagRef.enabled,
  }),
}))

// Both mount real Stripe / filing surfaces; the flow only owns whether they
// are on screen.
vi.mock('app/dashboard/pro-upgrade/components/ProUpgradeFlow', () => ({
  // The completion is the candidate's Continue on the upgrade's success
  // screen — the one press the gate's own latch exists to keep reachable —
  // so the stand-in exposes it as a button. `onExit` is the wizard's own way
  // out, which is also what Back on its FIRST step calls.
  default: ({
    onComplete,
    onExit,
  }: {
    onComplete: () => void
    onExit: () => void
  }) => (
    <div data-testid="pro-upgrade-flow">
      <button type="button" onClick={onComplete}>
        Finish upgrade
      </button>
      <button type="button" onClick={onExit}>
        Finish later
      </button>
    </div>
  ),
}))
vi.mock(
  'app/dashboard/campaign-verification/components/CampaignVerificationSteps',
  () => ({ default: () => <div data-testid="campaign-verification" /> }),
)

vi.mock('helpers/analyticsHelper', async (importOriginal) => ({
  ...(await importOriginal<typeof import('helpers/analyticsHelper')>()),
  trackEvent: vi.fn(),
}))

// PaymentPortalButton (the reused billing-portal affordance in the pay step)
// reads useSnackbar, which throws outside a SnackbarProvider — the minimal test
// render has none. A no-op stand-in keeps the real button so the portal-session
// call still fires and can be asserted.
vi.mock('helpers/useSnackbar', () => ({
  useSnackbar: () => ({
    errorSnackbar: vi.fn(),
    successSnackbar: vi.fn(),
    displaySnackbar: vi.fn(),
  }),
}))

// MediaRecorder / getUserMedia don't exist in jsdom, so replace the recorder
// hook with a light stateful fake that transitions the same idle -> recording
// -> preview -> saved states the UI keys off, without touching the DOM media
// APIs. Same tactic as the Calendar stub below.
vi.mock('./useRobocallRecorder', async () => {
  const { useState, useCallback } = await import('react')
  const clip = {
    blob: new Blob(['x'], { type: 'audio/webm' }),
    url: 'blob:mock',
    durationSec: 5,
  }
  return {
    useRobocallRecorder: () => {
      const [status, setStatus] = useState('idle')
      const [recording, setRecording] = useState<typeof clip | null>(null)
      // Stable identities: RobocallFlow's open-effect lists `reset` as a
      // dependency, so a fresh function each render would re-fire it every
      // render and blow the update-depth limit.
      const start = useCallback(() => setStatus('recording'), [])
      const stop = useCallback(() => {
        setRecording(clip)
        setStatus('preview')
      }, [])
      const discard = useCallback(() => {
        setRecording(null)
        setStatus('idle')
      }, [])
      const save = useCallback(() => setStatus('saved'), [])
      const reset = useCallback(() => {
        setRecording(null)
        setStatus('idle')
      }, [])
      return {
        status,
        elapsedSec: 0,
        recording,
        error: null,
        start,
        stop,
        discard,
        save,
        uploadFile: stop,
        reset,
      }
    },
  }
})

// useListWizardCount (reached only in the builder) reads the active org slug.
let mockFreeOffer: {
  offer: {
    eligible: true
    variant: 'freeOfferElectionEveRobocall'
    count: number
    coveredCalls: number
  } | null
} = { offer: null }
vi.mock('app/dashboard/shared/robocallFreeOffer/useRobocallFreeOffer', () => ({
  useRobocallFreeOffer: () => mockFreeOffer,
}))

vi.mock('@shared/organization-picker', () => ({
  useOrganization: () => ({ slug: 'test-org' }),
}))

// react-day-picker is impractical to drive in jsdom (same call the repo's
// ElectionResultPage test makes), so stub the styleguide Calendar to buttons
// that fire onSelect with a valid-future or too-soon date.
vi.mock('@styleguide/components/ui/calendar', async (importOriginal) => {
  const actual =
    await importOriginal<typeof import('@styleguide/components/ui/calendar')>()
  return {
    ...actual,
    Calendar: ({ onSelect }: { onSelect: (day?: Date) => void }) => (
      <div>
        <button
          type="button"
          onClick={() => onSelect(new Date(Date.now() + 60 * 86_400_000))}
        >
          mock-pick-future
        </button>
        <button
          type="button"
          onClick={() => onSelect(new Date(Date.now() - 10 * 86_400_000))}
        >
          mock-pick-past
        </button>
        <button
          type="button"
          onClick={() => onSelect(new Date(Date.now() + 90 * 86_400_000))}
        >
          mock-pick-too-far
        </button>
      </div>
    ),
  }
})

// The CRM wizard's dumb steps have their own tests; stub them to light
// stand-ins so this test can drive RobocallFlow's builder path without
// coupling to the wizard's pill/label internals.
vi.mock('app/dashboard/contacts/crm/wizard/VoterFileStep', () => ({
  default: ({
    onSupportStatusChange,
  }: {
    onSupportStatusChange: (v: string[]) => void
  }) => (
    <button type="button" onClick={() => onSupportStatusChange(['supporter'])}>
      mock-add-filter
    </button>
  ),
}))
vi.mock('app/dashboard/contacts/crm/wizard/NameStep', () => ({
  default: ({
    name,
    onNameChange,
  }: {
    name: string
    onNameChange: (n: string) => void
  }) => (
    <input
      aria-label="mock list name"
      value={name}
      onChange={(e) => onNameChange(e.target.value)}
    />
  ),
}))

// The pay step mounts a Stripe SetupIntent Payment Element and confirms it.
// jsdom has no Stripe SDK, so stub the classic Elements library: Elements is a
// passthrough, PaymentElement a marker, and useStripe hands back a confirmSetup
// spy the tests drive. loadStripe is neutered so module load makes no network
// call. Mirrors the pro-upgrade PaymentStep test's Stripe stubbing.
const { confirmSetupMock } = vi.hoisted(() => ({ confirmSetupMock: vi.fn() }))

vi.mock('@stripe/stripe-js/pure', () => ({
  loadStripe: vi.fn(() => Promise.resolve(null)),
}))

vi.mock('@stripe/react-stripe-js', () => ({
  // Surface the clientSecret it mounts against so a test can assert the pay
  // step remounts on a FRESH SetupIntent after a decline.
  Elements: ({
    children,
    options,
  }: {
    children: React.ReactNode
    options?: { clientSecret?: string }
  }) => (
    <div
      data-testid="stripe-elements"
      data-client-secret={options?.clientSecret}
    >
      {children}
    </div>
  ),
  PaymentElement: () => <div data-testid="payment-element" />,
  useStripe: () => ({ confirmSetup: confirmSetupMock }),
  useElements: () => ({}),
}))

const mockCreateDraft = (
  amountInCents = 560,
  outreachId = 42,
  billableCount = 80,
  numberFeeInCents = 200,
) =>
  api.mock('POST /v1/outreach/robocall', {
    status: 200,
    data: {
      outreachId,
      billableCount,
      amountInCents,
      numberFeeInCents,
      promoCode: null,
      promoDiscountInCents: 0,
      amountDueInCents: amountInCents,
      coversTotal: false,
    },
  })

const mockSaveCardIntent = () =>
  api.mock('POST /v1/outreach/robocall/save-card-intent', {
    status: 200,
    data: { clientSecret: 'seti_test_secret', customerId: 'cus_test_123' },
  })

const mockAuthorize = (
  status: RobocallAuthorizeStatus,
  authorizedAmountInCents: number | null,
  settleState: string,
) =>
  api.mock('POST /v1/outreach/robocall/:outreachId/authorize', {
    status: 200,
    data: {
      status,
      settleState,
      authorizedAmountInCents,
      promoDiscountInCents: null,
    },
  })

const mockSavedLists = () =>
  api.mock('GET /v1/voters/voter-file/filters', {
    status: 200,
    data: [
      { id: 1, name: 'Renters in 98103' },
      { id: 2, name: 'All registered voters' },
    ],
  })

// robocall reads the landline count off reachability.robocall.
const mockListDetail = (robocall: number | null) =>
  api.mock('GET /v1/contacts/list-detail', {
    status: 200,
    data: {
      demographics: { people: 1000, avgAge: null, avgIncome: null },
      reachability: {
        sms: 500,
        robocall,
        phoneBanking: robocall,
        doorKnocking: 700,
        email: 0,
        polls: 500,
      },
      outreachHistory: [],
    },
  })

const mockBuilderCount = (count: number) =>
  api.mock('POST /v1/contacts/count', { status: 200, data: { count } })

const mockCreateList = () =>
  api.mock('POST /v1/voters/voter-file/filter', {
    status: 200,
    data: { id: 99, name: 'My landline list' },
  })

const mockCreateListError = () =>
  api.mock('POST /v1/voters/voter-file/filter', {
    status: 500,
    data: { message: 'boom' },
  })

const mockDraft = (
  draft = 'Hi, this is Alex, and I am running for City Council.',
) =>
  api.mock('POST /v1/outreach/robocall/draft', {
    status: 200,
    data: { draft },
  })

const mockDraftError = () =>
  api.mock('POST /v1/outreach/robocall/draft', {
    status: 500,
    data: { message: 'boom' },
  })

// Entering compose rents a caller-ID number (the candidate reads it aloud);
// the draft fires only after the rent resolves.
const mockRentNumber = (phoneNumber = '+12025550147') =>
  api.mock('POST /v1/outreach/robocall/number', {
    status: 200,
    data: { phoneNumber, region: 'DC' },
  })

const mockRentNumberError = () =>
  api.mock('POST /v1/outreach/robocall/number', {
    status: 500,
    data: { message: 'boom' },
  })

// The compliance check fires once a recording is saved (uploaded). Default to
// a pass so the record-and-continue tests advance; override per test.
const mockCompliance = (passed = true, issues: string[] = []) =>
  api.mock('POST /v1/outreach/robocall/compliance', {
    status: 200,
    data: {
      passed,
      checks: {
        hasSelfIdentification: passed,
        hasOrganization: passed,
        hasCallbackNumber: passed,
      },
      transcript: 'Hi, this is Alex...',
      issues,
    },
  })

// The real endpoint returns 502 on a transcription/LLM failure; the UI just
// branches on isError, and 502 isn't in the typed mocker's status union, so a
// 500 stands in to drive the same error state.
const mockComplianceError = () =>
  api.mock('POST /v1/outreach/robocall/compliance', {
    status: 500,
    data: { message: 'transcription failed' },
  })

// Purpose -> audience -> schedule, then set a valid date+time and Continue into
// compose WITHOUT pre-mocking a successful draft, so the caller controls
// whether the on-entry draft succeeds or fails.
const gotoComposeRaw = async (purposeLabel = 'Persuade likely voters') => {
  await gotoSchedule(purposeLabel)
  await user.click(screen.getByText('Pick a date'))
  await user.click(await screen.findByText('mock-pick-future'))
  await user.click(screen.getByRole('combobox', { name: /Send time/ }))
  await user.click(await screen.findByRole('option', { name: '10:00 AM' }))
  await user.click(screen.getByRole('button', { name: 'Continue' }))
}

// Mocks the presign endpoint and stubs the direct S3 POST. `s3Ok` controls
// whether the upload succeeds; non-S3 requests fall through to MSW.
// Restore any global.fetch spy (mockAudioUpload) so it doesn't leak a
// neutered fetch into later tests.
afterEach(() => {
  vi.restoreAllMocks()
  vi.useRealTimers()
})

// No test here is about hover, and the pointer move user-event makes before
// every click fires a round of hover events (and re-renders) for nothing.
let user: ReturnType<typeof userEvent.setup>
beforeEach(() => {
  planFlagRef.enabled = false
  user = userEvent.setup({ skipHover: true })
})

// useListWizardCount debounces the builder count by 600ms. A fake clock that
// still ticks lets the builder tests skip that wait instead of sitting it out.
const useBuilderClock = () => {
  vi.useFakeTimers({ shouldAdvanceTime: true })
  user = userEvent.setup({
    skipHover: true,
    advanceTimers: vi.advanceTimersByTime,
  })
}
const skipCountDebounce = () => act(() => vi.advanceTimersByTimeAsync(600))

const mockAudioUpload = (s3Ok = true) => {
  api.mock('POST /v1/outreach/robocall/audio/presign', {
    status: 200,
    data: {
      url: 'https://s3.example/robocall-audio-dev',
      fields: { key: 'k', 'Content-Type': 'audio/webm', policy: 'p' },
      key: 'robocall/42/clip.webm',
      expiresIn: 600,
    },
  })
  const realFetch = global.fetch
  vi.spyOn(global, 'fetch').mockImplementation((input, init) => {
    const url = input instanceof Request ? input.url : input.toString()
    if (url.includes('s3.example')) {
      return Promise.resolve(new Response(null, { status: s3Ok ? 204 : 500 }))
    }
    return realFetch(input, init)
  })
}

const gotoAudience = async (
  purposeLabel = 'Persuade likely voters',
  onClose: () => void = vi.fn(),
) => {
  render(<RobocallFlow source="outreach_page" open onClose={onClose} />)
  fireEvent.click(screen.getByText(purposeLabel))
}

// Purpose -> audience -> pick a saved list -> Continue, landing on the schedule
// ("When") step.
const gotoSchedule = async (
  purposeLabel = 'Persuade likely voters',
  onClose: () => void = vi.fn(),
) => {
  mockSavedLists()
  mockListDetail(80)
  await gotoAudience(purposeLabel, onClose)
  await user.click(await screen.findByText('Choose a voter list'))
  await user.click(await screen.findByText('Renters in 98103'))
  await user.click(
    await screen.findByRole('button', { name: /Continue \(80\)/ }),
  )
  await screen.findByLabelText('Name')
}

// Schedule -> set a comfortably-future date + time -> Continue, landing on the
// compose ("What do you want to say?") step.
const gotoCompose = async (
  purposeLabel = 'Persuade likely voters',
  onClose: () => void = vi.fn(),
) => {
  mockDraft()
  await gotoSchedule(purposeLabel, onClose)
  await user.click(screen.getByText('Pick a date'))
  await user.click(await screen.findByText('mock-pick-future'))
  await user.click(screen.getByRole('combobox', { name: /Send time/ }))
  await user.click(await screen.findByRole('option', { name: '10:00 AM' }))
  const continueBtn = screen.getByRole('button', { name: 'Continue' })
  await waitFor(() => expect(continueBtn).toBeEnabled())
  await user.click(continueBtn)
  // Compose-step landing: keyed on the Intro body (unique to this step; the
  // "What do you want to say?" title also renders in the sheet's a11y title).
  await screen.findByText(/Read the script below into your microphone/)
}

// Compose -> record + save (passes compliance via the beforeEach mock) ->
// Continue, landing on the review ("Ready to send your robocall?") step.
const gotoReview = async (
  purposeLabel = 'Persuade likely voters',
  onClose: () => void = vi.fn(),
) => {
  await gotoCompose(purposeLabel, onClose)
  mockAudioUpload()
  await user.click(screen.getByRole('button', { name: 'Start recording' }))
  await user.click(screen.getByRole('button', { name: 'Stop recording' }))
  await user.click(screen.getByRole('button', { name: 'Save' }))
  const continueBtn = screen.getByRole('button', { name: 'Continue' })
  await waitFor(() => expect(continueBtn).toBeEnabled())
  await user.click(continueBtn)
  await screen.findByRole('button', { name: 'Continue to payment' })
}

// Review -> Continue to payment, landing on the pay step. The pay step fires
// create-draft + save-card-intent on entry, so the caller registers those
// (and the authorize) mocks before calling.
const enterPay = async () =>
  user.click(screen.getByRole('button', { name: 'Continue to payment' }))

describe('RobocallFlow', () => {
  // useElectedOffice fires on mount (no enable guard); 404 => not an elected
  // official (data null), exercising the hook's real 404->null branch.
  beforeEach(() => {
    campaignMock.ownerName = 'Sarah Chen'
    api.mock('GET /v1/elected-office/current', {
      status: 404,
      data: { message: 'No elected office' },
    })
    // Answered so it never reaches the network. Left unhandled it passes
    // through, fails, and retries on a ~1s backoff, re-rendering the builder
    // partway through a test. Precinct itself is covered by PrecinctFilter
    // and usePrecinctOptions.
    api.mock('GET /v1/contacts/precincts', {
      status: 200,
      data: { options: [], truncated: false },
    })
    mockRentNumber()
    mockCompliance()
    // A Pro flow saves its draft once the recording is in, and on Exit.
    api.mock('POST /v1/outreach/drafts', {
      status: 200,
      data: { id: 91 } as OutreachDetail,
    })
    api.mock('PUT /v1/outreach/drafts/:id', {
      status: 200,
      data: { id: 91 } as OutreachDetail,
    })
    // Reset call history + any queued once-implementations between tests, then
    // re-establish the default success.
    confirmSetupMock.mockReset()
    confirmSetupMock.mockResolvedValue({
      setupIntent: { payment_method: 'pm_test_123' },
    })
    gateRef.set({
      enabled: false,
      resolved: true,
      requirement: null,
      twoStep: false,
      membership: null,
      tcrCompliance: null,
    })
  })

  it('opens on the purpose step with the robocall purposes', () => {
    mockSavedLists()
    render(<RobocallFlow source="outreach_page" open onClose={vi.fn()} />)
    expect(screen.getByText('Introduce myself to voters')).toBeInTheDocument()
    expect(screen.getByText('Persuade likely voters')).toBeInTheDocument()
  })

  it('advances to the audience step when a purpose is selected', async () => {
    mockSavedLists()
    await gotoAudience()
    expect(
      screen.getByText(
        /Select a list or create a new one\. Lists include all voters with a landline\./,
      ),
    ).toBeInTheDocument()
    expect(
      screen.queryByText('Introduce myself to voters'),
    ).not.toBeInTheDocument()
  })

  it('returns to the purpose step on Back from the audience picker', async () => {
    mockSavedLists()
    await gotoAudience()
    fireEvent.click(screen.getByLabelText('Back'))
    expect(screen.getByText('Introduce myself to voters')).toBeInTheDocument()
  })

  it('shows the landline reachable count and advances on Continue', async () => {
    mockSavedLists()
    mockListDetail(80)
    await gotoAudience()

    await user.click(await screen.findByText('Choose a voter list'))
    await user.click(await screen.findByText('Renters in 98103'))

    // 80 landline-reachable voters * $0.045 = $3.60
    expect(
      await screen.findByText(/Reach 80 supporters with landlines for \$3\.60/),
    ).toBeInTheDocument()

    const continueBtn = await screen.findByRole('button', {
      name: /Continue \(80\)/,
    })
    await user.click(continueBtn)
    // Advancing lands on the schedule ("When") step, not the placeholder.
    expect(await screen.findByLabelText('Name')).toBeInTheDocument()
  })

  it('disables Continue while the reachable count is loading', async () => {
    mockSavedLists()
    // Hold list-detail open so reachabilityQuery stays fetching and the
    // reachableLoading guard's window actually occurs (synchronous mocks would
    // resolve before it could).
    let releaseListDetail!: () => void
    const gate = new Promise<void>((resolve) => {
      releaseListDetail = resolve
    })
    api.mock('GET /v1/contacts/list-detail', async () => {
      await gate
      return {
        status: 200,
        data: {
          demographics: { people: 1000, avgAge: null, avgIncome: null },
          reachability: {
            sms: 500,
            robocall: 80,
            phoneBanking: 80,
            doorKnocking: 700,
            email: 0,
            polls: 500,
          },
          outreachHistory: [],
        },
      }
    })
    await gotoAudience()

    await user.click(await screen.findByText('Choose a voter list'))
    await user.click(await screen.findByText('Renters in 98103'))

    // Mid-fetch: the spinner shows and Continue must stay disabled.
    expect(
      await screen.findByText('Counting reachable voters…'),
    ).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Continue' })).toBeDisabled()

    // Once it settles, the count appears and Continue enables.
    releaseListDetail()
    expect(
      await screen.findByRole('button', { name: /Continue \(80\)/ }),
    ).toBeEnabled()
  })

  it('treats a null landline count as unavailable, not zero', async () => {
    mockSavedLists()
    mockListDetail(null)
    await gotoAudience()

    await user.click(await screen.findByText('Choose a voter list'))
    await user.click(await screen.findByText('Renters in 98103'))

    expect(
      await screen.findByText("We couldn't count this list right now."),
    ).toBeInTheDocument()
    // Continue stays disabled when the count is unavailable.
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Continue' })).toBeDisabled(),
    )
  })

  it('enters the list builder from "Create a new list"', async () => {
    mockSavedLists()
    await gotoAudience()
    await user.click(await screen.findByText('Choose a voter list'))
    await user.click(await screen.findByText('Create a new list'))
    expect(screen.getByText('Build a voter list')).toBeInTheDocument()
  })

  // ENG-10948: the any-phone dialing hint is phone-banking-specific copy —
  // robocall dials landlines only and passes no filtersHint, so it must not
  // appear here.
  it('does not show the phone-banking any-phone-dialing hint', async () => {
    mockSavedLists()
    await gotoAudience()
    await user.click(await screen.findByText('Choose a voter list'))
    await user.click(await screen.findByText('Create a new list'))
    expect(screen.getByText('Build a voter list')).toBeInTheDocument()

    expect(
      screen.queryByText(/Phone banking calls whichever number/),
    ).not.toBeInTheDocument()
  })

  it('builds a list, creates it, and advances to the schedule step', async () => {
    useBuilderClock()
    mockSavedLists()
    mockBuilderCount(50)
    mockCreateList()
    await gotoAudience()
    await user.click(await screen.findByText('Choose a voter list'))
    await user.click(await screen.findByText('Create a new list'))

    // A selection makes the landline-overlaid builder count run; wait out the
    // debounce for the settled "Continue (50)".
    await user.click(screen.getByText('mock-add-filter'))
    await skipCountDebounce()
    await user.click(
      await screen.findByRole(
        'button',
        { name: /Continue \(50\)/ },
        { timeout: 3000 },
      ),
    )

    // Name step -> Create list -> POST /voter-file/filter -> schedule step.
    await user.type(screen.getByLabelText('mock list name'), 'My landline list')
    await user.click(screen.getByRole('button', { name: 'Create list' }))
    expect(await screen.findByLabelText('Name')).toBeInTheDocument()
  })

  it('surfaces an inline create error without advancing', async () => {
    useBuilderClock()
    mockSavedLists()
    mockBuilderCount(50)
    mockCreateListError()
    await gotoAudience()
    await user.click(await screen.findByText('Choose a voter list'))
    await user.click(await screen.findByText('Create a new list'))
    await user.click(screen.getByText('mock-add-filter'))
    await skipCountDebounce()
    await user.click(
      await screen.findByRole(
        'button',
        { name: /Continue \(50\)/ },
        { timeout: 3000 },
      ),
    )
    await user.type(screen.getByLabelText('mock list name'), 'My landline list')
    await user.click(screen.getByRole('button', { name: 'Create list' }))

    expect(
      await screen.findByText(/We couldn't create this list/),
    ).toBeInTheDocument()
    // Did NOT advance — still on the name step.
    expect(screen.getByLabelText('mock list name')).toBeInTheDocument()
    expect(screen.queryByText('More coming soon')).not.toBeInTheDocument()

    // Back to filters must not carry the stale create error (which belongs to
    // the name step and whose retry button lives there).
    await user.click(screen.getByLabelText('Back'))
    expect(screen.getByText('Build a voter list')).toBeInTheDocument()
    expect(
      screen.queryByText(/We couldn't create this list/),
    ).not.toBeInTheDocument()

    // …and the cleared error must not re-flash when re-entering the name step.
    await user.click(
      await screen.findByRole('button', { name: /Continue \(50\)/ }),
    )
    expect(screen.getByLabelText('mock list name')).toBeInTheDocument()
    expect(
      screen.queryByText(/We couldn't create this list/),
    ).not.toBeInTheDocument()
  })

  it('clears the builder and returns to the picker on Back from filters', async () => {
    mockSavedLists()
    await gotoAudience()
    await user.click(await screen.findByText('Choose a voter list'))
    await user.click(await screen.findByText('Create a new list'))
    expect(screen.getByText('Build a voter list')).toBeInTheDocument()

    await user.click(screen.getByLabelText('Back'))
    // resetBuilder returns to the picker (mode -> picker); re-opening shows a
    // fresh builder with no carried-over selection.
    expect(await screen.findByText('Choose a voter list')).toBeInTheDocument()
    expect(screen.queryByText('Build a voter list')).not.toBeInTheDocument()
  })

  it('steps Back from the name step to filters, keeping the builder', async () => {
    useBuilderClock()
    mockSavedLists()
    mockBuilderCount(50)
    await gotoAudience()
    await user.click(await screen.findByText('Choose a voter list'))
    await user.click(await screen.findByText('Create a new list'))
    await user.click(screen.getByText('mock-add-filter'))
    await skipCountDebounce()
    await user.click(
      await screen.findByRole(
        'button',
        { name: /Continue \(50\)/ },
        { timeout: 3000 },
      ),
    )
    // On the name step; Back returns to filters (not the picker), and the
    // built selection persists (count still shows).
    expect(screen.getByLabelText('mock list name')).toBeInTheDocument()
    await user.click(screen.getByLabelText('Back'))
    expect(screen.getByText('Build a voter list')).toBeInTheDocument()
    expect(
      await screen.findByRole('button', { name: /Continue \(50\)/ }),
    ).toBeInTheDocument()
  })

  it('discards the selected list when backing off the audience step', async () => {
    mockSavedLists()
    mockListDetail(80)
    await gotoAudience()

    // Pick a list so the selection is live (Continue enabled at 80).
    await user.click(await screen.findByText('Choose a voter list'))
    await user.click(await screen.findByText('Renters in 98103'))
    await screen.findByRole('button', { name: /Continue \(80\)/ })

    // Back to purpose discards the pick; re-entering audience is a fresh picker
    // with Continue disabled, not a resumed selection.
    fireEvent.click(screen.getByLabelText('Back'))
    expect(screen.getByText('Introduce myself to voters')).toBeInTheDocument()
    fireEvent.click(screen.getByText('Persuade likely voters'))

    expect(await screen.findByText('Choose a voter list')).toBeInTheDocument()
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Continue' })).toBeDisabled(),
    )
  })

  it('resets to the purpose step when reopened after cancelling mid-flow', async () => {
    mockSavedLists()
    const onClose = vi.fn()
    const { rerender } = render(
      <RobocallFlow source="outreach_page" open onClose={onClose} />,
    )

    // Advance off the purpose step so a resume would be observable.
    fireEvent.click(screen.getByText('Persuade likely voters'))
    expect(
      await screen.findByText(
        /Select a list or create a new one\. Lists include all voters with a landline\./,
      ),
    ).toBeInTheDocument()

    // Close (cancel), then reopen — the open effect must reset the flow.
    rerender(
      <RobocallFlow source="outreach_page" open={false} onClose={onClose} />,
    )
    rerender(<RobocallFlow source="outreach_page" open onClose={onClose} />)

    expect(screen.getByText('Introduce myself to voters')).toBeInTheDocument()
    expect(
      screen.queryByText(
        /Select a list or create a new one\. Lists include all voters with a landline\./,
      ),
    ).not.toBeInTheDocument()
  })

  it('shows the schedule step with a pre-filled name and Continue disabled until valid', async () => {
    await gotoSchedule()

    // Intro copy + the three inputs; the name is auto-filled from the list.
    expect(
      screen.getByText(/We recommend mid-morning or early evening/),
    ).toBeInTheDocument()
    expect(screen.getByLabelText('Name')).toHaveValue(
      'Renters in 98103 robocall',
    )
    expect(screen.getByText('Pick a date')).toBeInTheDocument()
    expect(
      screen.getByRole('combobox', { name: /Send time/ }),
    ).toBeInTheDocument()

    // No date/time chosen yet -> Continue disabled.
    expect(screen.getByRole('button', { name: 'Continue' })).toBeDisabled()
  })

  it('refreshes the auto-filled name when a different list is chosen', async () => {
    await gotoSchedule()
    expect(screen.getByLabelText('Name')).toHaveValue(
      'Renters in 98103 robocall',
    )

    // Back to the picker, choose a different saved list, continue again: the
    // untouched auto-name follows the new list rather than going stale.
    fireEvent.click(screen.getByLabelText('Back'))
    await user.click(await screen.findByText('Renters in 98103'))
    await user.click(await screen.findByText('All registered voters'))
    await user.click(
      await screen.findByRole('button', { name: /Continue \(80\)/ }),
    )

    expect(await screen.findByLabelText('Name')).toHaveValue(
      'All registered voters robocall',
    )
  })

  it('advances to the compose step once a valid date and time are set', async () => {
    mockDraft()
    await gotoSchedule()

    // Open the date popover and pick a comfortably-future day, then a time.
    await user.click(screen.getByText('Pick a date'))
    await user.click(await screen.findByText('mock-pick-future'))
    await user.click(screen.getByRole('combobox', { name: /Send time/ }))
    await user.click(await screen.findByRole('option', { name: '10:00 AM' }))

    const continueBtn = screen.getByRole('button', { name: 'Continue' })
    await waitFor(() => expect(continueBtn).toBeEnabled())
    await user.click(continueBtn)
    expect(
      await screen.findByText(/Read the script below into your microphone/),
    ).toBeInTheDocument()
  })

  it('warns and blocks when the chosen day+time is in the past', async () => {
    await gotoSchedule()

    // The send only has to be in the future (no lead-time buffer), so a past
    // instant is the gate — enforced by the combined-instant check, not the
    // calendar.
    await user.click(screen.getByText('Pick a date'))
    await user.click(await screen.findByText('mock-pick-past'))
    await user.click(screen.getByRole('combobox', { name: /Send time/ }))
    await user.click(await screen.findByRole('option', { name: '10:00 AM' }))

    expect(
      await screen.findByText(/Pick a send date and time in the future/),
    ).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Continue' })).toBeDisabled()
  })

  it('warns and blocks when the chosen day is more than 85 days out', async () => {
    await gotoSchedule()

    await user.click(screen.getByText('Pick a date'))
    await user.click(await screen.findByText('mock-pick-too-far'))
    await user.click(screen.getByRole('combobox', { name: /Send time/ }))
    await user.click(await screen.findByRole('option', { name: '10:00 AM' }))

    expect(
      await screen.findByText(/Pick a send date within the next 85 days/),
    ).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Continue' })).toBeDisabled()
  })

  it('allows a date within 85 days to advance', async () => {
    mockDraft()
    await gotoSchedule()

    // mock-pick-future is 60 days out — comfortably inside the 85-day cap.
    await user.click(screen.getByText('Pick a date'))
    await user.click(await screen.findByText('mock-pick-future'))
    await user.click(screen.getByRole('combobox', { name: /Send time/ }))
    await user.click(await screen.findByRole('option', { name: '10:00 AM' }))

    expect(
      screen.queryByText(/Pick a send date within the next 85 days/),
    ).not.toBeInTheDocument()
    const continueBtn = screen.getByRole('button', { name: 'Continue' })
    await waitFor(() => expect(continueBtn).toBeEnabled())
  })

  it('drafts a script on entering compose and gates Continue on a saved recording', async () => {
    await gotoCompose()
    mockAudioUpload()

    // The AI draft (grounded self-ID opener) renders read-only for a
    // non-custom purpose.
    expect(
      await screen.findByText(/Hi, this is Alex, and I am running/),
    ).toBeInTheDocument()

    // No recording yet -> Continue disabled.
    expect(screen.getByRole('button', { name: 'Continue' })).toBeDisabled()

    // Record -> the live timer shows elapsed over the 60s cap ("0:00 / 1:00").
    await user.click(screen.getByRole('button', { name: 'Start recording' }))
    expect(screen.getByText('0:00 / 1:00')).toBeInTheDocument()

    // -> stop lands on preview (not yet committed): still disabled.
    await user.click(screen.getByRole('button', { name: 'Stop recording' }))
    expect(
      await screen.findByText('Preview your recording'),
    ).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Continue' })).toBeDisabled()

    // Save uploads to S3 then commits -> Continue enables and advances.
    await user.click(screen.getByRole('button', { name: 'Save' }))
    expect(await screen.findByText('Recording saved')).toBeInTheDocument()
    const continueBtn = screen.getByRole('button', { name: 'Continue' })
    await waitFor(() => expect(continueBtn).toBeEnabled())
    await user.click(continueBtn)
    // Advancing lands on the review step, not the placeholder.
    expect(
      await screen.findByRole('button', { name: 'Continue to payment' }),
    ).toBeInTheDocument()
  })

  it('keeps the recording uncommitted when the S3 upload fails', async () => {
    await gotoCompose()
    mockAudioUpload(false)
    await screen.findByText(/Hi, this is Alex, and I am running/)

    await user.click(screen.getByRole('button', { name: 'Start recording' }))
    await user.click(screen.getByRole('button', { name: 'Stop recording' }))
    await user.click(screen.getByRole('button', { name: 'Save' }))

    // Upload failed: surface the error, stay in preview, keep Continue locked.
    expect(
      await screen.findByText(/We couldn't upload your recording/),
    ).toBeInTheDocument()
    expect(screen.getByText('Preview your recording')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Continue' })).toBeDisabled()
  })

  it('drops the saved recording when backing out of compose', async () => {
    await gotoCompose()
    mockAudioUpload()

    await user.click(screen.getByRole('button', { name: 'Start recording' }))
    await user.click(screen.getByRole('button', { name: 'Stop recording' }))
    await user.click(screen.getByRole('button', { name: 'Save' }))
    await screen.findByText('Recording saved')

    // Back to schedule, then re-advance: the saved clip is gone, so Continue
    // is locked again until the user re-records (no stale-clip pass-through).
    await user.click(screen.getByLabelText('Back'))
    await screen.findByLabelText('Name')
    await user.click(screen.getByRole('button', { name: 'Continue' }))
    await screen.findByText(/Read the script below into your microphone/)

    expect(screen.getByRole('button', { name: 'Continue' })).toBeDisabled()
    expect(
      screen.getByRole('button', { name: 'Start recording' }),
    ).toBeInTheDocument()
  })

  // The check listens to the recording, not the script, so a new draft
  // keeps a recording that passed and only says the two no longer match.
  it('keeps the saved recording when the tone changes, and offers a re-record', async () => {
    await gotoCompose()
    mockAudioUpload()

    await user.click(screen.getByRole('button', { name: 'Start recording' }))
    await user.click(screen.getByRole('button', { name: 'Stop recording' }))
    await user.click(screen.getByRole('button', { name: 'Save' }))
    await screen.findByText('Recording saved')
    expect(
      screen.queryByText(/Your script changed after you recorded/),
    ).not.toBeInTheDocument()

    mockDraft('A punchier take for the urgent tone.')
    await user.click(screen.getByText('Urgent'))

    expect(
      await screen.findByText(/Your script changed after you recorded/),
    ).toBeInTheDocument()
    expect(screen.getByText('Recording saved')).toBeInTheDocument()
    expect(
      screen.queryByRole('button', { name: 'Start recording' }),
    ).not.toBeInTheDocument()
  })

  // Same guard as the tone-change case above, exercised through the AI
  // button (Regenerate here, since the script is still an untouched draft)
  // instead of a tone pill.
  it('keeps the saved recording when the AI rewrites the script', async () => {
    await gotoCompose()
    mockAudioUpload()

    await user.click(screen.getByRole('button', { name: 'Start recording' }))
    await user.click(screen.getByRole('button', { name: 'Stop recording' }))
    await user.click(screen.getByRole('button', { name: 'Save' }))
    await screen.findByText('Recording saved')
    expect(
      screen.queryByText(/Your script changed after you recorded/),
    ).not.toBeInTheDocument()

    mockDraft('A fresh take after the recording.')
    await user.click(screen.getByRole('button', { name: /Regenerate/ }))

    expect(
      await screen.findByText(/Your script changed after you recorded/),
    ).toBeInTheDocument()
    expect(screen.getByText('Recording saved')).toBeInTheDocument()
    expect(
      screen.queryByRole('button', { name: 'Start recording' }),
    ).not.toBeInTheDocument()
  })

  // The script is noted when recording starts, not when the clip is saved,
  // so a redraft while the clip is still an unsaved preview is caught too.
  it('notes a script change made before the recording is saved', async () => {
    await gotoCompose()
    mockAudioUpload()

    await user.click(screen.getByRole('button', { name: 'Start recording' }))
    await user.click(screen.getByRole('button', { name: 'Stop recording' }))
    await screen.findByText('Preview your recording')
    expect(
      screen.queryByText(/Your script changed after you recorded/),
    ).not.toBeInTheDocument()

    mockDraft('A fresh take before the recording is saved.')
    await user.click(screen.getByRole('button', { name: /Regenerate/ }))

    // Still unsaved (preview) at this point, and the note already shows.
    expect(
      await screen.findByText(/Your script changed after you recorded/),
    ).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: 'Save' }))
    await screen.findByText('Recording saved')

    expect(
      screen.getByText(/Your script changed after you recorded/),
    ).toBeInTheDocument()
  })

  // An uploaded file never passes through recording, so the script is
  // noted when the file arrives instead.
  it('notes a script change made after a recording is uploaded', async () => {
    await gotoCompose()

    const input = document.querySelector<HTMLInputElement>('input[type="file"]')
    if (!input) throw new Error('no file input')
    await user.upload(
      input,
      new File(['x'], 'sarah-chen.webm', { type: 'audio/webm' }),
    )
    await screen.findByText('Preview your recording')
    expect(
      screen.queryByText(/Your script changed after you recorded/),
    ).not.toBeInTheDocument()

    mockDraft('A fresh take after the upload.')
    await user.click(screen.getByRole('button', { name: /Regenerate/ }))

    expect(
      await screen.findByText(/Your script changed after you recorded/),
    ).toBeInTheDocument()
  })

  it('re-drafts when a different tone is chosen', async () => {
    await gotoCompose()
    expect(
      await screen.findByText(/Hi, this is Alex, and I am running/),
    ).toBeInTheDocument()

    // A tone-pill click re-requests a draft; the new copy replaces the old.
    mockDraft('Friends, election day is almost here — make your plan to vote.')
    await user.click(screen.getByText('Direct'))
    expect(
      await screen.findByText(/election day is almost here/),
    ).toBeInTheDocument()
  })

  it('re-drafts on Regenerate', async () => {
    await gotoCompose()
    expect(
      await screen.findByText(/Hi, this is Alex, and I am running/),
    ).toBeInTheDocument()

    mockDraft('A fresh take on why your vote matters this November.')
    await user.click(screen.getByRole('button', { name: /Regenerate/ }))
    expect(
      await screen.findByText(/A fresh take on why your vote matters/),
    ).toBeInTheDocument()
  })

  it('shows the draft error card, and Try again re-drafts', async () => {
    mockDraftError()
    await gotoComposeRaw()

    // The on-entry draft failed -> error card.
    expect(
      await screen.findByText(/We couldn't draft your script just now/),
    ).toBeInTheDocument()

    // Try again with a working draft: the script renders and the card clears.
    mockDraft('A recovered draft for you.')
    await user.click(screen.getByRole('button', { name: 'Try again' }))
    expect(
      await screen.findByText(/A recovered draft for you/),
    ).toBeInTheDocument()
    expect(
      screen.queryByText(/We couldn't draft your script just now/),
    ).not.toBeInTheDocument()
  })

  // Try again on a failed Improve must repeat the Improve, not fall back to
  // a fresh (regenerate) draft that would throw away what the candidate typed.
  it('Try again repeats an Improve that failed', async () => {
    const bodies: RobocallScriptDraftRequest[] = []
    let draftCalls = 0
    api.mock('POST /v1/outreach/robocall/draft', ({ body }) => {
      bodies.push(body)
      draftCalls += 1
      if (body.currentDraft && draftCalls === 2) {
        return {
          status: 502,
          data: { message: 'Robocall draft generation failed' },
        }
      }
      return {
        status: 200,
        data: {
          draft: body.currentDraft ? 'An improved take.' : 'A grounded script.',
        },
      }
    })
    await gotoComposeRaw()
    await waitFor(() =>
      expect(scriptText()).toMatch(/\n\nPaid for by .+, 202-555-0147\.$/),
    )

    act(() => {
      scriptEditor().commands.insertContentAt(
        'A grounded script.'.length + 1,
        ' Vote early.',
      )
    })
    await user.click(
      await screen.findByRole('button', { name: 'Improve with AI' }),
    )

    // The Improve call failed -> error card with its own Try again.
    await screen.findByRole('button', { name: 'Try again' })
    expect(bodies).toHaveLength(2)
    const typedDraft = bodies[1]?.currentDraft
    expect(typedDraft).toMatch(/Vote early\./)

    await user.click(screen.getByRole('button', { name: 'Try again' }))

    // The retry carries the SAME currentDraft (their words), not a fresh,
    // purpose-only draft request.
    await waitFor(() => expect(bodies).toHaveLength(3))
    expect(bodies[2]?.currentDraft).toBe(typedDraft)
    await waitFor(() => expect(scriptText()).toMatch(/An improved take/))
  })

  // Typing is the candidate taking over from the failed draft, as in the
  // other flows, so the card goes and Try again cannot improve their words.
  it('clears the draft error once the candidate types', async () => {
    mockDraftError()
    await gotoComposeRaw()
    expect(
      await screen.findByText(/We couldn't draft your script just now/),
    ).toBeInTheDocument()

    act(() => {
      scriptEditor().commands.insertContentAt(1, 'This is Sarah Chen.')
    })

    await waitFor(() =>
      expect(
        screen.queryByText(/We couldn't draft your script just now/),
      ).not.toBeInTheDocument(),
    )
  })

  it('clears the draft error when switching to a custom purpose', async () => {
    mockDraftError()
    await gotoComposeRaw()
    expect(
      await screen.findByText(/We couldn't draft your script just now/),
    ).toBeInTheDocument()

    // Back to the purpose step: compose -> schedule -> audience -> purpose.
    await user.click(screen.getByLabelText('Back'))
    await screen.findByLabelText('Name')
    await user.click(screen.getByLabelText('Back'))
    await user.click(screen.getByLabelText('Back'))
    await screen.findByText('Write my own script')

    // Custom never drafts, so only the purpose-change reset can clear the
    // error. Switch to custom and return to compose (schedule kept its date).
    await user.click(screen.getByText('Write my own script'))
    await user.click(await screen.findByText('Choose a voter list'))
    await user.click(await screen.findByText('Renters in 98103'))
    await user.click(
      await screen.findByRole('button', { name: /Continue \(80\)/ }),
    )
    await screen.findByLabelText('Name')
    await user.click(screen.getByRole('button', { name: 'Continue' }))

    // Custom textarea shows and the stale error card is gone.
    expect(
      await screen.findByRole('textbox', { name: 'Robocall script' }),
    ).toBeInTheDocument()
    expect(
      screen.queryByText(/We couldn't draft your script just now/),
    ).not.toBeInTheDocument()
  })

  it('lets a custom purpose write its own script and never auto-drafts', async () => {
    await gotoCompose('Write my own script')
    // Arm a sentinel AFTER navigating (gotoCompose registers its own draft
    // mock); custom must never fire a draft, so this must never render.
    mockDraft('SHOULD-NOT-APPEAR auto draft')

    // The script opens on its locked disclosure, with room above to write.
    await waitFor(() =>
      expect(scriptText()).toMatch(/^\n\nPaid for by .+, 202-555-0147\.$/),
    )
    expect(screen.queryByText(/Suggested for/)).not.toBeInTheDocument()
    expect(
      screen.queryByText('SHOULD-NOT-APPEAR auto draft'),
    ).not.toBeInTheDocument()

    act(() => {
      scriptEditor().commands.insertContentAt(1, 'Hi, this is my own script.')
    })
    expect(scriptText()).toMatch(
      /^Hi, this is my own script\.\n\nPaid for by .+, 202-555-0147\.$/,
    )
  })

  // The field refuses a keystroke past the limit, so the candidate has to be
  // warned before it happens and told plainly once it has. Filler is typed
  // into the free body text above the locked disclosure, never inside it.
  it('warns as the field nears its length limit and says when it reaches it', async () => {
    await gotoCompose('Write my own script')
    await waitFor(() =>
      expect(scriptText()).toMatch(/^\n\nPaid for by .+, 202-555-0147\.$/),
    )

    // Below 90%: neither message shows yet.
    expect(screen.queryByText(/characters left/)).not.toBeInTheDocument()
    expect(
      screen.queryByText(/reached the .+-character limit/),
    ).not.toBeInTheDocument()

    const baseLength = scriptText().length
    const warnAt = Math.ceil(ROBOCALL_SCRIPT_MAX_LENGTH * 0.9)

    act(() => {
      scriptEditor().commands.insertContentAt(
        1,
        'a'.repeat(warnAt - baseLength),
      )
    })
    expect(scriptText()).toHaveLength(warnAt)
    expect(
      screen.getByText(
        `${(ROBOCALL_SCRIPT_MAX_LENGTH - warnAt).toLocaleString()} characters left`,
      ),
    ).toBeInTheDocument()
    expect(
      screen.queryByText(/reached the .+-character limit/),
    ).not.toBeInTheDocument()

    act(() => {
      scriptEditor().commands.insertContentAt(
        1,
        'a'.repeat(ROBOCALL_SCRIPT_MAX_LENGTH - warnAt),
      )
    })
    expect(scriptText()).toHaveLength(ROBOCALL_SCRIPT_MAX_LENGTH)
    expect(
      screen.getByText(
        `You've reached the ${ROBOCALL_SCRIPT_MAX_LENGTH.toLocaleString()}-character limit.`,
      ),
    ).toBeInTheDocument()
  })

  // The app writes the disclosure and closes the script on it, the number
  // grouped the way it is read aloud.
  it('closes the drafted script on the disclosure the app wrote', async () => {
    mockDraft()
    await gotoComposeRaw()
    await waitFor(() =>
      expect(scriptText()).toMatch(/\n\nPaid for by .+, 202-555-0147\.$/),
    )
    expect(
      screen.getByText(/Read the last line as written/),
    ).toBeInTheDocument()
  })

  it('shows a retry when renting the callback number fails', async () => {
    mockRentNumberError()
    await gotoComposeRaw()

    // Renting failed: the error + retry render (no number yet).
    expect(
      await screen.findByText(/We couldn't get a callback number just now/),
    ).toBeInTheDocument()
    expect(screen.queryByText('+12025550147')).not.toBeInTheDocument()

    // Retry succeeds -> the compose body unblocks and the drafted script
    // renders (the number itself now lives inside that script's disclosure).
    mockRentNumber()
    mockDraft()
    await user.click(screen.getByRole('button', { name: 'Try again' }))
    expect(
      await screen.findByText(
        'Hi, this is Alex, and I am running for City Council.',
      ),
    ).toBeInTheDocument()
  })

  // One AI action, as on SMS: Regenerate on an untouched draft, Improve with
  // AI once the candidate has edited, and Improve sends the whole script so
  // gp-api can keep its disclosure intact.
  it('turns Regenerate into Improve after an edit and polishes the whole script', async () => {
    const bodies: RobocallScriptDraftRequest[] = []
    api.mock('POST /v1/outreach/robocall/draft', ({ body }) => {
      bodies.push(body)
      return {
        status: 200,
        data: {
          draft: body.currentDraft
            ? body.currentDraft.replace('Vote early.', 'Please vote early!')
            : 'A grounded script.',
        },
      }
    })
    await gotoComposeRaw()
    await waitFor(() =>
      expect(scriptText()).toMatch(/\n\nPaid for by .+, 202-555-0147\.$/),
    )
    expect(screen.getByRole('button', { name: 'Regenerate' })).toBeEnabled()

    act(() => {
      scriptEditor().commands.insertContentAt(
        'A grounded script.'.length + 1,
        ' Vote early.',
      )
    })
    await user.click(
      await screen.findByRole('button', { name: 'Improve with AI' }),
    )

    await waitFor(() => expect(bodies).toHaveLength(2))
    expect(bodies[1]?.currentDraft).toMatch(
      /^A grounded script\. Vote early\.\n\nPaid for by .+, 202-555-0147\.$/,
    )
    await waitFor(() => expect(scriptText()).toMatch(/Please vote early!/))
  })

  // A reply held until the candidate has acted, so the test can edit while
  // the call is still in flight.
  const mockHeldImprove = () => {
    let release!: () => void
    const held = new Promise<void>((resolve) => {
      release = resolve
    })
    const answered = { done: false }
    api.mock('POST /v1/outreach/robocall/draft', async ({ body }) => {
      if (!body.currentDraft) {
        return { status: 200, data: { draft: 'A grounded script.' } }
      }
      await held
      answered.done = true
      return { status: 200, data: { draft: 'The AI rewrite.' } }
    })
    return { release, answered }
  }

  it('keeps what the candidate types while Improve is running', async () => {
    const { release, answered } = mockHeldImprove()
    await gotoComposeRaw()
    await waitFor(() =>
      expect(scriptText()).toMatch(/\n\nPaid for by .+, 202-555-0147\.$/),
    )
    act(() => {
      scriptEditor().commands.insertContentAt(
        'A grounded script.'.length + 1,
        ' Vote early.',
      )
    })
    await user.click(
      await screen.findByRole('button', { name: 'Improve with AI' }),
    )
    act(() => {
      scriptEditor().commands.insertContentAt(
        'A grounded script. Vote early.'.length + 1,
        ' Bring a friend.',
      )
    })
    release()
    await waitFor(() => expect(answered.done).toBe(true))
    await act(() => new Promise((resolve) => setTimeout(resolve, 20)))

    expect(scriptText()).toMatch(/Vote early\. Bring a friend\./)
    expect(scriptText()).not.toMatch(/The AI rewrite/)
  })

  // A call the candidate edited past can still fail. Its error must not
  // come back over words they already fixed.
  it("keeps the candidate's words when a superseded call fails late", async () => {
    let release!: () => void
    const held = new Promise<void>((resolve) => {
      release = resolve
    })
    const answered = { done: false }
    api.mock('POST /v1/outreach/robocall/draft', async ({ body }) => {
      if (!body.currentDraft) {
        return { status: 200, data: { draft: 'A grounded script.' } }
      }
      await held
      answered.done = true
      return {
        status: 502,
        data: { message: 'Robocall draft generation failed' },
      }
    })
    await gotoComposeRaw()
    await waitFor(() =>
      expect(scriptText()).toMatch(/\n\nPaid for by .+, 202-555-0147\.$/),
    )
    act(() => {
      scriptEditor().commands.insertContentAt(
        'A grounded script.'.length + 1,
        ' Vote early.',
      )
    })
    await user.click(
      await screen.findByRole('button', { name: 'Improve with AI' }),
    )
    act(() => {
      scriptEditor().commands.insertContentAt(
        'A grounded script. Vote early.'.length + 1,
        ' Bring a friend.',
      )
    })
    release()
    await waitFor(() => expect(answered.done).toBe(true))
    await act(() => new Promise((resolve) => setTimeout(resolve, 20)))

    expect(
      screen.queryByText(/We couldn.t draft your script just now/),
    ).not.toBeInTheDocument()
    expect(scriptText()).toMatch(/Vote early\. Bring a friend\./)
  })

  // An owner with no name on file still gets a sponsor: the script has to
  // carry the disclosure to pass the recording check.
  it('names the signed-in user as sponsor when the owner has no name', async () => {
    campaignMock.ownerName = ''
    mockDraft()
    await gotoComposeRaw()
    await waitFor(() =>
      expect(scriptText()).toMatch(
        /\n\nPaid for by Sarah Chen, 202-555-0147\.$/,
      ),
    )
  })

  // A gp-api from before masking drops the disclosure on Improve (its prompt
  // told the model to remove one). The flow puts the line back, so a polish
  // never leaves the script without it, whichever server answered.
  it('puts the disclosure back when an Improve reply drops it', async () => {
    api.mock('POST /v1/outreach/robocall/draft', ({ body }) => ({
      status: 200,
      data: {
        draft: body.currentDraft
          ? 'A polished script without the line.'
          : 'A grounded script.',
      },
    }))
    await gotoComposeRaw()
    await waitFor(() =>
      expect(scriptText()).toMatch(/\n\nPaid for by .+, 202-555-0147\.$/),
    )
    act(() => {
      scriptEditor().commands.insertContentAt(
        'A grounded script.'.length + 1,
        ' Edited.',
      )
    })
    await user.click(
      await screen.findByRole('button', { name: 'Improve with AI' }),
    )

    await waitFor(() =>
      expect(scriptText()).toMatch(
        /^A polished script without the line\.\n\nPaid for by .+, 202-555-0147\.$/,
      ),
    )
  })

  // The guard judges the close, not a phrase: a script that only mentions
  // "paid for by", or quotes the line mid-script, keeps every word and gets
  // the real line as its close.
  it.each([
    [
      'mentions paid for by in its last sentence',
      'Our parks were paid for by all of us.',
    ],
    [
      'quotes the line mid-script but dropped the close',
      'I always say "Paid for by Sarah Chen, 202-555-0147." Vote early.',
    ],
  ])(
    'keeps a polish that %s and closes it on the line',
    async (_, polished) => {
      api.mock('POST /v1/outreach/robocall/draft', ({ body }) => ({
        status: 200,
        data: { draft: body.currentDraft ? polished : 'A grounded script.' },
      }))
      await gotoComposeRaw()
      await waitFor(() =>
        expect(scriptText()).toMatch(/\n\nPaid for by .+, 202-555-0147\.$/),
      )
      act(() => {
        scriptEditor().commands.insertContentAt(
          'A grounded script.'.length + 1,
          ' Edited.',
        )
      })
      await user.click(
        await screen.findByRole('button', { name: 'Improve with AI' }),
      )

      await waitFor(() =>
        expect(scriptText()).toBe(
          `${polished}\n\nPaid for by Sarah Chen, 202-555-0147.`,
        ),
      )
    },
  )

  // The model never writes the disclosure, so it is never handed the number.
  it('drafts the body without the callback number', async () => {
    let draftBody: RobocallScriptDraftRequest | null = null
    api.mock('POST /v1/outreach/robocall/draft', ({ body }) => {
      draftBody = body
      return { status: 200, data: { draft: 'A grounded script.' } }
    })

    await gotoComposeRaw()
    await waitFor(() => expect(scriptText()).toMatch(/^A grounded script\./))
    expect(draftBody).not.toHaveProperty('callbackNumber')
  })

  // An election-day reminder says "today" or "tomorrow" only when gp-api
  // knows which day the call goes out.
  it('drafts with the scheduled send day', async () => {
    let draftBody: RobocallScriptDraftRequest | null = null
    api.mock('POST /v1/outreach/robocall/draft', ({ body }) => {
      draftBody = body
      return { status: 200, data: { draft: 'A grounded script.' } }
    })

    await gotoComposeRaw()
    await waitFor(() => expect(scriptText()).toMatch(/^A grounded script\./))
    expect(draftBody).toMatchObject({
      scheduledLocalDate: format(addDays(new Date(), 60), 'yyyy-MM-dd'),
    })
  })

  it('does not draft the old purpose if it changes while renting', async () => {
    // Hold the rent open so a purpose change can land mid-flight.
    let releaseRent!: () => void
    const gate = new Promise<void>((resolve) => {
      releaseRent = resolve
    })
    api.mock('POST /v1/outreach/robocall/number', async () => {
      await gate
      return {
        status: 200,
        data: { phoneNumber: '+12025550147', region: 'DC' },
      }
    })
    const draftPurposes: string[] = []
    api.mock('POST /v1/outreach/robocall/draft', ({ body }) => {
      draftPurposes.push(body.purpose)
      return { status: 200, data: { draft: 'a draft' } }
    })

    // Enter compose on "Persuade": the rent is in flight (body shows spinner).
    await gotoComposeRaw('Persuade likely voters')
    expect(
      await screen.findByText('Getting your callback number…'),
    ).toBeInTheDocument()

    // Back out to the purpose step and switch to "Introduce".
    await user.click(screen.getByLabelText('Back')) // -> schedule
    await screen.findByLabelText('Name')
    await user.click(screen.getByLabelText('Back')) // -> audience
    await user.click(screen.getByLabelText('Back')) // -> purpose
    await user.click(screen.getByText('Introduce myself to voters'))

    // The gated rent resolves after the purpose changed; the guard must skip
    // the stale persuade draft.
    releaseRent()

    // Navigate forward into compose for Introduce and wait for ITS draft to
    // render. That synchronizes on the resolved rent, so the assertion runs
    // only after any (buggy) stale persuade draft would already have fired.
    await user.click(await screen.findByText('Choose a voter list'))
    await user.click(await screen.findByText('Renters in 98103'))
    await user.click(
      await screen.findByRole('button', { name: /Continue \(80\)/ }),
    )
    await screen.findByLabelText('Name')
    await user.click(screen.getByRole('button', { name: 'Continue' }))
    await screen.findByText('a draft')

    // Only the current purpose was ever drafted — never the stale persuade one.
    expect(draftPurposes).toEqual(['introduce_myself'])
  })

  it('passes compliance on a saved recording and enables Continue', async () => {
    await gotoCompose()
    mockAudioUpload()

    await user.click(screen.getByRole('button', { name: 'Start recording' }))
    await user.click(screen.getByRole('button', { name: 'Stop recording' }))
    await user.click(screen.getByRole('button', { name: 'Save' }))

    // The compliance verdict renders and Continue unlocks.
    expect(
      await screen.findByText(/has everything it needs/),
    ).toBeInTheDocument()
    const continueBtn = screen.getByRole('button', { name: 'Continue' })
    await waitFor(() => expect(continueBtn).toBeEnabled())
  })

  it('shows the issues and blocks Continue when compliance fails', async () => {
    await gotoCompose()
    mockAudioUpload()
    mockCompliance(false, [
      'The recording must name the organization behind the call.',
    ])

    await user.click(screen.getByRole('button', { name: 'Start recording' }))
    await user.click(screen.getByRole('button', { name: 'Stop recording' }))
    await user.click(screen.getByRole('button', { name: 'Save' }))

    expect(
      await screen.findByText('Your recording is missing:'),
    ).toBeInTheDocument()
    expect(screen.getByText(/must name the organization/)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Continue' })).toBeDisabled()
  })

  it('offers a retry when the compliance check errors', async () => {
    await gotoCompose()
    mockAudioUpload()
    mockComplianceError()

    await user.click(screen.getByRole('button', { name: 'Start recording' }))
    await user.click(screen.getByRole('button', { name: 'Stop recording' }))
    await user.click(screen.getByRole('button', { name: 'Save' }))

    expect(
      await screen.findByText(/couldn't check your recording/),
    ).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Continue' })).toBeDisabled()

    // Retry succeeds -> the verdict passes and Continue unlocks.
    mockCompliance(true)
    await user.click(screen.getByRole('button', { name: 'Try again' }))
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Continue' })).toBeEnabled(),
    )
  })

  it('clears a passed verdict on re-record and re-checks the new clip', async () => {
    await gotoCompose()
    mockAudioUpload()

    const record = async () => {
      await user.click(screen.getByRole('button', { name: 'Start recording' }))
      await user.click(screen.getByRole('button', { name: 'Stop recording' }))
      await user.click(screen.getByRole('button', { name: 'Save' }))
    }

    await record()
    expect(
      await screen.findByText(/has everything it needs/),
    ).toBeInTheDocument()
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Continue' })).toBeEnabled(),
    )

    // Re-record drops the passed verdict — a stale pass must not keep Continue
    // enabled against a recording the candidate replaced.
    await user.click(screen.getByRole('button', { name: 'Re-record' }))
    expect(
      screen.queryByText(/has everything it needs/),
    ).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Continue' })).toBeDisabled()

    // The fresh clip re-checks and re-enables.
    await record()
    expect(
      await screen.findByText(/has everything it needs/),
    ).toBeInTheDocument()
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Continue' })).toBeEnabled(),
    )
  })

  it('runs the compliance check exactly once per saved recording', async () => {
    let calls = 0
    api.mock('POST /v1/outreach/robocall/compliance', () => {
      calls += 1
      return {
        status: 200,
        data: {
          passed: true,
          checks: {
            hasSelfIdentification: true,
            hasOrganization: true,
            hasCallbackNumber: true,
          },
          transcript: 'Hi, this is Alex...',
          issues: [],
        },
      }
    })

    await gotoCompose()
    mockAudioUpload()
    await user.click(screen.getByRole('button', { name: 'Start recording' }))
    await user.click(screen.getByRole('button', { name: 'Stop recording' }))
    await user.click(screen.getByRole('button', { name: 'Save' }))

    await screen.findByText(/has everything it needs/)
    // No spurious re-fire from the effect's dependency array.
    await waitFor(() => expect(calls).toBe(1))
    expect(calls).toBe(1)
  })

  // A Pro candidate keeps their call as they build it: saved once the
  // recording is in, converted into the send at pay, kept on Exit.
  describe('paid draft autosave', () => {
    it('saves the draft once the recording is in', async () => {
      vi.mocked(trackEvent).mockClear()
      let saved: { audioKey?: string; plannedSendAt?: string } | null = null
      api.mock('POST /v1/outreach/drafts', ({ body }) => {
        saved = body as typeof saved
        return { status: 200, data: { id: 91 } as OutreachDetail }
      })

      await gotoReview()

      expect(saved).toEqual(
        expect.objectContaining({
          outreachType: 'robocall',
          audioKey: expect.any(String),
          plannedSendAt: expect.any(String),
        }),
      )
      expect(trackEvent).toHaveBeenCalledWith(
        EVENTS.Outreach.Draft.Saved,
        expect.objectContaining({ medium: 'robocall', outreachCampaignId: 91 }),
      )
    })

    it('turns the saved draft into the send at pay', async () => {
      let createBody: { draftOutreachId?: number } | null = null
      api.mock('POST /v1/outreach/robocall', ({ body }) => {
        createBody = body
        return {
          status: 200,
          data: {
            outreachId: 91,
            billableCount: 80,
            amountInCents: 560,
            numberFeeInCents: 200,
            promoCode: null,
            promoDiscountInCents: 0,
            amountDueInCents: 560,
            coversTotal: false,
          },
        }
      })
      mockSaveCardIntent()

      await gotoReview()
      await enterPay()

      await waitFor(() =>
        expect(createBody).toEqual(
          expect.objectContaining({ draftOutreachId: 91 }),
        ),
      )
    })

    const mockConvert = (creates: Array<{ draftOutreachId?: number }>) =>
      api.mock('POST /v1/outreach/robocall', ({ body }) => {
        creates.push(body)
        return {
          status: 200,
          data: {
            outreachId: 91,
            billableCount: 80,
            amountInCents: 560,
            numberFeeInCents: 200,
            promoCode: null,
            promoDiscountInCents: 0,
            amountDueInCents: 560,
            coversTotal: false,
          },
        }
      })

    it('hands the call back as a draft on Back from pay, then converts it again', async () => {
      const creates: Array<{ draftOutreachId?: number }> = []
      mockConvert(creates)
      const returned: string[] = []
      api.mock(
        'POST /v1/outreach/robocall/:outreachId/return-to-draft',
        ({ params }) => {
          returned.push(params.outreachId)
          return { status: 200, data: { returned: true } }
        },
      )
      mockSaveCardIntent()

      await gotoReview()
      await enterPay()
      await waitFor(() => expect(creates).toHaveLength(1))
      await user.click(screen.getByRole('button', { name: 'Back' }))
      await screen.findByRole('button', { name: 'Continue to payment' })
      expect(returned).toEqual(['91'])
      await enterPay()
      await waitFor(() => expect(creates).toHaveLength(2))

      expect(creates[1]).toEqual(
        expect.objectContaining({ draftOutreachId: 91 }),
      )
    })

    it('re-enters pay without the id when the call could not go back', async () => {
      const creates: Array<{ draftOutreachId?: number }> = []
      mockConvert(creates)
      api.mock('POST /v1/outreach/robocall/:outreachId/return-to-draft', {
        status: 200,
        data: { returned: false },
      })
      let updates = 0
      api.mock('PUT /v1/outreach/drafts/:id', () => {
        updates += 1
        return { status: 200, data: { id: 91 } as OutreachDetail }
      })
      mockSaveCardIntent()
      const onClose = vi.fn()

      await gotoReview('Persuade likely voters', onClose)
      await enterPay()
      await waitFor(() => expect(creates).toHaveLength(1))
      await user.click(screen.getByRole('button', { name: 'Back' }))
      await enterPay()
      await waitFor(() => expect(creates).toHaveLength(2))

      expect(creates[1]).not.toHaveProperty('draftOutreachId')
      await user.click(screen.getByRole('button', { name: 'Back' }))
      await screen.findByRole('button', { name: 'Continue to payment' })
      await user.click(screen.getByRole('button', { name: /Exit/ }))
      await waitFor(() => expect(onClose).toHaveBeenCalled())
      expect(updates).toBe(0)
    })

    it('saves the call as a draft on Exit from the pay step', async () => {
      const creates: Array<{ draftOutreachId?: number }> = []
      mockConvert(creates)
      const returned: string[] = []
      api.mock(
        'POST /v1/outreach/robocall/:outreachId/return-to-draft',
        ({ params }) => {
          returned.push(params.outreachId)
          return { status: 200, data: { returned: true } }
        },
      )
      mockSaveCardIntent()
      const onClose = vi.fn()

      await gotoReview('Persuade likely voters', onClose)
      await enterPay()
      await waitFor(() => expect(creates).toHaveLength(1))
      await user.click(screen.getByRole('button', { name: /Exit/ }))

      await waitFor(() => expect(onClose).toHaveBeenCalled())
      expect(returned).toEqual(['91'])
    })

    it('closes on Exit with the draft saved, and no discard prompt', async () => {
      const onClose = vi.fn()
      let updates = 0
      api.mock('PUT /v1/outreach/drafts/:id', () => {
        updates += 1
        return { status: 200, data: { id: 91 } as OutreachDetail }
      })

      await gotoReview('Persuade likely voters', onClose)
      await user.click(screen.getByRole('button', { name: /Exit/ }))

      await waitFor(() => expect(onClose).toHaveBeenCalled())
      expect(updates).toBe(1)
      expect(screen.queryByText('Discard changes?')).toBeNull()
    })

    it('stays open and says so when the Exit save fails', async () => {
      const onClose = vi.fn()
      api.mock('PUT /v1/outreach/drafts/:id', {
        status: 500,
        data: { message: 'down' },
      })

      await gotoReview('Persuade likely voters', onClose)
      await user.click(screen.getByRole('button', { name: /Exit/ }))

      expect(
        await screen.findByText("Couldn't save your draft. Try again."),
      ).toBeInTheDocument()
      expect(onClose).not.toHaveBeenCalled()
    })
  })

  it('shows the review summary after a saved recording', async () => {
    await gotoReview()

    // The pre-send summary reads back the audience, its reachable count, the
    // rented caller-ID number, and the estimated cost (80 * $0.045 = $3.60).
    expect(
      screen.getByRole('heading', {
        name: 'Ready to send your robocall?',
        level: 3,
      }),
    ).toBeInTheDocument()
    expect(screen.getByText('Renters in 98103')).toBeInTheDocument()
    expect(screen.getByText('80')).toBeInTheDocument()
    expect(screen.getByText('Caller ID number')).toBeInTheDocument()
    expect(screen.getByText('+12025550147')).toBeInTheDocument()
    expect(screen.getByText('Estimated cost')).toBeInTheDocument()
    expect(screen.getByText('$3.60')).toBeInTheDocument()
    // The saved recording is playable and what was actually said in it (the
    // compliance transcript) is shown back, not the AI-drafted script.
    expect(screen.getByRole('button', { name: 'Play' })).toBeInTheDocument()
    expect(screen.getByText('Hi, this is Alex...')).toBeInTheDocument()
    expect(
      screen.queryByText(
        /^Hi, this is Alex, and I am running for City Council\./,
      ),
    ).not.toBeInTheDocument()
  })

  // Regression: a list BUILT in the flow is selected as the flow leaves the
  // audience step, so gating the reachability fetch on the audience step left
  // its count unresolved — the review step read a null (rendered 0) count while
  // the server independently found the real landline total. The reachable count
  // and its estimated cost must resolve for a built list, not fall back to 0.
  it('resolves the reachable count on review for a list built in the flow', async () => {
    useBuilderClock()
    mockSavedLists()
    mockBuilderCount(50)
    mockCreateList() // -> { id: 99, name: 'My landline list' }
    mockListDetail(12) // the created list's landline reachability
    mockDraft()

    await gotoAudience()
    await user.click(await screen.findByText('Choose a voter list'))
    await user.click(await screen.findByText('Create a new list'))
    await user.click(screen.getByText('mock-add-filter'))
    await skipCountDebounce()
    await user.click(
      await screen.findByRole(
        'button',
        { name: /Continue \(50\)/ },
        { timeout: 3000 },
      ),
    )
    await user.type(screen.getByLabelText('mock list name'), 'My landline list')
    await user.click(screen.getByRole('button', { name: 'Create list' }))

    // Schedule: set a comfortably-future date + time and advance.
    await screen.findByLabelText('Name')
    await user.click(screen.getByText('Pick a date'))
    await user.click(await screen.findByText('mock-pick-future'))
    await user.click(screen.getByRole('combobox', { name: /Send time/ }))
    await user.click(await screen.findByRole('option', { name: '10:00 AM' }))
    const toCompose = screen.getByRole('button', { name: 'Continue' })
    await waitFor(() => expect(toCompose).toBeEnabled())
    await user.click(toCompose)

    // Compose: record + save (passes compliance via the beforeEach mock).
    await screen.findByText(/Read the script below into your microphone/)
    mockAudioUpload()
    await user.click(screen.getByRole('button', { name: 'Start recording' }))
    await user.click(screen.getByRole('button', { name: 'Stop recording' }))
    await user.click(screen.getByRole('button', { name: 'Save' }))
    const toReview = screen.getByRole('button', { name: 'Continue' })
    await waitFor(() => expect(toReview).toBeEnabled())
    await user.click(toReview)

    // Review: the People row shows the resolved landline count (12), not 0, and
    // the estimated cost is 12 * $0.045 = $0.54, not $0.00.
    await screen.findByRole('button', { name: 'Continue to payment' })
    expect(screen.getByText('12')).toBeInTheDocument()
    expect(screen.getByText('$0.54')).toBeInTheDocument()
    expect(screen.queryByText('$0.00')).not.toBeInTheDocument()
  })

  it('advances from review to the pay step and shows the server estimate', async () => {
    await gotoReview()
    mockCreateDraft(560)
    mockSaveCardIntent()
    await enterPay()

    // The estimate and Payment Element mount once both server calls resolve.
    // The amount shown is the server's ($5.60 total: $3.60 calls + $2 number),
    // never a client computation.
    expect(await screen.findByText('Amount to authorize')).toBeInTheDocument()
    expect(await screen.findByTestId('payment-element')).toBeInTheDocument()
    // The breakdown is derived from server cents: the calls subtotal is the
    // total minus the fee, so a broken subtraction or a zero fee fails here (the
    // Authorize total alone would not catch it, since it reads amountInCents).
    expect(screen.getByText('Calls (80 reachable)')).toBeInTheDocument()
    expect(screen.getByText('$3.60')).toBeInTheDocument()
    expect(screen.getByText('Outgoing number')).toBeInTheDocument()
    expect(screen.getByText('$2.00')).toBeInTheDocument()
    expect(
      screen.getByRole('button', { name: /Authorize \$5\.60/ }),
    ).toBeInTheDocument()
    expect(screen.queryByText('More coming soon')).not.toBeInTheDocument()
  })

  it('creates the draft, vaults the card, authorizes, and shows the authorized amount', async () => {
    let draftBody: {
      voterFileFilterId?: number
      audioKey?: string
      callbackNumber?: string
    } | null = null
    let draftScheduledAt: string | undefined
    let authorizeBody: { paymentMethodId?: string } | null = null

    api.mock('POST /v1/outreach/robocall', ({ body }) => {
      draftBody = body
      draftScheduledAt = body.scheduledAt
      return {
        status: 200,
        data: {
          outreachId: 42,
          billableCount: 80,
          amountInCents: 560,
          numberFeeInCents: 200,
          promoCode: null,
          promoDiscountInCents: 0,
          amountDueInCents: 560,
          coversTotal: false,
        },
      }
    })
    mockSaveCardIntent()
    api.mock('POST /v1/outreach/robocall/:outreachId/authorize', ({ body }) => {
      authorizeBody = body
      return {
        status: 200,
        data: {
          status: 'authorized',
          settleState: 'authorized',
          authorizedAmountInCents: 560,
          promoDiscountInCents: null,
        },
      }
    })

    await gotoReview()
    await enterPay()

    const submit = await screen.findByRole('button', {
      name: /Authorize \$5\.60/,
    })
    await user.click(submit)

    // The success screen renders with the SERVER's authorized amount.
    expect(await screen.findByText("You're all set")).toBeInTheDocument()
    expect(screen.getByText('$5.60')).toBeInTheDocument()
    expect(
      screen.getByText(
        /only charged for the calls we actually place, never more/,
      ),
    ).toBeInTheDocument()

    // create-draft carried the flow's list/audio/number and an offset-annotated
    // send time (never UTC Z); no client count/amount was ever sent.
    expect(draftBody).toMatchObject({
      voterFileFilterId: 1,
      audioKey: 'robocall/42/clip.webm',
      callbackNumber: '+12025550147',
    })
    expect(draftScheduledAt).toMatch(/T\d{2}:\d{2}:\d{2}[+-]\d{2}:\d{2}$/)

    // The card was confirmed and its payment method placed the hold.
    expect(confirmSetupMock).toHaveBeenCalledWith({
      elements: {},
      redirect: 'if_required',
    })
    expect(authorizeBody).toEqual({ paymentMethodId: 'pm_test_123' })
  })

  it('renders a Done CTA on the success screen that closes the flow', async () => {
    const onClose = vi.fn()
    mockCreateDraft(560)
    mockSaveCardIntent()
    mockAuthorize('authorized', 560, 'authorized')

    await gotoReview('Persuade likely voters', onClose)
    await enterPay()
    await user.click(
      await screen.findByRole('button', { name: /Authorize \$5\.60/ }),
    )
    await screen.findByText("You're all set")

    // The pay step owns no footer button once settled; the shell renders Done —
    // the only way out of the flow after paying.
    const done = screen.getByRole('button', { name: 'Done' })
    await user.click(done)
    expect(onClose).toHaveBeenCalled()
  })

  it('reports the picked purpose on the created and completed campaign', async () => {
    vi.mocked(trackEvent).mockClear()
    mockCreateDraft(560)
    mockSaveCardIntent()
    mockAuthorize('authorized', 560, 'authorized')

    await gotoReview('Persuade likely voters')
    await enterPay()
    await user.click(
      await screen.findByRole('button', { name: /Authorize \$5\.60/ }),
    )
    await screen.findByText("You're all set")

    for (const event of [
      EVENTS.Dashboard.VoterContact.CampaignCreated,
      EVENTS.Dashboard.VoterContact.CampaignCompleted,
    ]) {
      expect(vi.mocked(trackEvent)).toHaveBeenCalledWith(
        event,
        expect.objectContaining({
          medium: 'robocall',
          purpose: 'persuade_voters',
        }),
      )
    }
  })

  it('applies a promo code and authorizes the discounted remainder', async () => {
    mockCreateDraft(560)
    mockSaveCardIntent()
    let promoBody: { code?: string } | null = null
    api.mock('POST /v1/outreach/robocall/:outreachId/promo', ({ body }) => {
      promoBody = body
      return {
        status: 200,
        data: {
          promoCode: 'CALLS100',
          promoDiscountInCents: 200,
          amountDueInCents: 360,
          coversTotal: false,
        },
      }
    })
    mockAuthorize('authorized', 360, 'authorized')

    await gotoReview()
    await enterPay()
    await screen.findByRole('button', { name: /Authorize \$5\.60/ })

    await user.type(screen.getByPlaceholderText('Enter promo code'), 'CALLS100')
    await user.click(screen.getByRole('button', { name: 'Apply' }))

    // The server-priced discount and remainder replace the estimate; nothing
    // is computed client-side.
    expect(promoBody).toEqual({ code: 'CALLS100' })
    expect(await screen.findByText('-$2.00')).toBeInTheDocument()
    expect(
      await screen.findByRole('button', { name: /Authorize \$3\.60/ }),
    ).toBeInTheDocument()
  })

  it('schedules a fully covered robocall without a card', async () => {
    mockCreateDraft(560)
    mockSaveCardIntent()
    api.mock('POST /v1/outreach/robocall/:outreachId/promo', {
      status: 200,
      data: {
        promoCode: 'CALLS1000',
        promoDiscountInCents: 560,
        amountDueInCents: 0,
        coversTotal: true,
      },
    })
    let authorizeBody: { paymentMethodId?: string } | null = null
    api.mock('POST /v1/outreach/robocall/:outreachId/authorize', ({ body }) => {
      authorizeBody = body
      return {
        status: 200,
        data: {
          status: 'authorized',
          settleState: 'authorized',
          authorizedAmountInCents: 0,
          promoDiscountInCents: 560,
        },
      }
    })

    await gotoReview()
    await enterPay()
    await screen.findByRole('button', { name: /Authorize \$5\.60/ })
    await user.type(
      screen.getByPlaceholderText('Enter promo code'),
      'CALLS1000',
    )
    await user.click(screen.getByRole('button', { name: 'Apply' }))

    // The card form gives way to a plain schedule button.
    const schedule = await screen.findByRole('button', {
      name: 'Schedule robocall',
    })
    expect(
      screen.queryByRole('button', { name: /Authorize/ }),
    ).not.toBeInTheDocument()
    await user.click(schedule)

    expect(await screen.findByText("You're all set")).toBeInTheDocument()
    expect(
      screen.getByText(/Your promo code covers this robocall\. We'll place/),
    ).toBeInTheDocument()
    // No payment method was ever vaulted or sent.
    expect(confirmSetupMock).not.toHaveBeenCalled()
    expect(authorizeBody).toEqual({})
  })

  it('bounces back to schedule if the send time elapses before payment', async () => {
    mockCreateDraft(560)
    mockSaveCardIntent()
    await gotoReview()

    // Freeze the clock past the chosen slot (mock-pick-future is 60 days out),
    // so goToPay sees the send time as elapsed at the review -> pay transition.
    vi.useFakeTimers()
    try {
      vi.setSystemTime(new Date(Date.now() + 61 * 86_400_000))
      fireEvent.click(
        screen.getByRole('button', { name: 'Continue to payment' }),
      )
      // Lands back on the schedule step with the past-time alert, not the pay
      // step, so createDraft never fires on a stale time.
      expect(
        screen.getByText(/Pick a send date and time in the future/),
      ).toBeInTheDocument()
      expect(screen.queryByText('Amount to authorize')).not.toBeInTheDocument()
    } finally {
      vi.useRealTimers()
    }
  })

  it('shows the deferred message when the hold is placed later', async () => {
    mockCreateDraft(560)
    mockSaveCardIntent()
    mockAuthorize('deferred', null, 'pending_payment')

    await gotoReview()
    await enterPay()
    await user.click(
      await screen.findByRole('button', { name: /Authorize \$5\.60/ }),
    )

    // Deferred: the success screen shows the card is saved and the hold will be
    // placed closer to the send date, with no authorized amount (no hold yet).
    expect(await screen.findByText("You're all set")).toBeInTheDocument()
    expect(
      screen.getByText(/authorize the estimated cost a few days before/),
    ).toBeInTheDocument()
  })

  it('prompts for another card on a decline and remounts on a FRESH SetupIntent', async () => {
    mockCreateDraft(560)
    // Distinct client secrets per call, so the post-decline remount is
    // verifiably a new SetupIntent (a SetupIntent confirms once).
    let cardIntentCalls = 0
    api.mock('POST /v1/outreach/robocall/save-card-intent', () => {
      cardIntentCalls += 1
      return {
        status: 200,
        data: {
          clientSecret: `seti_secret_${cardIntentCalls}`,
          customerId: 'cus_test_123',
        },
      }
    })
    mockAuthorize('hold_failed', null, 'hold_failed')

    await gotoReview()
    await enterPay()

    // First mount used the first SetupIntent.
    expect(await screen.findByTestId('stripe-elements')).toHaveAttribute(
      'data-client-secret',
      'seti_secret_1',
    )
    await user.click(screen.getByRole('button', { name: /Authorize \$5\.60/ }))

    expect(
      await screen.findByText('Your card was declined'),
    ).toBeInTheDocument()

    // Try another card re-fetches a fresh SetupIntent and re-mounts against it.
    await user.click(screen.getByRole('button', { name: 'Try another card' }))
    await waitFor(() =>
      expect(screen.getByTestId('stripe-elements')).toHaveAttribute(
        'data-client-secret',
        'seti_secret_2',
      ),
    )
    expect(
      screen.getByRole('button', { name: /Authorize \$5\.60/ }),
    ).toBeInTheDocument()
  })

  it('surfaces an inline error when the authorize request fails', async () => {
    mockCreateDraft(560)
    mockSaveCardIntent()
    api.mock('POST /v1/outreach/robocall/:outreachId/authorize', {
      status: 500,
      data: { message: 'boom' },
    })

    await gotoReview()
    await enterPay()
    const submit = await screen.findByRole('button', {
      name: /Authorize \$5\.60/,
    })
    await user.click(submit)

    // A friendly inline message, not a raw error, and still on the form.
    expect(
      await screen.findByText(/couldn't authorize your card/),
    ).toBeInTheDocument()
    expect(
      screen.getByRole('button', { name: /Authorize \$5\.60/ }),
    ).toBeInTheDocument()
  })

  it('does not double-submit: a second submit while one is in flight is a no-op', async () => {
    mockCreateDraft(560)
    mockSaveCardIntent()
    let authorizeCalls = 0
    api.mock('POST /v1/outreach/robocall/:outreachId/authorize', () => {
      authorizeCalls += 1
      return {
        status: 200,
        data: {
          status: 'authorized',
          settleState: 'authorized',
          authorizedAmountInCents: 560,
          promoDiscountInCents: null,
        },
      }
    })

    // Hold confirmSetup open so a second submit lands while the first is still
    // confirming.
    let releaseConfirm!: () => void
    confirmSetupMock.mockReturnValueOnce(
      new Promise((resolve) => {
        releaseConfirm = () =>
          resolve({ setupIntent: { payment_method: 'pm_test_123' } })
      }),
    )

    await gotoReview()
    await enterPay()
    const submit = await screen.findByRole('button', {
      name: /Authorize \$5\.60/,
    })
    await user.click(submit)

    // The button is disabled while in flight, and firing the form submit again
    // (the internal guard) does not start a second confirm.
    expect(submit).toBeDisabled()
    fireEvent.submit(submit.closest('form') as HTMLFormElement)
    expect(confirmSetupMock).toHaveBeenCalledTimes(1)

    releaseConfirm()
    expect(await screen.findByText("You're all set")).toBeInTheDocument()
    expect(confirmSetupMock).toHaveBeenCalledTimes(1)
    expect(authorizeCalls).toBe(1)
  })

  it('retries after an authorize throw WITHOUT re-confirming the card', async () => {
    mockCreateDraft(560)
    mockSaveCardIntent()
    let authorizeCalls = 0
    let lastAuthorizeBody: { paymentMethodId?: string } | null = null
    api.mock('POST /v1/outreach/robocall/:outreachId/authorize', ({ body }) => {
      authorizeCalls += 1
      lastAuthorizeBody = body
      if (authorizeCalls === 1)
        return { status: 500, data: { message: 'boom' } }
      return {
        status: 200,
        data: {
          status: 'authorized',
          settleState: 'authorized',
          authorizedAmountInCents: 560,
          promoDiscountInCents: null,
        },
      }
    })

    await gotoReview()
    await enterPay()
    const submit = await screen.findByRole('button', {
      name: /Authorize \$5\.60/,
    })

    // First attempt: confirmSetup succeeds (card vaulted), then authorize throws.
    await user.click(submit)
    expect(
      await screen.findByText(/couldn't authorize your card/),
    ).toBeInTheDocument()
    expect(confirmSetupMock).toHaveBeenCalledTimes(1)

    // Retry: must NOT re-confirm the already-vaulted card (a SetupIntent
    // confirms once), and must re-authorize with that same payment method.
    await user.click(screen.getByRole('button', { name: /Authorize \$5\.60/ }))
    expect(await screen.findByText("You're all set")).toBeInTheDocument()
    expect(confirmSetupMock).toHaveBeenCalledTimes(1)
    expect(authorizeCalls).toBe(2)
    expect(lastAuthorizeBody).toEqual({ paymentMethodId: 'pm_test_123' })
  })

  it('shows the Stripe error and skips authorize when confirmSetup fails', async () => {
    mockCreateDraft(560)
    mockSaveCardIntent()
    let authorizeCalls = 0
    api.mock('POST /v1/outreach/robocall/:outreachId/authorize', () => {
      authorizeCalls += 1
      return {
        status: 200,
        data: {
          status: 'authorized',
          settleState: 'authorized',
          authorizedAmountInCents: 560,
          promoDiscountInCents: null,
        },
      }
    })
    confirmSetupMock.mockResolvedValueOnce({
      error: { message: 'Your card number is incomplete.' },
    })

    await gotoReview()
    await enterPay()
    await user.click(
      await screen.findByRole('button', { name: /Authorize \$5\.60/ }),
    )

    expect(
      await screen.findByText('Your card number is incomplete.'),
    ).toBeInTheDocument()
    expect(authorizeCalls).toBe(0)
  })

  it('shows an error and skips authorize when no payment method comes back', async () => {
    mockCreateDraft(560)
    mockSaveCardIntent()
    let authorizeCalls = 0
    api.mock('POST /v1/outreach/robocall/:outreachId/authorize', () => {
      authorizeCalls += 1
      return {
        status: 200,
        data: {
          status: 'authorized',
          settleState: 'authorized',
          authorizedAmountInCents: 560,
          promoDiscountInCents: null,
        },
      }
    })
    confirmSetupMock.mockResolvedValueOnce({
      setupIntent: { payment_method: null },
    })

    await gotoReview()
    await enterPay()
    await user.click(
      await screen.findByRole('button', { name: /Authorize \$5\.60/ }),
    )

    expect(
      await screen.findByText(/couldn't read your saved card/),
    ).toBeInTheDocument()
    expect(authorizeCalls).toBe(0)
  })

  it('renders the create-draft error with a working retry', async () => {
    let createCalls = 0
    api.mock('POST /v1/outreach/robocall', () => {
      createCalls += 1
      return createCalls === 1
        ? { status: 500, data: { message: 'boom' } }
        : {
            status: 200,
            data: {
              outreachId: 42,
              billableCount: 80,
              amountInCents: 560,
              numberFeeInCents: 200,
              promoCode: null,
              promoDiscountInCents: 0,
              amountDueInCents: 560,
              coversTotal: false,
            },
          }
    })
    mockSaveCardIntent()

    await gotoReview()
    await enterPay()

    // The create-draft failure surfaces inline (not a raw error) with a retry.
    expect(
      await screen.findByText(/couldn't set up your payment just now/),
    ).toBeInTheDocument()

    // Try again re-creates the draft and the estimate + form appear.
    await user.click(screen.getByRole('button', { name: 'Try again' }))
    expect(await screen.findByText('Amount to authorize')).toBeInTheDocument()
  })

  it('shows the result on re-entry after authorizing, without re-running the money calls', async () => {
    let createCalls = 0
    let cardIntentCalls = 0
    api.mock('POST /v1/outreach/robocall', () => {
      createCalls += 1
      return {
        status: 200,
        data: {
          outreachId: 42,
          billableCount: 80,
          amountInCents: 560,
          numberFeeInCents: 200,
          promoCode: null,
          promoDiscountInCents: 0,
          amountDueInCents: 560,
          coversTotal: false,
        },
      }
    })
    api.mock('POST /v1/outreach/robocall/save-card-intent', () => {
      cardIntentCalls += 1
      return {
        status: 200,
        data: { clientSecret: 'seti_test_secret', customerId: 'cus_test_123' },
      }
    })
    mockAuthorize('authorized', 560, 'authorized')

    await gotoReview()
    await enterPay()
    await user.click(
      await screen.findByRole('button', { name: /Authorize \$5\.60/ }),
    )
    expect(await screen.findByText("You're all set")).toBeInTheDocument()
    expect(createCalls).toBe(1)
    expect(cardIntentCalls).toBe(1)

    // Back to review, then re-enter pay: the authorized result shows again —
    // no Authorize form, and no second create-draft / save-card-intent.
    await user.click(screen.getByLabelText('Back'))
    await user.click(
      await screen.findByRole('button', { name: 'Continue to payment' }),
    )

    expect(await screen.findByText("You're all set")).toBeInTheDocument()
    expect(
      screen.queryByRole('button', { name: /Authorize/ }),
    ).not.toBeInTheDocument()
    expect(createCalls).toBe(1)
    expect(cardIntentCalls).toBe(1)
  })

  it('does not tell the user to refresh on a noop outcome', async () => {
    mockCreateDraft(560)
    mockSaveCardIntent()
    mockAuthorize('noop', null, 'pending_payment')

    await gotoReview()
    await enterPay()
    await user.click(
      await screen.findByRole('button', { name: /Authorize \$5\.60/ }),
    )

    expect(await screen.findByText(/already set up/)).toBeInTheDocument()
    expect(screen.queryByText(/refresh/i)).not.toBeInTheDocument()
  })

  it('returns to compose from review, keeping the saved recording', async () => {
    await gotoReview()
    await user.click(screen.getByLabelText('Back'))

    // Back lands on compose with the saved clip intact (no re-record needed).
    expect(
      await screen.findByText(/Read the script below into your microphone/),
    ).toBeInTheDocument()
    expect(screen.getByText('Recording saved')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Continue' })).toBeEnabled()
  })

  it('opens the Stripe billing portal from the pay form to manage cards', async () => {
    mockCreateDraft(560)
    mockSaveCardIntent()

    // The reused portal-session call (POST /payments/purchase/portal-session)
    // is a legacy route, not a typed APIEndpoints key, so it's mocked as a raw
    // MSW handler rather than through api.mock.
    let portalCalls = 0
    mswServer.use(
      http.post('*/payments/purchase/portal-session', () => {
        portalCalls += 1
        return HttpResponse.json({
          redirectUrl: 'https://billing.stripe.test/session/1',
        })
      }),
    )

    // PaymentPortalButton redirects via window.location.href; capture it so
    // jsdom doesn't attempt an unimplemented navigation.
    const hrefSetter = vi.fn()
    const originalLocation = window.location
    Object.defineProperty(window, 'location', {
      configurable: true,
      value: {
        get href() {
          return 'http://localhost/'
        },
        set href(value: string) {
          hrefSetter(value)
        },
      },
    })

    try {
      await gotoReview()
      await enterPay()

      const manage = await screen.findByRole('button', {
        name: /Manage payment methods/,
      })
      await user.click(manage)

      await waitFor(() => expect(portalCalls).toBe(1))
      await waitFor(() =>
        expect(hrefSetter).toHaveBeenCalledWith(
          'https://billing.stripe.test/session/1',
        ),
      )
    } finally {
      Object.defineProperty(window, 'location', {
        configurable: true,
        value: originalLocation,
      })
    }
  })

  it('surfaces the billing portal link on the decline retry card', async () => {
    mockCreateDraft(560)
    mockSaveCardIntent()
    mockAuthorize('hold_failed', null, 'hold_failed')

    await gotoReview()
    await enterPay()
    await user.click(
      await screen.findByRole('button', { name: /Authorize \$5\.60/ }),
    )
    await screen.findByText('Your card was declined')

    // A declined candidate can both retry with a new card and reach the portal
    // to remove the failed one.
    expect(
      screen.getByRole('button', { name: 'Try another card' }),
    ).toBeInTheDocument()
    expect(
      screen.getByRole('button', { name: /Manage payment methods/ }),
    ).toBeInTheDocument()
  })

  describe('pro gate and drafts', () => {
    const GATE_LINE = 'Pro is needed before this call can go out.'

    // The free build path's only audience. Both Pro-gated voter-file reads
    // (the builder's count and a saved list's landline reach count) 403 for
    // this candidate, so the recommendation card — which carries its own
    // count — is what the step offers and what the summary prices off.
    const RECOMMENDATION = {
      variant: 'persuadeAffinity' as const,
      intent: 'persuade' as const,
      filter: { independentAffinity: true },
      count: 900,
      copy: {
        title: 'Persuadable independents',
        criteriaSummary: 'Moderate to high propensity voters',
      },
      existingFilterId: 1,
    }

    // The same card before it has ever been saved: the candidate names it,
    // the flow creates the list, and the count has to survive that.
    const NEW_RECOMMENDATION = {
      ...RECOMMENDATION,
      variant: 'persuadeUndecided' as const,
      copy: {
        title: 'Undecided persuadables',
        criteriaSummary: 'Undecided voters',
      },
      existingFilterId: null,
    }

    // Truthful for a free campaign: gp-api refuses list-detail without Pro.
    // The count reads are open to a free campaign now, so the picker prices
    // a saved list the same way it does for Pro.
    const mockFreeAudience = () => {
      let listDetailCalls = 0
      api.mock('GET /v1/contacts/list-detail', () => {
        listDetailCalls += 1
        return {
          status: 200,
          data: {
            demographics: { people: 1500, avgAge: null, avgIncome: null },
            reachability: {
              sms: null,
              robocall: 900,
              phoneBanking: null,
              doorKnocking: null,
              email: 0,
              polls: null,
            },
            outreachHistory: [],
          },
        }
      })
      api.mock('GET /v1/campaigns/mine/recommended-lists', {
        status: 200,
        data: [RECOMMENDATION],
      })
      return () => listDetailCalls
    }

    const FREE_GATE: OutreachGateState = {
      enabled: true,
      resolved: true,
      requirement: 'pro',
      twoStep: false,
      membership: {
        tier: 'free',
        texting: 'needs_verification',
        pinDelivery: null,
        isElectedOffice: false,
      },
      tcrCompliance: null,
    }

    const PRO_GATE: OutreachGateState = {
      enabled: true,
      resolved: true,
      requirement: null,
      twoStep: false,
      membership: {
        tier: 'pro',
        texting: 'cleared',
        pinDelivery: null,
        isElectedOffice: false,
      },
      tcrCompliance: null,
    }

    const DRAFT_SCRIPT =
      'Hi, this is Alex, and I am running for City Council. Paid for by ' +
      'Friends of Alex. Call me back at 202-555-0147.'

    const draftDetail = (
      overrides: Partial<OutreachDetail> = {},
    ): OutreachDetail => ({
      id: 88,
      createdAt: new Date('2026-08-20T12:00:00Z'),
      updatedAt: new Date('2026-08-20T12:00:00Z'),
      campaignId: 9,
      outreachType: 'robocall',
      projectId: null,
      name: 'Renters in 98103 robocall',
      status: 'draft',
      error: null,
      audienceRequest: null,
      script: DRAFT_SCRIPT,
      message: null,
      date: null,
      imageUrl: null,
      voterFileFilterId: 1,
      doorKnockingRouteId: null,
      phoneListId: null,
      identityId: null,
      didState: null,
      didNpaSubset: [],
      title: null,
      textCount: null,
      billableTextCount: null,
      campaignPlanDueDate: null,
      organizationSlug: 'campaign-9',
      archivedAt: null,
      robocall: {
        audioKey: 'robocall/42/clip.webm',
        callbackNumber: '+12025550147',
        billableCount: null,
      },
      ...overrides,
    })

    const mockSaveDraft = () => {
      const bodies: unknown[] = []
      api.mock('POST /v1/outreach/drafts', ({ body }) => {
        bodies.push(body)
        return { status: 200, data: draftDetail({ id: 77 }) }
      })
      return bodies
    }

    // Build mode drops the schedule, review and pay steps: purpose ->
    // audience -> compose, whose Continue is the draft save (design:
    // flowContinue opens the gate on the robocall "what" step).
    const buildToCompose = async (onClose: () => void = vi.fn()) => {
      mockDraft()
      mockSavedLists()
      mockFreeAudience()
      render(<RobocallFlow source="outreach_page" open onClose={onClose} />)
      fireEvent.click(screen.getByText('Persuade likely voters'))
      await user.click(await screen.findByText('Persuadable independents'))
      await user.click(
        await screen.findByRole('button', { name: /Continue \(900\)/ }),
      )
      await screen.findByText(/Read the script below into your microphone/)
      mockAudioUpload()
      await user.click(screen.getByRole('button', { name: 'Start recording' }))
      await user.click(screen.getByRole('button', { name: 'Stop recording' }))
      await user.click(screen.getByRole('button', { name: 'Save' }))
      await waitFor(() =>
        expect(
          screen.getByRole('button', { name: /^(Continue|Join Pro to send)$/ }),
        ).toBeEnabled(),
      )
    }

    const saveDraft = () =>
      user.click(
        screen.getByRole('button', { name: /^(Continue|Join Pro to send)$/ }),
      )

    // The banner rides every build-mode step, so its explainer can open the
    // gate long before there is a draft. Finishing there must hand the
    // candidate back the step they were on — landing them on schedule would
    // throw away the audience and the recording they just made.
    it('keeps the build intact when the upgrade starts from the banner', async () => {
      gateRef.set(FREE_GATE)
      const bodies = mockSaveDraft()
      mockDraft()
      mockSavedLists()
      mockFreeAudience()
      render(<RobocallFlow source="outreach_page" open onClose={vi.fn()} />)

      fireEvent.click(screen.getByText('Persuade likely voters'))
      await user.click(await screen.findByText('Persuadable independents'))

      await user.click(screen.getByText(GATE_LINE))
      await user.click(await screen.findByRole('button', { name: 'Join Pro' }))
      expect(await screen.findByTestId('pro-upgrade-flow')).toBeInTheDocument()

      act(() => gateRef.set(PRO_GATE))
      await user.click(screen.getByRole('button', { name: 'Finish upgrade' }))

      // Back on the audience step with the audience still picked, not dropped
      // on schedule against a draft that was never written.
      expect(
        await screen.findByText('Persuadable independents'),
      ).toBeInTheDocument()
      expect(bodies).toEqual([])
    })

    // The whole free build path, with every Pro-gated read answering the way
    // gp-api really answers it: nothing asks list-detail for a count, and
    // the build ends on compose with no review or schedule step behind it.
    it('reaches compose with the audience priced', async () => {
      gateRef.set(FREE_GATE)
      mockSaveDraft()
      await buildToCompose()

      expect(
        screen.queryByRole('button', { name: 'Save draft' }),
      ).not.toBeInTheDocument()
      expect(
        screen.queryByText('Ready to send your robocall?'),
      ).not.toBeInTheDocument()
    })

    // The FIRST time a recommendation is taken there is no saved list yet, so
    // it goes through createRecommendedList rather than the reuse branch,
    // and the build has to reach compose off that list.
    it('saves a recommendation taken for the first time and reaches compose', async () => {
      gateRef.set(FREE_GATE)
      mockSaveDraft()
      mockDraft()
      mockSavedLists()
      mockFreeAudience()
      api.mock('GET /v1/campaigns/mine/recommended-lists', {
        status: 200,
        data: [NEW_RECOMMENDATION],
      })
      api.mock('POST /v1/voters/voter-file/filter', {
        status: 200,
        data: { id: 71, name: 'Undecided persuadables' },
      })
      render(<RobocallFlow source="outreach_page" open onClose={vi.fn()} />)

      fireEvent.click(screen.getByText('Persuade likely voters'))
      // A card with no saved list behind it opens the naming drawer, and its
      // Continue is what creates the list.
      await user.click(await screen.findByText('Undecided persuadables'))
      expect(await screen.findByLabelText('List name')).toHaveValue(
        'Undecided persuadables',
      )
      await user.click(await screen.findByRole('button', { name: 'Continue' }))
      await screen.findByText(/Read the script below into your microphone/)
      mockAudioUpload()
      await user.click(screen.getByRole('button', { name: 'Start recording' }))
      await user.click(screen.getByRole('button', { name: 'Stop recording' }))
      await user.click(screen.getByRole('button', { name: 'Save' }))
      await waitFor(() =>
        expect(screen.getByRole('button', { name: 'Continue' })).toBeEnabled(),
      )
    })

    // The banner's gate opens the wizard on its first step, whose Back is the
    // wizard's own exit. Wired straight to onClose it shut the sheet on a
    // candidate who had only wanted to read what Pro was.
    it('keeps the build when Back is pressed on the banner-opened gate', async () => {
      gateRef.set(FREE_GATE)
      mockSaveDraft()
      mockDraft()
      mockSavedLists()
      mockFreeAudience()
      const onClose = vi.fn()
      render(<RobocallFlow source="outreach_page" open onClose={onClose} />)

      fireEvent.click(screen.getByText('Persuade likely voters'))
      await user.click(await screen.findByText('Persuadable independents'))

      await user.click(screen.getByText(GATE_LINE))
      await user.click(await screen.findByRole('button', { name: 'Join Pro' }))
      expect(await screen.findByTestId('pro-upgrade-flow')).toBeInTheDocument()

      await user.click(screen.getByRole('button', { name: 'Finish later' }))

      expect(
        await screen.findByText('Persuadable independents'),
      ).toBeInTheDocument()
      expect(onClose).not.toHaveBeenCalled()
    })

    it('saves the robocall as a draft and opens the Pro interstitial', async () => {
      gateRef.set(FREE_GATE)
      const bodies = mockSaveDraft()

      await buildToCompose()
      expect(screen.getByText(GATE_LINE)).toBeInTheDocument()
      await saveDraft()

      expect(await screen.findByTestId('pro-upgrade-flow')).toBeInTheDocument()
      expect(bodies).toEqual([
        expect.objectContaining({
          outreachType: 'robocall',
          name: 'Renters in 98103 robocall',
          voterFileFilterId: 1,
          audioKey: 'robocall/42/clip.webm',
          callbackNumber: '+12025550147',
        }),
      ])
    })

    it('with per-campaign pricing on, no banner: the compose button opens the pitch as a dialog over the compose step', async () => {
      planFlagRef.enabled = true
      gateRef.set(FREE_GATE)
      mockSaveDraft()

      await buildToCompose()
      expect(screen.queryByText(GATE_LINE)).not.toBeInTheDocument()
      expect(screen.queryByText('Pro is needed', { exact: false })).toBeNull()
      await user.click(screen.getByRole('button', { name: 'Join Pro to send' }))

      const dialog = await screen.findByRole('dialog', {
        name: 'Join Pro to send this robocall',
      })
      expect(
        within(dialog).getByRole('button', { name: 'Join Pro for $299' }),
      ).toBeInTheDocument()
      expect(screen.queryByTestId('pro-upgrade-flow')).not.toBeInTheDocument()
      expect(document.querySelector('.lucide-lock')).toBeNull()
      expect(screen.queryByText(GATE_LINE)).not.toBeInTheDocument()

      await user.click(
        within(dialog).getByRole('button', { name: 'Join Pro for $299' }),
      )

      expect(await screen.findByTestId('pro-upgrade-flow')).toBeInTheDocument()
    })

    it('with per-campaign pricing on, the X returns to the compose step with the draft saved', async () => {
      planFlagRef.enabled = true
      gateRef.set(FREE_GATE)
      const bodies = mockSaveDraft()
      const onClose = vi.fn()

      await buildToCompose(onClose)
      await user.click(screen.getByRole('button', { name: 'Join Pro to send' }))
      await user.click(
        within(
          await screen.findByRole('dialog', {
            name: 'Join Pro to send this robocall',
          }),
        ).getByRole('button', { name: 'Close' }),
      )

      await waitFor(() =>
        expect(
          screen.queryByRole('dialog', {
            name: 'Join Pro to send this robocall',
          }),
        ).not.toBeInTheDocument(),
      )
      expect(onClose).not.toHaveBeenCalled()
      expect(
        screen.getByText(/Read the script below into your microphone/),
      ).toBeInTheDocument()
      expect(bodies).toHaveLength(1)
      // What the saved row holds is what gets paid for, so it cannot be
      // edited from here.
      expect(
        screen.queryByRole('button', { name: 'Back' }),
      ).not.toBeInTheDocument()
      await waitFor(() =>
        expect(
          screen.getByRole('textbox', { name: 'Robocall script' }),
        ).toHaveAttribute('contenteditable', 'false'),
      )

      // The row is saved: the button opens the pitch for it again rather
      // than writing a second draft.
      await user.click(screen.getByRole('button', { name: 'Join Pro to send' }))
      expect(
        await screen.findByRole('dialog', {
          name: 'Join Pro to send this robocall',
        }),
      ).toBeInTheDocument()
      expect(bodies).toHaveLength(1)
    })

    describe('reopening a saved draft that needs Pro, with per-campaign pricing on', () => {
      const PITCH = 'Join Pro to send this robocall'

      const openSaved = (resumeStartsOnWizard = false) => {
        planFlagRef.enabled = true
        gateRef.set(FREE_GATE)
        mockSavedLists()
        mockFreeAudience()
        const onClose = vi.fn()
        render(
          <RobocallFlow
            source="outreach_page"
            open
            onClose={onClose}
            resumeDraft={draftDetail()}
            resumeStartsOnWizard={resumeStartsOnWizard}
          />,
        )
        return { onClose }
      }

      const closePitch = async () =>
        user.click(
          within(await screen.findByRole('dialog', { name: PITCH })).getByRole(
            'button',
            { name: 'Close' },
          ),
        )

      it('puts the pitch over the draft schedule step, not over a blank sheet', async () => {
        openSaved()

        await screen.findByRole('dialog', { name: PITCH })

        expect(screen.queryByTestId('pro-upgrade-flow')).not.toBeInTheDocument()
        expect(
          screen.getByLabelText('Name', { selector: 'input' }),
        ).toBeInTheDocument()
      })

      it('keeps the step on the X, and its button reopens the pitch instead of going on to pay', async () => {
        const { onClose } = openSaved()
        await closePitch()

        await waitFor(() =>
          expect(
            screen.queryByRole('dialog', { name: PITCH }),
          ).not.toBeInTheDocument(),
        )
        expect(onClose).not.toHaveBeenCalled()
        expect(
          screen.queryByRole('button', { name: 'Back' }),
        ).not.toBeInTheDocument()
        expect(
          screen.queryByRole('button', { name: 'Continue' }),
        ).not.toBeInTheDocument()

        await user.click(
          screen.getByRole('button', { name: 'Join Pro to send' }),
        )
        expect(
          await screen.findByRole('dialog', { name: PITCH }),
        ).toBeInTheDocument()
      })

      it('opens the wizard from the drawer and leaves the step behind it on exit', async () => {
        const { onClose } = openSaved(true)

        expect(
          await screen.findByTestId('pro-upgrade-flow'),
        ).toBeInTheDocument()
        await user.click(screen.getByRole('button', { name: 'Finish later' }))

        await waitFor(() =>
          expect(
            screen.queryByTestId('pro-upgrade-flow'),
          ).not.toBeInTheDocument(),
        )
        expect(onClose).not.toHaveBeenCalled()
      })
    })

    it('switches into resume mode when a draft already exists', async () => {
      gateRef.set(FREE_GATE)
      api.mock('POST /v1/outreach/drafts', {
        status: 409,
        data: { message: 'already', existingId: 55 },
      })
      const detailRequests: string[] = []
      api.mock('GET /v1/outreach/:id', ({ params }) => {
        detailRequests.push(params.id)
        return { status: 200, data: draftDetail({ id: 55 }) }
      })

      await buildToCompose()
      await saveDraft()

      await waitFor(() => expect(detailRequests).toEqual(['55']))
      expect(await screen.findByTestId('pro-upgrade-flow')).toBeInTheDocument()
    })

    // The requirement clears while the upgrade's own success screen is
    // still up. The gate must stay put until the candidate presses Continue
    // there, and then land them on the schedule step: a resumed row has no
    // send date, and review is one enabled button from the pay step.
    it('lands the 409 resume on the schedule step once the upgrade completes', async () => {
      gateRef.set(FREE_GATE)
      api.mock('POST /v1/outreach/drafts', {
        status: 409,
        data: { message: 'already', existingId: 55 },
      })
      api.mock('GET /v1/outreach/:id', {
        status: 200,
        data: draftDetail({ id: 55 }),
      })

      await buildToCompose()
      await saveDraft()
      await screen.findByTestId('pro-upgrade-flow')

      act(() => gateRef.set(PRO_GATE))

      // Still on the upgrade's success screen, not dumped back into the flow.
      expect(screen.getByTestId('pro-upgrade-flow')).toBeInTheDocument()

      await user.click(screen.getByRole('button', { name: 'Finish upgrade' }))

      expect(await screen.findByLabelText('Name')).toBeInTheDocument()
      expect(
        screen.queryByRole('button', { name: 'Continue to payment' }),
      ).not.toBeInTheDocument()
    })

    it('reports a failed draft save on the compose step', async () => {
      gateRef.set(FREE_GATE)
      api.mock('POST /v1/outreach/drafts', {
        status: 500,
        data: { message: 'boom' },
      })

      await buildToCompose()
      await saveDraft()

      expect(
        await screen.findByText("We couldn't save this draft. Try again."),
      ).toBeInTheDocument()
      expect(screen.queryByTestId('pro-upgrade-flow')).not.toBeInTheDocument()
    })

    it("keeps the resumed draft's list when the saved lists are already cached", async () => {
      // The second open of a draft: the lists query answered on the first,
      // so the preselect applies synchronously and the flow's open-time
      // reset runs after it. The list must survive that reset.
      mockSavedLists()
      mockListDetail(400)
      testQueryClient.setQueryData(outreachAudienceListsKey('test-org'), [
        { id: 1, name: 'Renters in 98103' },
        { id: 2, name: 'All registered voters' },
      ])

      render(
        <RobocallFlow
          source="outreach_page"
          open
          onClose={vi.fn()}
          resumeDraft={draftDetail()}
        />,
      )

      await screen.findByLabelText('Name')
      await waitFor(() =>
        expect(
          screen.queryByText(
            'The voter list for this call is no longer available.',
          ),
        ).not.toBeInTheDocument(),
      )
      // Give the (buggy) reset a full tick to clear the selection before
      // asserting it stayed.
      await new Promise((resolve) => setTimeout(resolve, 50))
      expect(
        screen.queryByText(
          'The voter list for this call is no longer available.',
        ),
      ).not.toBeInTheDocument()
    })

    it('blocks the resume when the draft list is gone', async () => {
      gateRef.set(PRO_GATE)
      api.mock('GET /v1/voters/voter-file/filters', { status: 200, data: [] })

      render(
        <RobocallFlow
          source="outreach_page"
          open
          onClose={vi.fn()}
          resumeDraft={draftDetail()}
        />,
      )

      expect(
        await screen.findByText(
          'The voter list for this call is no longer available.',
        ),
      ).toBeInTheDocument()
      await user.click(screen.getByText('Pick a date'))
      await user.click(await screen.findByText('mock-pick-future'))
      await user.click(screen.getByRole('combobox', { name: /Send time/ }))
      await user.click(await screen.findByRole('option', { name: '10:00 AM' }))
      expect(screen.getByRole('button', { name: 'Continue' })).toBeDisabled()
    })

    it('opens a duplicate on the audience step seeded from the original, and never writes to it', async () => {
      gateRef.set(PRO_GATE)
      mockSavedLists()
      mockListDetail(80)
      const writes: string[] = []
      api.mock('POST /v1/outreach/drafts', ({ body }) => {
        writes.push(`create ${JSON.stringify(body)}`)
        return { status: 200, data: draftDetail({ id: 77 }) }
      })
      api.mock('PUT /v1/outreach/drafts/:id', ({ params }) => {
        writes.push(`update ${params.id}`)
        return { status: 200, data: draftDetail({ id: Number(params.id) }) }
      })

      render(
        <RobocallFlow
          source="duplicate"
          open
          onClose={vi.fn()}
          duplicateOf={draftDetail({ status: 'completed' })}
        />,
      )

      expect(
        (await screen.findAllByText('Who do you want to reach?')).length,
      ).toBeGreaterThan(0)
      expect(await screen.findByText('Renters in 98103')).toBeInTheDocument()
      await user.click(
        await screen.findByRole('button', { name: /Continue \(80\)/ }),
      )

      expect(
        await screen.findByDisplayValue(
          'Duplicate - Renters in 98103 robocall',
        ),
      ).toBeInTheDocument()
      await user.click(screen.getByText('Pick a date'))
      await user.click(await screen.findByText('mock-pick-future'))
      await user.click(screen.getByRole('combobox', { name: /Send time/ }))
      await user.click(await screen.findByRole('option', { name: '10:00 AM' }))
      await user.click(screen.getByRole('button', { name: 'Continue' }))

      await screen.findByText(/Read the script below into your microphone/)
      expect(screen.getAllByText(/Hi, this is Alex/).length).toBeGreaterThan(0)
      expect(screen.queryByText(/Getting your callback number/)).toBeNull()
      expect(writes.filter((w) => w.includes('88'))).toEqual([])
    })

    it('opens a cleared draft at the schedule step and converts it', async () => {
      gateRef.set(PRO_GATE)
      mockSavedLists()
      mockListDetail(80)
      mockSaveCardIntent()
      const bodies: unknown[] = []
      api.mock('POST /v1/outreach/robocall', ({ body }) => {
        bodies.push(body)
        return {
          status: 200,
          data: {
            outreachId: 88,
            billableCount: 80,
            amountInCents: 560,
            numberFeeInCents: 200,
            promoCode: null,
            promoDiscountInCents: 0,
            amountDueInCents: 560,
            coversTotal: false,
          },
        }
      })

      render(
        <RobocallFlow
          source="outreach_page"
          open
          onClose={vi.fn()}
          resumeDraft={draftDetail()}
        />,
      )

      await screen.findByLabelText('Name')
      expect(screen.queryByText(GATE_LINE)).not.toBeInTheDocument()
      // Purpose and compose were settled when the draft was saved; Back
      // reaches only the audience step, to send to a different list.
      expect(screen.getByRole('button', { name: 'Back' })).toBeInTheDocument()
      await user.click(screen.getByText('Pick a date'))
      await user.click(await screen.findByText('mock-pick-future'))
      await user.click(screen.getByRole('combobox', { name: /Send time/ }))
      await user.click(await screen.findByRole('option', { name: '10:00 AM' }))
      const continueBtn = screen.getByRole('button', { name: 'Continue' })
      await waitFor(() => expect(continueBtn).toBeEnabled())
      await user.click(continueBtn)

      await user.click(
        await screen.findByRole('button', { name: 'Continue to payment' }),
      )

      await waitFor(() =>
        expect(bodies).toEqual([
          expect.objectContaining({
            draftOutreachId: 88,
            audioKey: 'robocall/42/clip.webm',
            callbackNumber: '+12025550147',
            voterFileFilterId: 1,
            script: DRAFT_SCRIPT,
          }),
        ]),
      )
    })

    it('lets a reopened draft go Back from pay, back to a draft, and convert again', async () => {
      gateRef.set(PRO_GATE)
      mockSavedLists()
      mockListDetail(80)
      mockSaveCardIntent()
      const bodies: Array<{ draftOutreachId?: number }> = []
      api.mock('POST /v1/outreach/robocall', ({ body }) => {
        bodies.push(body)
        return {
          status: 200,
          data: {
            outreachId: 88,
            billableCount: 80,
            amountInCents: 560,
            numberFeeInCents: 200,
            promoCode: null,
            promoDiscountInCents: 0,
            amountDueInCents: 560,
            coversTotal: false,
          },
        }
      })
      const returned: string[] = []
      api.mock(
        'POST /v1/outreach/robocall/:outreachId/return-to-draft',
        ({ params }) => {
          returned.push(params.outreachId)
          return { status: 200, data: { returned: true } }
        },
      )

      render(
        <RobocallFlow
          source="outreach_page"
          open
          onClose={vi.fn()}
          resumeDraft={draftDetail()}
        />,
      )
      await screen.findByLabelText('Name')
      await user.click(screen.getByText('Pick a date'))
      await user.click(await screen.findByText('mock-pick-future'))
      await user.click(screen.getByRole('combobox', { name: /Send time/ }))
      await user.click(await screen.findByRole('option', { name: '10:00 AM' }))
      const continueBtn = screen.getByRole('button', { name: 'Continue' })
      await waitFor(() => expect(continueBtn).toBeEnabled())
      await user.click(continueBtn)
      await user.click(
        await screen.findByRole('button', { name: 'Continue to payment' }),
      )
      await waitFor(() => expect(bodies).toHaveLength(1))

      await user.click(screen.getByRole('button', { name: 'Back' }))
      await user.click(
        await screen.findByRole('button', { name: 'Continue to payment' }),
      )

      expect(returned).toEqual(['88'])
      await waitFor(() => expect(bodies).toHaveLength(2))
      expect(bodies[1]).toEqual(
        expect.objectContaining({ draftOutreachId: 88 }),
      )
    })

    // A hold_failed robocall resends through the same resume path: it lands on
    // the schedule step with its past send date dropped, so a fresh future
    // date is required before it converts (draftOutreachId) and authorizes.
    const holdFailedDetail = (): OutreachDetail =>
      draftDetail({
        status: 'pending_payment',
        robocall: {
          audioKey: 'robocall/42/clip.webm',
          callbackNumber: '+12025550147',
          billableCount: 80,
          settleState: 'hold_failed',
        },
      })

    it('resumes a payment-failed robocall, re-picks a date, converts and authorizes', async () => {
      vi.mocked(trackEvent).mockClear()
      gateRef.set(PRO_GATE)
      mockSavedLists()
      mockListDetail(80)
      mockSaveCardIntent()
      mockAuthorize('authorized', 560, 'authorized')
      const bodies: Array<Record<string, unknown>> = []
      api.mock('POST /v1/outreach/robocall', ({ body }) => {
        bodies.push(body)
        return {
          status: 200,
          data: {
            outreachId: 88,
            billableCount: 80,
            amountInCents: 560,
            numberFeeInCents: 200,
            promoCode: null,
            promoDiscountInCents: 0,
            amountDueInCents: 560,
            coversTotal: false,
          },
        }
      })

      render(
        <RobocallFlow
          source="outreach_page"
          open
          onClose={vi.fn()}
          resumeStartsOnWizard
          resumeDraft={holdFailedDetail()}
        />,
      )

      // Lands on schedule; the past send date is not pre-filled, so Continue
      // stays disabled until a fresh future date is picked.
      await screen.findByLabelText('Name')
      expect(screen.getByRole('button', { name: 'Continue' })).toBeDisabled()

      await user.click(screen.getByText('Pick a date'))
      await user.click(await screen.findByText('mock-pick-future'))
      await user.click(screen.getByRole('combobox', { name: /Send time/ }))
      await user.click(await screen.findByRole('option', { name: '10:00 AM' }))
      const continueBtn = screen.getByRole('button', { name: 'Continue' })
      await waitFor(() => expect(continueBtn).toBeEnabled())
      await user.click(continueBtn)

      await user.click(
        await screen.findByRole('button', { name: 'Continue to payment' }),
      )
      await user.click(
        await screen.findByRole('button', { name: /Authorize \$5\.60/ }),
      )

      expect(await screen.findByText("You're all set")).toBeInTheDocument()
      await waitFor(() =>
        expect(bodies).toEqual([
          expect.objectContaining({
            draftOutreachId: 88,
            audioKey: 'robocall/42/clip.webm',
            callbackNumber: '+12025550147',
            voterFileFilterId: 1,
          }),
        ]),
      )
      // The row keeps no purpose, so the resume's `custom` is a stand-in and
      // the completion must not report it.
      const completed = vi
        .mocked(trackEvent)
        .mock.calls.find(
          ([event]) =>
            event === EVENTS.Dashboard.VoterContact.CampaignCompleted,
        )
      expect(completed?.[1]).toBeDefined()
      expect(completed?.[1]).not.toHaveProperty('purpose')
    })

    // A resend can swap its list: Back reaches the audience step and stops
    // there, so the recording and script stay the ones already approved.
    it('lets a resumed robocall go back to the audience step and send to another list', async () => {
      gateRef.set(PRO_GATE)
      mockSavedLists()
      mockListDetail(80)
      mockSaveCardIntent()
      mockAuthorize('authorized', 560, 'authorized')
      const bodies: Array<Record<string, unknown>> = []
      api.mock('POST /v1/outreach/robocall', ({ body }) => {
        bodies.push(body)
        return {
          status: 200,
          data: {
            outreachId: 88,
            billableCount: 80,
            amountInCents: 560,
            numberFeeInCents: 200,
            promoCode: null,
            promoDiscountInCents: 0,
            amountDueInCents: 560,
            coversTotal: false,
          },
        }
      })

      render(
        <RobocallFlow
          source="outreach_page"
          open
          onClose={vi.fn()}
          resumeStartsOnWizard
          resumeDraft={holdFailedDetail()}
        />,
      )

      await screen.findByLabelText('Name')
      await user.click(screen.getByLabelText('Back'))

      // The audience step is as far back as a resume goes.
      expect(
        await screen.findByRole('heading', {
          level: 3,
          name: 'Who do you want to reach?',
        }),
      ).toBeInTheDocument()
      expect(screen.queryByLabelText('Back')).not.toBeInTheDocument()

      await user.click(await screen.findByText('Renters in 98103'))
      await user.click(await screen.findByText('All registered voters'))
      await user.click(
        await screen.findByRole('button', { name: /Continue \(80\)/ }),
      )

      await screen.findByLabelText('Name')
      await user.click(screen.getByText('Pick a date'))
      await user.click(await screen.findByText('mock-pick-future'))
      await user.click(screen.getByRole('combobox', { name: /Send time/ }))
      await user.click(await screen.findByRole('option', { name: '10:00 AM' }))
      const continueBtn = screen.getByRole('button', { name: 'Continue' })
      await waitFor(() => expect(continueBtn).toBeEnabled())
      await user.click(continueBtn)

      await user.click(
        await screen.findByRole('button', { name: 'Continue to payment' }),
      )
      await user.click(
        await screen.findByRole('button', { name: /Authorize \$5\.60/ }),
      )

      expect(await screen.findByText("You're all set")).toBeInTheDocument()
      await waitFor(() =>
        expect(bodies).toEqual([
          expect.objectContaining({
            draftOutreachId: 88,
            audioKey: 'robocall/42/clip.webm',
            voterFileFilterId: 2,
          }),
        ]),
      )
    })

    // Back from review lands on schedule, never on compose, whose Continue a
    // resumed row could not satisfy.
    it('walks a resumed robocall back from review to schedule, not compose', async () => {
      gateRef.set(PRO_GATE)
      mockSavedLists()
      mockListDetail(80)

      render(
        <RobocallFlow
          source="outreach_page"
          open
          onClose={vi.fn()}
          resumeStartsOnWizard
          resumeDraft={holdFailedDetail()}
        />,
      )

      await screen.findByLabelText('Name')
      await user.click(screen.getByText('Pick a date'))
      await user.click(await screen.findByText('mock-pick-future'))
      await user.click(screen.getByRole('combobox', { name: /Send time/ }))
      await user.click(await screen.findByRole('option', { name: '10:00 AM' }))
      const continueBtn = screen.getByRole('button', { name: 'Continue' })
      await waitFor(() => expect(continueBtn).toBeEnabled())
      await user.click(continueBtn)

      await screen.findByRole('button', { name: 'Continue to payment' })
      await user.click(screen.getByLabelText('Back'))

      expect(await screen.findByLabelText('Name')).toBeInTheDocument()
    })

    // A free-offer link that lands on a saved draft carries the offer's
    // list too. Back to the audience step keeps the draft's own list there
    // rather than letting the offer swap its list in and bounce on.
    it('keeps a resumed robocall on the audience step when a free-offer link opened it', async () => {
      gateRef.set(PRO_GATE)
      mockFreeOffer = {
        offer: {
          eligible: true,
          variant: 'freeOfferElectionEveRobocall',
          count: 852,
          coveredCalls: 8844,
        },
      }
      api.mock('GET /v1/voters/voter-file/filters', {
        status: 200,
        data: [
          { id: 1, name: 'Renters in 98103' },
          { id: 501, name: 'Promotional robocall' },
        ],
      })
      api.mock('GET /v1/campaigns/mine/recommended-lists', ({ query }) => ({
        status: 200,
        data:
          query.variant === 'freeOfferElectionEveRobocall'
            ? [
                {
                  variant: 'freeOfferElectionEveRobocall',
                  intent: 'electionDay',
                  filter: { voterStatus: ['Super', 'Likely'] },
                  count: 852,
                  copy: {
                    title: 'Landline voters in selected precincts',
                    criteriaSummary: 'Landline voters in half your precincts.',
                  },
                  existingFilterId: 501,
                },
              ]
            : [],
      }))
      mockListDetail(80)

      render(
        <RobocallFlow
          source="outreach_page"
          open
          onClose={vi.fn()}
          resumeStartsOnWizard
          resumeDraft={holdFailedDetail()}
          preselectedRecommendedVariant="freeOfferElectionEveRobocall"
        />,
      )

      await screen.findByLabelText('Name')
      await user.click(screen.getByLabelText('Back'))

      expect(
        await screen.findByRole('heading', {
          level: 3,
          name: 'Who do you want to reach?',
        }),
      ).toBeInTheDocument()
      expect(await screen.findByText('Renters in 98103')).toBeInTheDocument()
      await new Promise((resolve) => setTimeout(resolve, 300))
      expect(screen.queryByLabelText('Name')).not.toBeInTheDocument()
      mockFreeOffer = { offer: null }
    })

    it('shows the decline retry card when a resumed resend is declined again', async () => {
      gateRef.set(PRO_GATE)
      mockSavedLists()
      mockListDetail(80)
      mockCreateDraft(560, 88)
      mockSaveCardIntent()
      mockAuthorize('hold_failed', null, 'hold_failed')

      render(
        <RobocallFlow
          source="outreach_page"
          open
          onClose={vi.fn()}
          resumeStartsOnWizard
          resumeDraft={holdFailedDetail()}
        />,
      )

      await screen.findByLabelText('Name')
      await user.click(screen.getByText('Pick a date'))
      await user.click(await screen.findByText('mock-pick-future'))
      await user.click(screen.getByRole('combobox', { name: /Send time/ }))
      await user.click(await screen.findByRole('option', { name: '10:00 AM' }))
      const continueBtn = screen.getByRole('button', { name: 'Continue' })
      await waitFor(() => expect(continueBtn).toBeEnabled())
      await user.click(continueBtn)

      await user.click(
        await screen.findByRole('button', { name: 'Continue to payment' }),
      )
      await user.click(
        await screen.findByRole('button', { name: /Authorize \$5\.60/ }),
      )

      expect(
        await screen.findByText('Your card was declined'),
      ).toBeInTheDocument()
      expect(
        screen.getByRole('button', { name: 'Try another card' }),
      ).toBeInTheDocument()
    })

    it('reports the saved draft', async () => {
      gateRef.set(FREE_GATE)
      mockSaveDraft()

      await buildToCompose()
      await saveDraft()
      await screen.findByTestId('pro-upgrade-flow')

      expect(vi.mocked(trackEvent)).toHaveBeenCalledWith(
        EVENTS.Outreach.Draft.Saved,
        { channel: 'robocall' },
      )
    })

    it('reports the purpose on the campaign the saved draft creates', async () => {
      vi.mocked(trackEvent).mockClear()
      gateRef.set(FREE_GATE)
      mockSaveDraft()

      await buildToCompose()
      await saveDraft()
      await screen.findByTestId('pro-upgrade-flow')

      expect(vi.mocked(trackEvent)).toHaveBeenCalledWith(
        EVENTS.Dashboard.VoterContact.CampaignCreated,
        expect.objectContaining({
          medium: 'robocall',
          purpose: 'persuade_voters',
        }),
      )
    })

    // A 409 wrote nothing — the campaign already had the row — so it is not
    // a save.
    it('reports no save when the draft already existed', async () => {
      vi.mocked(trackEvent).mockClear()
      gateRef.set(FREE_GATE)
      api.mock('POST /v1/outreach/drafts', {
        status: 409,
        data: { message: 'already', existingId: 55 },
      })
      api.mock('GET /v1/outreach/:id', {
        status: 200,
        data: draftDetail({ id: 55 }),
      })

      await buildToCompose()
      await saveDraft()
      await screen.findByTestId('pro-upgrade-flow')

      expect(vi.mocked(trackEvent)).not.toHaveBeenCalledWith(
        EVENTS.Outreach.Draft.Saved,
        expect.anything(),
      )
    })

    it('renders no banner and keeps the schedule step with the flag off', async () => {
      mockDraft()
      mockSavedLists()
      mockListDetail(80)
      render(<RobocallFlow source="outreach_page" open onClose={vi.fn()} />)
      fireEvent.click(screen.getByText('Persuade likely voters'))
      await user.click(await screen.findByText('Choose a voter list'))
      await user.click(await screen.findByText('Renters in 98103'))
      await user.click(
        await screen.findByRole('button', { name: /Continue \(80\)/ }),
      )

      expect(await screen.findByLabelText('Name')).toBeInTheDocument()
      expect(screen.queryByText(GATE_LINE)).not.toBeInTheDocument()
    })
  })
})
