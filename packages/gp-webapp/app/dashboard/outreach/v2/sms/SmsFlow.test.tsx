import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react'
import type { Editor } from '@tiptap/react'
import type { CropperProps, CropperRef } from 'react-advanced-cropper'
import userEvent from '@testing-library/user-event'
import { render, testQueryClient } from 'helpers/test-utils/render'
import { api } from 'helpers/test-utils/api-mocking'
import type { OutreachDetail, SmsDraftRequest } from '@goodparty_org/contracts'
import { createOutreach } from 'helpers/createOutreach'
import {
  createOutreachDraft,
  updateOutreachDraft,
} from 'helpers/createOutreachDraft'
import { Toaster } from '@styleguide'
import { Button } from '@styleguide/components/ui/button'
import { makePerson } from 'app/dashboard/contacts/crm/shared/test-fixtures'
import type { Person } from 'app/dashboard/contacts/crm/shared/contacts-types'
import {
  createP2pPhoneList,
  getP2pPhoneListBuildStatus,
  type PhoneListBuildStatusResult,
} from 'helpers/createP2pPhoneList'
import { EVENTS, trackEvent } from 'helpers/analyticsHelper'
import { TEXT_OPT_OUTS_QUERY_KEY } from 'app/dashboard/shared/textOptOutList/TextOptOutList'
import { SmsFlow, SuccessScreen } from './SmsFlow'
import { cropImageFile } from './smsCrop.util'
import type { OutreachGateState } from '../gate/useOutreachGate'
import { gateRef } from '../gate/testing/mockReactiveGate'
import {
  SMS_GREETING_PREVIEW,
  SMS_GREETING,
  profilePhotoFile,
} from './smsCompose.util'
import type { TcrCompliance } from 'helpers/types'

// The gate's own flag/membership plumbing has its own tests; here the flow's
// wiring is what's under test, so the hook is driven directly through the
// shared reactive stand-in (see mockReactiveGate for why it is a module
// singleton rather than a hoisted ref).
vi.mock('../gate/useOutreachGate', async () => {
  const { useMockOutreachGate } =
    await import('../gate/testing/mockReactiveGate')
  return { useOutreachGate: useMockOutreachGate }
})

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
    onFirstStepBack,
  }: {
    onComplete: () => void
    onExit: () => void
    onFirstStepBack?: () => void
  }) => (
    <div data-testid="pro-upgrade-flow">
      {onFirstStepBack && (
        <button type="button" onClick={onFirstStepBack}>
          Wizard back
        </button>
      )}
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

const cropper = vi.hoisted(() => ({ props: null as CropperProps | null }))

vi.mock('react-advanced-cropper', () => ({
  Cropper: (props: CropperProps) => {
    cropper.props = props
    return <div data-testid="cropper" />
  },
}))

vi.mock('./smsCrop.util', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./smsCrop.util')>()
  return { ...actual, cropImageFile: vi.fn(actual.cropImageFile) }
})

vi.mock('./smsCompose.util', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./smsCompose.util')>()
  return { ...actual, profilePhotoFile: vi.fn(actual.profilePhotoFile) }
})

vi.mock('helpers/createOutreachDraft', () => ({
  createOutreachDraft: vi.fn(async () => ({
    draft: { id: 77 } as OutreachDetail,
    conflictId: null,
  })),
  updateOutreachDraft: vi.fn(async () => ({ id: 77 }) as OutreachDetail),
}))

vi.mock('helpers/analyticsHelper', async (importOriginal) => ({
  ...(await importOriginal<typeof import('helpers/analyticsHelper')>()),
  trackEvent: vi.fn(),
}))

vi.mock('app/dashboard/shared/dictation/useDictationAppend', () => ({
  useDictationAppend: () => ({
    status: 'idle' as const,
    error: null,
    partialTranscript: '',
    active: false,
    busy: false,
    start: vi.fn(),
    stop: vi.fn(),
    toggle: vi.fn(),
  }),
}))

// The p2p phone-list helpers use the untyped clientFetch/apiRoutes path, so
// they are module-mocked rather than MSW-mocked.
vi.mock('helpers/createP2pPhoneList', () => ({
  createP2pPhoneList: vi.fn(async () => ({
    ok: true,
    token: 'tok-1',
    buildId: 'build-1',
  })),
  getP2pPhoneListBuildStatus: vi.fn(async () => ({
    buildStatus: 'ready',
    phoneListId: 77,
    leadsLoaded: 1200,
    excludedOptedOutCount: 3,
    excludedDuplicatePhoneCount: 1,
  })),
}))

const OPT_OUT_PICK = makePerson({
  id: 'p_9',
  firstName: 'Sam',
  lastName: 'Lee',
})

// The opt-out list's search is ContactTypeahead's own (tested beside it).
// This stands in for it: one result, picked with a button.
vi.mock('app/dashboard/contacts/crm/ContactTypeahead', () => ({
  ContactTypeahead: ({ onSelect }: { onSelect: (person: Person) => void }) => (
    <Button onClick={() => onSelect(OPT_OUT_PICK)}>Pick Sam Lee</Button>
  ),
}))

vi.mock('helpers/createOutreach', () => ({
  createOutreach: vi.fn(async () => ({ id: 55 })),
}))

// Win SMS hold-billing flag — default off (unchanged flow); flipped per test.
const winSmsHoldRef = vi.hoisted(() => ({ enabled: false }))
vi.mock('app/shared/experiments/winSmsHoldFlag', () => ({
  useWinSmsHoldFlag: () => ({ ready: true, enabled: winSmsHoldRef.enabled }),
}))

// Per-campaign pricing flag: off keeps the gate exactly as it was.
const planFlagRef = vi.hoisted(() => ({ enabled: false }))
vi.mock('@shared/experiments/winPerCampaignPricingFlag', () => ({
  useWinPerCampaignPricingFlag: () => ({
    ready: true,
    enabled: planFlagRef.enabled,
  }),
}))

const winSmsPreviewRef = vi.hoisted(() => ({ enabled: false }))
vi.mock('app/shared/experiments/winSmsPreviewEditFlag', () => ({
  useWinSmsPreviewEditFlag: () => ({
    ready: true,
    enabled: winSmsPreviewRef.enabled,
  }),
}))

// Per-campaign pricing's credit hook, passed through unless a test pins it.
const creditOverride = vi.hoisted(() => ({
  value: null as { active: boolean; balanceCents: number } | null,
}))
vi.mock(
  'app/dashboard/outreach/util/outreachCredit',
  async (importOriginal) => {
    const actual =
      await importOriginal<
        typeof import('app/dashboard/outreach/util/outreachCredit')
      >()
    return {
      ...actual,
      useOutreachCredit: () =>
        creditOverride.value ?? actual.useOutreachCredit(),
    }
  },
)

const completeFreePurchase = vi.fn(
  async (
    _type: string,
    _meta: Record<string, unknown>,
  ): Promise<{
    ok: boolean
    data?: { statusCode: number; message: string }
  }> => ({ ok: true }),
)
vi.mock('app/dashboard/purchase/utils/purchaseFetch.utils', () => ({
  createCheckoutSession: vi.fn(async () => ({
    ok: true,
    data: { id: 'free_1', clientSecret: '', amount: 0 },
  })),
  completeCheckoutSession: vi.fn(async () => ({ ok: true })),
  completeFreePurchase: (type: string, meta: Record<string, unknown>) =>
    completeFreePurchase(type, meta),
}))

// The flow reads campaign (details/office, free-texts offer, ownerName) and
// user (first name) from their providers; both are context-mocked at the
// hook level. The campaign is a mutable ref so per-test cases can flip
// fields (ownerName); the base is the owner-composing shape (session user
// Jane IS the owner), matching the real GET /v1/campaigns/mine payload.
const campaignState = vi.hoisted(() => {
  const base = () => ({
    id: 9,
    isPro: true,
    hasFreeTextsOffer: true,
    ownerName: 'Jane Doe',
    ownerAvatar: undefined as string | undefined,
    positionName: undefined as string | undefined,
    details: { normalizedOffice: 'City Council' } as {
      normalizedOffice?: string
    },
  })
  return { base, campaign: base() }
})
vi.mock('@shared/hooks/useCampaign', () => ({
  useCampaign: () => [campaignState.campaign, vi.fn()],
}))
vi.mock('@shared/organization-picker', () => ({
  useOrganization: () => ({ slug: 'campaign-9', district: {} }),
}))
vi.mock('@shared/hooks/useUser', () => ({
  useUser: () => [{ id: 1, firstName: 'Jane' }, vi.fn(), false],
}))

const mockLists = () =>
  api.mock('GET /v1/voters/voter-file/filters', {
    status: 200,
    data: [
      { id: 41, name: 'Likely voters' },
      { id: 42, name: 'Text outreach — Aug 1, 2026' },
    ],
  })

// A Pro text's audience step reads its count from the phone-list count.
const mockTextAudienceCount = (count = 1200) =>
  api.mock('POST /v1/p2p/phone-list/count', { status: 200, data: { count } })

const mockListDetail = () => {
  mockTextAudienceCount()
  return api.mock('GET /v1/contacts/list-detail', {
    status: 200,
    data: {
      demographics: { people: 1500, avgAge: null, avgIncome: null },
      reachability: {
        sms: 1200,
        robocall: null,
        phoneBanking: null,
        doorKnocking: null,
        email: 0,
        polls: null,
      },
      outreachHistory: [],
    },
  })
}

const mockDraft = () => {
  const calls: SmsDraftRequest[] = []
  api.mock('POST /v1/outreach/sms/draft', ({ body }) => {
    calls.push(body)
    return {
      status: 200,
      data: {
        draft: `AI body (${body.tone}) for ${body.purpose}`,
        template: 'story',
      },
    }
  })
  return calls
}

const mockOutreachList = () =>
  api.mock('GET /v1/outreach', { status: 200, data: [] })

const attachImage = async (type = 'image/png') => {
  const file = new File(['x'.repeat(100)], 'headshot.png', { type })
  const input = document.querySelector('input[type="file"]') as HTMLInputElement
  await user.upload(input, file)
  // FileReader hands the image over a tick after upload resolves.
  await screen.findByRole('button', { name: 'Remove image' })
}

const openFlow = (tcrCompliance: TcrCompliance = TCR_FIXTURE) => {
  const onClose = vi.fn()
  const onScheduled = vi.fn().mockResolvedValue(undefined)
  render(
    <SmsFlow
      source="outreach_page"
      open
      onClose={onClose}
      onScheduled={onScheduled}
      tcrCompliance={tcrCompliance}
    />,
  )
  return { onClose, onScheduled }
}

// Every scheduling assertion below is relative to "today", and the calendar
// day a test picks is addressed by its formatted name. Left on the real
// clock, both the month the target lands in and whether its day number is a
// prefix of another same-weekday day ("September 1" also matches "September
// 15") change from one day to the next. Freeze the date — Date only, so
// timers stay real for userEvent/waitFor — on a day where +4 stays inside
// the month and addresses exactly one day.
const FROZEN_NOW = new Date('2026-09-01T12:00:00Z')

// No test here is about hover, and the pointer move user-event makes before
// every click fires a round of hover events (and re-renders) for nothing.
let user: ReturnType<typeof userEvent.setup>
beforeEach(() => {
  user = userEvent.setup({ skipHover: true })
  mockTextAudienceCount()
})

// The audience step's Continue reads the same before and after the text
// count loads, so wait for it to enable rather than for its label.
const clickContinueWhenReady = async () => {
  await waitFor(() =>
    expect(screen.getByRole('button', { name: /^Continue$/ })).toBeEnabled(),
  )
  await user.click(screen.getByRole('button', { name: /^Continue$/ }))
}

// The picked day, addressed the way react-day-picker names its buttons
// ("Saturday, September 5th, 2026"). (?!\d) stops a single-digit day from
// also matching the two-digit days it prefixes.
const dayName = (daysFromNow: number) => {
  const target = new Date(FROZEN_NOW)
  target.setDate(target.getDate() + daysFromNow)
  return new RegExp(
    `^${target.toLocaleDateString('en-US', { weekday: 'long' })}, ` +
      `${target.toLocaleDateString('en-US', { month: 'long' })} ` +
      `${target.getDate()}(?!\\d)`,
  )
}

const TCR_FIXTURE = {
  id: 'tcr-1',
  ein: '84-3917265',
  postalAddress: '1 Main St, Austin, TX 78634',
  committeeName: 'Friends of Jane',
  candidateName: 'Jane Doe',
  websiteDomain: '',
  filingUrl: 'https://example.org/filing',
  phone: '15551234567',
  email: 'jane@example.org',
  createdAt: new Date(),
  updatedAt: new Date(),
  campaignId: 1,
} satisfies TcrCompliance

