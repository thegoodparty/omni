import { beforeEach, describe, expect, it, vi } from 'vitest'
import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { ReactNode } from 'react'
import { render, testQueryClient } from 'helpers/test-utils/render'
import { api } from 'helpers/test-utils/api-mocking'
import { router } from 'helpers/test-utils/router-mocking'
import type { Campaign } from 'helpers/types'
import type { MembershipState } from 'app/dashboard/shared/membership/deriveMembershipState'
import type { OutreachDetail } from '@goodparty_org/contracts'
import type { ComposeRequest } from 'app/dashboard/outreach/components/OutreachComposeDeepLink'
import { EVENTS, trackEvent } from 'helpers/analyticsHelper'
import { OutreachHubPage } from './OutreachHubPage'
import { outreachDetailQueryKey } from './useOutreachDetail'
import type { HistoryRow } from './historyStatus.util'
import { DRAFT_FOOTER_LABELS } from './listDetails/footerMode'

// The desktop history table, scoped so its content isn't confused with the
// mobile card list (also in the DOM, hidden via CSS) — same convention as
// OutreachHistoryTable.test.tsx.
const desktopTable = () => screen.getAllByRole('table')[0] as HTMLElement

// This suite is only about the drafts gate wired through the hub — the tile
// grid and the send flows are exercised by their own test files, and
// mounting them for real here would need a campaign/elected-office/flag
// fixture apparatus this file has no use for.
// `win-email-outreach`, off (and unresolved, as with no flag client) unless
// a test turns it on.
const emailFlag = vi.hoisted(() => ({ ready: false, enabled: false }))
vi.mock('app/shared/experiments/winEmailOutreachFlag', () => ({
  WIN_EMAIL_OUTREACH_FLAG_KEY: 'win-email-outreach',
  useWinEmailOutreachFlag: () => emailFlag,
}))

vi.mock('app/dashboard/shared/DashboardLayout', () => ({
  __esModule: true,
  default: ({ children }: { children: ReactNode }) => <div>{children}</div>,
}))
vi.mock('./ChannelTileGrid', () => ({
  ChannelTileGrid: () => null,
}))
interface SocialFlowStubProps {
  open: boolean
  prefill?: { draftText: string; purpose?: string | null }
  resumeDraft?: OutreachDetail | null
  duplicateOf?: OutreachDetail | null
  savesDrafts?: boolean
  source?: string
}
vi.mock('./social/SocialFlow', () => ({
  SocialFlow: ({
    open,
    prefill,
    resumeDraft,
    duplicateOf,
    savesDrafts,
    source,
  }: SocialFlowStubProps) =>
    open ? (
      <div
        data-testid="social-flow"
        data-saves={String(savesDrafts)}
        data-source={source}
      >
        {duplicateOf
          ? `duplicating ${duplicateOf.id}`
          : resumeDraft
            ? `resuming ${resumeDraft.id}`
            : (prefill?.draftText ?? 'fresh')}
      </div>
    ) : null,
}))
vi.mock('./phone-banking/PhoneBankingFlow', () => ({
  PhoneBankingFlow: ({
    open,
    resumeDraft,
    initialName,
    initialScript,
    preselectedListId,
    source,
  }: {
    open: boolean
    resumeDraft?: OutreachDetail | null
    initialName?: string
    initialScript?: string
    preselectedListId?: number
    source?: string
  }) =>
    open ? (
      <div data-testid="phone-banking-flow" data-source={source}>
        {resumeDraft
          ? `resuming ${resumeDraft.id}`
          : initialName
            ? `${initialName} | ${initialScript} | ${preselectedListId}`
            : 'fresh'}
      </div>
    ) : null,
}))

// The two resumable flows and the drawer stand in for themselves, so a row
// click can be asserted by where it landed and on which draft. Written out
// per factory rather than shared: a vi.mock factory runs during the import
// below, before any module-scope const in this file exists.
interface FlowStubProps {
  open: boolean
  resumeDraft?: OutreachDetail | null
  duplicateOf?: OutreachDetail | null
  source?: string
  resumeCta?: string
  onScheduled?: () => void
}
vi.mock('./robocall/RobocallFlow', () => ({
  RobocallFlow: ({ open, resumeDraft, duplicateOf }: FlowStubProps) =>
    open ? (
      <div data-testid="robocall-flow">
        {resumeDraft
          ? `resuming ${resumeDraft.id}`
          : duplicateOf
            ? `duplicating ${duplicateOf.id}`
            : 'fresh'}
      </div>
    ) : null,
}))
vi.mock('./sms/SmsFlow', () => ({
  SmsFlow: ({
    open,
    resumeDraft,
    duplicateOf,
    source,
    resumeCta,
    onScheduled,
  }: FlowStubProps) =>
    open ? (
      <div data-testid="sms-flow" data-source={source} data-cta={resumeCta}>
        {resumeDraft
          ? `resuming ${resumeDraft.id}`
          : duplicateOf
            ? `duplicating ${duplicateOf.id}`
            : 'fresh'}
        <button type="button" onClick={() => onScheduled?.()}>
          save draft
        </button>
      </div>
    ) : null,
}))
// The drawer's draft footer CTA is the hub's `onResumeDraft`, so the stand-in
// exposes it as a button.
vi.mock('./OutreachDetailsDrawer', () => ({
  OutreachDetailsDrawer: ({
    row,
    onResumeDraft,
    onDuplicate,
    initialAction,
  }: {
    row: HistoryRow | null
    onResumeDraft?: (row: HistoryRow) => void
    onDuplicate?: (row: HistoryRow) => void
    initialAction?: string | null
  }) =>
    row ? (
      <div data-testid="details-drawer" data-action={initialAction ?? ''}>
        {row.name}
        <button type="button" onClick={() => onResumeDraft?.(row)}>
          resume draft
        </button>
        {onDuplicate && (
          <button type="button" onClick={() => onDuplicate(row)}>
            drawer duplicate
          </button>
        )}
      </div>
    ) : null,
}))

