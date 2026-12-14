import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { Editor } from '@tiptap/core'
import { render } from 'helpers/test-utils/render'
import { api } from 'helpers/test-utils/api-mocking'
import type {
  OutreachDetail,
  SmsReviewRequest,
  SmsReviewResult,
} from '@goodparty_org/contracts'
import { createOutreachDraft } from 'helpers/createOutreachDraft'
import { SmsFlow } from './SmsFlow'
import { profilePhotoFile } from './smsCompose.util'
import { gateRef } from '../gate/testing/mockReactiveGate'
import type { TcrCompliance } from 'helpers/types'

vi.mock('../gate/useOutreachGate', async () => {
  const { useMockOutreachGate } =
    await import('../gate/testing/mockReactiveGate')
  return { useOutreachGate: useMockOutreachGate }
})

vi.mock('app/dashboard/pro-upgrade/components/ProUpgradeFlow', () => ({
  default: () => <div data-testid="pro-upgrade-flow" />,
}))
vi.mock(
  'app/dashboard/campaign-verification/components/CampaignVerificationSteps',
  () => ({ default: () => <div data-testid="campaign-verification" /> }),
)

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

vi.mock('helpers/createOutreach', () => ({
  createOutreach: vi.fn(async () => ({ id: 55 })),
}))

const autoApproveFlag = vi.hoisted(() => ({ enabled: false }))
const autoReviewFlag = vi.hoisted(() => ({ enabled: true }))
vi.mock('app/shared/experiments/winSmsAutoReviewFlag', () => ({
  useWinSmsAutoReviewFlag: () => ({
    ready: true,
    enabled: autoReviewFlag.enabled,
  }),
}))
vi.mock('app/shared/experiments/winSmsAutoApproveFlag', () => ({
  useWinSmsAutoApproveFlag: () => ({
    ready: true,
    enabled: autoApproveFlag.enabled,
  }),
}))

vi.mock('app/shared/experiments/winSmsHoldFlag', () => ({
  useWinSmsHoldFlag: () => ({ ready: true, enabled: false }),
}))
vi.mock('@shared/experiments/winPerCampaignPricingFlag', () => ({
  useWinPerCampaignPricingFlag: () => ({ ready: true, enabled: false }),
}))
vi.mock('app/shared/experiments/winSmsPreviewEditFlag', () => ({
  useWinSmsPreviewEditFlag: () => ({ ready: true, enabled: false }),
}))

vi.mock('app/dashboard/purchase/utils/purchaseFetch.utils', () => ({
  createCheckoutSession: vi.fn(async () => ({
    ok: true,
    data: { id: 'free_1', clientSecret: '', amount: 0 },
  })),
  completeCheckoutSession: vi.fn(async () => ({ ok: true })),
  completeFreePurchase: vi.fn(async () => ({ ok: true })),
}))

vi.mock('@shared/hooks/useCampaign', () => ({
  useCampaign: () => [
    {
      id: 9,
      isPro: true,
      hasFreeTextsOffer: true,
      ownerName: 'Jane Doe',
      details: { normalizedOffice: 'City Council' },
    },
    vi.fn(),
  ],
}))
vi.mock('@shared/organization-picker', () => ({
  useOrganization: () => ({ slug: 'campaign-9', district: {} }),
}))
vi.mock('@shared/hooks/useUser', () => ({
  useUser: () => [{ id: 1, firstName: 'Jane' }, vi.fn(), false],
}))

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

const FAIL_REVIEW: SmsReviewResult = {
  verdict: 'fail',
  findings: [
    {
      rule: 'voice_and_voting_claims',
      source: 'ai',
      verdict: 'fail',
      note: 'It says people can vote by text.',
    },
  ],
}

const UNSURE_REVIEW: SmsReviewResult = {
  verdict: 'unsure',
  findings: [
    { rule: 'jurisdiction_disclaimer', source: 'ai', verdict: 'unsure' },
  ],
}

const FAIL_COPY = 'Some claims about voting or the voter may not be allowed.'
const UNSURE_COPY =
  'Your state may require a specific disclaimer in this message.'
const SCHEDULE_TITLE = 'When do you want to send it?'