describe('SmsFlow', () => {
  beforeEach(() => {
    campaignState.campaign = campaignState.base()
    // No image loads unless a test hands one over: a headshot test's file
    // would otherwise reach every later reopened draft.
    vi.mocked(profilePhotoFile).mockResolvedValue(null)
    winSmsHoldRef.enabled = false
    winSmsPreviewRef.enabled = false
    planFlagRef.enabled = false
    // Reset the module mock a pay-before-ready test overrides to 'building', so
    // it never leaks a non-ready build into a later test.
    vi.mocked(getP2pPhoneListBuildStatus).mockResolvedValue({
      buildStatus: 'ready',
      phoneListId: 77,
      leadsLoaded: 1200,
      excludedOptedOutCount: 3,
      excludedDuplicatePhoneCount: 1,
    })
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(FROZEN_NOW)
    gateRef.set({
      enabled: false,
      resolved: true,
      requirement: null,
      twoStep: true,
      membership: null,
      tcrCompliance: null,
    })
    vi.mocked(createOutreachDraft).mockResolvedValue({
      draft: { id: 77 } as OutreachDetail,
      conflictId: null,
    })
    mockLists()
    mockListDetail()
    // useOutreachAudience's useElectedOffice fires on mount; 404 => not an
    // elected official, exercising the hook's real 404->null branch.
    api.mock('GET /v1/elected-office/current', {
      status: 404,
      data: { message: 'No elected office' },
    })
    // The picker always asks for recommendations now; this file's cases are
    // about the flow, not the cards, so answer with none.
    api.mock('GET /v1/campaigns/mine/recommended-lists', {
      status: 200,
      data: [],
    })
    // Answered so it never reaches the network. Left unhandled it passes
    // through, fails, and retries on a ~1s backoff, re-rendering the builder
    // partway through a test. Precinct itself is covered by PrecinctFilter
    // and usePrecinctOptions.
    api.mock('GET /v1/contacts/precincts', {
      status: 200,
      data: { options: [], truncated: false },
    })
    mockOutreachList()
  })

  afterEach(() => {
    creditOverride.value = null
    vi.useRealTimers()
  })

  describe('inline image crop', () => {
    let spies: Array<{ mockRestore: () => void }> = []

    beforeEach(() => {
      cropper.props = null
      vi.mocked(cropImageFile).mockClear()
      // jsdom loads no images, so it has no decode to wait on.
      Object.defineProperty(HTMLImageElement.prototype, 'decode', {
        value: () => Promise.resolve(),
        configurable: true,
      })
      spies = [
        vi
          .spyOn(HTMLImageElement.prototype, 'naturalWidth', 'get')
          .mockReturnValue(800),
        vi
          .spyOn(HTMLImageElement.prototype, 'naturalHeight', 'get')
          .mockReturnValue(600),
      ]
    })

    afterEach(() => {
      Reflect.deleteProperty(HTMLImageElement.prototype, 'decode')
      spies.forEach((spy) => spy.mockRestore())
    })

    const reachComposeWithImage = async (type?: string) => {
      mockDraft()
      openFlow()
      await user.click(screen.getByText('Introduce myself to voters'))
      await user.click(screen.getByText('Choose a voter list'))
      await user.click(await screen.findByText('Likely voters'))
      await clickContinueWhenReady()
      await screen.findByText(/AI body \(warm\) for introduce_myself/)
      await attachImage(type)
    }

    it('crops on the compose step and carries the cropped image to the phone preview', async () => {
      winSmsPreviewRef.enabled = true
      const cropped = new File(['cropped'], 'headshot.jpeg', {
        type: 'image/jpeg',
      })
      vi.mocked(cropImageFile).mockResolvedValueOnce(cropped)
      const createUrl = vi.spyOn(URL, 'createObjectURL')
      await reachComposeWithImage()

      await waitFor(() => expect(cropper.props).not.toBeNull())
      const composeContinue = screen.getByRole('button', { name: 'Continue' })
      expect(composeContinue).toBeDisabled()

      await act(async () => {
        cropper.props?.onReady?.({
          getCoordinates: () => ({
            left: 100,
            top: 0,
            width: 600,
            height: 600,
          }),
        } as CropperRef)
      })
      expect(cropImageFile).toHaveBeenLastCalledWith(
        expect.objectContaining({ name: 'headshot.png' }),
        expect.any(HTMLImageElement),
        { x: 100, y: 0, width: 600, height: 600 },
      )
      await waitFor(() => expect(composeContinue).toBeEnabled())
      await user.click(composeContinue)

      expect(
        await screen.findByRole('heading', {
          level: 3,
          name: 'Does this look right?',
        }),
      ).toBeInTheDocument()
      const croppedCall = createUrl.mock.calls.findIndex(
        ([blob]) => blob === cropped,
      )
      expect(croppedCall).toBeGreaterThanOrEqual(0)
      expect(screen.getByAltText('Campaign attachment')).toHaveAttribute(
        'src',
        createUrl.mock.results[croppedCall]?.value,
      )
      createUrl.mockRestore()
    })

    it('uses a GIF whole, with no cropper', async () => {
      winSmsPreviewRef.enabled = true
      await reachComposeWithImage('image/gif')

      expect(cropper.props).toBeNull()
      const composeContinue = screen.getByRole('button', { name: 'Continue' })
      expect(composeContinue).toBeEnabled()
      await user.click(composeContinue)
      expect(
        await screen.findByRole('heading', {
          level: 3,
          name: 'Does this look right?',
        }),
      ).toBeInTheDocument()
      expect(cropImageFile).not.toHaveBeenCalled()
    })

    it('shows no cropper when the preview flag is off', async () => {
      await reachComposeWithImage()

      expect(cropper.props).toBeNull()
      await user.click(screen.getByRole('button', { name: 'Continue' }))
      expect(
        await screen.findByText('When do you want to send it?'),
      ).toBeInTheDocument()
    })
  })
  const runFreeFlowToScheduled = async () => {
    const draftCalls = mockDraft()
    let receiptCalls = 0
    api.mock('GET /v1/outreach/:id/receipt', () => {
      receiptCalls += 1
      return { status: 404, data: { message: 'No receipt' } }
    })
    const { onScheduled } = openFlow()

    // Purpose
    await user.click(screen.getByText('Introduce myself to voters'))

    // Audience: auto-filter hides the auto-generated list.
    expect(
      (await screen.findAllByText('Who do you want to reach?')).length,
    ).toBeGreaterThan(0)
    await user.click(screen.getByText('Choose a voter list'))
    expect(
      screen.queryByText('Text outreach — Aug 1, 2026'),
    ).not.toBeInTheDocument()
    await user.click(await screen.findByText('Likely voters'))
    expect(
      await screen.findByText(/Message 1,200 voters for \$42\.00/),
    ).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: /^Continue$/ }))

    // Compose: initial AI draft fires; body arrives with the intro region.
    expect(
      await screen.findByText(/AI body \(warm\) for introduce_myself/),
    ).toBeInTheDocument()
    expect(draftCalls).toHaveLength(1)
    await waitFor(() =>
      expect(
        screen.getByRole('textbox', { name: 'Message body' }),
      ).toHaveTextContent(/this is Jane Doe, candidate for City Council\./),
    )
    expect(
      screen.getByRole('textbox', { name: 'Message body' }),
    ).toHaveTextContent(/Paid for by Friends of Jane\./)

    // Continue stays pressable without the required image, and a press
    // asks for it next to the dropzone instead of going on.
    expect(
      screen.queryByText('Add your headshot or logo to continue.'),
    ).toBeNull()
    await user.click(screen.getByRole('button', { name: 'Continue' }))
    expect(
      await screen.findByText('Add your headshot or logo to continue.'),
    ).toBeInTheDocument()
    expect(
      screen.getByRole('textbox', { name: 'Message body' }),
    ).toBeInTheDocument()
    await attachImage()
    await waitFor(() =>
      expect(
        screen.queryByText('Add your headshot or logo to continue.'),
      ).toBeNull(),
    )
    await user.click(screen.getByRole('button', { name: 'Continue' }))

    // Schedule: a date 4 days out clears the 48-hour floor.
    expect(
      await screen.findByText('When do you want to send it?'),
    ).toBeInTheDocument()
    await user.click(screen.getByText('Pick a date'))
    await user.click(await screen.findByRole('button', { name: dayName(4) }))
    await user.click(screen.getByRole('button', { name: 'Continue' }))

    // Review: free-texts offer covers 1,200 → free branch.
    expect(
      await screen.findByRole('heading', { level: 3, name: 'Review and send' }),
    ).toBeInTheDocument()
    expect(await screen.findByText('1,200')).toBeInTheDocument()
    const scheduleButton = await screen.findByRole('button', {
      name: 'Schedule text',
    })
    await user.click(scheduleButton)

    await waitFor(() =>
      expect(screen.getByText('Scheduled!')).toBeInTheDocument(),
    )
    // The draft create carries the picked wall-clock time (default 10 AM
    // slot) in the CAMPAIGN's zone — Eastern here, no state on the mocked
    // campaign — not the machine's: approve opens Peerly's window at it in
    // that same zone, so the offset must be Eastern whatever TZ runs this.
    expect(vi.mocked(createOutreach)).toHaveBeenCalledWith(
      expect.objectContaining({
        scheduledLocalTime: '10:00',
        date: expect.stringMatching(/T10:00:00-0[45]:00$/),
      }),
      expect.anything(),
      expect.any(Function),
    )
    // The AI's draft went out untouched, so it is stored as the message and
    // the completed event says so.
    const created = vi.mocked(createOutreach).mock.calls.at(-1)?.[0]
    expect(created?.aiDraft).toMatch(/AI body \(warm\) for introduce_myself/)
    expect(created?.aiDraft).toBe(created?.message)
    expect(trackEvent).toHaveBeenCalledWith(
      EVENTS.Dashboard.VoterContact.CampaignCompleted,
      expect.objectContaining({
        messageSource: 'ai',
        usedImproveWithAi: false,
        draftTemplate: 'story',
      }),
    )
    expect(completeFreePurchase).toHaveBeenCalledWith(
      'TEXT',
      expect.objectContaining({ outreachId: 55, phoneListBuildId: 'build-1' }),
    )
    // gp-api prices the draft's own list and never read a client price.
    const freeMeta = completeFreePurchase.mock.calls[0]?.[1]
    expect(freeMeta).not.toHaveProperty('phoneListToken')
    expect(freeMeta).not.toHaveProperty('pricePerContact')
    expect(onScheduled).toHaveBeenCalledTimes(1)

    // Free path: design subtitle, but no receipt — there is no charge, and
    // the endpoint must never be called (it would 404 the free row).
    expect(
      screen.getByText(/Your text will reach 1,200 recipients starting/i),
    ).toBeInTheDocument()
    expect(screen.queryByText('Receipt')).not.toBeInTheDocument()
    expect(receiptCalls).toBe(0)
  }

  it('runs purpose → audience → compose → schedule → review and schedules free', async () => {
    await runFreeFlowToScheduled()
    // Pricing off: Done is the screen's own body button.
    const done = screen.getAllByRole('button', { name: 'Done' })
    expect(done).toHaveLength(1)
    expect(done[0]?.closest('.space-y-6')).not.toBeNull()
  })

  it('puts Done in the flow footer once the send is credit-priced', async () => {
    creditOverride.value = { active: true, balanceCents: 0 }
    await runFreeFlowToScheduled()
    const done = screen.getAllByRole('button', { name: 'Done' })
    expect(done).toHaveLength(1)
    expect(done[0]?.closest('.space-y-6')).toBeNull()
  })

  it('books a credit-covered send from the footer under per-campaign pricing', async () => {
    planFlagRef.enabled = true
    campaignState.campaign.hasFreeTextsOffer = false
    creditOverride.value = { active: true, balanceCents: 17500 }
    mockDraft()
    const { onScheduled } = openFlow()

    await user.click(screen.getByText('Introduce myself to voters'))
    await user.click(await screen.findByText('Choose a voter list'))
    await user.click(await screen.findByText('Likely voters'))
    await clickContinueWhenReady()
    await screen.findByRole('textbox', { name: 'Message body' })
    await attachImage()
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Continue' })).toBeEnabled(),
    )
    await user.click(screen.getByRole('button', { name: 'Continue' }))
    await user.click(await screen.findByText('Pick a date'))
    await user.click(await screen.findByRole('button', { name: dayName(4) }))
    await user.click(screen.getByRole('button', { name: 'Continue' }))

    expect(
      await screen.findByRole('heading', { level: 3, name: 'Review and pay' }),
    ).toBeInTheDocument()
    expect(
      await screen.findByText('Outreach credit ($133.00 left after)'),
    ).toBeInTheDocument()
    const schedule = await screen.findByRole('button', {
      name: 'Schedule outreach',
    })
    // The button is the shell footer's, beside Back, not the step body's.
    expect(schedule.closest('.space-y-6')).toBeNull()
    expect(screen.getByRole('button', { name: 'Back' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Schedule text' })).toBeNull()

    await user.click(schedule)

    await waitFor(() => expect(onScheduled).toHaveBeenCalledTimes(1))
    expect(completeFreePurchase).toHaveBeenCalledWith(
      'TEXT',
      expect.objectContaining({ outreachId: 55 }),
    )
  })

  it('stops a list over the 200,000 send cap at the audience step', async () => {
    mockTextAudienceCount(204874)
    api.mock('GET /v1/contacts/list-detail', {
      status: 200,
      data: {
        demographics: { people: 220000, avgAge: null, avgIncome: null },
        reachability: {
          sms: 204874,
          robocall: null,
          phoneBanking: null,
          doorKnocking: null,
          email: 0,
          polls: null,
        },
        outreachHistory: [],
      },
    })
    openFlow()
    await user.click(screen.getByText('Introduce myself to voters'))
    await user.click(await screen.findByText('Choose a voter list'))
    await user.click(await screen.findByText('Likely voters'))
    expect(
      await screen.findByText(/reaches over 200,000 people/),
    ).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /^Continue$/ })).toBeDisabled()
  })

  it('walks purpose → audience → compose → schedule → review and back the same way', async () => {
    mockDraft()
    vi.mocked(createP2pPhoneList).mockClear()
    openFlow()
    const stepOf = () =>
      screen.getByRole('progressbar').getAttribute('aria-valuetext')

    expect(stepOf()).toBe('Step 1 of 5')
    await user.click(screen.getByText('Introduce myself to voters'))
    await user.click(await screen.findByText('Choose a voter list'))
    await user.click(await screen.findByText('Likely voters'))
    expect(vi.mocked(createP2pPhoneList)).not.toHaveBeenCalled()
    await clickContinueWhenReady()

    // The phone list build starts on the audience advance, before compose.
    await screen.findByRole('textbox', { name: 'Message body' })
    expect(stepOf()).toBe('Step 3 of 5')
    expect(vi.mocked(createP2pPhoneList)).toHaveBeenCalledTimes(1)
    await attachImage()
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Continue' })).toBeEnabled(),
    )
    await user.click(screen.getByRole('button', { name: 'Continue' }))

    expect(
      await screen.findByText('When do you want to send it?'),
    ).toBeInTheDocument()
    expect(stepOf()).toBe('Step 4 of 5')
    await user.click(screen.getByText('Pick a date'))
    await user.click(await screen.findByRole('button', { name: dayName(4) }))
    await user.click(screen.getByRole('button', { name: 'Continue' }))

    expect(
      await screen.findByRole('heading', { level: 3, name: 'Review and send' }),
    ).toBeInTheDocument()
    expect(stepOf()).toBe('Step 5 of 5')
    expect(await screen.findByText('1,200')).toBeInTheDocument()
    expect(vi.mocked(createP2pPhoneList)).toHaveBeenCalledTimes(1)

    await user.click(screen.getByRole('button', { name: 'Back' }))
    expect(
      await screen.findByText('When do you want to send it?'),
    ).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Back' }))
    expect(
      await screen.findByRole('textbox', { name: 'Message body' }),
    ).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Back' }))
    expect(
      (await screen.findAllByText('Who do you want to reach?')).length,
    ).toBeGreaterThan(0)
    await user.click(screen.getByRole('button', { name: 'Back' }))
    expect(
      await screen.findByText('Introduce myself to voters'),
    ).toBeInTheDocument()
    expect(stepOf()).toBe('Step 1 of 5')
  })

  // Drives purpose → audience → compose → schedule → review for a PAID send
  // (no free-texts offer), leaving the phone-list build still 'building'.
  const reachReviewWhileBuilding = async () => {
    // Shared module mock — clear so a prior test's call doesn't leak in.
    vi.mocked(createOutreach).mockClear()
    campaignState.campaign.hasFreeTextsOffer = false
    vi.mocked(getP2pPhoneListBuildStatus).mockResolvedValue({
      buildStatus: 'building',
    })
    mockDraft()
    openFlow()

    await user.click(screen.getByText('Introduce myself to voters'))
    await user.click(await screen.findByText('Choose a voter list'))
    await user.click(await screen.findByText('Likely voters'))
    await clickContinueWhenReady()
    await screen.findByText(/AI body \(warm\) for introduce_myself/)
    await attachImage()
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Continue' })).toBeEnabled(),
    )
    await user.click(screen.getByRole('button', { name: 'Continue' }))
    await user.click(await screen.findByText('Pick a date'))
    await user.click(await screen.findByRole('button', { name: dayName(4) }))
    await user.click(screen.getByRole('button', { name: 'Continue' }))
  }

  describe('Win SMS hold billing: pay before the build is ready', () => {
    it('flag ON: creates the draft on the estimate while the build is still building (no phoneListId)', async () => {
      winSmsHoldRef.enabled = true

      await reachReviewWhileBuilding()

      // The draft is written pre-build, priced off the 1,200 reachable estimate,
      // with NO numeric phoneListId — gp-api stamps it at the build-ready edge.
      await waitFor(() => expect(createOutreach).toHaveBeenCalled())
      const payload = vi.mocked(createOutreach).mock.calls[0]?.[0]
      expect(payload).toMatchObject({
        textCount: 1200,
        billableTextCount: 1200,
      })
      expect(payload).not.toHaveProperty('phoneListId')
    })

    it('flag OFF: waits for the build — no draft is created while it is still building', async () => {
      winSmsHoldRef.enabled = false

      await reachReviewWhileBuilding()

      // The review step sits in its preparing (spinner) state; nothing is
      // written until the phone list is ready.
      await waitFor(() =>
        expect(
          screen.getByRole('heading', { level: 3, name: 'Review & pay' }),
        ).toBeInTheDocument(),
      )
      expect(createOutreach).not.toHaveBeenCalled()
    })

    it('flag ON + async build (null token): reaches pay-before-ready off the buildId', async () => {
      winSmsHoldRef.enabled = true
      // Async build (gp-api, same win_sms_hold_billing flag): no token yet,
      // only the build id — the biggest lists pay while they build.
      vi.mocked(createP2pPhoneList).mockResolvedValueOnce({
        ok: true,
        token: null,
        buildId: 'build-1',
      })

      await reachReviewWhileBuilding()

      // Not an error: the flow advanced and wrote the pre-build draft off the
      // estimate. That pre-build write only runs when payBeforeReady is true,
      // which now engages off the buildId alone (no token) — exactly as the
      // sync token path does.
      await waitFor(() => expect(createOutreach).toHaveBeenCalled())
      expect(
        screen.queryByText("We couldn't prepare this audience. Try again."),
      ).not.toBeInTheDocument()
    })

    // Money-safety (prod bug ENG win-sms-freetexts-hold-fix): a pre-build send
    // the free-texts offer would fully cover (reachable estimate <=5,000) must
    // NEVER take the pay-before-ready estimate path or create a draft while
    // the build is still running — gp-api's pre-build pricing never consults
    // the offer, so a free pre-build send would place no hold and strand
    // (R1's build-ready recovery edges find a paid draft only through a hold's
    // satellite link). The flow must wait for `ready` instead, exactly like
    // the flag-off path, so the client and server can never disagree.
    it('flag ON + free-texts-covered estimate: waits for the build instead of pay-before-ready (never strands a free send)', async () => {
      winSmsHoldRef.enabled = true
      vi.mocked(createOutreach).mockClear()
      completeFreePurchase.mockClear()
      // hasFreeTextsOffer stays true (the campaignState default) and the
      // mocked audience reach (1,200) is under FREE_TEXTS_OFFER.COUNT.
      vi.mocked(getP2pPhoneListBuildStatus).mockResolvedValue({
        buildStatus: 'building',
      })
      mockDraft()
      openFlow()

      await user.click(screen.getByText('Introduce myself to voters'))
      await user.click(await screen.findByText('Choose a voter list'))
      await user.click(await screen.findByText('Likely voters'))
      await clickContinueWhenReady()
      await screen.findByText(/AI body \(warm\) for introduce_myself/)
      await attachImage()
      await waitFor(() =>
        expect(screen.getByRole('button', { name: 'Continue' })).toBeEnabled(),
      )
      await user.click(screen.getByRole('button', { name: 'Continue' }))
      await user.click(await screen.findByText('Pick a date'))
      await user.click(await screen.findByRole('button', { name: dayName(4) }))
      await user.click(screen.getByRole('button', { name: 'Continue' }))

      // The review step sits in its preparing (spinner) state — no draft, no
      // checkout session, and no "Schedule text" free-complete CTA — while
      // the build runs, same as the flag-off wait.
      await waitFor(() =>
        expect(screen.getByRole('progressbar')).toHaveAttribute(
          'aria-valuetext',
          'Step 5 of 5',
        ),
      )
      expect(
        screen.queryByRole('button', { name: 'Schedule text' }),
      ).not.toBeInTheDocument()
      expect(createOutreach).not.toHaveBeenCalled()
      expect(completeFreePurchase).not.toHaveBeenCalled()
    })

    // NO CLIENT/SERVER RACE: gp-api and the browser evaluate the SAME managed
    // flag independently, so this client's own read can lag the server's
    // (e.g. the Amplitude JS SDK hasn't resolved yet when the request fires).
    // A null token is the server's own proof it ran the async build — trusted
    // unconditionally, never re-validated against this client's possibly-stale
    // `holdBillingActive` belief, so a legitimate response can never be
    // rejected as a false "could not prepare this audience" error.
    it('a null token always advances, even while this client reads the flag off (server is the source of truth)', async () => {
      winSmsHoldRef.enabled = false
      vi.mocked(createP2pPhoneList).mockResolvedValueOnce({
        ok: true,
        token: null,
        buildId: 'build-1',
      })
      mockDraft()
      openFlow()

      await user.click(screen.getByText('Introduce myself to voters'))
      await user.click(await screen.findByText('Choose a voter list'))
      await user.click(await screen.findByText('Likely voters'))
      await clickContinueWhenReady()

      expect(
        await screen.findByRole('textbox', { name: 'Message body' }),
      ).toBeInTheDocument()
      expect(
        screen.queryByText("We couldn't prepare this audience. Try again."),
      ).not.toBeInTheDocument()
    })
  })

  describe('event invite details', () => {
    const fillEventDetails = (date: string, time: string, location: string) => {
      fireEvent.change(screen.getByLabelText('Date'), {
        target: { value: date },
      })
      fireEvent.change(screen.getByLabelText('Start time'), {
        target: { value: time },
      })
      fireEvent.change(screen.getByLabelText('Location'), {
        target: { value: location },
      })
    }

    it('asks for the details, drafts with them, and lands a draft with nothing to fill', async () => {
      const calls: SmsDraftRequest[] = []
      api.mock('POST /v1/outreach/sms/draft', ({ body }) => {
        calls.push(body)
        return {
          status: 200,
          data: {
            draft:
              'Join us for a neighborhood meet and greet.\n' +
              `📅 Saturday, September 12 | 🕐 6:30 PM | 📍 ${body.event?.location}\n` +
              'Reply here to RSVP.',
          },
        }
      })
      openFlow()

      await user.click(screen.getByText('Invite voters to a local event'))

      expect(
        await screen.findByRole('heading', {
          level: 3,
          name: 'When and where is the event?',
        }),
      ).toBeInTheDocument()
      const continueButton = () =>
        screen.getByRole('button', { name: 'Continue' })
      expect(continueButton()).toBeDisabled()

      fillEventDetails('2026-08-20', '18:30', 'Georgetown Public Library')
      expect(screen.getByText(/That date has passed/)).toBeInTheDocument()
      expect(continueButton()).toBeDisabled()

      fillEventDetails('2026-09-12', '18:30', 'Georgetown Public Library')
      expect(continueButton()).toBeEnabled()
      await user.click(continueButton())

      await user.click(await screen.findByText('Choose a voter list'))
      await user.click(await screen.findByText('Likely voters'))
      await clickContinueWhenReady()

      expect(
        await screen.findByText(/📍 Georgetown Public Library/),
      ).toBeInTheDocument()
      expect(calls).toHaveLength(1)
      expect(calls[0]).toMatchObject({
        purpose: 'event_invite',
        // The picked list, so gp-api writes the draft for it.
        listId: expect.any(Number),
        event: {
          date: '2026-09-12',
          time: '18:30',
          location: 'Georgetown Public Library',
        },
      })
      expect(screen.queryByText(/Replace them with the real details/)).toBe(
        null,
      )
      await attachImage()
      await waitFor(() => expect(continueButton()).toBeEnabled())
      await user.click(continueButton())

      await user.click(await screen.findByText('Pick a date'))
      await user.click(await screen.findByRole('button', { name: dayName(4) }))
      await waitFor(() => expect(continueButton()).toBeEnabled())
    })

    it('opens the details on what an agent handed in', async () => {
      mockDraft()
      render(
        <SmsFlow
          source="outreach_page"
          open
          onClose={vi.fn()}
          onScheduled={vi.fn().mockResolvedValue(undefined)}
          tcrCompliance={TCR_FIXTURE}
          initialEvent={{
            date: '2026-09-15',
            time: '19:00',
            location: 'Main Street Park',
          }}
        />,
      )

      await user.click(screen.getByText('Invite voters to a local event'))

      expect(await screen.findByLabelText('Date')).toHaveValue('2026-09-15')
      expect(screen.getByLabelText('Start time')).toHaveValue('19:00')
      expect(screen.getByLabelText('Location')).toHaveValue('Main Street Park')
      expect(screen.getByText(/We filled in what we know/)).toBeInTheDocument()
      expect(screen.getByRole('button', { name: 'Continue' })).toBeEnabled()
    })

    it('skips the details step for every other purpose', async () => {
      mockDraft()
      openFlow()

      await user.click(screen.getByText('Introduce myself to voters'))

      expect(
        (await screen.findAllByText('Who do you want to reach?')).length,
      ).toBeGreaterThan(0)
      expect(screen.queryByText('When and where is the event?')).toBe(null)
    })
  })

  // The greeting is part of the message, its first name a pill, so
  // a candidate writing their own body sees it already opens with "Hello" —
  // CAS saw "Hello {first_name}, Hello! My name is…" reach the P2P queue
  // while the greeting sat outside the box. The review bubble stays
  // verbatim: Win's greeting is Peerly's single-brace merge token.
  it('shows the greeting in the message, verbatim in the bubble', async () => {
    mockDraft()
    api.mock('GET /v1/outreach/:id/receipt', {
      status: 404,
      data: { message: 'No receipt' },
    })
    openFlow()

    await user.click(screen.getByText('Introduce myself to voters'))
    await user.click(await screen.findByText('Choose a voter list'))
    await user.click(await screen.findByText('Likely voters'))
    await clickContinueWhenReady()
    await waitFor(() =>
      expect(
        screen.getByRole('textbox', { name: 'Message body' }),
      ).toHaveTextContent(/^Hello First name, this is Jane/),
    )
    expect(screen.queryByText(SMS_GREETING_PREVIEW.caption)).toBeNull()
    expect(screen.queryByText('Greeting First Name')).toBeNull()

    await attachImage()
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Continue' })).toBeEnabled(),
    )
    await user.click(screen.getByRole('button', { name: 'Continue' }))
    await user.click(await screen.findByText('Pick a date'))
    await user.click(await screen.findByRole('button', { name: dayName(4) }))
    await user.click(screen.getByRole('button', { name: 'Continue' }))

    await user.click(
      await screen.findByRole('button', { name: 'Preview message' }),
    )
    expect(
      await screen.findByText(SMS_GREETING, { exact: false }),
    ).toBeInTheDocument()
    expect(screen.queryByText(SMS_GREETING_PREVIEW.caption)).toBeNull()
  })

  it('identifies the campaign owner, not the composer, in the intro', async () => {
    // A Campaign Manager (session user Jane) composing on Jared's campaign:
    // the identification intro and the standards check must use the OWNER's
    // name, or the client passes a script the server rejects at scheduling.
    campaignState.campaign = {
      ...campaignState.base(),
      ownerName: 'Jared Smith',
    }
    mockDraft()
    openFlow()

    await user.click(screen.getByText('Introduce myself to voters'))
    await user.click(screen.getByText('Choose a voter list'))
    await user.click(await screen.findByText('Likely voters'))
    await user.click(screen.getByRole('button', { name: /^Continue$/ }))

    await waitFor(() =>
      expect(
        screen.getByRole('textbox', { name: 'Message body' }),
      ).toHaveTextContent(/this is Jared Smith, candidate for City Council\./),
    )
    expect(
      screen.getByRole('textbox', { name: 'Message body' }),
    ).not.toHaveTextContent(/this is Jane/)
  })

  it('resolves the intro office from positionName when normalizedOffice is empty', async () => {
    // normalizedOffice is empty for org-era onboardings; positionName (the
    // org's elections-DB position, on campaigns/mine) is the reliable source
    // — without it the intro reads "candidate for local office".
    campaignState.campaign = {
      ...campaignState.base(),
      positionName: 'Mayor',
      details: {},
    }
    mockDraft()
    openFlow()

    await user.click(screen.getByText('Introduce myself to voters'))
    await user.click(screen.getByText('Choose a voter list'))
    await user.click(await screen.findByText('Likely voters'))
    await user.click(screen.getByRole('button', { name: /^Continue$/ }))

    await waitFor(() =>
      expect(
        screen.getByRole('textbox', { name: 'Message body' }),
      ).toHaveTextContent(/this is Jane Doe, candidate for Mayor\./),
    )
    expect(screen.queryByText(/local office/)).not.toBeInTheDocument()
  })

  describe('the message field', () => {
    // Improve gets the whole message back from gp-api, required parts
    // restored there, so the mock answers with the message it was sent.
    const mockDraftAndImprove = () => {
      const calls: SmsDraftRequest[] = []
      api.mock('POST /v1/outreach/sms/draft', ({ body }) => {
        calls.push(body)
        return {
          status: 200,
          data: body.currentDraft
            ? {
                draft: body.currentDraft.replace(
                  'Vote soon.',
                  'Please vote soon!',
                ),
              }
            : {
                draft: `AI body (${body.tone}) for ${body.purpose}`,
                template: 'question',
              },
        }
      })
      return calls
    }

    const reachCompose = async (tcrCompliance?: TcrCompliance) => {
      openFlow(tcrCompliance)
      await user.click(screen.getByText('Introduce myself to voters'))
      await user.click(screen.getByText('Choose a voter list'))
      await user.click(await screen.findByText('Likely voters'))
      await user.click(screen.getByRole('button', { name: /^Continue$/ }))
      const box = await screen.findByRole('textbox', { name: 'Message body' })
      await waitFor(() => expect(box).toHaveTextContent(/AI body \(warm\)/))
      const editor = (box as HTMLElement & { editor: Editor }).editor
      return { box, editor }
    }

    const endOf = (editor: Editor, needle: string): number => {
      let found = -1
      editor.state.doc.descendants((node, pos) => {
        if (found !== -1 || !node.isText) return
        const index = node.text?.indexOf(needle) ?? -1
        if (index !== -1) found = pos + index + needle.length
      })
      return found
    }

    const COMPOSED_DRAFT =
      'Hello {first_name}, this is Jane Doe, candidate for City Council. ' +
      'AI body (warm) for introduce_myself\n\n' +
      'Paid for by Friends of Jane. Reply STOP to opt out.'

    it('holds the whole message, greeting to opt-out', async () => {
      mockDraftAndImprove()
      const { editor } = await reachCompose()
      await waitFor(() =>
        expect(editor.getText({ blockSeparator: '\n' })).toBe(COMPOSED_DRAFT),
      )
    })

    it('keeps the draft template when the tone changes', async () => {
      const calls = mockDraftAndImprove()
      const { box } = await reachCompose()
      expect(calls[0]?.template).toBeUndefined()

      await user.click(screen.getByRole('radio', { name: 'Direct' }))

      await waitFor(() => expect(calls).toHaveLength(2))
      expect(calls[1]).toMatchObject({ tone: 'direct', template: 'question' })
      await waitFor(() => expect(box).toHaveTextContent(/AI body \(direct\)/))
    })

    it('offers Regenerate on an untouched draft and Improve once edited', async () => {
      const calls = mockDraftAndImprove()
      const { box, editor } = await reachCompose()
      expect(screen.getByRole('button', { name: 'Regenerate' })).toBeEnabled()
      expect(
        screen.queryByRole('button', { name: 'Improve with AI' }),
      ).toBeNull()

      act(() => {
        editor.commands.insertContentAt(
          endOf(editor, 'introduce_myself'),
          ' Vote soon.',
        )
      })
      await user.click(
        await screen.findByRole('button', { name: 'Improve with AI' }),
      )

      await waitFor(() => expect(calls).toHaveLength(2))
      expect(calls[1]).toMatchObject({
        purpose: 'introduce_myself',
        tone: 'warm',
        currentDraft: COMPOSED_DRAFT.replace(
          'introduce_myself',
          'introduce_myself Vote soon.',
        ),
      })
      await waitFor(() => expect(box).toHaveTextContent(/Please vote soon!/))
      // A polish is still the candidate's words: the action stays Improve.
      expect(
        screen.getByRole('button', { name: 'Improve with AI' }),
      ).toBeInTheDocument()

      await user.click(screen.getByRole('button', { name: 'Undo' }))
      await waitFor(() => expect(box).toHaveTextContent(/Vote soon\./))
    })

    const scheduleFromCompose = async () => {
      await attachImage()
      await waitFor(() =>
        expect(screen.getByRole('button', { name: 'Continue' })).toBeEnabled(),
      )
      await user.click(screen.getByRole('button', { name: 'Continue' }))
      await user.click(await screen.findByText('Pick a date'))
      await user.click(await screen.findByRole('button', { name: dayName(4) }))
      await user.click(screen.getByRole('button', { name: 'Continue' }))
      await user.click(
        await screen.findByRole('button', { name: 'Schedule text' }),
      )
      await waitFor(() =>
        expect(screen.getByText('Scheduled!')).toBeInTheDocument(),
      )
    }

    const completedProps = () =>
      vi
        .mocked(trackEvent)
        .mock.calls.filter(
          ([name]) => name === EVENTS.Dashboard.VoterContact.CampaignCompleted,
        )
        .at(-1)?.[1]

    it('stores the AI draft and reports an edit when the words changed', async () => {
      vi.mocked(createOutreach).mockClear()
      vi.mocked(trackEvent).mockClear()
      mockDraftAndImprove()
      const { editor } = await reachCompose()
      act(() => {
        editor.commands.insertContentAt(
          endOf(editor, 'introduce_myself'),
          ' Vote soon.',
        )
      })

      await scheduleFromCompose()

      const created = vi.mocked(createOutreach).mock.calls.at(-1)?.[0]
      expect(created?.aiDraft).toBe(COMPOSED_DRAFT)
      expect(created?.message).toContain('introduce_myself Vote soon.')
      expect(completedProps()).toMatchObject({
        messageSource: 'ai_edited',
        usedImproveWithAi: false,
      })
    })

    it('reports Improve, and stores its polish as the AI draft', async () => {
      vi.mocked(createOutreach).mockClear()
      vi.mocked(trackEvent).mockClear()
      mockDraftAndImprove()
      const { box, editor } = await reachCompose()
      act(() => {
        editor.commands.insertContentAt(
          endOf(editor, 'introduce_myself'),
          ' Vote soon.',
        )
      })
      await user.click(
        await screen.findByRole('button', { name: 'Improve with AI' }),
      )
      await waitFor(() => expect(box).toHaveTextContent(/Please vote soon!/))

      await scheduleFromCompose()

      const created = vi.mocked(createOutreach).mock.calls.at(-1)?.[0]
      expect(created?.aiDraft).toContain('Please vote soon!')
      expect(completedProps()).toMatchObject({
        messageSource: 'ai',
        usedImproveWithAi: true,
      })
    })

    it('sends without the AI draft when it is over the length limit', async () => {
      vi.mocked(createOutreach).mockClear()
      vi.mocked(trackEvent).mockClear()
      api.mock('POST /v1/outreach/sms/draft', {
        status: 200,
        data: { draft: `AI body (warm) ${'Vote early. '.repeat(170)}` },
      })
      const { editor } = await reachCompose()
      act(() => {
        editor.commands.setContent(
          'Hello {first_name}, this is Jane Doe, candidate for City ' +
            'Council. Short now.\n\nPaid for by Friends of Jane. ' +
            'Reply STOP to opt out.',
        )
      })

      await scheduleFromCompose()

      expect(
        vi.mocked(createOutreach).mock.calls.at(-1)?.[0],
      ).not.toHaveProperty('aiDraft')
      expect(completedProps()).toMatchObject({ messageSource: 'ai_edited' })
    })

    it('keeps the earlier AI draft when Improve is undone', async () => {
      vi.mocked(createOutreach).mockClear()
      vi.mocked(trackEvent).mockClear()
      mockDraftAndImprove()
      const { box, editor } = await reachCompose()
      act(() => {
        editor.commands.insertContentAt(
          endOf(editor, 'introduce_myself'),
          ' Vote soon.',
        )
      })
      await user.click(
        await screen.findByRole('button', { name: 'Improve with AI' }),
      )
      await waitFor(() => expect(box).toHaveTextContent(/Please vote soon!/))
      await user.click(screen.getByRole('button', { name: 'Undo' }))
      await waitFor(() => expect(box).toHaveTextContent(/Vote soon\./))

      await scheduleFromCompose()

      const created = vi.mocked(createOutreach).mock.calls.at(-1)?.[0]
      expect(created?.aiDraft).toBe(COMPOSED_DRAFT)
      expect(completedProps()).toMatchObject({
        messageSource: 'ai_edited',
        usedImproveWithAi: true,
      })
    })

    // The polish endpoint takes a message within the 2000-character limit,
    // so over it neither the AI button nor a tone pill sends one; the note
    // says to shorten it instead.
    it('sends no polish for a message over the length limit', async () => {
      const calls = mockDraftAndImprove()
      const { editor } = await reachCompose()
      act(() => {
        editor.commands.insertContentAt(
          endOf(editor, 'introduce_myself'),
          ` ${'Vote early. '.repeat(180)}`,
        )
      })

      expect(
        await screen.findByRole('button', { name: 'Improve with AI' }),
      ).toBeDisabled()
      expect(
        screen.getByText(/Keep the whole message .* under 2000 characters/),
      ).toBeInTheDocument()

      await user.click(screen.getByRole('radio', { name: /Direct/ }))
      expect(screen.getByRole('radio', { name: /Direct/ })).toBeChecked()
      expect(calls).toHaveLength(1)
    })

    it('polishes edited words in a new tone rather than replacing them', async () => {
      const calls = mockDraftAndImprove()
      const { editor } = await reachCompose()
      act(() => {
        editor.commands.insertContentAt(
          endOf(editor, 'introduce_myself'),
          ' Vote soon.',
        )
      })

      await user.click(screen.getByRole('radio', { name: /Direct/ }))

      await waitFor(() => expect(calls).toHaveLength(2))
      expect(calls[1]?.tone).toBe('direct')
      expect(calls[1]?.currentDraft).toContain('Vote soon.')
    })

    // A reply held until the candidate has acted, so the test can edit while
    // the call is still in flight.
    const mockHeldImprove = () => {
      let release!: () => void
      const held = new Promise<void>((resolve) => {
        release = resolve
      })
      const answered = { done: false }
      api.mock('POST /v1/outreach/sms/draft', async ({ body }) => {
        if (!body.currentDraft) {
          return {
            status: 200,
            data: { draft: `AI body (${body.tone}) for ${body.purpose}` },
          }
        }
        await held
        answered.done = true
        return { status: 200, data: { draft: 'The AI rewrite.' } }
      })
      return { release, answered }
    }

    it('keeps what the candidate types while Improve is running', async () => {
      const { release, answered } = mockHeldImprove()
      const { box, editor } = await reachCompose()
      act(() => {
        editor.commands.insertContentAt(
          endOf(editor, 'introduce_myself'),
          ' Vote soon.',
        )
      })
      await user.click(
        await screen.findByRole('button', { name: 'Improve with AI' }),
      )
      act(() => {
        editor.commands.insertContentAt(
          endOf(editor, 'Vote soon.'),
          ' Bring a friend.',
        )
      })
      release()
      await waitFor(() => expect(answered.done).toBe(true))
      await act(() => new Promise((resolve) => setTimeout(resolve, 20)))

      expect(box).toHaveTextContent(/Vote soon\. Bring a friend\./)
      expect(box).not.toHaveTextContent(/The AI rewrite/)
    })

    // A call the candidate edited past can still fail. Its error must not
    // come back over words they already fixed.
    it("keeps the candidate's words when a superseded call fails late", async () => {
      let release!: () => void
      const held = new Promise<void>((resolve) => {
        release = resolve
      })
      const answered = { done: false }
      api.mock('POST /v1/outreach/sms/draft', async ({ body }) => {
        if (!body.currentDraft) {
          return {
            status: 200,
            data: { draft: `AI body (${body.tone}) for ${body.purpose}` },
          }
        }
        await held
        answered.done = true
        return {
          status: 502,
          data: { message: 'SMS draft generation failed' },
        }
      })
      const { box, editor } = await reachCompose()
      act(() => {
        editor.commands.insertContentAt(
          endOf(editor, 'introduce_myself'),
          ' Vote soon.',
        )
      })
      await user.click(
        await screen.findByRole('button', { name: 'Improve with AI' }),
      )
      act(() => {
        editor.commands.insertContentAt(
          endOf(editor, 'Vote soon.'),
          ' Bring a friend.',
        )
      })
      release()
      await waitFor(() => expect(answered.done).toBe(true))
      await act(() => new Promise((resolve) => setTimeout(resolve, 20)))

      expect(
        screen.queryByText(/We couldn.t draft your message just now/),
      ).not.toBeInTheDocument()
      expect(box).toHaveTextContent(/Vote soon\. Bring a friend\./)
    })

    it('keeps an Undo made while Improve is running', async () => {
      const { release, answered } = mockHeldImprove()
      const { box, editor } = await reachCompose()
      // A first Improve that lands, so Undo has something to go back to.
      api.mockOrdered('POST /v1/outreach/sms/draft', [
        ({ body }) => ({
          status: 200,
          data: {
            draft: (body.currentDraft ?? '').replace('Vote soon.', 'Go vote!'),
          },
        }),
      ])
      act(() => {
        editor.commands.insertContentAt(
          endOf(editor, 'introduce_myself'),
          ' Vote soon.',
        )
      })
      await user.click(
        await screen.findByRole('button', { name: 'Improve with AI' }),
      )
      await waitFor(() => expect(box).toHaveTextContent(/Go vote!/))

      await user.click(screen.getByRole('button', { name: 'Improve with AI' }))
      await user.click(screen.getByRole('button', { name: 'Undo' }))
      release()
      await waitFor(() => expect(answered.done).toBe(true))
      await act(() => new Promise((resolve) => setTimeout(resolve, 20)))

      expect(box).toHaveTextContent(/Vote soon\./)
      expect(box).not.toHaveTextContent(/The AI rewrite/)
    })

    it('gives a failed first draft the required parts to write between', async () => {
      api.mock('POST /v1/outreach/sms/draft', {
        status: 502,
        data: { message: 'SMS draft generation failed' },
      })
      openFlow()
      await user.click(screen.getByText('Introduce myself to voters'))
      await user.click(screen.getByText('Choose a voter list'))
      await user.click(await screen.findByText('Likely voters'))
      await user.click(screen.getByRole('button', { name: /^Continue$/ }))

      expect(
        await screen.findByText(/We couldn.t draft your message just now/),
      ).toBeInTheDocument()
      const box = await screen.findByRole('textbox', { name: 'Message body' })
      const editor = (box as HTMLElement & { editor: Editor }).editor
      await waitFor(() =>
        expect(editor.getText({ blockSeparator: '\n' })).toBe(
          'Hello {first_name},\n\nPaid for by Friends of Jane. ' +
            'Reply STOP to opt out.',
        ),
      )
    })

    // Typing is the candidate taking over from the failed draft, so the
    // card goes and Try again cannot improve their words.
    it('clears the draft error once the candidate types', async () => {
      api.mock('POST /v1/outreach/sms/draft', {
        status: 502,
        data: { message: 'SMS draft generation failed' },
      })
      openFlow()
      await user.click(screen.getByText('Introduce myself to voters'))
      await user.click(screen.getByText('Choose a voter list'))
      await user.click(await screen.findByText('Likely voters'))
      await user.click(screen.getByRole('button', { name: /^Continue$/ }))

      expect(
        await screen.findByText(/We couldn.t draft your message just now/),
      ).toBeInTheDocument()
      const box = await screen.findByRole('textbox', { name: 'Message body' })
      const editor = (box as HTMLElement & { editor: Editor }).editor
      await waitFor(() => expect(endOf(editor, 'Hello ')).toBeGreaterThan(0))
      act(() => {
        editor.commands.insertContentAt(
          endOf(editor, ','),
          ' this is Sarah Chen.',
        )
      })

      await waitFor(() =>
        expect(
          screen.queryByText(/We couldn.t draft your message just now/),
        ).not.toBeInTheDocument(),
      )
    })

    // A gp-api from before masking answers Improve with a body alone. The
    // flow composes the greeting and footer back around it, so a polish
    // never sends without the disclaimer or opt-out.
    it('composes the greeting and footer back around a body-only Improve reply', async () => {
      api.mock('POST /v1/outreach/sms/draft', ({ body }) => ({
        status: 200,
        data: {
          draft: body.currentDraft
            ? 'this is Jane, candidate for City Council. Please vote soon!'
            : `AI body (${body.tone}) for ${body.purpose}`,
        },
      }))
      const { editor } = await reachCompose()
      act(() => {
        editor.commands.insertContentAt(
          endOf(editor, 'introduce_myself'),
          ' Vote soon.',
        )
      })
      await user.click(
        await screen.findByRole('button', { name: 'Improve with AI' }),
      )

      await waitFor(() =>
        expect(editor.getText({ blockSeparator: '\n' })).toBe(
          'Hello {first_name}, this is Jane, candidate for City Council. ' +
            'Please vote soon!\n\n' +
            'Paid for by Friends of Jane. Reply STOP to opt out.',
        ),
      )
    })

    // A candidate who goes by a shorter name than the one on file: the
    // committee does not carry the name, so only the intro identifies them.
    const goesByJosh = () => {
      campaignState.campaign = {
        ...campaignState.base(),
        ownerName: 'Joshua Martin',
      }
      return {
        ...TCR_FIXTURE,
        committeeName: 'Friends for Better Parks',
        candidateName: 'Joshua Martin',
      }
    }

    // A held Continue focuses the field, which scrolls to its cursor, and
    // jsdom cannot measure that.
    const stubRangeRects = () => {
      Object.defineProperty(Range.prototype, 'getClientRects', {
        configurable: true,
        value: () => [],
      })
      Object.defineProperty(Range.prototype, 'getBoundingClientRect', {
        configurable: true,
        value: () => new DOMRect(),
      })
    }

    const deleteText = (editor: Editor, text: string) => {
      const to = endOf(editor, text)
      act(() => {
        editor.view.dispatch(editor.state.tr.delete(to - text.length, to))
      })
    }

    it('deletes the name on file while another copy still names the candidate', async () => {
      mockDraftAndImprove()
      const { editor } = await reachCompose(goesByJosh())
      act(() => {
        editor.commands.insertContentAt(
          endOf(editor, 'introduce_myself'),
          ' Josh Martin here.',
        )
      })
      deleteText(editor, 'Joshua Martin')

      expect(editor.getText()).not.toContain('Joshua Martin')
      expect(screen.queryByText(/Your text needs your name/)).toBeNull()
      await attachImage()
      await user.click(screen.getByRole('button', { name: 'Continue' }))
      expect(await screen.findByText('Pick a date')).toBeInTheDocument()
    })

    it('deletes the only copy of the name, shows the line to add back and holds Continue', async () => {
      mockDraftAndImprove()
      const { editor } = await reachCompose(goesByJosh())
      deleteText(editor, 'Joshua Martin')

      expect(editor.getText()).not.toContain('Joshua Martin')
      expect(
        await screen.findByText(/Your text needs your name\./),
      ).toBeInTheDocument()
      expect(
        screen.getByText('this is Joshua Martin, candidate for City Council.', {
          exact: false,
        }),
      ).toBeInTheDocument()
      await attachImage()
      stubRangeRects()
      await user.click(screen.getByRole('button', { name: 'Continue' }))
      expect(screen.queryByText('Pick a date')).toBeNull()

      await user.click(
        screen.getByRole('button', { name: 'Add your name back' }),
      )
      await waitFor(() =>
        expect(editor.getText()).toContain('this is Joshua Martin'),
      )
      expect(screen.queryByText(/Your text needs your name/)).toBeNull()
    })

    it('deletes the disclaimer, shows it to add back and holds Continue', async () => {
      mockDraftAndImprove()
      const { editor } = await reachCompose()
      deleteText(editor, 'Paid for by Friends of Jane. ')

      expect(
        await screen.findByText(/Your text needs its disclaimer\./),
      ).toBeInTheDocument()
      expect(editor.getText()).not.toContain('Paid for by')
      expect(
        screen.getByText('Paid for by Friends of Jane.'),
      ).toBeInTheDocument()
      await attachImage()
      stubRangeRects()
      await user.click(screen.getByRole('button', { name: 'Continue' }))
      expect(screen.queryByText('Pick a date')).toBeNull()

      await user.click(
        screen.getByRole('button', { name: 'Add the disclaimer back' }),
      )
      await waitFor(() =>
        expect(editor.getText({ blockSeparator: '\n' })).toBe(COMPOSED_DRAFT),
      )
      expect(screen.queryByText(/Your text needs its disclaimer/)).toBeNull()
    })

    it('lets the greeting pill be deleted and offers it back', async () => {
      mockDraftAndImprove()
      const { editor } = await reachCompose()
      let pill = -1
      editor.state.doc.descendants((node, pos) => {
        if (pill === -1 && node.type.name === 'token') pill = pos
      })
      act(() => {
        editor.view.dispatch(editor.state.tr.delete(pill, pill + 1))
      })

      expect(
        await screen.findByText(/Your text needs its greeting/),
      ).toBeInTheDocument()
      expect(editor.getText()).not.toContain('{first_name}')
    })

    it('Try again repeats an Improve that failed', async () => {
      const calls: SmsDraftRequest[] = []
      let improveAttempts = 0
      api.mock('POST /v1/outreach/sms/draft', ({ body }) => {
        calls.push(body)
        if (!body.currentDraft) {
          return {
            status: 200,
            data: { draft: `AI body (${body.tone}) for ${body.purpose}` },
          }
        }
        improveAttempts += 1
        if (improveAttempts === 1) {
          return {
            status: 502,
            data: { message: 'SMS draft generation failed' },
          }
        }
        return {
          status: 200,
          data: {
            draft: body.currentDraft.replace('Vote soon.', 'Please vote soon!'),
          },
        }
      })
      const { box, editor } = await reachCompose()
      act(() => {
        editor.commands.insertContentAt(
          endOf(editor, 'introduce_myself'),
          ' Vote soon.',
        )
      })
      await user.click(
        await screen.findByRole('button', { name: 'Improve with AI' }),
      )
      expect(
        await screen.findByText(/We couldn.t draft your message just now/),
      ).toBeInTheDocument()

      await user.click(screen.getByRole('button', { name: 'Try again' }))
      await waitFor(() => expect(box).toHaveTextContent(/Please vote soon!/))

      expect(calls).toHaveLength(3)
      expect(calls[2]?.currentDraft).toContain('Vote soon.')
      expect(calls[2]?.currentDraft).toBe(calls[1]?.currentDraft)
    })

    it('clears Undo once the candidate types', async () => {
      mockDraftAndImprove()
      const { box, editor } = await reachCompose()
      act(() => {
        editor.commands.insertContentAt(
          endOf(editor, 'introduce_myself'),
          ' Vote soon.',
        )
      })
      await user.click(
        await screen.findByRole('button', { name: 'Improve with AI' }),
      )
      await waitFor(() => expect(box).toHaveTextContent(/Please vote soon!/))
      expect(screen.getByRole('button', { name: 'Undo' })).toBeInTheDocument()

      act(() => {
        editor.commands.insertContentAt(
          endOf(editor, 'Please vote soon!'),
          ' Thanks.',
        )
      })

      await waitFor(() =>
        expect(
          screen.queryByRole('button', { name: 'Undo' }),
        ).not.toBeInTheDocument(),
      )
    })

    it('Undo goes back one AI change at a time', async () => {
      let step = 0
      api.mock('POST /v1/outreach/sms/draft', ({ body }) => {
        if (!body.currentDraft) {
          return {
            status: 200,
            data: { draft: `AI body (${body.tone}) for ${body.purpose}` },
          }
        }
        step += 1
        if (step === 1) {
          return {
            status: 200,
            data: {
              draft: body.currentDraft.replace(
                'Vote soon.',
                'Please vote soon!',
              ),
            },
          }
        }
        return {
          status: 200,
          data: {
            draft: body.currentDraft.replace(
              'Please vote soon!',
              'Vote soon ASAP!',
            ),
          },
        }
      })
      const { box, editor } = await reachCompose()
      act(() => {
        editor.commands.insertContentAt(
          endOf(editor, 'introduce_myself'),
          ' Vote soon.',
        )
      })
      await user.click(
        await screen.findByRole('button', { name: 'Improve with AI' }),
      )
      await waitFor(() => expect(box).toHaveTextContent(/Please vote soon!/))

      await user.click(screen.getByRole('button', { name: 'Improve with AI' }))
      await waitFor(() => expect(box).toHaveTextContent(/Vote soon ASAP!/))

      await user.click(screen.getByRole('button', { name: 'Undo' }))

      expect(box).toHaveTextContent(/Please vote soon!/)
      expect(box).not.toHaveTextContent(/Vote soon ASAP!/)
      expect(box).not.toHaveTextContent(/introduce_myself Vote soon\./)
    })
  })

  it('falls back to normalizedOffice when positionName is empty', async () => {
    // resolvePositionContext passes customPositionName through `??`, so an
    // empty-string positionName can reach the client and must not mask a
    // populated normalizedOffice.
    campaignState.campaign = {
      ...campaignState.base(),
      positionName: '',
    }
    mockDraft()
    openFlow()

    await user.click(screen.getByText('Introduce myself to voters'))
    await user.click(screen.getByText('Choose a voter list'))
    await user.click(await screen.findByText('Likely voters'))
    await user.click(screen.getByRole('button', { name: /^Continue$/ }))

    await waitFor(() =>
      expect(
        screen.getByRole('textbox', { name: 'Message body' }),
      ).toHaveTextContent(/this is Jane Doe, candidate for City Council\./),
    )
  })

  // The hub's `?compose=text` deep link seeds these. A preset message is one
  // the candidate is meant to send as written (Know Your Opponent), so the
  // flow opens on `custom` — the purpose that never AI-drafts — past the
  // picker, rather than asking a question whose answer would draft over it.
  describe('deep-link seeds', () => {
    const openSeeded = (
      props: Partial<{
        initialScript: string
        preselectedListId: number
        campaignPlanDueDate: string
        proposalLink: { proposalKey: string }
        onProposalCreateFailed: () => void
        audienceSettled: boolean
      }>,
    ) =>
      render(
        <SmsFlow
          source="outreach_page"
          open
          onClose={vi.fn()}
          onScheduled={vi.fn().mockResolvedValue(undefined)}
          tcrCompliance={TCR_FIXTURE}
          {...props}
        />,
      )

    it('opens past the purpose picker with a seeded message', async () => {
      openSeeded({ initialScript: 'Hello {first_name}, vote Tuesday.' })

      expect(
        (await screen.findAllByText('Who do you want to reach?')).length,
      ).toBeGreaterThan(0)
      expect(
        screen.queryByText('Introduce myself to voters'),
      ).not.toBeInTheDocument()
    })

    it('opens on the purpose picker with no seed', async () => {
      openSeeded({})

      expect(
        await screen.findByText('Introduce myself to voters'),
      ).toBeInTheDocument()
    })

    it('selects a preselected list once the picker rows arrive', async () => {
      openSeeded({
        initialScript: 'Hello {first_name}, vote Tuesday.',
        preselectedListId: 41,
      })

      // The audience step reads back the selected list by name rather than
      // leaving the picker on its placeholder.
      expect(await screen.findByText(/Likely voters/)).toBeInTheDocument()
    })

    // A Campaign Manager card saved its list, so the standard flow opens on
    // the message with the purpose and the list behind it, and derives the
    // phone list the list's Continue would have, once.
    it("opens a card's flow on the message and builds its phone list once", async () => {
      vi.mocked(createP2pPhoneList).mockClear()
      openSeeded({
        initialScript: 'Hello {first_name}, vote Tuesday.',
        preselectedListId: 41,
        audienceSettled: true,
        proposalLink: { proposalKey: '6f1c2b3a-4d5e-4f60-8a71-92b3c4d5e6f7' },
      })

      await screen.findByRole('textbox', { name: 'Message body' })
      await waitFor(() =>
        expect(
          screen.getByRole('textbox', { name: 'Message body' }),
        ).toHaveTextContent(/Vote Tuesday/),
      )
      expect(screen.getByRole('progressbar')).toHaveAttribute(
        'aria-valuetext',
        'Step 3 of 5',
      )
      await waitFor(() =>
        expect(vi.mocked(createP2pPhoneList)).toHaveBeenCalledTimes(1),
      )
      expect(vi.mocked(createP2pPhoneList)).toHaveBeenCalledWith(
        expect.objectContaining({ id: 41 }),
        41,
      )

      // Back to the list, picked, and forward again reuses the build.
      await user.click(screen.getByRole('button', { name: 'Back' }))
      expect(await screen.findByText(/Likely voters/)).toBeInTheDocument()
      await clickContinueWhenReady()
      await screen.findByRole('textbox', { name: 'Message body' })
      expect(vi.mocked(createP2pPhoneList)).toHaveBeenCalledTimes(1)

      await attachImage()
      await user.click(screen.getByRole('button', { name: 'Continue' }))
      await user.click(await screen.findByText('Pick a date'))
      await user.click(await screen.findByRole('button', { name: dayName(4) }))
      await user.click(screen.getByRole('button', { name: 'Continue' }))
      expect(
        await screen.findByRole('heading', {
          level: 3,
          name: 'Review and send',
        }),
      ).toBeInTheDocument()
      expect(screen.getByRole('progressbar')).toHaveAttribute(
        'aria-valuetext',
        'Step 5 of 5',
      )
      expect(vi.mocked(createP2pPhoneList)).toHaveBeenCalledTimes(1)

      // The card's words, repaired with the candidate's name and otherwise
      // untouched, go out as the card wrote them: no AI draft rides on the
      // create, and the event says the message was carried in.
      vi.mocked(trackEvent).mockClear()
      await user.click(
        await screen.findByRole('button', { name: 'Schedule text' }),
      )
      await waitFor(() =>
        expect(trackEvent).toHaveBeenCalledWith(
          EVENTS.Dashboard.VoterContact.CampaignCompleted,
          expect.objectContaining({ messageSource: 'seeded' }),
        ),
      )
      expect(
        vi.mocked(createOutreach).mock.calls.at(-1)?.[0],
      ).not.toHaveProperty('aiDraft')
    })

    // Build mode orders its steps the same way, so a card lands on the
    // message there too, and nothing goes to Peerly yet.
    it("opens a card's flow on the message in build mode, building no phone list", async () => {
      vi.mocked(createP2pPhoneList).mockClear()
      gateRef.set({
        enabled: true,
        resolved: true,
        requirement: 'pro',
        twoStep: true,
        membership: {
          tier: 'free',
          texting: 'needs_verification',
          pinDelivery: null,
          isElectedOffice: false,
        },
        tcrCompliance: null,
      })
      openSeeded({
        initialScript: 'Hello {first_name}, vote Tuesday.',
        preselectedListId: 41,
        audienceSettled: true,
      })

      await screen.findByRole('textbox', { name: 'Message body' })
      expect(screen.getByRole('progressbar')).toHaveAttribute(
        'aria-valuetext',
        'Step 3 of 4',
      )
      await user.click(screen.getByRole('button', { name: 'Back' }))
      expect(await screen.findByText(/Likely voters/)).toBeInTheDocument()
      expect(vi.mocked(createP2pPhoneList)).not.toHaveBeenCalled()
    })

    // A Campaign Manager card's key rides the create, so the server marks
    // the card sent once the text is paid for.
    it("carries a chat card's proposal key on the create", async () => {
      vi.mocked(createOutreach).mockClear()
      const proposalKey = '6f1c2b3a-4d5e-4f60-8a71-92b3c4d5e6f7'
      openSeeded({
        initialScript: 'Hello {first_name}, vote Tuesday.',
        preselectedListId: 41,
        proposalLink: { proposalKey },
      })
      await clickContinueWhenReady()
      await screen.findByRole('textbox', { name: 'Message body' })
      await attachImage()
      await waitFor(() =>
        expect(screen.getByRole('button', { name: 'Continue' })).toBeEnabled(),
      )
      await user.click(screen.getByRole('button', { name: 'Continue' }))
      await user.click(await screen.findByText('Pick a date'))
      await user.click(await screen.findByRole('button', { name: dayName(4) }))
      await user.click(screen.getByRole('button', { name: 'Continue' }))

      await waitFor(() =>
        expect(vi.mocked(createOutreach)).toHaveBeenCalledWith(
          expect.objectContaining({
            sourceDraftOutreachId: 77,
            voterFileFilterId: 41,
          }),
          expect.anything(),
          expect.any(Function),
        ),
      )
      expect(vi.mocked(createOutreachDraft)).toHaveBeenCalledWith(
        expect.objectContaining({ proposalKey }),
        expect.anything(),
      )
      expect(
        vi.mocked(createOutreach).mock.calls.at(-1)?.[0],
      ).not.toHaveProperty('proposalKey')
    })

    it('tells the card when the create carrying its key is refused', async () => {
      vi.mocked(createOutreach).mockClear()
      vi.mocked(createOutreach).mockResolvedValueOnce(null)
      const onProposalCreateFailed = vi.fn()
      openSeeded({
        initialScript: 'Hello {first_name}, vote Tuesday.',
        preselectedListId: 41,
        proposalLink: { proposalKey: '6f1c2b3a-4d5e-4f60-8a71-92b3c4d5e6f7' },
        onProposalCreateFailed,
      })
      await clickContinueWhenReady()
      await screen.findByRole('textbox', { name: 'Message body' })
      await attachImage()
      await waitFor(() =>
        expect(screen.getByRole('button', { name: 'Continue' })).toBeEnabled(),
      )
      await user.click(screen.getByRole('button', { name: 'Continue' }))
      await user.click(await screen.findByText('Pick a date'))
      await user.click(await screen.findByRole('button', { name: dayName(4) }))
      await user.click(screen.getByRole('button', { name: 'Continue' }))

      await waitFor(() =>
        expect(onProposalCreateFailed).toHaveBeenCalledTimes(1),
      )
    })

    it('says why the server refused the draft on the review step', async () => {
      vi.mocked(createOutreach).mockClear()
      vi.mocked(createOutreach).mockImplementationOnce(
        async (_payload, _image, onRejected) => {
          onRejected?.('Campaign is 10DLC-approved for internal testing only')
          return null
        },
      )
      openSeeded({
        initialScript: 'Hello {first_name}, vote Tuesday.',
        preselectedListId: 41,
      })
      await clickContinueWhenReady()
      await screen.findByRole('textbox', { name: 'Message body' })
      await attachImage()
      await waitFor(() =>
        expect(screen.getByRole('button', { name: 'Continue' })).toBeEnabled(),
      )
      await user.click(screen.getByRole('button', { name: 'Continue' }))
      await user.click(await screen.findByText('Pick a date'))
      await user.click(await screen.findByRole('button', { name: dayName(4) }))
      await user.click(screen.getByRole('button', { name: 'Continue' }))

      expect(
        await screen.findByText(/couldn.t set up your purchase/),
      ).toBeInTheDocument()
      expect(
        screen.getByText(
          'Campaign is 10DLC-approved for internal testing only',
        ),
      ).toBeInTheDocument()
    })

    // Words the product carried in or wrote are checked for the sender's
    // name before the compose step shows them; words the candidate typed
    // never are.
    describe('identification', () => {
      const INTRO = 'this is Jane Doe, candidate for City Council.'

      // The field holds the whole message; these cases are about the body
      // between its greeting and its footer, which is what the repair edits.
      const editorOf = (box: HTMLElement) =>
        (box as HTMLElement & { editor: Editor }).editor
      const bodyOf = (box: HTMLElement) =>
        editorOf(box)
          .getText({ blockSeparator: '\n' })
          .replace(/^Hello \{first_name\}, ?/, '')
          .replace(
            /\n\n(?:Paid for by [^\n]*?\.[ \n])?Reply STOP to opt out\.$/,
            '',
          )
      const endOf = (box: HTMLElement, needle: string): number => {
        let found = -1
        editorOf(box).state.doc.descendants((node, pos) => {
          if (found !== -1 || !node.isText) return
          const index = node.text?.indexOf(needle) ?? -1
          if (index !== -1) found = pos + index + needle.length
        })
        return found
      }

      const reachCompose = async (initialScript: string) => {
        openSeeded({ initialScript, preselectedListId: 41 })
        await clickContinueWhenReady()
        return screen.findByRole('textbox', { name: 'Message body' })
      }

      // A duplicate or a handed-over message opens on `custom` with its
      // words: Back to the purpose and picking that same card again keeps
      // them.
      it('keeps a seeded message when its purpose is picked again', async () => {
        openSeeded({ initialScript: 'Vote Tuesday.', preselectedListId: 41 })
        await screen.findByRole('button', { name: /^Continue$/ })
        await user.click(screen.getByRole('button', { name: 'Back' }))
        await user.click(await screen.findByText('Write my own message'))
        await clickContinueWhenReady()
        const box = await screen.findByRole('textbox', { name: 'Message body' })

        await waitFor(() => expect(bodyOf(box)).toBe(`${INTRO} Vote Tuesday.`))
      })

      it('opens a seed with no name on the intro', async () => {
        const box = await reachCompose('Hello {first_name}, vote Tuesday.')

        await waitFor(() => expect(bodyOf(box)).toBe(`${INTRO} Vote Tuesday.`))
        expect(
          screen.queryByText(/Your text needs your name/),
        ).not.toBeInTheDocument()
      })

      it('replaces a placeholder opener and fills the real name', async () => {
        const box = await reachCompose(
          'Hi, this is [Your Name] from the City of Austin. Vote Tuesday. Questions? Ask for [your name].',
        )

        await waitFor(() =>
          expect(bodyOf(box)).toBe(
            `${INTRO} Vote Tuesday. Questions? Ask for Jane Doe.`,
          ),
        )
      })

      it('leaves a seed that already names the candidate alone', async () => {
        const box = await reachCompose(`${INTRO} Vote Tuesday.`)

        await waitFor(() => expect(bodyOf(box)).toBe(`${INTRO} Vote Tuesday.`))
      })

      // A seed that names the sender passes the standards check, so it is
      // carried in as written rather than gaining a second, full-name intro.
      it('leaves a seed that names the candidate by first name alone', async () => {
        const seed = 'this is Jane, candidate for City Council. Vote Tuesday.'
        const box = await reachCompose(seed)

        await waitFor(() => expect(bodyOf(box)).toBe(seed))
      })

      it('never rewrites what the candidate typed', async () => {
        const box = await reachCompose('Vote Tuesday.')
        await waitFor(() => expect(bodyOf(box)).toBe(`${INTRO} Vote Tuesday.`))
        act(() => {
          editorOf(box).commands.insertContentAt(
            endOf(box, 'Vote Tuesday.'),
            ' Vote early, friends.',
          )
        })

        await waitFor(() =>
          expect(bodyOf(box)).toBe(
            `${INTRO} Vote Tuesday. Vote early, friends.`,
          ),
        )
      })

      it('keeps one intro per tone across fresh drafts and tone switches', async () => {
        api.mock('POST /v1/outreach/sms/draft', ({ body }) => ({
          status: 200,
          data: {
            draft:
              body.tone === 'direct'
                ? 'Hi, this is Jane, running for City Council. Vote early.'
                : 'Vote Tuesday.',
          },
        }))
        openFlow()
        await user.click(screen.getByText('Introduce myself to voters'))
        await user.click(await screen.findByText('Choose a voter list'))
        await user.click(await screen.findByText('Likely voters'))
        await clickContinueWhenReady()
        const box = await screen.findByRole('textbox', {
          name: 'Message body',
        })
        const direct = 'Jane Doe here, candidate for City Council. Vote early.'

        await waitFor(() => expect(bodyOf(box)).toBe(`${INTRO} Vote Tuesday.`))
        await user.click(screen.getByRole('radio', { name: /Direct/ }))
        await waitFor(() => expect(bodyOf(box)).toBe(direct))
        await user.click(screen.getByRole('radio', { name: /Warm/ }))
        await waitFor(() => expect(bodyOf(box)).toBe(`${INTRO} Vote Tuesday.`))
        await user.click(screen.getByRole('radio', { name: /Direct/ }))
        await waitFor(() => expect(bodyOf(box)).toBe(direct))
      })

      it('flags brackets left to fill and holds the message step', async () => {
        await reachCompose('Rally at [Location] on [Date].')
        await attachImage()

        expect(
          screen.getByText(
            'Your message still has [Location], [Date]. Replace them with the real details before you send.',
          ),
        ).toBeInTheDocument()
        const box = screen.getByRole('textbox', { name: 'Message body' })
        // Focusing the editor scrolls to its cursor, which jsdom cannot
        // measure.
        Object.defineProperty(Range.prototype, 'getClientRects', {
          configurable: true,
          value: () => [],
        })
        Object.defineProperty(Range.prototype, 'getBoundingClientRect', {
          configurable: true,
          value: () => new DOMRect(),
        })
        await user.click(screen.getByRole('button', { name: 'Continue' }))
        expect(screen.getByRole('textbox', { name: 'Message body' })).toBe(box)
        await waitFor(() =>
          expect(box.contains(document.activeElement)).toBe(true),
        )
      })
    })

    it('ignores a preselected list that names no row of yours', async () => {
      openSeeded({
        initialScript: 'Hello {first_name}, vote Tuesday.',
        preselectedListId: 9999,
      })

      expect(await screen.findByText('Choose a voter list')).toBeInTheDocument()
    })
  })

  it('shows the server message when the free purchase is rejected as a 400', async () => {
    mockDraft()
    const rejectionMessage =
      'Message cannot contain tinyurl.com links. Please correct your message.'
    completeFreePurchase.mockResolvedValueOnce({
      ok: false,
      data: { statusCode: 400, message: rejectionMessage },
    })
    openFlow()

    await user.click(screen.getByText('Introduce myself to voters'))
    await user.click(await screen.findByText('Choose a voter list'))
    await user.click(await screen.findByText('Likely voters'))
    await clickContinueWhenReady()

    expect(
      await screen.findByText(/AI body \(warm\) for introduce_myself/),
    ).toBeInTheDocument()
    await attachImage()
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Continue' })).toBeEnabled(),
    )
    await user.click(screen.getByRole('button', { name: 'Continue' }))

    expect(
      await screen.findByText('When do you want to send it?'),
    ).toBeInTheDocument()
    await user.click(screen.getByText('Pick a date'))
    await user.click(await screen.findByRole('button', { name: dayName(4) }))
    await user.click(screen.getByRole('button', { name: 'Continue' }))

    const scheduleButton = await screen.findByRole('button', {
      name: 'Schedule text',
    })
    await user.click(scheduleButton)

    expect(await screen.findByText(rejectionMessage)).toBeInTheDocument()
    expect(screen.queryByText('Scheduled!')).not.toBeInTheDocument()
  })

  it('stops a list built in-flow over the 200,000 send cap', async () => {
    api.mock('POST /v1/contacts/count', {
      status: 200,
      data: { count: 250000 },
    })
    vi.useFakeTimers({ shouldAdvanceTime: true })
    vi.setSystemTime(FROZEN_NOW)
    user = userEvent.setup({
      skipHover: true,
      advanceTimers: vi.advanceTimersByTime,
    })
    openFlow()

    await user.click(screen.getByText('Introduce myself to voters'))
    await user.click(await screen.findByText('Choose a voter list'))
    await user.click(await screen.findByText('Create a new list'))
    await user.click(await screen.findByRole('button', { name: 'Super' }))
    await act(() => vi.advanceTimersByTimeAsync(600))

    expect(
      await screen.findByRole(
        'button',
        { name: 'Continue (250,000)' },
        { timeout: 3000 },
      ),
    ).toBeDisabled()
    expect(screen.getByText(/reaches over 200,000 people/)).toBeInTheDocument()
  })

  it('builds a new list in-flow and continues into the message, then scheduling', async () => {
    mockDraft()
    api.mock('POST /v1/contacts/count', { status: 200, data: { count: 875 } })
    api.mock('POST /v1/voters/voter-file/filter', ({ body }) => ({
      status: 200,
      data: { id: 77, name: (body as { name: string }).name },
    }))
    // useListWizardCount debounces the builder count by 600ms. A fake clock
    // that still ticks lets this skip that wait instead of sitting it out.
    vi.useFakeTimers({ shouldAdvanceTime: true })
    vi.setSystemTime(FROZEN_NOW)
    user = userEvent.setup({
      skipHover: true,
      advanceTimers: vi.advanceTimersByTime,
    })
    openFlow()

    await user.click(screen.getByText('Introduce myself to voters'))
    await user.click(await screen.findByText('Choose a voter list'))
    await user.click(await screen.findByText('Create a new list'))

    // Builder: CRM wizard pills; continue stays disabled until a selection.
    expect(await screen.findByText('Build a voter list')).toBeInTheDocument()
    // Matched on a prefix, because the exact accessible name here is a race
    // the assertion does not care about: the CTA reads "Continue" only while
    // the unfiltered count is in flight and "Continue (875)" once it lands.
    // Pinning the bare name waited out the full async timeout on any run where
    // the mocked count resolved first, which is what made this test flaky.
    // What is actually under test is that it stays disabled with no selection,
    // and that holds in either label state.
    expect(
      await screen.findByRole('button', { name: /^Continue/ }),
    ).toBeDisabled()
    await user.click(screen.getByRole('button', { name: 'Super' }))
    await act(() => vi.advanceTimersByTimeAsync(600))

    // Debounced count settles into the CTA label.
    const continueWithCount = await screen.findByRole(
      'button',
      { name: 'Continue (875)' },
      { timeout: 3000 },
    )
    await user.click(continueWithCount)

    // Name step: live count sentence + name input gate.
    expect(await screen.findByText('Name your list')).toBeInTheDocument()
    expect(screen.getByText(/875 voters match/)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Continue' })).toBeDisabled()
    await user.type(screen.getByLabelText('List name'), 'Super voters TX')
    await user.click(screen.getByRole('button', { name: 'Continue' }))

    // Created + phone list derived (mocked) → compose step, then schedule.
    expect(
      await screen.findByRole('textbox', { name: 'Message body' }),
    ).toBeInTheDocument()
    expect(vi.mocked(createP2pPhoneList)).toHaveBeenCalled()
    await attachImage()
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Continue' })).toBeEnabled(),
    )
    await user.click(screen.getByRole('button', { name: 'Continue' }))
    // The longest walk in this file: on a loaded CI runner the step change
    // has landed after the default 1s wait.
    expect(
      await screen.findByText(
        'When do you want to send it?',
        {},
        { timeout: 3000 },
      ),
    ).toBeInTheDocument()
  })

  it('opens the texting opt-out list from the audience step and comes back', async () => {
    mockDraft()
    api.mock('GET /v1/contacts/opt-outs', {
      status: 200,
      data: { people: [], total: 0 },
    })
    openFlow()
    await user.click(screen.getByText('Introduce myself to voters'))
    await user.click(await screen.findByText('Choose a voter list'))
    await user.click(await screen.findByText('Likely voters'))
    expect(await screen.findByText(/Message 1,200 voters/)).toBeInTheDocument()

    await user.click(
      screen.getByRole('button', { name: 'Texting opt-out list' }),
    )
    expect(
      await screen.findByRole('heading', {
        level: 1,
        name: 'Texting opt-out list',
      }),
    ).toBeInTheDocument()
    expect(
      await screen.findByText('No one on your list yet'),
    ).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: 'Back to your text' }))
    await waitFor(() =>
      expect(
        screen.queryByText('No one on your list yet'),
      ).not.toBeInTheDocument(),
    )
    expect(screen.getByText(/Message 1,200 voters/)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /^Continue$/ })).toBeEnabled()
  })

  it('prices the text off the numbers it reaches, not the people the list matches', async () => {
    mockDraft()
    mockTextAudienceCount(950)
    openFlow()
    await user.click(screen.getByText('Introduce myself to voters'))
    await user.click(await screen.findByText('Choose a voter list'))
    await user.click(await screen.findByText('Likely voters'))

    expect(await screen.findByText(/Message 950 voters/)).toBeInTheDocument()
    expect(screen.queryByText(/Message 1,200 voters/)).toBeNull()
  })

  it('holds Continue and offers a retry when the text count fails', async () => {
    mockDraft()
    api.mock('POST /v1/p2p/phone-list/count', {
      status: 500,
      data: { message: 'count failed' },
    })
    openFlow()
    await user.click(screen.getByText('Introduce myself to voters'))
    await user.click(await screen.findByText('Choose a voter list'))
    await user.click(await screen.findByText('Likely voters'))

    expect(
      await screen.findByText(
        "We couldn't count who this text reaches. Try again.",
      ),
    ).toBeInTheDocument()
    expect(screen.queryByText(/Message 1,200 voters/)).toBeNull()
    expect(screen.queryByRole('button', { name: /^Continue$/ })).toBeNull()

    mockTextAudienceCount(950)
    await user.click(screen.getByRole('button', { name: 'Try again' }))
    expect(await screen.findByText(/Message 950 voters/)).toBeInTheDocument()
    await waitFor(() =>
      expect(screen.getByRole('button', { name: /^Continue$/ })).toBeEnabled(),
    )
  })

  it('closes the texting opt-out list on Escape', async () => {
    mockDraft()
    api.mock('GET /v1/contacts/opt-outs', {
      status: 200,
      data: { people: [], total: 0 },
    })
    openFlow()
    await user.click(screen.getByText('Introduce myself to voters'))
    await user.click(await screen.findByText('Choose a voter list'))
    await user.click(await screen.findByText('Likely voters'))
    await user.click(
      await screen.findByRole('button', { name: 'Texting opt-out list' }),
    )
    expect(
      await screen.findByText('No one on your list yet'),
    ).toBeInTheDocument()

    await user.keyboard('{Escape}')
    await waitFor(() =>
      expect(
        screen.queryByText('No one on your list yet'),
      ).not.toBeInTheDocument(),
    )
    expect(screen.getByText(/Message 1,200 voters/)).toBeInTheDocument()
  })

  it('rebuilds the phone list after someone is added to the opt-out list', async () => {
    mockDraft()
    api.mock('GET /v1/contacts/opt-outs', {
      status: 200,
      data: { people: [], total: 0 },
    })
    api.mock('POST /v1/contacts/:personId/interactions', {
      status: 200,
      data: {
        id: 'i_1',
        personId: 'p_9',
        occurredAt: new Date('2026-12-10T00:00:00Z'),
        note: null,
        manual: true,
        channel: 'text',
        outcome: 'opted_out',
      },
    })
    vi.mocked(createP2pPhoneList).mockClear()
    vi.mocked(trackEvent).mockClear()
    openFlow()
    await user.click(screen.getByText('Introduce myself to voters'))
    await user.click(await screen.findByText('Choose a voter list'))
    await user.click(await screen.findByText('Likely voters'))
    await clickContinueWhenReady()
    await screen.findByRole('textbox', { name: 'Message body' })
    expect(vi.mocked(createP2pPhoneList)).toHaveBeenCalledTimes(1)

    await user.click(screen.getByRole('button', { name: 'Back' }))
    await user.click(
      await screen.findByRole('button', { name: 'Texting opt-out list' }),
    )
    await user.click(
      await screen.findByRole('button', { name: 'Pick Sam Lee' }),
    )
    await user.click(await screen.findByRole('button', { name: 'Add to list' }))
    await waitFor(() =>
      expect(trackEvent).toHaveBeenCalledWith(
        EVENTS.Outreach.OptOutListUserAdded,
        { surface: 'sms_audience', product: 'win' },
      ),
    )
    await user.click(screen.getByRole('button', { name: 'Back to your text' }))

    await clickContinueWhenReady()
    await screen.findByRole('textbox', { name: 'Message body' })
    expect(vi.mocked(createP2pPhoneList)).toHaveBeenCalledTimes(2)
  })

  it('drops a build that resolves after someone is added to the opt-out list', async () => {
    mockDraft()
    api.mock('GET /v1/contacts/opt-outs', {
      status: 200,
      data: { people: [], total: 0 },
    })
    api.mock('POST /v1/contacts/:personId/interactions', {
      status: 200,
      data: {
        id: 'i_1',
        personId: 'p_9',
        occurredAt: new Date('2026-12-10T00:00:00Z'),
        note: null,
        manual: true,
        channel: 'text',
        outcome: 'opted_out',
      },
    })
    vi.mocked(createP2pPhoneList)
      .mockClear()
      .mockResolvedValueOnce({ ok: true, token: 'tok-1', buildId: 'build-1' })
      .mockResolvedValueOnce({ ok: true, token: 'tok-2', buildId: 'build-2' })
    // The first build's status request is still in flight when the add lands.
    let releaseOldBuild: (value: PhoneListBuildStatusResult) => void = () =>
      undefined
    const ready = (phoneListId: number, leadsLoaded: number) => ({
      buildStatus: 'ready' as const,
      phoneListId,
      leadsLoaded,
      excludedOptedOutCount: 3,
      excludedDuplicatePhoneCount: 1,
    })
    vi.mocked(getP2pPhoneListBuildStatus)
      .mockClear()
      .mockImplementation((buildId) =>
        buildId === 'build-1'
          ? new Promise((resolve) => {
              releaseOldBuild = resolve
            })
          : Promise.resolve(ready(88, 1150)),
      )
    openFlow()
    await user.click(screen.getByText('Introduce myself to voters'))
    await user.click(await screen.findByText('Choose a voter list'))
    await user.click(await screen.findByText('Likely voters'))
    await clickContinueWhenReady()
    await screen.findByRole('textbox', { name: 'Message body' })
    await waitFor(() =>
      expect(getP2pPhoneListBuildStatus).toHaveBeenCalledWith('build-1'),
    )

    await user.click(screen.getByRole('button', { name: 'Back' }))
    await user.click(
      await screen.findByRole('button', { name: 'Texting opt-out list' }),
    )
    await user.click(
      await screen.findByRole('button', { name: 'Pick Sam Lee' }),
    )
    await user.click(await screen.findByRole('button', { name: 'Add to list' }))
    await user.click(
      await screen.findByRole('button', { name: 'Back to your text' }),
    )
    await clickContinueWhenReady()
    await screen.findByRole('textbox', { name: 'Message body' })
    expect(vi.mocked(createP2pPhoneList)).toHaveBeenCalledTimes(2)
    await waitFor(() =>
      expect(getP2pPhoneListBuildStatus).toHaveBeenCalledWith('build-2'),
    )
    await act(async () => {
      releaseOldBuild(ready(66, 1300))
    })

    await attachImage()
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Continue' })).toBeEnabled(),
    )
    await user.click(screen.getByRole('button', { name: 'Continue' }))
    await user.click(await screen.findByText('Pick a date'))
    await user.click(await screen.findByRole('button', { name: dayName(4) }))
    await user.click(screen.getByRole('button', { name: 'Continue' }))
    expect(
      await screen.findByRole('heading', { level: 3, name: 'Review and send' }),
    ).toBeInTheDocument()
    expect(await screen.findByText('1,150')).toBeInTheDocument()
    expect(screen.queryByText('1,300')).toBeNull()

    vi.mocked(getP2pPhoneListBuildStatus).mockImplementation(async () =>
      ready(77, 1200),
    )
  })

  it('keeps Continue disabled on the audience step until a list is picked', async () => {
    mockDraft()
    openFlow()
    await user.click(screen.getByText('Persuade likely voters'))
    expect(
      (await screen.findAllByText('Who do you want to reach?')).length,
    ).toBeGreaterThan(0)
    expect(screen.getByRole('button', { name: 'Continue' })).toBeDisabled()
  })

  describe('pro gate and drafts', () => {
    const GATE_LINE = 'Two things are needed before this text can send.'

    // The free build path's only audience. Both Pro-gated voter-file reads
    // (the builder's count and a saved list's reach count) 403 for this
    // candidate, so the recommendation card — which carries its own count —
    // is what the step offers and what the summary prices off.
    const RECOMMENDATION = {
      variant: 'persuadeAffinity' as const,
      intent: 'persuade' as const,
      filter: { independentAffinity: true },
      count: 900,
      copy: {
        title: 'Persuadable independents',
        criteriaSummary: 'Moderate to high propensity voters',
      },
      existingFilterId: 41,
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
              sms: 900,
              robocall: null,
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
      twoStep: true,
      membership: {
        tier: 'free',
        texting: 'needs_verification',
        pinDelivery: null,
        isElectedOffice: false,
      },
      tcrCompliance: null,
    }

    const CLEARED_GATE: OutreachGateState = {
      enabled: true,
      resolved: true,
      requirement: null,
      twoStep: true,
      membership: {
        tier: 'pro',
        texting: 'cleared',
        pinDelivery: null,
        isElectedOffice: false,
      },
      tcrCompliance: null,
    }

    const DRAFT_SCRIPT =
      'Hello, this is Jane, candidate for City Council. Vote Tuesday.\n\n' +
      'Paid for by Friends of Jane. Reply STOP to opt out.'

    const draftDetail = (
      overrides: Partial<OutreachDetail> = {},
    ): OutreachDetail => ({
      id: 88,
      createdAt: new Date('2026-08-20T12:00:00Z'),
      updatedAt: new Date('2026-08-20T12:00:00Z'),
      campaignId: 9,
      outreachType: 'p2p',
      projectId: null,
      name: 'Likely voters',
      status: 'draft',
      error: null,
      audienceRequest: null,
      script: DRAFT_SCRIPT,
      message: null,
      date: null,
      imageUrl: 'https://assets.example.org/draft.png',
      voterFileFilterId: 41,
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
      ...overrides,
    })

    // A free build has no date to pick and nothing to review: purpose →
    // audience → compose → the campaign name, which is where the draft is
    // written (design: the locked "when" step).
    const buildToName = async () => {
      await user.click(screen.getByText('Introduce myself to voters'))
      await user.click(await screen.findByText('Persuadable independents'))
      await clickContinueWhenReady()
      expect(
        await screen.findByText(/AI body \(warm\) for introduce_myself/),
      ).toBeInTheDocument()
      await attachImage()
      await waitFor(() =>
        expect(screen.getByRole('button', { name: 'Continue' })).toBeEnabled(),
      )
      await user.click(screen.getByRole('button', { name: 'Continue' }))
      expect(
        await screen.findByRole('heading', {
          level: 3,
          name: 'What do you want to call this text?',
        }),
      ).toBeInTheDocument()
    }

    // The name step's Continue is the draft save for a free tier: the Pro
    // gate opens off it (design: flowContinue on the locked "when" step).
    const saveDraft = () =>
      user.click(screen.getByRole('button', { name: 'Continue' }))

    // The whole free build path, with every Pro-gated read answering the way
    // gp-api really answers it: nothing asks list-detail for a count, and
    // the name step only asks for the name.
    it('reaches the name step with the audience priced', async () => {
      gateRef.set(FREE_GATE)
      mockDraft()
      mockFreeAudience()
      openFlow()

      await buildToName()

      expect(screen.getByLabelText('Name')).toHaveValue('Likely voters')
      expect(screen.queryByText('Send date')).not.toBeInTheDocument()
      expect(screen.queryByText('Review and verify')).not.toBeInTheDocument()
    })

    // The FIRST time a recommendation is taken there is no saved list yet, so
    // it goes through createRecommendedList rather than the reuse branch,
    // and the build has to land on the name step off that list.
    it('saves a recommendation taken for the first time and reaches the name step', async () => {
      gateRef.set(FREE_GATE)
      mockDraft()
      mockFreeAudience()
      api.mock('GET /v1/campaigns/mine/recommended-lists', {
        status: 200,
        data: [NEW_RECOMMENDATION],
      })
      api.mock('POST /v1/voters/voter-file/filter', {
        status: 200,
        data: { id: 71, name: 'Undecided persuadables' },
      })
      openFlow()

      await user.click(screen.getByText('Introduce myself to voters'))
      // A card with no saved list behind it opens the naming drawer, and its
      // Continue is what creates the list.
      await user.click(await screen.findByText('Undecided persuadables'))
      expect(await screen.findByLabelText('List name')).toHaveValue(
        'Undecided persuadables',
      )
      await user.click(await screen.findByRole('button', { name: 'Continue' }))
      expect(
        await screen.findByText(/AI body \(warm\) for introduce_myself/),
      ).toBeInTheDocument()
      await attachImage()
      await waitFor(() =>
        expect(screen.getByRole('button', { name: 'Continue' })).toBeEnabled(),
      )
      await user.click(screen.getByRole('button', { name: 'Continue' }))

      expect(
        await screen.findByRole('heading', {
          level: 3,
          name: 'What do you want to call this text?',
        }),
      ).toBeInTheDocument()
      // The saved-lists mock never returns the row the create just made, so
      // the auto-name falls back to the channel; the field being filled is
      // what matters here.
      expect(screen.getByLabelText('Name')).toHaveValue('Text message')
    })

    // The banner's gate opens the wizard on its first step, whose Back is the
    // wizard's own exit. Wired straight to onClose it shut the sheet on a
    // candidate who had only wanted to read what Pro was.
    it('keeps the build when Back is pressed on the banner-opened gate', async () => {
      gateRef.set(FREE_GATE)
      mockDraft()
      mockFreeAudience()
      const { onClose } = openFlow()

      await user.click(screen.getByText('Introduce myself to voters'))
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

    // The other half of the rule: with a row saved, Finish later still means
    // what it always did — the draft is safe in history, so the sheet closes.
    it('closes the sheet on Finish later once a draft is saved', async () => {
      gateRef.set(FREE_GATE)
      mockDraft()
      mockFreeAudience()
      const { onClose } = openFlow()

      await buildToName()
      await saveDraft()
      await screen.findByTestId('pro-upgrade-flow')

      await user.click(screen.getByRole('button', { name: 'Finish later' }))

      expect(onClose).toHaveBeenCalled()
    })

    it('saves the text as a draft and opens the Pro interstitial', async () => {
      gateRef.set(FREE_GATE)
      mockDraft()
      mockFreeAudience()
      const { onScheduled } = openFlow()

      expect(await screen.findByText(GATE_LINE)).toBeInTheDocument()
      await buildToName()
      await saveDraft()

      expect(await screen.findByTestId('pro-upgrade-flow')).toBeInTheDocument()
      expect(vi.mocked(createOutreachDraft)).toHaveBeenCalledWith(
        expect.objectContaining({
          outreachType: 'p2p',
          name: 'Likely voters',
          voterFileFilterId: 41,
          script: expect.stringContaining('Paid for by Friends of Jane.'),
        }),
        expect.any(File),
      )
      expect(onScheduled).toHaveBeenCalledTimes(1)
    })

    // Flag on, the free build reaches the review step and the gate is a
    // dialog over it, not a banner and an inline screen.
    describe('with per-campaign pricing on', () => {
      const GATE_TITLE = 'Join Pro to send this text'

      beforeEach(() => {
        planFlagRef.enabled = true
        gateRef.set(FREE_GATE)
        mockDraft()
        mockFreeAudience()
      })

      const reachReview = async () => {
        await buildToName()
        await user.click(screen.getByRole('button', { name: 'Continue' }))
        return screen.findByRole('button', { name: 'Join Pro to send' })
      }

      it('shows no gate banner and no lock on the channel badge', async () => {
        openFlow()

        await user.click(screen.getByText('Introduce myself to voters'))

        expect(screen.queryByText(GATE_LINE)).not.toBeInTheDocument()
        expect(document.querySelector('.lucide-lock')).toBeNull()
      })

      it('writes no draft until the review button is pressed', async () => {
        openFlow()

        await reachReview()

        expect(vi.mocked(createOutreachDraft)).not.toHaveBeenCalled()
        expect(
          screen.queryByRole('dialog', { name: GATE_TITLE }),
        ).not.toBeInTheDocument()
      })

      it('saves the draft and opens the gate over the still-visible review', async () => {
        openFlow()

        await user.click(await reachReview())

        const dialog = await screen.findByRole('dialog', { name: GATE_TITLE })
        expect(dialog).toHaveTextContent('Join Pro to send this text')
        expect(vi.mocked(createOutreachDraft)).toHaveBeenCalledWith(
          expect.objectContaining({ name: 'Likely voters' }),
          expect.any(File),
        )
        expect(
          within(dialog).getByRole('button', { name: 'Join Pro for $299' }),
        ).toBeInTheDocument()
        expect(
          within(dialog).queryByRole('button', { name: /Maybe later/ }),
        ).not.toBeInTheDocument()
        // The step behind it is still mounted, not replaced by the wizard.
        expect(screen.queryByTestId('pro-upgrade-flow')).not.toBeInTheDocument()
        // (aria-hidden behind the modal, but still mounted.)
        expect(
          screen.getByRole('button', {
            name: 'Join Pro to send',
            hidden: true,
          }),
        ).toBeInTheDocument()
      })

      it('hands the dialog to the wizard on Join Pro and back again on Back', async () => {
        openFlow()
        await user.click(await reachReview())

        await user.click(
          await screen.findByRole('button', { name: 'Join Pro for $299' }),
        )

        expect(
          await screen.findByTestId('pro-upgrade-flow'),
        ).toBeInTheDocument()
        expect(
          screen.queryByRole('dialog', { name: GATE_TITLE }),
        ).not.toBeInTheDocument()

        await user.click(screen.getByRole('button', { name: 'Wizard back' }))

        expect(
          await screen.findByRole('dialog', { name: GATE_TITLE }),
        ).toHaveTextContent('Join Pro to send this text')
        expect(screen.queryByTestId('pro-upgrade-flow')).not.toBeInTheDocument()
      })

      // A chat card's flow carries the card's key, so its draft has a slot of
      // its own: the hub's saved draft neither 409s it into resuming the old
      // audience nor is replaced by it.
      describe('opened by a chat card', () => {
        const PROPOSAL_KEY = '6f1c2b3a-4d5e-4f60-8a71-92b3c4d5e6f7'
        const CARD_MESSAGE = 'Early voting opens Saturday at the library.'

        const openCardFlow = (openProGate: boolean) => {
          const onClose = vi.fn()
          render(
            <SmsFlow
              source="campaign_manager"
              open
              {...(openProGate && { openProGate })}
              initialScript={CARD_MESSAGE}
              preselectedListId={41}
              audienceSettled
              proposalLink={{ proposalKey: PROPOSAL_KEY }}
              onClose={onClose}
              onScheduled={vi.fn().mockResolvedValue(undefined)}
              tcrCompliance={TCR_FIXTURE}
            />,
          )
          return { onClose }
        }

        const withHeadshot = () => {
          campaignState.campaign = {
            ...campaignState.base(),
            ownerAvatar: 'https://assets.example.org/jane.png',
          }
          vi.mocked(profilePhotoFile).mockResolvedValue(
            new File(['x'.repeat(100)], 'profile-photo.png', {
              type: 'image/png',
            }),
          )
        }

        const expectReview = () =>
          expect(
            screen.getAllByText('Review and verify').length,
          ).toBeGreaterThan(0)

        const closeGate = async () =>
          user.click(
            within(
              await screen.findByRole('dialog', { name: GATE_TITLE }),
            ).getByRole('button', { name: 'Close' }),
          )

        it('goes from Join Pro to send to the review step with the gate over it', async () => {
          withHeadshot()
          openCardFlow(true)

          const dialog = await screen.findByRole('dialog', { name: GATE_TITLE })

          // The review step is the one behind the dialog, not the message.
          expectReview()
          expect(
            screen.getByRole('button', {
              name: 'Join Pro to send',
              hidden: true,
            }),
          ).toBeInTheDocument()
          expect(screen.queryByText('What do you want to say?')).toBeNull()
          expect(
            within(dialog).getByRole('button', { name: 'Join Pro for $299' }),
          ).toBeInTheDocument()
          expect(screen.queryByTestId('pro-upgrade-flow')).toBeNull()
        })

        it('saves the draft under the card key before the gate opens', async () => {
          withHeadshot()
          openCardFlow(true)

          await screen.findByRole('dialog', { name: GATE_TITLE })

          expect(vi.mocked(createOutreachDraft)).toHaveBeenCalledTimes(1)
          expect(vi.mocked(createOutreachDraft)).toHaveBeenCalledWith(
            expect.objectContaining({
              outreachType: 'p2p',
              voterFileFilterId: 41,
              proposalKey: PROPOSAL_KEY,
              script: expect.stringContaining('Early voting opens Saturday'),
            }),
            expect.any(File),
          )
        })

        it('stays on the review step when the gate is closed', async () => {
          withHeadshot()
          const { onClose } = openCardFlow(true)

          await closeGate()

          await waitFor(() =>
            expect(
              screen.queryByRole('dialog', { name: GATE_TITLE }),
            ).not.toBeInTheDocument(),
          )
          expect(onClose).not.toHaveBeenCalled()
          expectReview()
          expect(
            screen.getByRole('button', { name: 'Join Pro to send' }),
          ).toBeInTheDocument()
        })

        it('saves the draft again and reopens the gate from the review button', async () => {
          withHeadshot()
          openCardFlow(true)
          await closeGate()

          await user.click(
            await screen.findByRole('button', { name: 'Join Pro to send' }),
          )

          expect(
            await screen.findByRole('dialog', { name: GATE_TITLE }),
          ).toBeInTheDocument()
          // Same key both times, so the server updates the one draft.
          expect(vi.mocked(createOutreachDraft)).toHaveBeenCalledTimes(2)
          const keys = vi
            .mocked(createOutreachDraft)
            .mock.calls.map(([payload]) => payload.proposalKey)
          expect(keys).toEqual([PROPOSAL_KEY, PROPOSAL_KEY])
        })

        it('reports the campaign created once for a draft saved twice', async () => {
          withHeadshot()
          vi.mocked(createOutreachDraft).mockResolvedValue({
            draft: { id: 77 } as OutreachDetail,
            conflictId: null,
          })
          openCardFlow(true)
          await closeGate()
          await user.click(
            await screen.findByRole('button', { name: 'Join Pro to send' }),
          )
          await screen.findByRole('dialog', { name: GATE_TITLE })

          const created = vi
            .mocked(trackEvent)
            .mock.calls.filter(
              ([event]) =>
                event === EVENTS.Dashboard.VoterContact.CampaignCreated,
            )
          expect(created).toHaveLength(1)
        })

        // The card's headshot is what lets the flow skip the message step.
        // Without one the candidate adds it there, and the gate holds until
        // review.
        it('holds the gate on the headshot step and opens it at review', async () => {
          openCardFlow(true)

          expect(
            (await screen.findAllByText('What do you want to say?')).length,
          ).toBeGreaterThan(0)
          expect(
            screen.queryByRole('dialog', { name: GATE_TITLE }),
          ).not.toBeInTheDocument()
          expect(vi.mocked(createOutreachDraft)).not.toHaveBeenCalled()

          await attachImage()
          await waitFor(() =>
            expect(
              screen.getByRole('button', { name: 'Continue' }),
            ).toBeEnabled(),
          )
          // Adding the headshot is not review: still no gate.
          expect(
            screen.queryByRole('dialog', { name: GATE_TITLE }),
          ).not.toBeInTheDocument()

          await user.click(screen.getByRole('button', { name: 'Continue' }))
          await screen.findByRole('heading', {
            level: 3,
            name: 'What do you want to call this text?',
          })
          expect(
            screen.queryByRole('dialog', { name: GATE_TITLE }),
          ).not.toBeInTheDocument()
          await user.click(screen.getByRole('button', { name: 'Continue' }))

          expect(
            await screen.findByRole('dialog', { name: GATE_TITLE }),
          ).toBeInTheDocument()
          expectReview()
          expect(vi.mocked(createOutreachDraft)).toHaveBeenCalledWith(
            expect.objectContaining({ proposalKey: PROPOSAL_KEY }),
            expect.any(File),
          )
        })

        // Edit opens the flow on the draft with no gate; the review button
        // meets the gate the way the hub's does, over the review step.
        it('puts the gate over the review step from the review button after Edit', async () => {
          const { onClose } = openCardFlow(false)

          await screen.findAllByText('What do you want to say?')
          expect(
            screen.queryByRole('dialog', { name: GATE_TITLE }),
          ).not.toBeInTheDocument()
          await attachImage()
          await waitFor(() =>
            expect(
              screen.getByRole('button', { name: 'Continue' }),
            ).toBeEnabled(),
          )
          await user.click(screen.getByRole('button', { name: 'Continue' }))
          await user.click(
            await screen.findByRole('button', { name: 'Continue' }),
          )
          await user.click(
            await screen.findByRole('button', { name: 'Join Pro to send' }),
          )

          expect(
            await screen.findByRole('dialog', { name: GATE_TITLE }),
          ).toBeInTheDocument()
          expectReview()
          expect(vi.mocked(createOutreachDraft)).toHaveBeenCalledWith(
            expect.objectContaining({ proposalKey: PROPOSAL_KEY }),
            expect.any(File),
          )

          await closeGate()
          await waitFor(() =>
            expect(
              screen.queryByRole('dialog', { name: GATE_TITLE }),
            ).not.toBeInTheDocument(),
          )
          expect(onClose).not.toHaveBeenCalled()
          expectReview()

          // A card's draft updates in place, so pressing again writes again
          // under the same key rather than reopening the pitch unwritten.
          await user.click(
            screen.getByRole('button', { name: 'Join Pro to send' }),
          )
          expect(
            await screen.findByRole('dialog', { name: GATE_TITLE }),
          ).toBeInTheDocument()
          expect(vi.mocked(createOutreachDraft)).toHaveBeenCalledTimes(2)
          for (const call of vi.mocked(createOutreachDraft).mock.calls) {
            expect(call[0]).toEqual(
              expect.objectContaining({ proposalKey: PROPOSAL_KEY }),
            )
          }
        })

        it('does not open the gate for a flow opened without it', async () => {
          withHeadshot()
          openCardFlow(false)

          await screen.findAllByText('What do you want to say?')
          expect(
            screen.queryByRole('dialog', { name: GATE_TITLE }),
          ).not.toBeInTheDocument()
          expect(vi.mocked(createOutreachDraft)).not.toHaveBeenCalled()
        })
      })

      it('sends no card key from the hub, whose draft keeps the one-per-campaign slot', async () => {
        openFlow()
        await user.click(await reachReview())
        await screen.findByRole('dialog', { name: GATE_TITLE })

        expect(
          vi.mocked(createOutreachDraft).mock.calls[0]?.[0],
        ).not.toHaveProperty('proposalKey')
      })

      const closePitch = async () =>
        user.click(
          within(
            await screen.findByRole('dialog', { name: GATE_TITLE }),
          ).getByRole('button', { name: 'Close' }),
        )

      it('keeps the review step and the saved draft on the X', async () => {
        const { onClose } = openFlow()
        await user.click(await reachReview())
        await closePitch()

        await waitFor(() =>
          expect(
            screen.queryByRole('dialog', { name: GATE_TITLE }),
          ).not.toBeInTheDocument(),
        )
        expect(onClose).not.toHaveBeenCalled()
        expect(
          screen.getByRole('button', { name: 'Join Pro to send' }),
        ).toBeInTheDocument()
        expect(vi.mocked(createOutreachDraft)).toHaveBeenCalledTimes(1)

        // The row is saved, so the button opens the pitch for it again
        // instead of writing a second draft into the one-per-campaign slot.
        await user.click(
          screen.getByRole('button', { name: 'Join Pro to send' }),
        )
        expect(
          await screen.findByRole('dialog', { name: GATE_TITLE }),
        ).toBeInTheDocument()
        expect(vi.mocked(createOutreachDraft)).toHaveBeenCalledTimes(1)
      })

      // The saved row is what the pitch will convert, so the review it sits
      // on cannot be walked back and edited out from under it.
      it('has no Back off the review once the draft is saved', async () => {
        openFlow()
        await user.click(await reachReview())
        await closePitch()
        await waitFor(() =>
          expect(
            screen.queryByRole('dialog', { name: GATE_TITLE }),
          ).not.toBeInTheDocument(),
        )

        expect(
          screen.queryByRole('button', { name: 'Back' }),
        ).not.toBeInTheDocument()
      })

      it('opens the pitch over the existing draft review when the save meets a 409', async () => {
        vi.mocked(createOutreachDraft).mockResolvedValue({
          draft: null,
          conflictId: 55,
        })
        api.mock('GET /v1/outreach/:id', {
          status: 200,
          data: draftDetail({ id: 55 }),
        })
        const { onClose } = openFlow()
        await user.click(await reachReview())

        const dialog = await screen.findByRole('dialog', { name: GATE_TITLE })

        expect(dialog).toBeInTheDocument()
        expect(screen.queryByTestId('pro-upgrade-flow')).not.toBeInTheDocument()
        expect(screen.getAllByText('Review and verify').length).toBeGreaterThan(
          0,
        )
        expect(
          screen.queryByText('When do you want to send it?'),
        ).not.toBeInTheDocument()

        await closePitch()

        await waitFor(() =>
          expect(
            screen.queryByRole('dialog', { name: GATE_TITLE }),
          ).not.toBeInTheDocument(),
        )
        expect(onClose).not.toHaveBeenCalled()
        expect(
          screen.getByRole('button', { name: 'Join Pro to send' }),
        ).toBeInTheDocument()
      })

      describe('reopening a saved draft that needs Pro', () => {
        const openSaved = (resumeStartsOnWizard = false) => {
          const onClose = vi.fn()
          render(
            <SmsFlow
              source="outreach_page"
              open
              onClose={onClose}
              onScheduled={vi.fn().mockResolvedValue(undefined)}
              tcrCompliance={TCR_FIXTURE}
              resumeDraft={draftDetail()}
              resumeStartsOnWizard={resumeStartsOnWizard}
            />,
          )
          return { onClose }
        }

        it('puts the pitch over the draft at its review step, not over a blank sheet', async () => {
          openSaved()

          const dialog = await screen.findByRole('dialog', { name: GATE_TITLE })

          expect(dialog).toHaveTextContent('Join Pro to send this text')
          expect(
            screen.queryByTestId('pro-upgrade-flow'),
          ).not.toBeInTheDocument()
          // The summary is mounted behind the dialog (aria-hidden by it).
          expect(
            screen.getAllByText('Review and verify').length,
          ).toBeGreaterThan(0)
          expect(
            screen.getByRole('button', {
              name: 'Join Pro to send',
              hidden: true,
            }),
          ).toBeInTheDocument()
          expect(
            screen.queryByText('When do you want to send it?'),
          ).not.toBeInTheDocument()
          expect(vi.mocked(createOutreachDraft)).not.toHaveBeenCalled()
        })

        it('returns to that review step on the X, the draft intact', async () => {
          const { onClose } = openSaved()
          await closePitch()

          await waitFor(() =>
            expect(
              screen.queryByRole('dialog', { name: GATE_TITLE }),
            ).not.toBeInTheDocument(),
          )
          expect(onClose).not.toHaveBeenCalled()
          expect(
            screen.getByRole('button', { name: 'Join Pro to send' }),
          ).toBeEnabled()

          await user.click(
            screen.getByRole('button', { name: 'Join Pro to send' }),
          )
          expect(
            await screen.findByRole('dialog', { name: GATE_TITLE }),
          ).toBeInTheDocument()
          expect(vi.mocked(createOutreachDraft)).not.toHaveBeenCalled()
        })

        it('lands on the schedule step after Join Pro completes', async () => {
          openSaved()
          await user.click(
            await screen.findByRole('button', { name: 'Join Pro for $299' }),
          )
          await screen.findByTestId('pro-upgrade-flow')

          act(() => gateRef.set(CLEARED_GATE))
          await user.click(
            screen.getByRole('button', { name: 'Finish upgrade' }),
          )

          expect(
            await screen.findByText('When do you want to send it?'),
          ).toBeInTheDocument()
        })

        // The drawer's own "Upgrade to Pro" already made the pitch.
        it('opens the wizard from the drawer and leaves the review behind it on exit', async () => {
          const { onClose } = openSaved(true)

          expect(
            await screen.findByTestId('pro-upgrade-flow'),
          ).toBeInTheDocument()
          expect(
            screen.queryByRole('dialog', { name: GATE_TITLE }),
          ).not.toBeInTheDocument()

          await user.click(screen.getByRole('button', { name: 'Finish later' }))

          await waitFor(() =>
            expect(
              screen.queryByTestId('pro-upgrade-flow'),
            ).not.toBeInTheDocument(),
          )
          expect(onClose).not.toHaveBeenCalled()
          expect(
            screen.getByRole('button', { name: 'Join Pro to send' }),
          ).toBeInTheDocument()
        })
      })
    })

    it('switches into resume mode when a draft already exists', async () => {
      gateRef.set(FREE_GATE)
      mockDraft()
      mockFreeAudience()
      vi.mocked(createOutreachDraft).mockResolvedValue({
        draft: null,
        conflictId: 55,
      })
      const detailRequests: string[] = []
      api.mock('GET /v1/outreach/:id', ({ params }) => {
        detailRequests.push(params.id)
        return { status: 200, data: draftDetail({ id: 55 }) }
      })
      openFlow()

      await buildToName()
      await saveDraft()

      await waitFor(() => expect(detailRequests).toEqual(['55']))
      expect(await screen.findByTestId('pro-upgrade-flow')).toBeInTheDocument()
      // The flow is now working the existing row, not the one it tried to
      // write.
      expect(screen.queryByText('Review and verify')).not.toBeInTheDocument()
    })

    // The requirement clears while the upgrade's own success screen is
    // still up. The gate must stay put until the candidate presses Continue
    // there, and then land them on the schedule step: a resumed row has no
    // send date, and review is the checkout step.
    it('lands the 409 resume on the schedule step once the upgrade completes', async () => {
      gateRef.set(FREE_GATE)
      mockDraft()
      mockFreeAudience()
      vi.mocked(createOutreachDraft).mockResolvedValue({
        draft: null,
        conflictId: 55,
      })
      api.mock('GET /v1/outreach/:id', {
        status: 200,
        data: draftDetail({ id: 55 }),
      })
      openFlow()

      await buildToName()
      await saveDraft()
      await screen.findByTestId('pro-upgrade-flow')
      vi.mocked(createOutreach).mockClear()

      act(() => gateRef.set(CLEARED_GATE))

      // Still on the upgrade's success screen, not dumped back into the flow.
      expect(screen.getByTestId('pro-upgrade-flow')).toBeInTheDocument()

      await user.click(screen.getByRole('button', { name: 'Finish upgrade' }))

      expect(
        await screen.findByText('When do you want to send it?'),
      ).toBeInTheDocument()
      // Review is the checkout step: reaching it with no date would create
      // the pending_payment draft off a row that has none.
      expect(vi.mocked(createOutreach)).not.toHaveBeenCalled()
    })

    // The flow stays mounted between opens, so the gate has to re-open on
    // every open of a resumed draft — the second tile click used to land on
    // the schedule step of a text the candidate cannot send.
    it('re-opens the gate every time a resumed draft is opened', async () => {
      gateRef.set(FREE_GATE)
      mockFreeAudience()
      const props = {
        onClose: vi.fn(),
        onScheduled: vi.fn().mockResolvedValue(undefined),
        tcrCompliance: TCR_FIXTURE,
        resumeDraft: draftDetail(),
      }
      const { rerender } = render(
        <SmsFlow source="outreach_page" open {...props} />,
      )
      expect(await screen.findByTestId('pro-upgrade-flow')).toBeInTheDocument()

      rerender(<SmsFlow source="outreach_page" open={false} {...props} />)
      rerender(<SmsFlow source="outreach_page" open {...props} />)

      expect(await screen.findByTestId('pro-upgrade-flow')).toBeInTheDocument()
      expect(
        screen.queryByText('When do you want to send it?'),
      ).not.toBeInTheDocument()
    })

    it('converts a reopened draft rather than naming it as a source', async () => {
      gateRef.set(CLEARED_GATE)
      render(
        <SmsFlow
          source="outreach_page"
          open
          onClose={vi.fn()}
          onScheduled={vi.fn().mockResolvedValue(undefined)}
          tcrCompliance={TCR_FIXTURE}
          resumeDraft={draftDetail()}
        />,
      )
      await user.click(await screen.findByText('Pick a date'))
      await user.click(await screen.findByRole('button', { name: dayName(4) }))
      await user.click(screen.getByRole('button', { name: 'Continue' }))

      await waitFor(() => expect(vi.mocked(createOutreach)).toHaveBeenCalled())
      expect(
        vi.mocked(createOutreach).mock.calls.at(-1)?.[0],
      ).not.toHaveProperty('sourceDraftOutreachId')
    })

    it('reopens a draft saved before its day on the preview', async () => {
      gateRef.set(CLEARED_GATE)
      winSmsPreviewRef.enabled = true
      render(
        <SmsFlow
          source="outreach_page"
          open
          onClose={vi.fn()}
          onScheduled={vi.fn().mockResolvedValue(undefined)}
          tcrCompliance={TCR_FIXTURE}
          resumeDraft={draftDetail()}
        />,
      )

      expect(
        await screen.findByRole('heading', {
          level: 3,
          name: 'Does this look right?',
        }),
      ).toBeInTheDocument()
    })

    it('keeps a reopened draft its planned count while the audience is not counted', async () => {
      gateRef.set(CLEARED_GATE)
      vi.mocked(updateOutreachDraft).mockClear()
      vi.mocked(updateOutreachDraft).mockResolvedValue(draftDetail())
      api.mock('POST /v1/p2p/phone-list/count', {
        status: 500,
        data: { message: 'count failed' },
      })
      const onClose = vi.fn()
      render(
        <SmsFlow
          source="outreach_page"
          open
          onClose={onClose}
          onScheduled={vi.fn().mockResolvedValue(undefined)}
          tcrCompliance={TCR_FIXTURE}
          resumeDraft={draftDetail({ plannedRecipientCount: 1184 })}
        />,
      )
      await screen.findByText('When do you want to send it?')

      await user.click(screen.getByRole('button', { name: /Exit/ }))

      await waitFor(() => expect(onClose).toHaveBeenCalled())
      expect(vi.mocked(updateOutreachDraft)).toHaveBeenCalledWith(
        88,
        expect.objectContaining({ plannedRecipientCount: 1184 }),
        null,
      )
    })

    it('forgets the last open count once the flow closes', async () => {
      gateRef.set(CLEARED_GATE)
      vi.mocked(updateOutreachDraft).mockClear()
      vi.mocked(updateOutreachDraft).mockResolvedValue(draftDetail())
      mockTextAudienceCount(1184)
      const onClose = vi.fn()
      const props = {
        onClose,
        onScheduled: vi.fn().mockResolvedValue(undefined),
        tcrCompliance: TCR_FIXTURE,
      }
      const { rerender } = render(
        <SmsFlow
          source="outreach_page"
          open
          {...props}
          resumeDraft={draftDetail({ plannedRecipientCount: 1184 })}
        />,
      )
      await screen.findByText('When do you want to send it?')
      await waitFor(() =>
        expect(
          testQueryClient.getQueryData([
            TEXT_OPT_OUTS_QUERY_KEY,
            'audience-count',
            41,
          ]),
        ).toBe(1184),
      )

      rerender(
        <SmsFlow
          source="outreach_page"
          open={false}
          {...props}
          resumeDraft={draftDetail({ plannedRecipientCount: 1184 })}
        />,
      )
      testQueryClient.removeQueries({ queryKey: [TEXT_OPT_OUTS_QUERY_KEY] })
      api.mock('POST /v1/p2p/phone-list/count', {
        status: 500,
        data: { message: 'count failed' },
      })
      rerender(
        <SmsFlow
          source="outreach_page"
          open
          {...props}
          resumeDraft={draftDetail({ id: 89, plannedRecipientCount: 900 })}
        />,
      )
      await screen.findByText('When do you want to send it?')
      await waitFor(() =>
        expect(
          testQueryClient.getQueryState([
            TEXT_OPT_OUTS_QUERY_KEY,
            'audience-count',
            41,
          ])?.status,
        ).toBe('error'),
      )

      await user.click(screen.getByRole('button', { name: /Exit/ }))

      await waitFor(() => expect(onClose).toHaveBeenCalled())
      expect(vi.mocked(updateOutreachDraft)).toHaveBeenCalledWith(
        89,
        expect.objectContaining({ plannedRecipientCount: 900 }),
        null,
      )
    })

    it('reopens a draft with a planned day on the schedule', async () => {
      gateRef.set(CLEARED_GATE)
      winSmsPreviewRef.enabled = true
      render(
        <SmsFlow
          source="outreach_page"
          open
          onClose={vi.fn()}
          onScheduled={vi.fn().mockResolvedValue(undefined)}
          tcrCompliance={TCR_FIXTURE}
          resumeDraft={draftDetail({
            plannedSendAt: new Date('2026-08-25T16:00:00Z'),
          })}
        />,
      )

      expect(
        await screen.findByText('When do you want to send it?'),
      ).toBeInTheDocument()
    })

    it('exits a reopened draft from review without saving over the converted row', async () => {
      gateRef.set(CLEARED_GATE)
      planFlagRef.enabled = true
      campaignState.campaign.hasFreeTextsOffer = false
      creditOverride.value = { active: true, balanceCents: 17500 }
      const onClose = vi.fn()
      render(
        <SmsFlow
          source="outreach_page"
          open
          onClose={onClose}
          onScheduled={vi.fn().mockResolvedValue(undefined)}
          tcrCompliance={TCR_FIXTURE}
          resumeDraft={draftDetail()}
        />,
      )
      await user.click(await screen.findByText('Pick a date'))
      await user.click(await screen.findByRole('button', { name: dayName(4) }))
      await user.click(screen.getByRole('button', { name: 'Continue' }))
      await screen.findByRole('button', { name: 'Schedule outreach' })
      await waitFor(() => expect(vi.mocked(createOutreach)).toHaveBeenCalled())
      vi.mocked(updateOutreachDraft).mockClear()

      await user.click(screen.getByRole('button', { name: /Exit/ }))

      await waitFor(() => expect(onClose).toHaveBeenCalled())
      expect(vi.mocked(updateOutreachDraft)).not.toHaveBeenCalled()
    })

    it('lets a reopened draft go back to its message and sends it as its own row', async () => {
      gateRef.set(CLEARED_GATE)
      vi.mocked(createOutreach).mockClear()
      vi.mocked(updateOutreachDraft).mockClear()
      const saved = draftDetail({
        script:
          'Hello {first_name}, this is Jane, candidate for City Council. ' +
          'Vote Tuesday.\r\n\r\nPaid for by Friends of Jane. Reply STOP to opt out.',
      })
      vi.mocked(updateOutreachDraft).mockResolvedValue(saved)
      const savedImage = new File(['x'.repeat(100)], 'draft.png', {
        type: 'image/png',
      })
      vi.mocked(profilePhotoFile).mockResolvedValue(savedImage)
      render(
        <SmsFlow
          source="outreach_page"
          open
          onClose={vi.fn()}
          onScheduled={vi.fn().mockResolvedValue(undefined)}
          tcrCompliance={TCR_FIXTURE}
          resumeDraft={saved}
        />,
      )
      await screen.findByText('When do you want to send it?')
      await waitFor(() =>
        expect(vi.mocked(profilePhotoFile)).toHaveBeenCalledWith(
          'https://assets.example.org/draft.png',
        ),
      )

      await user.click(screen.getByRole('button', { name: 'Back' }))
      await screen.findByRole('textbox', { name: 'Message body' })
      await waitFor(() =>
        expect(screen.getByRole('button', { name: 'Continue' })).toBeEnabled(),
      )
      await user.click(screen.getByRole('button', { name: 'Continue' }))
      expect(
        await screen.findByText('When do you want to send it?'),
      ).toBeInTheDocument()
      // Leaving the message saves it back to the draft, keeping its image.
      await waitFor(() =>
        expect(vi.mocked(updateOutreachDraft)).toHaveBeenCalledWith(
          88,
          // The multipart CRLF a saved draft carries is gone, and its
          // blank line before the disclaimer kept.
          expect.objectContaining({
            script: expect.stringMatching(
              /^[^\r]*Vote Tuesday\.\n\nPaid for by/,
            ),
          }),
          null,
        ),
      )

      await user.click(await screen.findByText('Pick a date'))
      await user.click(await screen.findByRole('button', { name: dayName(4) }))
      await user.click(screen.getByRole('button', { name: 'Continue' }))

      await waitFor(() => expect(vi.mocked(createOutreach)).toHaveBeenCalled())
      const [payload, image] = vi.mocked(createOutreach).mock.calls.at(-1) ?? []
      expect(payload).toEqual(
        expect.objectContaining({ sourceDraftOutreachId: 88 }),
      )
      expect(payload).not.toHaveProperty('draftOutreachId')
      expect(image).toBe(savedImage)
    })

    it('reopens a draft on its saved name', async () => {
      gateRef.set(CLEARED_GATE)
      render(
        <SmsFlow
          source="campaign_manager"
          open
          onClose={vi.fn()}
          onScheduled={vi.fn().mockResolvedValue(undefined)}
          tcrCompliance={TCR_FIXTURE}
          initialScript="The assistant's original words."
          resumeDraft={draftDetail({ name: 'My saved name' })}
        />,
      )
      await screen.findByText('When do you want to send it?')

      expect(screen.getByLabelText('Name')).toHaveValue('My saved name')
    })

    it("keeps a card's saved words over the card's own when it reopens", async () => {
      gateRef.set(CLEARED_GATE)
      vi.mocked(updateOutreachDraft).mockClear()
      const saved = draftDetail({
        script:
          'Hello {first_name}, this is Jane, candidate for City Council. ' +
          'My edited words.\n\nPaid for by Friends of Jane. Reply STOP to opt out.',
      })
      vi.mocked(updateOutreachDraft).mockResolvedValue(saved)
      render(
        <SmsFlow
          source="campaign_manager"
          open
          onClose={vi.fn()}
          onScheduled={vi.fn().mockResolvedValue(undefined)}
          tcrCompliance={TCR_FIXTURE}
          initialScript="The assistant's original words."
          resumeDraft={saved}
        />,
      )
      await screen.findByText('When do you want to send it?')

      await user.click(screen.getByRole('button', { name: 'Back' }))
      const body = await screen.findByRole('textbox', { name: 'Message body' })
      expect(body).toHaveTextContent('My edited words.')
      expect(body).not.toHaveTextContent("The assistant's original words.")
      // The seed's name check runs once the campaign loads; it must not
      // write the card's words over the saved ones.
      await waitFor(() =>
        expect(screen.getByRole('button', { name: 'Continue' })).toBeEnabled(),
      )
      expect(body).toHaveTextContent('My edited words.')
    })

    it("waits for a reopened draft's image before review writes the send", async () => {
      gateRef.set(CLEARED_GATE)
      vi.mocked(createOutreach).mockClear()
      let loadImage: (file: File | null) => void = () => undefined
      vi.mocked(profilePhotoFile).mockReturnValue(
        new Promise<File | null>((resolve) => {
          loadImage = resolve
        }),
      )
      render(
        <SmsFlow
          source="outreach_page"
          open
          onClose={vi.fn()}
          onScheduled={vi.fn().mockResolvedValue(undefined)}
          tcrCompliance={TCR_FIXTURE}
          resumeDraft={draftDetail()}
        />,
      )
      await user.click(await screen.findByText('Pick a date'))
      await user.click(await screen.findByRole('button', { name: dayName(4) }))
      await user.click(screen.getByRole('button', { name: 'Continue' }))
      await new Promise((resolve) => setTimeout(resolve, 50))
      expect(vi.mocked(createOutreach)).not.toHaveBeenCalled()

      const savedImage = new File(['x'.repeat(100)], 'draft.png', {
        type: 'image/png',
      })
      act(() => loadImage(savedImage))

      await waitFor(() => expect(vi.mocked(createOutreach)).toHaveBeenCalled())
      expect(vi.mocked(createOutreach).mock.calls.at(-1)?.[0]).toEqual(
        expect.objectContaining({ sourceDraftOutreachId: 88 }),
      )
    })

    it('seeds a duplicate from the original and never writes to the original row', async () => {
      gateRef.set(CLEARED_GATE)
      vi.mocked(createOutreach).mockClear()
      vi.mocked(createOutreachDraft).mockClear()
      vi.mocked(updateOutreachDraft).mockClear()
      const copiedImage = new File(['x'.repeat(100)], 'draft.png', {
        type: 'image/png',
      })
      vi.mocked(profilePhotoFile).mockResolvedValue(copiedImage)
      // The hub mounts the flow closed and opens it on the copy, as here.
      const original = draftDetail({
        status: 'completed',
        script:
          'Hello {first_name}, this is Jane, candidate for City Council. ' +
          'Vote Tuesday.\r\n\r\nPaid for by Friends of Jane. Reply STOP to opt out.',
      })
      const flow = (open: boolean) => (
        <SmsFlow
          source="duplicate"
          open={open}
          onClose={vi.fn()}
          onScheduled={vi.fn().mockResolvedValue(undefined)}
          tcrCompliance={TCR_FIXTURE}
          duplicateOf={open ? original : null}
        />
      )
      const { rerender } = render(flow(false))
      rerender(flow(true))

      // Opens on the list, picked from the original.
      expect(
        (await screen.findAllByText('Who do you want to reach?')).length,
      ).toBeGreaterThan(0)
      expect(screen.queryByText(GATE_LINE)).not.toBeInTheDocument()
      await user.click(await screen.findByRole('button', { name: /Continue/ }))

      // The original's message and image.
      expect(
        await screen.findByText(/candidate for City Council\. Vote Tuesday\./),
      ).toBeInTheDocument()
      await waitFor(() =>
        expect(vi.mocked(profilePhotoFile)).toHaveBeenCalledWith(
          'https://assets.example.org/draft.png',
        ),
      )
      await waitFor(() =>
        expect(screen.getByRole('button', { name: 'Continue' })).toBeEnabled(),
      )
      await user.click(screen.getByRole('button', { name: 'Continue' }))

      // Named as a copy, with no date carried over.
      expect(
        await screen.findByText('When do you want to send it?'),
      ).toBeInTheDocument()
      expect(
        screen.getByDisplayValue('Duplicate - Likely voters'),
      ).toBeInTheDocument()
      expect(screen.getByText('Pick a date')).toBeInTheDocument()

      // Leaving the message saved a new draft row, never the original.
      await waitFor(() =>
        expect(vi.mocked(createOutreachDraft)).toHaveBeenCalled(),
      )
      await user.click(screen.getByText('Pick a date'))
      await user.click(await screen.findByRole('button', { name: dayName(4) }))
      await user.click(screen.getByRole('button', { name: 'Continue' }))
      await waitFor(() => expect(vi.mocked(createOutreach)).toHaveBeenCalled())

      const originalId = 88
      for (const [id] of vi.mocked(updateOutreachDraft).mock.calls) {
        expect(id).not.toBe(originalId)
      }
      for (const [payload] of vi.mocked(createOutreach).mock.calls) {
        expect(payload).not.toEqual(
          expect.objectContaining({ draftOutreachId: originalId }),
        )
        expect(payload).not.toEqual(
          expect.objectContaining({ sourceDraftOutreachId: originalId }),
        )
      }
    })

    it('opens a cleared draft at the schedule step and converts it', async () => {
      gateRef.set(CLEARED_GATE)
      render(
        <SmsFlow
          source="outreach_page"
          open
          onClose={vi.fn()}
          onScheduled={vi.fn().mockResolvedValue(undefined)}
          tcrCompliance={TCR_FIXTURE}
          resumeDraft={draftDetail()}
        />,
      )

      expect(
        await screen.findByText('When do you want to send it?'),
      ).toBeInTheDocument()
      expect(screen.queryByText(GATE_LINE)).not.toBeInTheDocument()
      // A candidate who can send may step back and edit their draft.
      expect(screen.getByRole('button', { name: 'Back' })).toBeInTheDocument()
      await user.click(screen.getByText('Pick a date'))
      await user.click(await screen.findByRole('button', { name: dayName(4) }))
      await user.click(screen.getByRole('button', { name: 'Continue' }))

      await waitFor(() =>
        expect(vi.mocked(createOutreach)).toHaveBeenCalledWith(
          expect.objectContaining({
            draftOutreachId: 88,
            script: DRAFT_SCRIPT,
            voterFileFilterId: 41,
            phoneListId: 77,
          }),
          null,
          expect.any(Function),
        ),
      )
      // The session that wrote a saved draft is gone, so no AI draft rides
      // on its resume.
      expect(
        vi.mocked(createOutreach).mock.calls.at(-1)?.[0],
      ).not.toHaveProperty('aiDraft')
      expect(
        screen.queryByRole('button', { name: 'Back' }),
      ).not.toBeInTheDocument()

      vi.mocked(trackEvent).mockClear()
      await user.click(
        await screen.findByRole('button', { name: 'Schedule text' }),
      )
      await waitFor(() =>
        expect(trackEvent).toHaveBeenCalledWith(
          EVENTS.Dashboard.VoterContact.CampaignCompleted,
          expect.objectContaining({ messageSource: 'resumed' }),
        ),
      )
    })

    // A date picked in an earlier session must not rewrite the name a
    // reopened draft comes back with, even when it ends with that date.
    it('keeps a resumed name that ends with a date picked before reopening', async () => {
      gateRef.set(CLEARED_GATE)
      const flow = (open: boolean, resumeDraft: OutreachDetail) => (
        <SmsFlow
          source="outreach_page"
          open={open}
          onClose={vi.fn()}
          onScheduled={vi.fn().mockResolvedValue(undefined)}
          tcrCompliance={TCR_FIXTURE}
          resumeDraft={resumeDraft}
        />
      )
      const { rerender } = render(flow(true, draftDetail()))
      await screen.findByText('When do you want to send it?')
      await user.click(screen.getByText('Pick a date'))
      await user.click(await screen.findByRole('button', { name: dayName(4) }))

      rerender(flow(false, draftDetail()))
      const reopened = draftDetail({ id: 89, name: 'Likely voters, Sep 5' })
      rerender(flow(true, reopened))

      await screen.findByText('When do you want to send it?')
      expect(screen.getByLabelText('Name')).toHaveValue('Likely voters, Sep 5')
    })

    // QA 2026-09-30: an unverified campaign has no committee yet. The line
    // still shows, naming a provisional committee, and the rule the server
    // would apply to it must not block the build.
    it('shows a provisional paid-for-by line and does not block build mode', async () => {
      gateRef.set(FREE_GATE)
      mockDraft()
      mockFreeAudience()
      render(
        <SmsFlow
          source="outreach_page"
          open
          onClose={vi.fn()}
          onScheduled={vi.fn().mockResolvedValue(undefined)}
        />,
      )

      await user.click(screen.getByText('Introduce myself to voters'))
      await user.click(await screen.findByText('Persuadable independents'))
      await clickContinueWhenReady()
      expect(
        await screen.findByText(/AI body \(warm\) for introduce_myself/),
      ).toBeInTheDocument()
      await attachImage()

      expect(
        screen.getByRole('textbox', { name: 'Message body' }),
      ).toHaveTextContent(/Paid for by Jane Doe\. Reply STOP/)
      expect(
        screen.queryByText(/keep the "Paid for by" line/),
      ).not.toBeInTheDocument()
      await waitFor(() =>
        expect(screen.getByRole('button', { name: 'Continue' })).toBeEnabled(),
      )
    })

    // A draft saved before verification carries no paid-for-by line, and
    // the resume schedules the saved script verbatim -- without the footer
    // upgrade the server-side compliance gate 400s the conversion.
    it('upgrades a pre-verification draft footer at resume', async () => {
      gateRef.set(CLEARED_GATE)
      const preVerificationScript =
        'Hello {first_name}, this is Jane, candidate for City Council. ' +
        'Vote Tuesday.\n\nReply STOP to opt out.'
      render(
        <SmsFlow
          source="outreach_page"
          open
          onClose={vi.fn()}
          onScheduled={vi.fn().mockResolvedValue(undefined)}
          tcrCompliance={TCR_FIXTURE}
          resumeDraft={draftDetail({ script: preVerificationScript })}
        />,
      )

      expect(
        await screen.findByText('When do you want to send it?'),
      ).toBeInTheDocument()
      await user.click(screen.getByText('Pick a date'))
      await user.click(await screen.findByRole('button', { name: dayName(4) }))
      await user.click(screen.getByRole('button', { name: 'Continue' }))

      await waitFor(() =>
        expect(vi.mocked(createOutreach)).toHaveBeenCalledWith(
          expect.objectContaining({
            draftOutreachId: 88,
            script:
              'Hello {first_name}, this is Jane, candidate for City Council. ' +
              'Vote Tuesday.\n\nPaid for by Friends of Jane. ' +
              'Reply STOP to opt out.',
          }),
          null,
          expect.any(Function),
        ),
      )
    })

    it('blocks the resume when the draft list is gone', async () => {
      gateRef.set(CLEARED_GATE)
      api.mock('GET /v1/voters/voter-file/filters', { status: 200, data: [] })
      render(
        <SmsFlow
          source="outreach_page"
          open
          onClose={vi.fn()}
          onScheduled={vi.fn().mockResolvedValue(undefined)}
          tcrCompliance={TCR_FIXTURE}
          resumeDraft={draftDetail()}
        />,
      )

      expect(
        await screen.findByText(
          'The voter list for this text is no longer available.',
        ),
      ).toBeInTheDocument()
      await user.click(screen.getByText('Pick a date'))
      await user.click(await screen.findByRole('button', { name: dayName(4) }))
      expect(screen.getByRole('button', { name: 'Continue' })).toBeDisabled()
    })

    // The row is already gone once DELETE returns, so a history refetch that
    // fails afterwards must still close the sheet instead of leaving the
    // candidate on a spinner over a draft that no longer exists.
    // A 201 means the draft exists; the hub refetch that follows is a
    // courtesy, so its failure must neither surface as a save error nor keep
    // the gate from opening.
    it('opens the gate after a save even when the history refetch fails', async () => {
      gateRef.set(FREE_GATE)
      mockDraft()
      mockFreeAudience()
      const { onScheduled } = openFlow()
      onScheduled.mockRejectedValueOnce(new Error('refetch failed'))

      await buildToName()
      await saveDraft()

      expect(await screen.findByTestId('pro-upgrade-flow')).toBeInTheDocument()
      expect(onScheduled).toHaveBeenCalledTimes(1)
      expect(
        screen.queryByText("We couldn't save this draft. Try again."),
      ).not.toBeInTheDocument()
    })

    it('keeps the builder for an ungated elected official', async () => {
      gateRef.set({
        enabled: true,
        resolved: true,
        requirement: null,
        twoStep: true,
        membership: {
          tier: 'free',
          texting: 'cleared',
          pinDelivery: null,
          isElectedOffice: true,
        },
        tcrCompliance: null,
      })
      mockDraft()
      openFlow()

      await user.click(screen.getByText('Introduce myself to voters'))
      await user.click(await screen.findByText('Choose a voter list'))

      expect(await screen.findByText('Create a new list')).toBeInTheDocument()
    })

    it('reports the saved draft', async () => {
      gateRef.set(FREE_GATE)
      mockDraft()
      mockFreeAudience()
      openFlow()

      await buildToName()
      await saveDraft()
      await screen.findByTestId('pro-upgrade-flow')

      expect(vi.mocked(trackEvent)).toHaveBeenCalledWith(
        EVENTS.Outreach.Draft.Saved,
        { channel: 'sms' },
      )
    })

    // A 409 wrote nothing — the campaign already had the row — so it is not
    // a save.
    it('reports no save when the draft already existed', async () => {
      vi.mocked(trackEvent).mockClear()
      gateRef.set(FREE_GATE)
      mockDraft()
      mockFreeAudience()
      vi.mocked(createOutreachDraft).mockResolvedValue({
        draft: null,
        conflictId: 55,
      })
      api.mock('GET /v1/outreach/:id', {
        status: 200,
        data: draftDetail({ id: 55 }),
      })
      openFlow()

      await buildToName()
      await saveDraft()
      await screen.findByTestId('pro-upgrade-flow')

      expect(vi.mocked(trackEvent)).not.toHaveBeenCalledWith(
        EVENTS.Outreach.Draft.Saved,
        expect.anything(),
      )
    })

    // The banner rides every build-mode step, so its explainer can open the
    // gate long before there is a draft. Finishing there must hand the
    // candidate back the step they were on — landing them on schedule would
    // throw away purpose, audience and message the moment they paid.
    it('keeps the build intact when the upgrade starts from the banner', async () => {
      gateRef.set(FREE_GATE)
      mockDraft()
      mockFreeAudience()
      vi.mocked(createOutreachDraft).mockClear()
      openFlow()

      await user.click(screen.getByText('Introduce myself to voters'))
      await user.click(await screen.findByText('Persuadable independents'))

      await user.click(screen.getByText(GATE_LINE))
      await user.click(await screen.findByRole('button', { name: 'Join Pro' }))
      expect(await screen.findByTestId('pro-upgrade-flow')).toBeInTheDocument()

      act(() => gateRef.set(CLEARED_GATE))
      await user.click(screen.getByRole('button', { name: 'Finish upgrade' }))

      // Back on the audience step with the audience still picked, not dropped
      // on schedule against a draft that was never written.
      expect(
        await screen.findByText('Persuadable independents'),
      ).toBeInTheDocument()
      expect(
        screen.queryByText('When do you want to send it?'),
      ).not.toBeInTheDocument()
      expect(vi.mocked(createOutreachDraft)).not.toHaveBeenCalled()
    })

    const CLOSED_GATE: OutreachGateState = {
      enabled: true,
      resolved: true,
      requirement: 'closed',
      twoStep: true,
      membership: {
        tier: 'free',
        texting: 'closed',
        pinDelivery: null,
        isElectedOffice: false,
      },
      tcrCompliance: null,
    }

    it('shows the cutoff notice instead of the build once texting is closed', async () => {
      gateRef.set(CLOSED_GATE)
      const { onClose } = openFlow()

      expect(
        await screen.findByText('How else do you want to reach voters?'),
      ).toBeInTheDocument()
      expect(
        screen.getAllByText(/deadline to get verified for texting has passed/)
          .length,
      ).toBeGreaterThan(0)
      expect(
        screen.queryByText('Introduce myself to voters'),
      ).not.toBeInTheDocument()
      expect(screen.queryByText(GATE_LINE)).not.toBeInTheDocument()
      expect(trackEvent).toHaveBeenCalledWith(
        EVENTS.Outreach.SmsCutoff.NoticeViewed,
        expect.objectContaining({ surface: 'sms_flow' }),
      )

      await user.click(screen.getByRole('button', { name: 'Back to outreach' }))
      expect(onClose).toHaveBeenCalled()
    })

    it('shows the notice over a resumed draft and never opens the gate', async () => {
      gateRef.set(CLOSED_GATE)
      render(
        <SmsFlow
          source="draft"
          open
          onClose={vi.fn()}
          onScheduled={vi.fn().mockResolvedValue(undefined)}
          tcrCompliance={TCR_FIXTURE}
          resumeDraft={draftDetail()}
        />,
      )

      expect(
        await screen.findByRole('button', { name: 'Back to outreach' }),
      ).toBeInTheDocument()
      expect(screen.queryByTestId('pro-upgrade-flow')).not.toBeInTheDocument()
      expect(
        screen.queryByText('When do you want to send it?'),
      ).not.toBeInTheDocument()
    })

    it('renders no banner and keeps the message step with the flag off', async () => {
      mockDraft()
      openFlow()

      await user.click(screen.getByText('Introduce myself to voters'))
      await user.click(await screen.findByText('Choose a voter list'))
      await user.click(await screen.findByText('Likely voters'))
      await clickContinueWhenReady()

      expect(
        await screen.findByRole('textbox', { name: 'Message body' }),
      ).toBeInTheDocument()
      expect(screen.queryByText(GATE_LINE)).not.toBeInTheDocument()
    })
  })

  describe('phone list build status', () => {
    // Restores the module mock's original (ready) behavior so later tests in
    // this file are never affected by an override left behind here.
    afterEach(() => {
      vi.mocked(createP2pPhoneList).mockReset()
      vi.mocked(createP2pPhoneList).mockImplementation(async () => ({
        ok: true,
        token: 'tok-1',
        buildId: 'build-1',
      }))
      vi.mocked(getP2pPhoneListBuildStatus).mockReset()
      vi.mocked(getP2pPhoneListBuildStatus).mockImplementation(async () => ({
        buildStatus: 'ready',
        phoneListId: 77,
        leadsLoaded: 1200,
        excludedOptedOutCount: 3,
        excludedDuplicatePhoneCount: 1,
      }))
    })

    const runToReview = async () => {
      mockDraft()
      await user.click(screen.getByText('Introduce myself to voters'))
      await user.click(await screen.findByText('Choose a voter list'))
      await user.click(await screen.findByText('Likely voters'))
      await waitFor(() =>
        expect(
          screen.getByRole('button', { name: /^Continue$/ }),
        ).toBeEnabled(),
      )
      await user.click(screen.getByRole('button', { name: /^Continue$/ }))
      await screen.findByRole('textbox', { name: 'Message body' })
      await attachImage()
      await waitFor(() =>
        expect(screen.getByRole('button', { name: 'Continue' })).toBeEnabled(),
      )
      await user.click(screen.getByRole('button', { name: 'Continue' }))
      await screen.findByText('When do you want to send it?')
      await user.click(screen.getByText('Pick a date'))
      await user.click(await screen.findByRole('button', { name: dayName(4) }))
      await user.click(screen.getByRole('button', { name: 'Continue' }))
    }

    it('shows a preparing state while the build is still in progress and never flashes the failed card', async () => {
      vi.mocked(getP2pPhoneListBuildStatus).mockResolvedValue({
        buildStatus: 'building',
      })
      openFlow()
      await runToReview()

      expect(
        await screen.findByRole('status', { name: 'Loading' }),
      ).toBeInTheDocument()
      expect(
        screen.queryByText("We couldn't prepare this audience. Try again."),
      ).not.toBeInTheDocument()
    })

    it('shows the build-failed state with a retry that requests a fresh build', async () => {
      vi.mocked(createP2pPhoneList)
        .mockReset()
        .mockResolvedValueOnce({ ok: true, token: 'tok-1', buildId: 'build-1' })
        .mockResolvedValueOnce({ ok: true, token: 'tok-2', buildId: 'build-2' })
      vi.mocked(getP2pPhoneListBuildStatus).mockImplementation(
        async (buildId) =>
          buildId === 'build-1'
            ? {
                buildStatus: 'failed',
                buildError: 'No contacts matched the filter.',
              }
            : {
                buildStatus: 'ready',
                phoneListId: 77,
                leadsLoaded: 1200,
                excludedOptedOutCount: 3,
                excludedDuplicatePhoneCount: 1,
              },
      )
      openFlow()
      await runToReview()

      expect(
        await screen.findByText(
          "We couldn't prepare this audience. Try again.",
        ),
      ).toBeInTheDocument()

      await user.click(screen.getByRole('button', { name: 'Try again' }))

      await waitFor(() =>
        expect(
          screen.queryByText("We couldn't prepare this audience. Try again."),
        ).not.toBeInTheDocument(),
      )
      expect(await screen.findByText('1,200')).toBeInTheDocument()
      expect(vi.mocked(createP2pPhoneList)).toHaveBeenCalledTimes(2)
    })

    it('rebuilds automatically on Back from a failed build, so re-entering review is not stuck on the stale failure', async () => {
      vi.mocked(createP2pPhoneList)
        .mockReset()
        .mockResolvedValueOnce({ ok: true, token: 'tok-1', buildId: 'build-1' })
        .mockResolvedValueOnce({ ok: true, token: 'tok-2', buildId: 'build-2' })
      vi.mocked(getP2pPhoneListBuildStatus).mockImplementation(
        async (buildId) =>
          buildId === 'build-1'
            ? {
                buildStatus: 'failed',
                buildError: 'No contacts matched the filter.',
              }
            : {
                buildStatus: 'ready',
                phoneListId: 77,
                leadsLoaded: 1200,
                excludedOptedOutCount: 3,
                excludedDuplicatePhoneCount: 1,
              },
      )
      openFlow()
      await runToReview()

      expect(
        await screen.findByText(
          "We couldn't prepare this audience. Try again.",
        ),
      ).toBeInTheDocument()

      await user.click(screen.getByRole('button', { name: 'Back' }))
      await screen.findByText('When do you want to send it?')

      // Back already re-requested a fresh build in the background -- the
      // candidate doesn't have to notice the stale failure and press retry
      // themselves before continuing.
      await waitFor(() =>
        expect(vi.mocked(createP2pPhoneList)).toHaveBeenCalledTimes(2),
      )

      await waitFor(() =>
        expect(screen.getByRole('button', { name: 'Continue' })).toBeEnabled(),
      )
      await user.click(screen.getByRole('button', { name: 'Continue' }))

      expect(
        screen.queryByText("We couldn't prepare this audience. Try again."),
      ).not.toBeInTheDocument()
      expect(await screen.findByText('1,200')).toBeInTheDocument()
    })

    it('keeps a successful build across Back/forward without rebuilding it', async () => {
      openFlow()
      await runToReview()

      expect(await screen.findByText('1,200')).toBeInTheDocument()
      expect(vi.mocked(createP2pPhoneList)).toHaveBeenCalledTimes(1)

      await user.click(screen.getByRole('button', { name: 'Back' }))
      await screen.findByText('When do you want to send it?')
      await user.click(screen.getByRole('button', { name: 'Continue' }))

      expect(await screen.findByText('1,200')).toBeInTheDocument()
      expect(vi.mocked(createP2pPhoneList)).toHaveBeenCalledTimes(1)
    })
  })

  // A Win candidate who can send keeps their text as they build it: saved once
  // the message is written, again with the planned day, and on Exit.
  describe('SmsFlow paid draft autosave', () => {
    const reachSchedule = async () => {
      mockDraft()
      const onClose = vi.fn()
      const onScheduled = vi.fn().mockResolvedValue(undefined)
      render(
        <>
          <Toaster />
          <SmsFlow
            source="outreach_page"
            open
            onClose={onClose}
            onScheduled={onScheduled}
            tcrCompliance={TCR_FIXTURE}
          />
        </>,
      )
      await user.click(screen.getByText('Introduce myself to voters'))
      await user.click(await screen.findByText('Choose a voter list'))
      await user.click(await screen.findByText('Likely voters'))
      await clickContinueWhenReady()
      await screen.findByRole('textbox', { name: 'Message body' })
      await attachImage()
      await waitFor(() =>
        expect(screen.getByRole('button', { name: 'Continue' })).toBeEnabled(),
      )
      await user.click(screen.getByRole('button', { name: 'Continue' }))
      await screen.findByText('When do you want to send it?')
      await waitFor(() =>
        expect(vi.mocked(createOutreachDraft)).toHaveBeenCalledTimes(1),
      )
      return { onClose, onScheduled }
    }

    beforeEach(() => {
      vi.mocked(createOutreachDraft).mockClear()
      vi.mocked(updateOutreachDraft).mockClear()
      vi.mocked(updateOutreachDraft).mockResolvedValue({
        id: 77,
      } as OutreachDetail)
    })

    it('saves the draft once the message is written', async () => {
      await reachSchedule()

      expect(vi.mocked(createOutreachDraft)).toHaveBeenCalledWith(
        expect.objectContaining({
          outreachType: 'p2p',
          plannedRecipientCount: 1200,
        }),
        expect.any(File),
      )
      expect(trackEvent).toHaveBeenCalledWith(
        EVENTS.Outreach.Draft.Saved,
        expect.objectContaining({
          medium: 'text',
          product: 'win',
          outreachCampaignId: 77,
        }),
      )
    })

    it('saves the counted audience as the planned count, not the list reach', async () => {
      mockTextAudienceCount(1184)
      await reachSchedule()

      expect(vi.mocked(createOutreachDraft).mock.calls[0]?.[0]).toMatchObject({
        plannedRecipientCount: 1184,
      })

      await user.click(screen.getByRole('button', { name: /Exit/ }))

      await waitFor(() =>
        expect(vi.mocked(updateOutreachDraft)).toHaveBeenCalledWith(
          77,
          expect.objectContaining({ plannedRecipientCount: 1184 }),
          null,
        ),
      )
    })

    it('keeps the counted audience when a later count fails', async () => {
      mockTextAudienceCount(1184)
      const { onClose } = await reachSchedule()
      api.mock('POST /v1/p2p/phone-list/count', {
        status: 500,
        data: { message: 'count failed' },
      })
      await act(() =>
        testQueryClient.invalidateQueries({
          queryKey: [TEXT_OPT_OUTS_QUERY_KEY],
        }),
      )
      expect(
        testQueryClient.getQueryState([
          TEXT_OPT_OUTS_QUERY_KEY,
          'audience-count',
          41,
        ])?.status,
      ).toBe('error')
      vi.mocked(updateOutreachDraft).mockClear()

      await user.click(screen.getByRole('button', { name: /Exit/ }))

      await waitFor(() => expect(onClose).toHaveBeenCalled())
      expect(vi.mocked(updateOutreachDraft)).toHaveBeenCalledWith(
        77,
        expect.objectContaining({
          voterFileFilterId: 41,
          plannedRecipientCount: 1184,
        }),
        null,
      )
    })

    it('saves no count for a newly picked list that is not counted yet', async () => {
      api.mock('GET /v1/voters/voter-file/filters', {
        status: 200,
        data: [
          { id: 41, name: 'Likely voters' },
          { id: 43, name: 'Supporters' },
        ],
      })
      api.mock('POST /v1/p2p/phone-list/count', ({ body }) =>
        body.voterFileFilterId === 43
          ? { status: 500, data: { message: 'count failed' } }
          : { status: 200, data: { count: 1184 } },
      )
      const { onClose } = await reachSchedule()
      await user.click(screen.getByRole('button', { name: 'Back' }))
      await screen.findByRole('textbox', { name: 'Message body' })
      await user.click(screen.getByRole('button', { name: 'Back' }))
      await user.click(await screen.findByText('Likely voters'))
      await user.click(await screen.findByText('Supporters'))
      await screen.findByText("We couldn't count this list right now.")
      vi.mocked(updateOutreachDraft).mockClear()

      await user.click(screen.getByRole('button', { name: /Exit/ }))

      await waitFor(() => expect(onClose).toHaveBeenCalled())
      const saved = vi.mocked(updateOutreachDraft).mock.calls.at(-1)?.[1]
      expect(saved).toMatchObject({ voterFileFilterId: 43 })
      expect(saved).not.toHaveProperty('plannedRecipientCount')
    })

    it('saves no planned day from the message, so the draft reopens on the preview', async () => {
      winSmsPreviewRef.enabled = true
      mockDraft()
      render(
        <SmsFlow
          source="outreach_page"
          open
          onClose={vi.fn()}
          onScheduled={vi.fn().mockResolvedValue(undefined)}
          tcrCompliance={TCR_FIXTURE}
        />,
      )
      await user.click(screen.getByText('Introduce myself to voters'))
      await user.click(await screen.findByText('Choose a voter list'))
      await user.click(await screen.findByText('Likely voters'))
      await clickContinueWhenReady()
      await screen.findByRole('textbox', { name: 'Message body' })
      await attachImage('image/gif')
      await waitFor(() =>
        expect(screen.getByRole('button', { name: 'Continue' })).toBeEnabled(),
      )
      await user.click(screen.getByRole('button', { name: 'Continue' }))
      await screen.findByRole('heading', {
        level: 3,
        name: 'Does this look right?',
      })

      await waitFor(() =>
        expect(vi.mocked(createOutreachDraft)).toHaveBeenCalledTimes(1),
      )
      expect(
        vi.mocked(createOutreachDraft).mock.calls[0]?.[0],
      ).not.toHaveProperty('plannedSendAt')
    })

    it('saves the planned day before review, keeping the saved image', async () => {
      await reachSchedule()
      await user.click(screen.getByText('Pick a date'))
      await user.click(await screen.findByRole('button', { name: dayName(4) }))
      await user.click(screen.getByRole('button', { name: 'Continue' }))

      await waitFor(() =>
        expect(vi.mocked(updateOutreachDraft)).toHaveBeenCalledWith(
          77,
          expect.objectContaining({ plannedSendAt: expect.any(Date) }),
          null,
        ),
      )
      expect(
        await screen.findByRole('heading', {
          level: 3,
          name: 'Review and send',
        }),
      ).toBeInTheDocument()
    })

    it('writes the send as its own row, leaving the draft until it is paid for', async () => {
      vi.mocked(createOutreach).mockClear()
      await reachSchedule()
      await user.click(screen.getByText('Pick a date'))
      await user.click(await screen.findByRole('button', { name: dayName(4) }))
      await user.click(screen.getByRole('button', { name: 'Continue' }))

      await waitFor(() => expect(vi.mocked(createOutreach)).toHaveBeenCalled())
      expect(
        vi.mocked(createOutreach).mock.calls.at(-1)?.[0],
      ).not.toHaveProperty('draftOutreachId')
    })

    it('names the saved draft on the send, so it goes once paid for', async () => {
      vi.mocked(createOutreach).mockClear()
      await reachSchedule()
      await user.click(screen.getByText('Pick a date'))
      await user.click(await screen.findByRole('button', { name: dayName(4) }))
      await user.click(screen.getByRole('button', { name: 'Continue' }))

      await waitFor(() =>
        expect(vi.mocked(createOutreach)).toHaveBeenCalledWith(
          expect.objectContaining({ sourceDraftOutreachId: 77 }),
          expect.any(File),
          expect.any(Function),
        ),
      )
    })

    it('closes on Exit with the draft saved, and no discard prompt', async () => {
      const { onClose, onScheduled } = await reachSchedule()

      await user.click(screen.getByRole('button', { name: /Exit/ }))

      await waitFor(() => expect(onClose).toHaveBeenCalled())
      expect(vi.mocked(updateOutreachDraft)).toHaveBeenCalledWith(
        77,
        expect.anything(),
        null,
      )
      expect(onScheduled).toHaveBeenCalled()
      expect(screen.queryByText('Discard changes?')).toBeNull()
      expect(await screen.findByText('Draft saved')).toBeInTheDocument()
    })

    it('stays open and says so when the Exit save fails', async () => {
      const { onClose } = await reachSchedule()
      vi.mocked(updateOutreachDraft).mockResolvedValueOnce(null)

      await user.click(screen.getByRole('button', { name: /Exit/ }))

      expect(
        await screen.findByText("Couldn't save your draft. Try again."),
      ).toBeInTheDocument()
      expect(onClose).not.toHaveBeenCalled()
    })

    it('asks before discarding when no draft exists yet', async () => {
      const { onClose } = (() => {
        const onCloseFn = vi.fn()
        render(
          <SmsFlow
            source="outreach_page"
            open
            onClose={onCloseFn}
            onScheduled={vi.fn().mockResolvedValue(undefined)}
            tcrCompliance={TCR_FIXTURE}
          />,
        )
        return { onClose: onCloseFn }
      })()
      await user.click(screen.getByText('Introduce myself to voters'))
      await user.click(screen.getByRole('button', { name: /Exit/ }))

      expect(await screen.findByText('Discard changes?')).toBeInTheDocument()
      expect(onClose).not.toHaveBeenCalled()
      expect(vi.mocked(createOutreachDraft)).not.toHaveBeenCalled()
    })
  })
})