const { mockFetchOutreachDetail } = vi.hoisted(() => ({
  mockFetchOutreachDetail: vi.fn(),
}))
vi.mock('./useOutreachDetail', () => ({
  outreachDetailQueryPrefix: ['outreach-detail'],
  outreachDetailQueryKey: (id: number) => ['outreach-detail', id],
  fetchOutreachDetail: (id: number) => mockFetchOutreachDetail(id),
  useOutreachDetail: () => ({ data: undefined, isLoading: false }),
  useSeedOutreachDetail: () => vi.fn(),
}))
// The deep link hands the hub a resolved request and mounts nothing of its
// own, so the stand-in is just a way to fire one.
vi.mock('app/dashboard/outreach/components/OutreachComposeDeepLink', () => ({
  OutreachComposeDeepLink: ({
    onCompose,
  }: {
    onCompose: (request: ComposeRequest) => void
  }) => (
    <>
      <button type="button" onClick={() => onCompose({ type: 'text' })}>
        compose text
      </button>
      <button type="button" onClick={() => onCompose({ type: 'robocall' })}>
        compose robocall
      </button>
      <button
        type="button"
        onClick={() => onCompose({ type: 'text', source: 'campaign_tracker' })}
      >
        compose text from the plan
      </button>
      <button
        type="button"
        onClick={() =>
          onCompose({
            type: 'socialMedia',
            source: 'campaign_manager',
            socialPrefill: {
              draftText: 'The pothole crew starts Monday.',
              purpose: 'event_invite',
            },
          })
        }
      >
        compose social from the manager
      </button>
    </>
  ),
}))
vi.mock('helpers/useSnackbar', () => ({
  useSnackbar: () => ({ errorSnackbar: vi.fn(), successSnackbar: vi.fn() }),
}))
vi.mock('helpers/analyticsHelper', async (importOriginal) => ({
  ...(await importOriginal<typeof import('helpers/analyticsHelper')>()),
  trackEvent: vi.fn(),
}))

const { mockUseMembershipState } = vi.hoisted(() => ({
  mockUseMembershipState: vi.fn(),
}))
vi.mock('app/dashboard/shared/membership/useMembershipState', () => ({
  useMembershipState: (...args: unknown[]) => mockUseMembershipState(...args),
}))

const membership = (
  overrides: Partial<MembershipState> = {},
): MembershipState => ({
  tier: 'pro',
  texting: 'cleared',
  pinDelivery: null,
  isElectedOffice: false,
  ...overrides,
})

const draftRow: HistoryRow = {
  id: 99,
  createdAt: '2026-09-01T00:00:00Z',
  outreachType: 'p2p',
  name: 'Draft blast',
  status: 'draft',
  phoneListId: null,
}

const sentRow: HistoryRow = {
  id: 1,
  createdAt: '2026-08-01T00:00:00Z',
  outreachType: 'socialMedia',
  name: 'Intro post',
  status: 'completed',
}

const campaign = { id: 1 } as Campaign

describe('OutreachHubPage — draft rows', () => {
  it('shows a draft row labeled by the next step, reading membership through the table', () => {
    mockUseMembershipState.mockReturnValue({
      ready: true,
      state: membership({ tier: 'pro', texting: 'awaiting_pin' }),
      tcrCompliance: { status: 'submitted' },
    })

    render(
      <OutreachHubPage
        pathname="/dashboard/outreach"
        campaign={campaign}
        outreaches={[draftRow, sentRow]}
      />,
    )

    const table = within(desktopTable())
    expect(table.getByText('Draft blast')).toBeInTheDocument()
    expect(table.getByText('PIN needed')).toBeInTheDocument()
  })
})

const robocallDraftRow: HistoryRow = {
  id: 77,
  createdAt: '2026-09-02T00:00:00Z',
  outreachType: 'robocall',
  name: 'Draft call',
  status: 'draft',
}

// A robocall whose pay-time hold was declined: pending_payment on the spine,
// hold_failed on the satellite. Only its drawer's CTA resumes it.
const holdFailedRobocallRow: HistoryRow = {
  id: 88,
  createdAt: '2026-09-03T00:00:00Z',
  outreachType: 'robocall',
  name: 'Declined call',
  status: 'pending_payment',
  robocall: {
    audioKey: 'audio/88.mp3',
    callbackNumber: '+15125550188',
    billableCount: 120,
    settleState: 'hold_failed',
  },
}

const renderHub = (outreaches: HistoryRow[]) =>
  render(
    <OutreachHubPage
      pathname="/dashboard/outreach"
      campaign={campaign}
      outreaches={outreaches}
    />,
  )