describe('SmsFlow compose-time review', () => {
  let reviewCalls: SmsReviewRequest[]
  let user: ReturnType<typeof userEvent.setup>
  const clickContinueWhenReady = async () => {
    await waitFor(() =>
      expect(screen.getByRole('button', { name: /^Continue$/ })).toBeEnabled(),
    )
    await user.click(screen.getByRole('button', { name: /^Continue$/ }))
  }

  const mockReview = (result: SmsReviewResult) =>
    api.mock('POST /v1/outreach/sms/review', ({ body }) => {
      reviewCalls.push(body)
      return { status: 200, data: result }
    })

  const mockReviewServerError = () =>
    api.mock('POST /v1/outreach/sms/review', ({ body }) => {
      reviewCalls.push(body)
      return { status: 500, data: { message: 'Server error' } }
    })

  const reachCompose = async () => {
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
    await screen.findByText(/AI body/)
    const file = new File(['x'.repeat(100)], 'headshot.png', {
      type: 'image/png',
    })
    await user.upload(
      document.querySelector('input[type="file"]') as HTMLInputElement,
      file,
    )
    await screen.findByRole('button', { name: 'Remove image' })
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Continue' })).toBeEnabled(),
    )
  }

  beforeEach(() => {
    reviewCalls = []
    user = userEvent.setup({ skipHover: true })
    autoApproveFlag.enabled = true
    autoReviewFlag.enabled = true
    vi.mocked(profilePhotoFile).mockResolvedValue(null)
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
    api.mock('GET /v1/voters/voter-file/filters', {
      status: 200,
      data: [{ id: 41, name: 'Likely voters' }],
    })
    api.mock('GET /v1/contacts/list-detail', {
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
    api.mock('POST /v1/p2p/phone-list/count', {
      status: 200,
      data: { count: 1200 },
    })
    api.mock('GET /v1/elected-office/current', {
      status: 404,
      data: { message: 'No elected office' },
    })
    api.mock('GET /v1/campaigns/mine/recommended-lists', {
      status: 200,
      data: [],
    })
    api.mock('GET /v1/contacts/precincts', {
      status: 200,
      data: { options: [], truncated: false },
    })
    api.mock('GET /v1/outreach', { status: 200, data: [] })
    api.mock('POST /v1/outreach/sms/draft', {
      status: 200,
      data: { draft: 'AI body (warm) for introduce_myself', template: 'story' },
    })
  })

  afterEach(() => {
    vi.clearAllMocks()
  })

  it('keeps the step and says why when the review fails', async () => {
    mockReview(FAIL_REVIEW)
    await reachCompose()

    await user.click(screen.getByRole('button', { name: 'Continue' }))

    expect(
      await screen.findByText(/It says people can vote by text/),
    ).toBeVisible()
    expect(screen.getByText(new RegExp(FAIL_COPY))).toBeVisible()
    expect(screen.queryByText(SCHEDULE_TITLE)).not.toBeInTheDocument()
    expect(reviewCalls).toHaveLength(1)
    expect(reviewCalls[0]?.script).toContain('AI body (warm)')
  })

  it('warns on unsure, then advances on the next Continue', async () => {
    mockReview(UNSURE_REVIEW)
    await reachCompose()

    await user.click(screen.getByRole('button', { name: 'Continue' }))
    expect(await screen.findByText(new RegExp(UNSURE_COPY))).toBeVisible()
    expect(screen.getByText('You can still continue.')).toBeVisible()
    expect(screen.queryByText(SCHEDULE_TITLE)).not.toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: 'Continue' }))
    expect(await screen.findByText(SCHEDULE_TITLE)).toBeVisible()
    expect(reviewCalls).toHaveLength(1)
  })

  it('clears a failed review when the text is edited and reviews the new text', async () => {
    mockReview(FAIL_REVIEW)
    await reachCompose()

    await user.click(screen.getByRole('button', { name: 'Continue' }))
    expect(
      await screen.findByText('Fix this before you continue'),
    ).toBeVisible()

    const box = screen.getByRole('textbox', { name: 'Message body' })
    const { editor } = box as HTMLElement & { editor: Editor }
    act(() => {
      editor.commands.insertContentAt(1, 'Edited. ')
    })
    await waitFor(() =>
      expect(
        screen.queryByText('Fix this before you continue'),
      ).not.toBeInTheDocument(),
    )

    mockReview({ verdict: 'pass', findings: [] })
    await user.click(screen.getByRole('button', { name: 'Continue' }))

    expect(await screen.findByText(SCHEDULE_TITLE)).toBeVisible()
    expect(reviewCalls).toHaveLength(2)
    expect(reviewCalls[1]?.script).toContain('Edited.')
  })

  it('advances when the review call returns a 500', async () => {
    mockReviewServerError()
    await reachCompose()

    await user.click(screen.getByRole('button', { name: 'Continue' }))

    expect(await screen.findByText(SCHEDULE_TITLE)).toBeVisible()
    expect(reviewCalls).toHaveLength(1)
  })

  it('advances without a review call when the flag is off', async () => {
    autoApproveFlag.enabled = false
    mockReview(FAIL_REVIEW)
    await reachCompose()

    await user.click(screen.getByRole('button', { name: 'Continue' }))

    expect(await screen.findByText(SCHEDULE_TITLE)).toBeVisible()
    expect(reviewCalls).toHaveLength(0)
  })

  it.each([
    [true, true, 24],
    [true, false, 48],
    [false, true, 48],
    [false, false, 48],
  ])(
    'tells the Win candidate the lead-time floor (approve %s, review %s)',
    async (approve, review, hours) => {
      autoApproveFlag.enabled = approve
      autoReviewFlag.enabled = review
      mockReview({ verdict: 'pass', findings: [] })
      await reachCompose()

      await user.click(screen.getByRole('button', { name: 'Continue' }))

      expect(await screen.findByText(SCHEDULE_TITLE)).toBeVisible()
      expect(
        screen.getAllByText(new RegExp(`${hours} hours`)).length,
      ).toBeGreaterThan(0)
      expect(
        screen.queryByText(new RegExp(`${hours === 24 ? 48 : 24} hours`)),
      ).not.toBeInTheDocument()
    },
  )
})