describe('SuccessScreen receipt', () => {
  // The paid branch is unreachable through the flow in jsdom (CheckoutPayment
  // mounts real Stripe elements), so the receipt renders from a direct mount.
  it('renders the Stripe receipt for a paid send and opens the hosted copy', async () => {
    api.mock('GET /v1/outreach/:id/receipt', {
      status: 200,
      data: {
        amount: 42,
        cardBrand: 'visa',
        cardLast4: '4242',
        receiptUrl: 'https://pay.stripe.com/receipts/rcpt_1',
        paidAt: '2026-08-24T12:00:00.000Z',
      },
    })
    const open = vi.spyOn(window, 'open').mockReturnValue(null)
    render(
      <SuccessScreen
        contactCount={1200}
        sendAt={new Date('2026-09-08T10:00:00')}
        outreachId={55}
        paid
        onDone={vi.fn()}
      />,
    )

    expect(
      screen.getByText(/starting Tue, Sep 8, 2026 at 10:00 AM\./),
    ).toBeInTheDocument()
    expect(await screen.findByText('Receipt')).toBeInTheDocument()
    expect(
      screen.getByText('Text message, 1,200 recipients'),
    ).toBeInTheDocument()
    expect(screen.getAllByText('$42.00')).toHaveLength(2)
    expect(screen.getByText('Cost per outreach')).toBeInTheDocument()
    expect(screen.getByText('$0.035')).toBeInTheDocument()
    expect(screen.getByText('Visa •••• 4242')).toBeInTheDocument()
    expect(screen.getByText('Charged today')).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: 'Download receipt' }))
    expect(open).toHaveBeenCalledWith(
      'https://pay.stripe.com/receipts/rcpt_1',
      '_blank',
      'noopener',
    )
    open.mockRestore()
  })
})