// A draft row opens the drawer like every other row; the drawer's footer CTA
// (design: the `verify` footer) is what sends it back into the flow that
// saved it.
describe('OutreachHubPage — resuming a draft from its drawer', () => {
  beforeEach(() => {
    mockUseMembershipState.mockReturnValue({
      ready: true,
      state: membership({ tier: 'free', texting: 'needs_verification' }),
      tcrCompliance: null,
    })
    mockFetchOutreachDetail.mockReset()
  })

  it('opens the drawer on a draft row, whose CTA resumes the text flow', async () => {
    mockFetchOutreachDetail.mockResolvedValue({ id: 99, name: 'Draft blast' })
    renderHub([draftRow, sentRow])

    await userEvent.click(within(desktopTable()).getByText('Draft blast'))
    expect(await screen.findByTestId('details-drawer')).toHaveTextContent(
      'Draft blast',
    )
    expect(screen.queryByTestId('sms-flow')).not.toBeInTheDocument()

    await userEvent.click(screen.getByRole('button', { name: 'resume draft' }))

    expect(await screen.findByTestId('sms-flow')).toHaveTextContent(
      'resuming 99',
    )
    expect(mockFetchOutreachDetail).toHaveBeenCalledWith(99)
  })

  it('reopens a saved social post and call list from their rows', async () => {
    mockUseMembershipState.mockReturnValue({
      ready: true,
      state: membership(),
      tcrCompliance: { status: 'approved' },
    })
    const socialDraft = {
      ...draftRow,
      id: 88,
      outreachType: 'socialMedia',
      name: 'Draft post',
    } as HistoryRow
    const callDraft = {
      ...draftRow,
      id: 89,
      outreachType: 'nativePhoneBanking',
      name: 'Draft calls',
    } as HistoryRow
    mockFetchOutreachDetail.mockImplementation((id: number) =>
      Promise.resolve({
        id,
        outreachType: id === 88 ? 'socialMedia' : 'nativePhoneBanking',
        status: 'draft',
      }),
    )
    renderHub([socialDraft, callDraft, sentRow])

    await userEvent.click(within(desktopTable()).getByText('Draft post'))
    await userEvent.click(
      await screen.findByRole('button', { name: 'resume draft' }),
    )
    const social = await screen.findByTestId('social-flow')
    expect(social).toHaveTextContent('resuming 88')
    expect(social).toHaveAttribute('data-saves', 'true')

    await userEvent.click(within(desktopTable()).getByText('Draft calls'))
    await userEvent.click(
      await screen.findByRole('button', { name: 'resume draft' }),
    )
    expect(await screen.findByTestId('phone-banking-flow')).toHaveTextContent(
      'resuming 89',
    )
  })

  it('sends an email draft to the email flow with its id', async () => {
    const emailType: string = 'email'
    const emailDraftRow = {
      ...robocallDraftRow,
      id: 55,
      outreachType: emailType,
      name: 'Draft email',
    } as HistoryRow
    router.push?.mockClear()
    renderHub([emailDraftRow, sentRow])

    await userEvent.click(within(desktopTable()).getByText('Draft email'))
    await userEvent.click(
      await screen.findByRole('button', { name: 'resume draft' }),
    )

    expect(router.push).toHaveBeenCalledWith(
      '/dashboard/outreach/email?draft=55',
    )
    expect(screen.queryByTestId('sms-flow')).not.toBeInTheDocument()
    expect(mockFetchOutreachDetail).not.toHaveBeenCalled()
  })

  it('sends a door knocking draft to the door knocking page with its id', async () => {
    const walkDraftRow = {
      ...robocallDraftRow,
      id: 61,
      outreachType: 'nativeDoorKnocking',
      name: 'Draft walk',
    } as HistoryRow
    router.push?.mockClear()
    renderHub([walkDraftRow, sentRow])

    await userEvent.click(within(desktopTable()).getByText('Draft walk'))
    await userEvent.click(
      await screen.findByRole('button', { name: 'resume draft' }),
    )

    expect(router.push).toHaveBeenCalledWith(
      '/dashboard/door-knocking?draftId=61',
    )
    expect(mockFetchOutreachDetail).not.toHaveBeenCalled()
  })

  it('resumes the robocall flow from a robocall draft', async () => {
    mockFetchOutreachDetail.mockResolvedValue({ id: 77, name: 'Draft call' })
    renderHub([robocallDraftRow, sentRow])

    await userEvent.click(within(desktopTable()).getByText('Draft call'))
    await userEvent.click(
      await screen.findByRole('button', { name: 'resume draft' }),
    )

    expect(await screen.findByTestId('robocall-flow')).toHaveTextContent(
      'resuming 77',
    )
  })

  // A payment-failed robocall sits at pending_payment, not draft, but it
  // resends through the same resume path — the drawer's "Update card and
  // resend" fires onResumeDraft and the hub routes it into the robocall flow.
  it('resumes the robocall flow from a payment-failed robocall', async () => {
    mockFetchOutreachDetail.mockResolvedValue({
      id: 88,
      name: 'Declined call',
      robocall: holdFailedRobocallRow.robocall,
    })
    renderHub([holdFailedRobocallRow, sentRow])

    await userEvent.click(within(desktopTable()).getByText('Declined call'))
    await userEvent.click(
      await screen.findByRole('button', { name: 'resume draft' }),
    )

    expect(await screen.findByTestId('robocall-flow')).toHaveTextContent(
      'resuming 88',
    )
    expect(mockFetchOutreachDetail).toHaveBeenCalledWith(88)
  })

  // Only the drawer's CTA resends a payment-failed robocall. Starting a
  // robocall anywhere else must open a new one, or the candidate can never
  // send a different call while the failed one sits in history.
  it('opens a fresh robocall when a payment-failed one is in history', async () => {
    renderHub([holdFailedRobocallRow, sentRow])

    await userEvent.click(
      screen.getByRole('button', { name: 'compose robocall' }),
    )

    expect(await screen.findByTestId('robocall-flow')).toHaveTextContent(
      'fresh',
    )
    expect(mockFetchOutreachDetail).not.toHaveBeenCalled()
  })

  // A failed detail read must not be a dead end: the flow opens as a new
  // campaign, and the saved row is still there to try again from.
  it('opens a fresh flow when the draft detail cannot be read', async () => {
    mockFetchOutreachDetail.mockRejectedValue(new Error('nope'))
    renderHub([draftRow, sentRow])

    await userEvent.click(within(desktopTable()).getByText('Draft blast'))
    await userEvent.click(
      await screen.findByRole('button', { name: 'resume draft' }),
    )

    expect(await screen.findByTestId('sms-flow')).toHaveTextContent('fresh')
  })

  // A tracker/manager CTA lands on the same one-draft-per-channel rule the
  // tile does, so it resumes rather than starting a text the server would
  // refuse.
  it('resumes the saved draft when a compose deep link asks for that channel', async () => {
    mockFetchOutreachDetail.mockResolvedValue({ id: 99, name: 'Draft blast' })
    renderHub([draftRow, sentRow])

    await userEvent.click(screen.getByRole('button', { name: 'compose text' }))

    expect(await screen.findByTestId('sms-flow')).toHaveTextContent(
      'resuming 99',
    )
    expect(mockFetchOutreachDetail).toHaveBeenCalledWith(99)
  })

  it('opens the drawer for a row that is not a draft', async () => {
    renderHub([draftRow, sentRow])

    await userEvent.click(within(desktopTable()).getByText('Intro post'))

    expect(await screen.findByTestId('details-drawer')).toHaveTextContent(
      'Intro post',
    )
    expect(screen.queryByTestId('sms-flow')).not.toBeInTheDocument()
    expect(mockFetchOutreachDetail).not.toHaveBeenCalled()
  })

  it('reports the resume with the source that opened it', async () => {
    vi.mocked(trackEvent).mockClear()
    mockFetchOutreachDetail.mockResolvedValue({ id: 99, name: 'Draft blast' })
    renderHub([draftRow, sentRow])

    await userEvent.click(within(desktopTable()).getByText('Draft blast'))
    await userEvent.click(
      await screen.findByRole('button', { name: 'resume draft' }),
    )
    await screen.findByTestId('sms-flow')

    expect(vi.mocked(trackEvent)).toHaveBeenCalledWith(
      EVENTS.Outreach.Draft.Resumed,
      expect.objectContaining({
        channel: 'sms',
        source: 'row',
        product: 'win',
        outreachCampaignId: 99,
      }),
    )
  })

  it('reports a deep-link resume as its own source', async () => {
    vi.mocked(trackEvent).mockClear()
    mockFetchOutreachDetail.mockResolvedValue({ id: 99, name: 'Draft blast' })
    renderHub([draftRow, sentRow])

    await userEvent.click(screen.getByRole('button', { name: 'compose text' }))
    await screen.findByTestId('sms-flow')

    expect(vi.mocked(trackEvent)).toHaveBeenCalledWith(
      EVENTS.Outreach.Draft.Resumed,
      expect.objectContaining({
        channel: 'sms',
        source: 'deep_link',
        product: 'win',
        outreachCampaignId: 99,
      }),
    )
  })

  // A paid campaign can hold several drafts, so a tile or deep link starts
  // a new send and each draft reopens from its own row.
  it('starts a new text from a deep link for a paid campaign', async () => {
    mockUseMembershipState.mockReturnValue({
      ready: true,
      state: membership({ tier: 'pro', texting: 'cleared' }),
      tcrCompliance: null,
    })
    mockFetchOutreachDetail.mockResolvedValue({ id: 99, name: 'Draft blast' })
    renderHub([draftRow, sentRow])

    await userEvent.click(screen.getByRole('button', { name: 'compose text' }))

    expect(await screen.findByTestId('sms-flow')).toHaveTextContent('fresh')
    expect(mockFetchOutreachDetail).not.toHaveBeenCalled()
  })

  // Membership lands after the campaign; a deep link in that window must not
  // reopen an old draft on a paid campaign.
  it('starts a new text for a paid campaign while membership is loading', async () => {
    mockUseMembershipState.mockReturnValue({
      ready: false,
      state: null,
      tcrCompliance: null,
    })
    mockFetchOutreachDetail.mockResolvedValue({ id: 99, name: 'Draft blast' })
    render(
      <OutreachHubPage
        pathname="/dashboard/outreach"
        campaign={{ id: 1, isPro: true } as Campaign}
        outreaches={[draftRow, sentRow]}
      />,
    )

    await userEvent.click(screen.getByRole('button', { name: 'compose text' }))

    expect(await screen.findByTestId('sms-flow')).toHaveTextContent('fresh')
    expect(mockFetchOutreachDetail).not.toHaveBeenCalled()
  })

  // The drawer reads a cached detail; a flow that saved over the draft must
  // not leave it showing what it held before.
  it("refreshes a saved draft's details once a flow saves it", async () => {
    api.mock('GET /v1/outreach', { status: 200, data: [draftRow, sentRow] })
    testQueryClient.setQueryData(outreachDetailQueryKey(draftRow.id), {
      id: draftRow.id,
    })
    mockFetchOutreachDetail.mockResolvedValue({
      id: draftRow.id,
      name: 'Draft blast',
    })
    renderHub([draftRow, sentRow])

    await userEvent.click(screen.getByRole('button', { name: 'compose text' }))
    await userEvent.click(
      await screen.findByRole('button', { name: 'save draft' }),
    )

    await vi.waitFor(() =>
      expect(
        testQueryClient.getQueryState(outreachDetailQueryKey(draftRow.id))
          ?.isInvalidated,
      ).toBe(true),
    )
  })

  // Nothing was resumed, so there is nothing to report.
  it('reports no resume when the flow opens fresh', async () => {
    vi.mocked(trackEvent).mockClear()
    renderHub([sentRow])

    await userEvent.click(screen.getByRole('button', { name: 'compose text' }))
    await screen.findByTestId('sms-flow')

    expect(vi.mocked(trackEvent)).not.toHaveBeenCalledWith(
      EVENTS.Outreach.Draft.Resumed,
      expect.anything(),
    )
  })
})