describe('SuccessScreen outreach credit', () => {
  const detail = (creditReservedCents: number) => ({
    status: 200 as const,
    data: {
      id: 57,
      createdAt: new Date('2026-08-20T00:00:00Z'),
      updatedAt: new Date('2026-08-20T00:00:00Z'),
      campaignId: 1,
      outreachType: 'p2p' as const,
      projectId: null,
      name: 'SMS',
      error: null,
      audienceRequest: null,
      script: null,
      message: null,
      date: null,
      imageUrl: null,
      voterFileFilterId: null,
      doorKnockingRouteId: null,
      phoneListId: 9,
      identityId: null,
      didState: null,
      didNpaSubset: [],
      title: null,
      textCount: null,
      billableTextCount: null,
      campaignPlanDueDate: null,
      organizationSlug: null,
      status: 'pending' as const,
      archivedAt: null,
      creditReservedCents,
    },
  })

  it('says what a covered send used, what is left and that nothing was charged', async () => {
    api.mock('GET /v1/outreach/:id', detail(8400))
    render(
      <SuccessScreen
        contactCount={2400}
        sendAt={null}
        outreachId={57}
        paid={false}
        creditBeforeCents={17500}
        onDone={vi.fn()}
      />,
    )

    expect(
      await screen.findByText('Outreach credit used when it sends'),
    ).toBeInTheDocument()
    expect(screen.getByText('$84.00')).toBeInTheDocument()
    expect(screen.getByText('$91.00')).toBeInTheDocument()
    expect(screen.getByText('Charged today')).toBeInTheDocument()
    expect(screen.getByText('$0.00')).toBeInTheDocument()
  })

  it('adds the credit used to a paid receipt', async () => {
    api.mock('GET /v1/outreach/:id', detail(4200))
    api.mock('GET /v1/outreach/:id/receipt', {
      status: 200,
      data: {
        amount: 42,
        cardBrand: 'visa',
        cardLast4: '4242',
        receiptUrl: null,
        paidAt: '2026-08-24T12:00:00.000Z',
      },
    })
    render(
      <SuccessScreen
        contactCount={2400}
        sendAt={null}
        outreachId={57}
        paid
        creditBeforeCents={4200}
        onDone={vi.fn()}
      />,
    )

    expect(
      await screen.findByText('Outreach credit used ($0.00 left after)'),
    ).toBeInTheDocument()
    expect(screen.getByText('\u2212$42.00')).toBeInTheDocument()
    expect(screen.getByText('Charged today')).toBeInTheDocument()
  })

  it('shows the full price as the line item when credit covers part of it', async () => {
    api.mock('GET /v1/outreach/:id', detail(2750))
    api.mock('GET /v1/outreach/:id/receipt', {
      status: 200,
      data: {
        amount: 56.5,
        cardBrand: 'visa',
        cardLast4: '4242',
        receiptUrl: 'https://pay.stripe.com/receipts/rcpt_2',
        paidAt: '2026-08-24T12:00:00.000Z',
      },
    })
    const onDone = vi.fn()
    render(
      <SuccessScreen
        contactCount={2400}
        sendAt={new Date('2026-09-08T10:00:00')}
        outreachId={57}
        paid
        creditBeforeCents={2750}
        onDone={onDone}
      />,
    )

    expect(await screen.findByText('Payment successful')).toBeInTheDocument()
    expect(
      screen.getByText(/^Your text will reach 2,400 recipients/),
    ).toBeInTheDocument()
    const lineItem = (await screen.findByText('Text message, 2,400 recipients'))
      .parentElement as HTMLElement
    expect(within(lineItem).getByText('$84.00')).toBeInTheDocument()
    expect(
      screen.getByText('Outreach credit used ($0.00 left after)'),
    ).toBeInTheDocument()
    expect(screen.getByText('\u2212$27.50')).toBeInTheDocument()
    const charged = screen.getByText('Charged today')
      .parentElement as HTMLElement
    expect(within(charged).getByText('$56.50')).toBeInTheDocument()

    // Board row order: line item, cost per outreach, credit, card, charged.
    const labels = Array.from(document.querySelectorAll('dt')).map(
      (el) => el.textContent,
    )
    expect(labels).toEqual([
      'Text message, 2,400 recipients',
      'Cost per outreach',
      'Outreach credit used ($0.00 left after)',
      'Card',
    ])

    // Download sits inside the receipt card; Done lives in the flow footer,
    // so the screen itself renders no Done.
    const card = screen.getByText('Receipt').closest('[data-slot="card"]')
    expect(
      within(card as HTMLElement).getByRole('button', {
        name: 'Download receipt',
      }),
    ).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Done' })).toBeNull()
  })

  it('shows a credit-covered hold as authorized, not charged', async () => {
    api.mock('GET /v1/outreach/:id', detail(16734))
    api.mock('GET /v1/outreach/:id/receipt', {
      status: 200,
      data: {
        amount: 167.34,
        cardBrand: 'visa',
        cardLast4: '4242',
        receiptUrl: null,
        paidAt: null,
      },
    })
    render(
      <SuccessScreen
        contactCount={4781}
        sendAt={null}
        outreachId={57}
        paid
        held
        creditBeforeCents={20000}
        onDone={vi.fn()}
      />,
    )

    expect(
      await screen.findByText('Outreach credit used ($32.66 left after)'),
    ).toBeInTheDocument()
    const lineItem = screen.getByText('Text message, 4,781 recipients')
      .parentElement as HTMLElement
    expect(within(lineItem).getByText('$167.34')).toBeInTheDocument()
    expect(screen.getByText('\u2212$167.34')).toBeInTheDocument()
    const authorized = screen.getByText('Authorized')
      .parentElement as HTMLElement
    expect(within(authorized).getByText('$167.34')).toBeInTheDocument()
    const charged = screen.getByText('Charged today')
      .parentElement as HTMLElement
    expect(within(charged).getByText('$0.00')).toBeInTheDocument()
  })

  it('shows no credit rows when the send did not run on credit', () => {
    render(
      <SuccessScreen
        contactCount={2400}
        sendAt={null}
        outreachId={57}
        paid={false}
        onDone={vi.fn()}
      />,
    )

    expect(screen.queryByText(/Outreach credit/)).not.toBeInTheDocument()
  })
})

describe('SuccessScreen test text', () => {
  it('keeps the test field disabled until the job exists, then enables it', async () => {
    let projectId: string | null = null
    api.mock('GET /v1/outreach/:id', () => ({
      status: 200,
      data: {
        id: 56,
        createdAt: new Date('2026-08-20T00:00:00Z'),
        updatedAt: new Date('2026-08-20T00:00:00Z'),
        campaignId: 1,
        outreachType: 'p2p' as const,
        projectId,
        name: 'SMS',
        error: null,
        audienceRequest: null,
        script: null,
        message: null,
        date: null,
        imageUrl: null,
        voterFileFilterId: null,
        doorKnockingRouteId: null,
        phoneListId: 9,
        identityId: null,
        didState: null,
        didNpaSubset: [],
        title: null,
        textCount: null,
        billableTextCount: null,
        campaignPlanDueDate: null,
        organizationSlug: null,
        status: 'pending' as const,
        archivedAt: null,
      },
    }))
    render(
      <SuccessScreen
        contactCount={10}
        sendAt={null}
        outreachId={56}
        paid={false}
        showTestSend
        onDone={vi.fn()}
      />,
    )
    const field = await screen.findByLabelText('Phone number 1')
    expect(field).toBeDisabled()
    projectId = 'proj-1'
    await testQueryClient.invalidateQueries({
      queryKey: ['outreach-test-ready', 56],
    })
    await waitFor(() => expect(field).toBeEnabled())
  })

  it('shows no test field when the flag is off', () => {
    render(
      <SuccessScreen
        contactCount={10}
        sendAt={null}
        outreachId={56}
        paid={false}
        onDone={vi.fn()}
      />,
    )
    expect(screen.queryByLabelText('Phone number 1')).not.toBeInTheDocument()
  })
})