// The list arrives as a server-rendered snapshot held in `useState`, so it
// is only as fresh as the last time this route's RSC ran — and coming back
// from another route can be served from the client router cache without
// re-running it. Anything written while away is missing until something
// asks again.
describe('OutreachHubPage — a list written while away', () => {
  beforeEach(() => {
    mockUseMembershipState.mockReturnValue({
      ready: true,
      state: membership({ tier: 'free', texting: 'needs_verification' }),
      tcrCompliance: null,
    })
    mockFetchOutreachDetail.mockReset()
  })

  const freshRow = {
    ...sentRow,
    id: 4242,
    name: 'Introduction walk',
    outreachType: 'doorKnocking',
  } as unknown as typeof sentRow

  it('asks the server once on mount, so a campaign made while away appears', async () => {
    // The seeded snapshot predates the campaign; the refetch is what puts it
    // on the table.
    api.mock('GET /v1/outreach', { status: 200, data: [sentRow, freshRow] })
    renderHub([sentRow])

    expect(
      await within(desktopTable()).findByText('Introduction walk'),
    ).toBeInTheDocument()
  })

  it('opens a deep link to a campaign the snapshot never carried', async () => {
    // The consume-once ref used to be set BEFORE the lookup, so a link to a
    // row the snapshot lacked spent the param and could never open — which
    // is exactly the campaign a candidate has this second created and been
    // handed back from a walk.
    api.mock('GET /v1/outreach', { status: 200, data: [sentRow, freshRow] })
    mockFetchOutreachDetail.mockResolvedValue({
      id: 4242,
      name: 'Introduction walk',
    })

    render(
      <OutreachHubPage
        pathname="/dashboard/outreach"
        campaign={campaign}
        outreaches={[sentRow]}
        initialOutreachId={4242}
      />,
    )

    expect(await screen.findByTestId('details-drawer')).toHaveTextContent(
      'Introduction walk',
    )
  })

  it('keeps the deep link when the refetch fails', async () => {
    // Settling on a failed GET would spend the param against the seeded
    // snapshot, which is the one list that cannot carry the new campaign.
    api.mock('GET /v1/outreach', { status: 500, data: { error: 'boom' } })
    router.replace?.mockClear()

    render(
      <OutreachHubPage
        pathname="/dashboard/outreach"
        campaign={campaign}
        outreaches={[sentRow]}
        initialOutreachId={4242}
      />,
    )

    expect(
      await within(desktopTable()).findByText('Intro post'),
    ).toBeInTheDocument()
    await new Promise((resolve) => setTimeout(resolve, 50))
    expect(router.replace).not.toHaveBeenCalled()
    expect(screen.queryByTestId('details-drawer')).not.toBeInTheDocument()
  })
})

describe('OutreachHubPage flow source', () => {
  beforeEach(() => {
    mockUseMembershipState.mockReturnValue({
      ready: true,
      state: membership({ tier: 'free', texting: 'needs_verification' }),
      tcrCompliance: null,
    })
    mockFetchOutreachDetail.mockReset()
  })

  it('opens a draft row as a draft, with the footer label that resumed it', async () => {
    mockFetchOutreachDetail.mockResolvedValue({ id: 99, name: 'Draft blast' })
    renderHub([draftRow, sentRow])

    await userEvent.click(within(desktopTable()).getByText('Draft blast'))
    await userEvent.click(
      await screen.findByRole('button', { name: 'resume draft' }),
    )
    const flow = await screen.findByTestId('sms-flow')

    expect(flow).toHaveAttribute('data-source', 'draft')
    expect(flow).toHaveAttribute('data-cta', DRAFT_FOOTER_LABELS.pro)
  })

  it('opens a compose link with no source as a deep link', async () => {
    renderHub([sentRow])

    await userEvent.click(screen.getByRole('button', { name: 'compose text' }))

    expect(await screen.findByTestId('sms-flow')).toHaveAttribute(
      'data-source',
      'deep_link',
    )
  })

  it('reads a campaign tracker compose link as the campaign plan', async () => {
    renderHub([sentRow])

    await userEvent.click(
      screen.getByRole('button', { name: 'compose text from the plan' }),
    )

    const flow = await screen.findByTestId('sms-flow')
    expect(flow).toHaveAttribute('data-source', 'campaign_plan')
    expect(flow).not.toHaveAttribute('data-cta')
  })

  // A Campaign Manager compose_handoff: the deep link resolves the
  // sessionStorage nonce into `ComposeRequest.socialPrefill`, and the hub
  // hands it straight to SocialFlow's own `prefill` prop.
  it('passes a compose_handoff socialPrefill through to SocialFlow', async () => {
    renderHub([sentRow])

    await userEvent.click(
      screen.getByRole('button', { name: 'compose social from the manager' }),
    )

    expect(await screen.findByTestId('social-flow')).toHaveTextContent(
      'The pothole crew starts Monday.',
    )
  })
})

describe('OutreachHubPage — duplicating and archiving from a row', () => {
  const doneText: HistoryRow = {
    id: 7,
    createdAt: '2026-08-01T00:00:00Z',
    outreachType: 'text',
    name: 'Early voting reminder',
    status: 'completed',
  }
  const doneCall: HistoryRow = {
    id: 8,
    createdAt: '2026-08-02T00:00:00Z',
    outreachType: 'nativePhoneBanking',
    name: 'Ward 2 calls',
    status: 'completed',
  }

  beforeEach(() => {
    mockUseMembershipState.mockReturnValue({
      ready: true,
      state: membership(),
      tcrCompliance: null,
    })
    mockFetchOutreachDetail.mockReset()
  })

  const openRowMenu = async (name: string) => {
    const row = within(desktopTable()).getByText(name).closest('tr')
    await userEvent.click(
      within(row as HTMLElement).getByRole('button', {
        name: /^More actions for /,
      }),
    )
  }

  it('copies an email on its own page while the email flag is on', async () => {
    const emailType: string = 'email'
    const sentEmail = {
      ...doneText,
      id: 61,
      outreachType: emailType,
      name: 'Meet me Saturday',
    } as HistoryRow
    api.mock('GET /v1/outreach', { status: 200, data: [sentEmail] })
    emailFlag.ready = true
    emailFlag.enabled = true
    router.push?.mockClear()
    try {
      renderHub([sentEmail])
      await openRowMenu('Meet me Saturday')
      await userEvent.click(
        await screen.findByRole('menuitem', { name: 'Duplicate' }),
      )

      expect(router.push).toHaveBeenCalledWith(
        '/dashboard/outreach/email?duplicate=61',
      )
      expect(mockFetchOutreachDetail).not.toHaveBeenCalled()
    } finally {
      emailFlag.ready = false
      emailFlag.enabled = false
    }
  })

  it('copies a door knocking campaign on the door knocking page', async () => {
    const walk = {
      ...doneText,
      id: 63,
      outreachType: 'nativeDoorKnocking',
      name: 'Ward walk',
    } as HistoryRow
    api.mock('GET /v1/outreach', { status: 200, data: [walk] })
    router.push?.mockClear()
    renderHub([walk])

    await openRowMenu('Ward walk')
    await userEvent.click(
      await screen.findByRole('menuitem', { name: 'Duplicate' }),
    )

    expect(router.push).toHaveBeenCalledWith(
      '/dashboard/door-knocking?create=1&source=duplicate&duplicate=63',
    )
    expect(mockFetchOutreachDetail).not.toHaveBeenCalled()
  })

  it('offers no Duplicate on a door knocking draft', async () => {
    const walkDraft = {
      ...doneText,
      id: 64,
      outreachType: 'nativeDoorKnocking',
      name: 'Draft walk',
      status: 'draft',
    } as HistoryRow
    api.mock('GET /v1/outreach', { status: 200, data: [walkDraft] })
    renderHub([walkDraft])

    await openRowMenu('Draft walk')
    expect(await screen.findByRole('menu')).toBeInTheDocument()
    expect(
      screen.queryByRole('menuitem', { name: 'Duplicate' }),
    ).not.toBeInTheDocument()
  })

  it('offers no Duplicate on an email while the email flag is off', async () => {
    const emailType: string = 'email'
    const sentEmail = {
      ...doneText,
      id: 62,
      outreachType: emailType,
      name: 'Road work update',
    } as HistoryRow
    api.mock('GET /v1/outreach', { status: 200, data: [sentEmail] })
    renderHub([sentEmail])

    await openRowMenu('Road work update')
    expect(
      await screen.findByRole('menuitem', { name: 'Move to archive' }),
    ).toBeInTheDocument()
    expect(
      screen.queryByRole('menuitem', { name: 'Duplicate' }),
    ).not.toBeInTheDocument()
  })

  it('opens the social flow on a copy of a post, sourced as a duplicate', async () => {
    const donePost: HistoryRow = {
      ...doneText,
      id: 71,
      outreachType: 'socialMedia',
      name: 'Introduction posts',
    }
    api.mock('GET /v1/outreach', { status: 200, data: [donePost] })
    mockFetchOutreachDetail.mockResolvedValue({ id: 71, name: donePost.name })
    renderHub([donePost])

    await openRowMenu('Introduction posts')
    await userEvent.click(
      await screen.findByRole('menuitem', { name: 'Duplicate' }),
    )

    const flow = await screen.findByTestId('social-flow')
    expect(flow).toHaveTextContent('duplicating 71')
    expect(flow).toHaveAttribute('data-source', 'duplicate')
  })

  it('offers no Duplicate on a social draft, which has no post to copy', async () => {
    const draftPost: HistoryRow = {
      ...doneText,
      id: 72,
      outreachType: 'socialMedia',
      name: 'Draft posts',
      status: 'draft',
    }
    api.mock('GET /v1/outreach', { status: 200, data: [draftPost] })
    renderHub([draftPost])

    await openRowMenu('Draft posts')
    expect(await screen.findAllByRole('menuitem')).not.toHaveLength(0)
    expect(
      screen.queryByRole('menuitem', { name: 'Duplicate' }),
    ).not.toBeInTheDocument()
  })

  it('opens the text flow on a copy of the row, sourced as a duplicate', async () => {
    api.mock('GET /v1/outreach', { status: 200, data: [doneText] })
    mockFetchOutreachDetail.mockResolvedValue({ id: 7, name: doneText.name })
    renderHub([doneText])

    await openRowMenu('Early voting reminder')
    await userEvent.click(
      await screen.findByRole('menuitem', { name: 'Duplicate' }),
    )

    const flow = await screen.findByTestId('sms-flow')
    expect(flow).toHaveTextContent('duplicating 7')
    expect(flow).toHaveAttribute('data-source', 'duplicate')
  })

  it('duplicates from the drawer too', async () => {
    api.mock('GET /v1/outreach', { status: 200, data: [doneText] })
    mockFetchOutreachDetail.mockResolvedValue({ id: 7, name: doneText.name })
    renderHub([doneText])

    await userEvent.click(
      within(desktopTable()).getByText('Early voting reminder'),
    )
    await userEvent.click(
      await screen.findByRole('button', { name: 'drawer duplicate' }),
    )

    expect(await screen.findByTestId('sms-flow')).toHaveTextContent(
      'duplicating 7',
    )
    expect(screen.queryByTestId('details-drawer')).not.toBeInTheDocument()
  })

  it("seeds phone banking with the list's script and a Duplicate name", async () => {
    api.mock('GET /v1/outreach', { status: 200, data: [doneCall] })
    mockFetchOutreachDetail.mockResolvedValue({
      id: 8,
      name: doneCall.name,
      phoneBankingListId: 31,
      voterFileFilterId: 12,
    })
    api.mock('GET /v1/phone-banking/lists/:id', {
      status: 200,
      data: {
        id: 31,
        name: 'Ward 2 calls',
        script: 'Hi, this is Dana.',
        sheetCount: 1,
        purpose: 'custom',
        createdAt: new Date('2026-08-02T00:00:00Z'),
        entries: [],
        isServe: false,
        civicPanelOnly: false,
      },
    })
    renderHub([doneCall])

    await openRowMenu('Ward 2 calls')
    await userEvent.click(
      await screen.findByRole('menuitem', { name: 'Duplicate' }),
    )

    const flow = await screen.findByTestId('phone-banking-flow')
    expect(flow).toHaveTextContent(
      'Duplicate - Ward 2 calls | Hi, this is Dana. | 12',
    )
    expect(flow).toHaveAttribute('data-source', 'duplicate')
  })

  it('copies a phone banking draft from its own script, with no call list to read', async () => {
    const callDraft: HistoryRow = {
      id: 41,
      createdAt: '2026-08-04T00:00:00Z',
      outreachType: 'nativePhoneBanking',
      name: 'Ward 3 calls',
      status: 'draft',
    }
    api.mock('GET /v1/outreach', { status: 200, data: [callDraft] })
    mockFetchOutreachDetail.mockResolvedValue({
      id: 41,
      name: 'Ward 3 calls',
      script: 'Hi, this is Dana about the library.',
      voterFileFilterId: 15,
    })
    renderHub([callDraft])

    await openRowMenu('Ward 3 calls')
    await userEvent.click(
      await screen.findByRole('menuitem', { name: 'Duplicate' }),
    )

    expect(await screen.findByTestId('phone-banking-flow')).toHaveTextContent(
      'Duplicate - Ward 3 calls | Hi, this is Dana about the library. | 15',
    )
  })

  it('archives a finished row from its menu', async () => {
    api.mock('GET /v1/outreach', { status: 200, data: [doneText] })
    api.mock('PATCH /v1/outreach/:id/archive', {
      status: 200,
      data: { id: 7, archivedAt: new Date('2026-12-01T00:00:00Z') },
    })
    renderHub([doneText])

    await openRowMenu('Early voting reminder')
    await userEvent.click(
      await screen.findByRole('menuitem', { name: 'Move to archive' }),
    )

    await waitFor(() =>
      expect(
        within(desktopTable()).queryByText('Early voting reminder'),
      ).not.toBeInTheDocument(),
    )
  })

  it('opens the robocall flow on a copy of a robocall row', async () => {
    const doneCallRow: HistoryRow = {
      id: 9,
      createdAt: '2026-08-03T00:00:00Z',
      outreachType: 'robocall',
      name: 'Renters robocall',
      status: 'completed',
    }
    api.mock('GET /v1/outreach', { status: 200, data: [doneCallRow] })
    mockFetchOutreachDetail.mockResolvedValue({
      id: 9,
      name: 'Renters robocall',
    })
    renderHub([doneCallRow])

    await openRowMenu('Renters robocall')
    await userEvent.click(
      await screen.findByRole('menuitem', { name: 'Duplicate' }),
    )

    expect(await screen.findByTestId('robocall-flow')).toHaveTextContent(
      'duplicating 9',
    )
    expect(screen.queryByTestId('sms-flow')).not.toBeInTheDocument()
  })

  it('keeps both rows archived when two archives overlap', async () => {
    const secondText: HistoryRow = {
      ...doneText,
      id: 17,
      name: 'Undecided persuadables',
    }
    api.mock('GET /v1/outreach', { status: 200, data: [doneText, secondText] })
    let releaseFirst: () => void = () => undefined
    const firstHeld = new Promise<void>((resolve) => {
      releaseFirst = resolve
    })
    api.mock('PATCH /v1/outreach/:id/archive', async ({ params }) => {
      if (params.id === '7') await firstHeld
      return {
        status: 200,
        data: {
          id: Number(params.id),
          archivedAt: new Date('2026-12-01T00:00:00Z'),
        },
      }
    })
    renderHub([doneText, secondText])

    await openRowMenu('Early voting reminder')
    await userEvent.click(
      await screen.findByRole('menuitem', { name: 'Move to archive' }),
    )
    await openRowMenu('Undecided persuadables')
    await userEvent.click(
      await screen.findByRole('menuitem', { name: 'Move to archive' }),
    )
    await waitFor(() =>
      expect(
        within(desktopTable()).queryByText('Undecided persuadables'),
      ).not.toBeInTheDocument(),
    )
    releaseFirst()

    await waitFor(() =>
      expect(
        within(desktopTable()).queryByText('Early voting reminder'),
      ).not.toBeInTheDocument(),
    )
    expect(
      within(desktopTable()).queryByText('Undecided persuadables'),
    ).not.toBeInTheDocument()
  })

  it('offers no Duplicate on a text while a free campaign holds a text draft', async () => {
    mockUseMembershipState.mockReturnValue({
      ready: true,
      state: membership({ tier: 'free', texting: 'needs_verification' }),
      tcrCompliance: null,
    })
    const textDraft: HistoryRow = { ...draftRow, id: 30, name: 'Saved text' }
    api.mock('GET /v1/outreach', { status: 200, data: [doneText, textDraft] })
    renderHub([doneText, textDraft])

    await openRowMenu('Early voting reminder')

    expect(
      await screen.findByRole('menuitem', { name: 'Move to archive' }),
    ).toBeInTheDocument()
    expect(
      screen.queryByRole('menuitem', { name: 'Duplicate' }),
    ).not.toBeInTheDocument()
  })

  it('offers no archive on a scheduled row', async () => {
    const scheduled: HistoryRow = { ...doneText, status: 'paid' }
    api.mock('GET /v1/outreach', { status: 200, data: [scheduled] })
    renderHub([scheduled])

    await openRowMenu('Early voting reminder')

    expect(
      await screen.findByRole('menuitem', { name: 'Duplicate' }),
    ).toBeInTheDocument()
    expect(
      screen.queryByRole('menuitem', { name: 'Move to archive' }),
    ).not.toBeInTheDocument()
  })
})

describe('OutreachHubPage — drawer footer actions in the row menu', () => {
  beforeEach(() => {
    mockUseMembershipState.mockReturnValue({
      ready: true,
      state: membership({ tier: 'free', texting: 'needs_verification' }),
      tcrCompliance: null,
    })
    mockFetchOutreachDetail.mockReset()
    router.push?.mockClear()
  })

  const openRowMenu = async (name: string) => {
    const row = within(desktopTable()).getByText(name).closest('tr')
    await userEvent.click(
      within(row as HTMLElement).getByRole('button', {
        name: /^More actions for /,
      }),
    )
  }

  it("offers a draft's way forward first and Delete last", async () => {
    api.mock('GET /v1/outreach', { status: 200, data: [draftRow] })
    renderHub([draftRow])

    await openRowMenu('Draft blast')
    const items = await screen.findAllByRole('menuitem')

    expect(items.map((item) => item.textContent)).toEqual([
      'Upgrade to Pro',
      'Delete',
    ])
  })

  it("resumes a draft from its menu, as the drawer's footer does", async () => {
    api.mock('GET /v1/outreach', { status: 200, data: [draftRow] })
    mockFetchOutreachDetail.mockResolvedValue({ id: 99, name: 'Draft blast' })
    renderHub([draftRow])

    await openRowMenu('Draft blast')
    await userEvent.click(
      await screen.findByRole('menuitem', { name: 'Upgrade to Pro' }),
    )

    expect(await screen.findByTestId('sms-flow')).toHaveTextContent(
      'resuming 99',
    )
    expect(screen.queryByTestId('details-drawer')).not.toBeInTheDocument()
  })

  it("opens the drawer on a draft's delete confirm", async () => {
    api.mock('GET /v1/outreach', { status: 200, data: [draftRow] })
    renderHub([draftRow])

    await openRowMenu('Draft blast')
    await userEvent.click(
      await screen.findByRole('menuitem', { name: 'Delete' }),
    )

    expect(await screen.findByTestId('details-drawer')).toHaveAttribute(
      'data-action',
      'deleteDraft',
    )
  })

  it('opens a row normally after a menu action, with no action preselected', async () => {
    api.mock('GET /v1/outreach', { status: 200, data: [draftRow] })
    renderHub([draftRow])

    await openRowMenu('Draft blast')
    await userEvent.click(
      await screen.findByRole('menuitem', { name: 'Delete' }),
    )
    await screen.findByTestId('details-drawer')
    await userEvent.click(within(desktopTable()).getByText('Draft blast'))

    expect(screen.getByTestId('details-drawer')).toHaveAttribute(
      'data-action',
      '',
    )
  })

  it('goes straight to the call list from a live phone banking row', async () => {
    const liveList: HistoryRow = {
      id: 8,
      createdAt: '2026-08-02T00:00:00Z',
      outreachType: 'nativePhoneBanking',
      name: 'Ward 2 calls',
      status: 'in_progress',
    }
    api.mock('GET /v1/outreach', { status: 200, data: [liveList] })
    mockFetchOutreachDetail.mockResolvedValue({
      id: 8,
      name: 'Ward 2 calls',
      phoneBanking: { listId: 31 },
    })
    renderHub([liveList])

    await openRowMenu('Ward 2 calls')
    await userEvent.click(
      await screen.findByRole('menuitem', {
        name: /Continue calling|Call this list/,
      }),
    )

    await waitFor(() =>
      expect(router.push).toHaveBeenCalledWith(
        '/dashboard/outreach/phone-banking/31?outreachId=8',
      ),
    )
  })
})
