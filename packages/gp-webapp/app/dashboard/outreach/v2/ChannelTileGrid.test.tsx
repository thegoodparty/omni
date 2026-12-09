import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { render, testQueryClient } from 'helpers/test-utils/render'
import { voterPackQueryOptions } from 'app/dashboard/door-knocking/native/useVoterPack'
import type { RecommendedListVariant } from '@goodparty_org/contracts'
import { trackEvent } from 'helpers/analyticsHelper'
import { ChannelTileGrid } from './ChannelTileGrid'
import type { AudiencePreselect } from './audiencePreselect'

// Counts district downloads. The real one is a binary fetch of tens of MB, and
// what this file cares about is only whether pressing the tile asks for it.
const packFetches = vi.hoisted(() => ({ count: 0 }))
vi.mock('app/dashboard/door-knocking/native/useVoterPack', () => ({
  voterPackQueryOptions: {
    queryKey: ['door-knocking-pack'],
    queryFn: async () => {
      packFetches.count += 1
      return {}
    },
  },
}))

const mockRouterPush = vi.fn()
vi.mock('next/navigation', async (importOriginal) => ({
  ...(await importOriginal<typeof import('next/navigation')>()),
  useRouter: () => ({ push: mockRouterPush }),
}))

vi.mock('helpers/analyticsHelper', async (importOriginal) => ({
  ...(await importOriginal<typeof import('helpers/analyticsHelper')>()),
  trackEvent: vi.fn(),
}))

let mockCampaign: {
  id: number
  isPro: boolean
  smsCompliance?: string
  smsCutoffDate?: string
  generalElectionDate?: string
  plan?: string
  planEndedAt?: string
} = { id: 9, isPro: true }
vi.mock('@shared/hooks/useCampaign', () => ({
  useCampaign: () => [mockCampaign, vi.fn()],
}))

// The free robocall offer, as gp-api answers it. Not offered by default.
let mockFreeOffer: { offer: { eligible: true } | null } = { offer: null }
vi.mock('app/dashboard/shared/robocallFreeOffer/useRobocallFreeOffer', () => ({
  useRobocallFreeOffer: () => mockFreeOffer,
}))

// Per-campaign pricing, off unless a test turns it on, and the credit it shows.
const pricing = vi.hoisted(() => ({
  on: false,
  creditCents: 17500,
  onSubscription: false,
}))
vi.mock('@shared/experiments/winPerCampaignPricingFlag', () => ({
  useWinPerCampaignPricingFlag: () => ({ ready: true, enabled: pricing.on }),
}))
vi.mock('app/dashboard/shared/membership/deriveMembershipState', () => ({
  usePlan: () => ({
    plan: mockCampaign.plan ?? (mockCampaign.isPro ? 'pro' : 'free'),
    creditCents: pricing.creditCents,
    onSubscription: pricing.onSubscription,
  }),
}))

const renderGrid = (
  overrides: Partial<{
    onCreateSocial: () => void
    onCreateSms: (preselect?: AudiencePreselect) => void
    onCreateRobocall: (preselect?: AudiencePreselect) => void
    onCreatePhoneBanking: (preselect?: AudiencePreselect) => void
    onCreateEmail: () => void
    preselectedListId: number
    preselectedRecommendedVariant: RecommendedListVariant
  }> = {},
) =>
  render(
    <ChannelTileGrid
      preselectedListId={overrides.preselectedListId}
      preselectedRecommendedVariant={overrides.preselectedRecommendedVariant}
      onCreateSocial={overrides.onCreateSocial ?? vi.fn()}
      onCreateSms={overrides.onCreateSms ?? vi.fn()}
      onCreateRobocall={overrides.onCreateRobocall ?? vi.fn()}
      onCreatePhoneBanking={overrides.onCreatePhoneBanking ?? vi.fn()}
      onCreateEmail={overrides.onCreateEmail}
    />,
  )

describe('ChannelTileGrid — social tile', () => {
  it('always opens the new social flow', async () => {
    const onCreateSocial = vi.fn()
    renderGrid({ onCreateSocial })

    await userEvent.click(screen.getByText('Social media'))

    expect(onCreateSocial).toHaveBeenCalledTimes(1)
  })
})

describe('ChannelTileGrid — email tile', () => {
  it('is absent without a handler and opens the email flow with one', async () => {
    const { unmount } = renderGrid()
    expect(screen.queryByText('Email')).not.toBeInTheDocument()
    unmount()

    const onCreateEmail = vi.fn()
    renderGrid({ onCreateEmail })
    await userEvent.click(screen.getByText('Email'))
    expect(onCreateEmail).toHaveBeenCalledTimes(1)
  })
})

describe('ChannelTileGrid — robocall tile', () => {
  beforeEach(() => {
    mockCampaign = { id: 9, isPro: true }
  })

  it('opens the robocall flow', async () => {
    const onCreateRobocall = vi.fn()
    renderGrid({ onCreateRobocall })

    await userEvent.click(screen.getByText('Robocall'))

    expect(onCreateRobocall).toHaveBeenCalledTimes(1)
  })

  it('tags the tile only while the campaign has the free offer', () => {
    renderGrid()
    expect(screen.queryByText('Free offer')).not.toBeInTheDocument()

    mockFreeOffer = { offer: { eligible: true } }
    renderGrid()
    expect(screen.getByText('Free offer')).toBeInTheDocument()
    expect(
      screen.getAllByRole('button', { name: /^Robocall/ }).at(-1),
    ).toHaveAccessibleDescription('Free offer')
    mockFreeOffer = { offer: null }
  })

  it('shows the free offer over the lock when both apply', () => {
    mockCampaign = { id: 9, isPro: false }
    mockFreeOffer = { offer: { eligible: true } }
    renderGrid()

    expect(
      screen.getByRole('button', { name: /^Robocall/ }),
    ).toHaveAccessibleDescription('Free offer')
    mockFreeOffer = { offer: null }
  })
})

describe('ChannelTileGrid — SMS tile', () => {
  beforeEach(() => {
    mockCampaign = { id: 9, isPro: true }
    mockRouterPush.mockClear()
  })

  it('Pro campaign: opens the SMS flow once the text gate passes', async () => {
    const onCreateSms = vi.fn()
    renderGrid({ onCreateSms })

    await userEvent.click(screen.getByText('SMS'))

    expect(onCreateSms).toHaveBeenCalledTimes(1)
    expect(mockRouterPush).not.toHaveBeenCalled()
  })
})

describe('ChannelTileGrid — SMS tile once gp-api closes texting', () => {
  beforeEach(() => {
    mockRouterPush.mockClear()
    vi.mocked(trackEvent).mockClear()
  })

  afterEach(() => {
    mockCampaign = { id: 9, isPro: true }
  })

  it('counts down on the tile while the window is closing', () => {
    mockCampaign = {
      id: 9,
      isPro: true,
      smsCompliance: 'closing',
      smsCutoffDate: '2026-10-15',
      generalElectionDate: '2026-11-03',
    }
    renderGrid()

    expect(
      screen.getByRole('button', { name: /^SMS/ }),
    ).toHaveAccessibleDescription('Verify by Oct. 15')
  })

  it('shows the countdown over the lock when both apply', () => {
    mockCampaign = {
      id: 9,
      isPro: false,
      smsCompliance: 'closing',
      smsCutoffDate: '2026-10-15',
      generalElectionDate: '2026-11-03',
    }
    renderGrid()

    expect(
      screen.getByRole('button', { name: /^SMS/ }),
    ).toHaveAccessibleDescription('Verify by Oct. 15')
  })

  it.each([[true], [false]])(
    'explains the closed tile on hover and opens the cutoff notice on click (Pro %s)',
    async (isPro) => {
      const user = userEvent.setup()
      mockCampaign = {
        id: 9,
        isPro,
        smsCompliance: 'closed',
        smsCutoffDate: '2026-10-15',
        generalElectionDate: '2026-11-03',
      }
      const onCreateSms = vi.fn()
      renderGrid({ onCreateSms })

      expect(screen.getByText('Not available for this campaign')).toBeVisible()
      await user.hover(screen.getByText('SMS'))

      expect(
        (
          await screen.findAllByText(
            'The Oct. 15 deadline to get verified for texting has passed.',
          )
        ).length,
      ).toBeGreaterThan(0)

      await user.click(screen.getByText('SMS'))

      const dialog = await screen.findByRole('dialog')
      expect(
        within(dialog).getByText('How else do you want to reach voters?'),
      ).toBeVisible()
      expect(onCreateSms).not.toHaveBeenCalled()
      expect(mockRouterPush).not.toHaveBeenCalled()
      expect(trackEvent).toHaveBeenCalledTimes(1)
      expect(trackEvent).toHaveBeenCalledWith(
        'Outreach - SMS Cutoff Notice Viewed',
        {
          surface: 'text_tile',
          cutoffDate: '2026-10-15',
          generalElectionDate: '2026-11-03',
        },
      )
    },
  )

  it('records the channel picked from the notice and closes it', async () => {
    const user = userEvent.setup()
    mockCampaign = {
      id: 9,
      isPro: true,
      smsCompliance: 'closed',
      smsCutoffDate: '2026-10-15',
      generalElectionDate: '2026-11-03',
    }
    renderGrid()

    await user.click(screen.getByText('SMS'))
    const dialog = await screen.findByRole('dialog')
    await user.click(within(dialog).getByText('Robocalls'))

    expect(trackEvent).toHaveBeenCalledWith(
      'Outreach - SMS Cutoff Notice Completed',
      { surface: 'text_tile', channel: 'robocall' },
    )
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  })
})

// ENG-10920: tile handler matrix — pro / non-pro / electedOffice / pending
// asserting open vs redirect.
describe('ChannelTileGrid — phone-banking tile', () => {
  beforeEach(() => {
    mockCampaign = { id: 9, isPro: true }
    mockRouterPush.mockClear()
  })

  it('Pro campaign: opens the new PhoneBankingFlow', async () => {
    mockCampaign = { id: 9, isPro: true }
    const onCreatePhoneBanking = vi.fn()
    renderGrid({ onCreatePhoneBanking })

    await userEvent.click(screen.getByText('Phone banking'))

    expect(onCreatePhoneBanking).toHaveBeenCalledTimes(1)
    expect(mockRouterPush).not.toHaveBeenCalled()
  })
})

// Door knocking is the one tile that navigates rather than opening a flow in
// place, so the selected list has to survive the navigation or "start a walk
// from this list" lands the candidate back on the picker they came from.
describe('ChannelTileGrid — door-knocking tile carries the selected list', () => {
  beforeEach(() => {
    mockCampaign = { id: 9, isPro: true }
    mockRouterPush.mockClear()
    testQueryClient.clear()
    packFetches.count = 0
  })

  // The district download is the slowest read the product has (p50 4.5s, p95
  // 33.6s in prod) and every count in the create flow is arithmetic over it, so
  // the flow's first two steps are a dead Continue for as long as it runs. This
  // is the only place that wait can be started before it is being waited on:
  // the route transition and the map chunk are a head start the far side of the
  // navigation cannot give itself.
  it('starts the district download before navigating to the flow', async () => {
    renderGrid()

    await userEvent.click(screen.getByText('Door knocking'))

    await waitFor(() => expect(packFetches.count).toBe(1))
    // And the flow re-uses it rather than asking again — same key, and
    // `staleTime: Infinity` on the query the page mounts.
    expect(
      testQueryClient.getQueryState(voterPackQueryOptions.queryKey),
    ).toBeDefined()
  })

  it('does not touch the pack for a tile that is not door knocking', async () => {
    renderGrid()

    await userEvent.click(screen.getByText('SMS'))

    expect(packFetches.count).toBe(0)
  })

  it('carries the preselected list as ?listId=', async () => {
    renderGrid({ preselectedListId: 42 })

    await userEvent.click(screen.getByText('Door knocking'))

    expect(mockRouterPush).toHaveBeenCalledWith(
      '/dashboard/door-knocking?create=1&source=outreach_page&listId=42',
    )
  })

  it('navigates bare when no list is selected', async () => {
    renderGrid()

    await userEvent.click(screen.getByText('Door knocking'))

    expect(mockRouterPush).toHaveBeenCalledWith(
      '/dashboard/door-knocking?create=1&source=outreach_page',
    )
  })

  it('leaves the list intact for another tile when door knocking was not pressed', async () => {
    const onCreatePhoneBanking = vi.fn()
    renderGrid({ preselectedListId: 42, onCreatePhoneBanking })

    await userEvent.click(screen.getByText('Social media'))
    await userEvent.click(screen.getByText('Phone banking'))

    expect(onCreatePhoneBanking).toHaveBeenCalledWith({ listId: 42 })
  })

  // The instance can outlive the navigation in the App Router's soft-nav
  // cache, so a list handed to door knocking has to be spent on the way out
  // — otherwise a Back to this hub aims the next tile pressed at a list the
  // candidate chose for a walk.
  it('spends the list on the way out, so a later tile opens clean', async () => {
    const onCreatePhoneBanking = vi.fn()
    renderGrid({ preselectedListId: 42, onCreatePhoneBanking })

    await userEvent.click(screen.getByText('Door knocking'))
    expect(mockRouterPush).toHaveBeenCalledWith(
      '/dashboard/door-knocking?create=1&source=outreach_page&listId=42',
    )

    // Phone banking is the one remaining tile that APPLIES a preselect, so
    // it's where a leftover id would show up as a real preselection.
    await userEvent.click(screen.getByText('Phone banking'))

    expect(onCreatePhoneBanking).toHaveBeenCalledWith(undefined)
  })
})

// ENG-11020: phone banking opens in the hub (not here), so the list travels
// through the open callback — and is spent on hand-off, exactly like door
// knocking spends it on the way out, so no later tile inherits it.
describe('ChannelTileGrid — phone-banking tile carries the selected list', () => {
  beforeEach(() => {
    mockCampaign = { id: 9, isPro: true }
    mockRouterPush.mockClear()
  })

  it('hands the preselected list to the open callback', async () => {
    const onCreatePhoneBanking = vi.fn()
    renderGrid({ preselectedListId: 42, onCreatePhoneBanking })

    await userEvent.click(screen.getByText('Phone banking'))

    expect(onCreatePhoneBanking).toHaveBeenCalledWith({ listId: 42 })
  })

  it('spends the list on hand-off, so a later open starts clean', async () => {
    const onCreatePhoneBanking = vi.fn()
    renderGrid({ preselectedListId: 42, onCreatePhoneBanking })

    await userEvent.click(screen.getByText('Phone banking'))
    expect(onCreatePhoneBanking).toHaveBeenNthCalledWith(1, { listId: 42 })

    await userEvent.click(screen.getByText('Phone banking'))

    expect(onCreatePhoneBanking).toHaveBeenNthCalledWith(2, undefined)
  })
})

// A list carried in on ?listId= used to reach only phone banking and door
// knocking; the SMS and robocall tiles opened their flows with nothing, so a
// voter data page "Send outreach" that picked either lost its list.
describe('ChannelTileGrid — the preselect reaches every audience-taking tile', () => {
  beforeEach(() => {
    mockCampaign = { id: 9, isPro: true }
    mockRouterPush.mockClear()
  })

  it('hands the carried list to the SMS flow', async () => {
    const onCreateSms = vi.fn()
    renderGrid({ preselectedListId: 42, onCreateSms })

    await userEvent.click(screen.getByText('SMS'))

    expect(onCreateSms).toHaveBeenCalledWith({ listId: 42 })
  })

  it('hands the carried list to the robocall flow', async () => {
    const onCreateRobocall = vi.fn()
    renderGrid({ preselectedListId: 42, onCreateRobocall })

    await userEvent.click(screen.getByText('Robocall'))

    expect(onCreateRobocall).toHaveBeenCalledWith({ listId: 42 })
  })

  it('spends the list once SMS has taken it', async () => {
    const onCreateSms = vi.fn()
    const onCreateRobocall = vi.fn()
    renderGrid({ preselectedListId: 42, onCreateSms, onCreateRobocall })

    await userEvent.click(screen.getByText('SMS'))
    await userEvent.click(screen.getByText('Robocall'))

    expect(onCreateRobocall).toHaveBeenCalledWith(undefined)
  })

  // The voter data page's recommended cards carry a variant instead of a
  // list: nothing is saved until the flow's own audience step.
  it('hands a recommended variant to the flows', async () => {
    const onCreateSms = vi.fn()
    renderGrid({
      preselectedRecommendedVariant: 'persuadeAffinity',
      onCreateSms,
    })

    await userEvent.click(screen.getByText('SMS'))

    expect(onCreateSms).toHaveBeenCalledWith({
      recommendedVariant: 'persuadeAffinity',
    })
  })

  it('carries a recommended variant to door knocking as ?recommended=', async () => {
    renderGrid({ preselectedRecommendedVariant: 'persuadeAffinity' })

    await userEvent.click(screen.getByText('Door knocking'))

    expect(mockRouterPush).toHaveBeenCalledWith(
      '/dashboard/door-knocking?create=1&source=outreach_page&recommended=persuadeAffinity',
    )
  })
})

// The tiles are not the gate. A free candidate opens the flow, builds their
// campaign, and meets the gate inside it.
describe('ChannelTileGrid — the tiles open the gated flows', () => {
  beforeEach(() => {
    mockCampaign = { id: 9, isPro: false }
    mockRouterPush.mockClear()
  })

  it('leaves the text, robocall and phone-banking tiles unlocked for a free candidate', () => {
    renderGrid()

    expect(
      screen.getByText('SMS').closest('button'),
    ).not.toHaveAccessibleDescription('Pro')
    expect(
      screen.getByText('Robocall').closest('button'),
    ).not.toHaveAccessibleDescription('Pro')
    expect(
      screen.getByText('Phone banking').closest('button'),
    ).not.toHaveAccessibleDescription('Pro')
  })

  it('opens the SMS flow for a free candidate instead of the Pro wizard', async () => {
    const onCreateSms = vi.fn()
    renderGrid({ onCreateSms })

    await userEvent.click(screen.getByText('SMS'))

    expect(onCreateSms).toHaveBeenCalledTimes(1)
    expect(mockRouterPush).not.toHaveBeenCalled()
  })

  it('opens the robocall flow for a free candidate instead of the Pro modal', async () => {
    const onCreateRobocall = vi.fn()
    renderGrid({ onCreateRobocall })

    await userEvent.click(screen.getByText('Robocall'))

    expect(onCreateRobocall).toHaveBeenCalledTimes(1)
    expect(
      screen.queryByText('Get Pro voter data and tools'),
    ).not.toBeInTheDocument()
  })

  it('opens the phone-banking flow for a free candidate instead of the Pro wizard', async () => {
    const onCreatePhoneBanking = vi.fn()
    renderGrid({ onCreatePhoneBanking })

    await userEvent.click(screen.getByText('Phone banking'))

    expect(onCreatePhoneBanking).toHaveBeenCalledTimes(1)
    expect(mockRouterPush).not.toHaveBeenCalled()
  })

  it('still spends the carried audience on open', async () => {
    const onCreateSms = vi.fn()
    const onCreateRobocall = vi.fn()
    renderGrid({ preselectedListId: 42, onCreateSms, onCreateRobocall })

    await userEvent.click(screen.getByText('SMS'))
    await userEvent.click(screen.getByText('Robocall'))

    expect(onCreateSms).toHaveBeenCalledWith({ listId: 42 })
    expect(onCreateRobocall).toHaveBeenCalledWith(undefined)
  })

  // Door knocking is a door too: its page admits a free campaign under the
  // flag and its create flow gates Build route.
  it('opens door knocking for a free candidate instead of the Pro modal', async () => {
    renderGrid()

    expect(
      screen.getByText('Door knocking').closest('button'),
    ).not.toHaveAccessibleDescription('Pro')

    await userEvent.click(screen.getByText('Door knocking'))

    expect(mockRouterPush).toHaveBeenCalledWith(
      '/dashboard/door-knocking?create=1&source=outreach_page',
    )
    expect(
      screen.queryByText('Get Pro voter data and tools'),
    ).not.toBeInTheDocument()
  })
})

describe('ChannelTileGrid — unit prices', () => {
  it('prices every tile, the free channels as Free', () => {
    renderGrid({ onCreateEmail: vi.fn() })

    const subCopy = (label: string) =>
      screen.getByText(label).closest('button')?.textContent

    expect(subCopy('Social media')).toContain('Free')
    expect(subCopy('SMS')).toContain('$0.035/text')
    expect(subCopy('Robocall')).toContain('$0.045/call')
    expect(subCopy('Phone banking')).toContain('Free')
    expect(subCopy('Door knocking')).toContain('Free')
    expect(subCopy('Email')).toContain('$0.01/email')
  })
})

describe('ChannelTileGrid — header with per-campaign pricing', () => {
  beforeEach(() => {
    mockCampaign = { id: 9, isPro: true }
    pricing.on = true
    pricing.creditCents = 17500
    pricing.onSubscription = false
  })
  afterEach(() => {
    pricing.on = false
  })

  it('reads Send outreach with the credit balance in the header', () => {
    renderGrid({ onCreateEmail: vi.fn() })

    expect(
      screen.getByRole('heading', { name: 'Send outreach' }),
    ).toBeInTheDocument()
    expect(
      screen.getByText('Pick a channel to draft and send.'),
    ).toBeInTheDocument()
    const credit = screen.getByTestId('outreach-credit-balance')
    expect(credit).toHaveTextContent('Outreach credit $175.00')
    expect(credit.parentElement).toBe(
      screen.getByRole('heading', { name: 'Send outreach' }).parentElement
        ?.parentElement,
    )
    expect(screen.queryByText(/left/)).not.toBeInTheDocument()
    expect(screen.queryByText(/About .* texts/)).not.toBeInTheDocument()
    expect(screen.queryByText('Add credit')).not.toBeInTheDocument()
  })

  it('shows an empty balance as $0.00', () => {
    pricing.creditCents = 0
    renderGrid()

    expect(screen.getByTestId('outreach-credit-balance')).toHaveTextContent(
      'Outreach credit $0.00',
    )
  })

  it('shows no credit for a monthly subscriber', () => {
    pricing.onSubscription = true
    renderGrid()

    expect(
      screen.getByRole('heading', { name: 'Send outreach' }),
    ).toBeInTheDocument()
    expect(
      screen.queryByTestId('outreach-credit-balance'),
    ).not.toBeInTheDocument()
  })

  it('prices the email tile with its 50¢ minimum', () => {
    renderGrid({ onCreateEmail: vi.fn() })

    expect(screen.getByText('Email').closest('button')?.textContent).toContain(
      '1\u00a2 each, 50\u00a2 minimum',
    )
  })

  it('prices the text and robocall tiles in cents', () => {
    renderGrid({ onCreateEmail: vi.fn() })

    const subCopy = (label: string) =>
      screen.getByText(label).closest('button')?.textContent
    expect(subCopy('SMS')).toContain('3.5\u00a2/text')
    expect(subCopy('Robocall')).toContain('4.5\u00a2/call')
  })

  it('keeps the live header and email price with the flag off', () => {
    pricing.on = false
    renderGrid({ onCreateEmail: vi.fn() })

    expect(
      screen.getByRole('heading', { name: 'Send outreach' }),
    ).toBeInTheDocument()
    expect(
      screen.getByText('Pick a channel to draft and send.'),
    ).toBeInTheDocument()
    expect(
      screen.queryByTestId('outreach-credit-balance'),
    ).not.toBeInTheDocument()
    expect(screen.getByText('Email').closest('button')?.textContent).toContain(
      '$0.01/email',
    )
  })
})

describe('ChannelTileGrid — Pro group with per-campaign pricing', () => {
  beforeEach(() => {
    pricing.on = true
  })
  afterEach(() => {
    pricing.on = false
    mockCampaign = { id: 9, isPro: true }
  })

  const subCopy = (label: string) =>
    screen.getByText(label).closest('button')?.textContent

  it('sets social apart as Free and marks the rest as Pro for a free campaign', () => {
    mockCampaign = { id: 9, isPro: false }
    renderGrid({ onCreateEmail: vi.fn() })

    expect(screen.getAllByText('Free')).toHaveLength(2)
    expect(screen.getByLabelText('Locked')).toBeInTheDocument()
    expect(subCopy('Social media')).toContain('Free')
    expect(subCopy('SMS')).toContain('3.5¢/text')
    expect(subCopy('Robocall')).toContain('4.5¢/call')
    expect(subCopy('Phone banking')).toContain('Included with Pro')
    expect(subCopy('Door knocking')).toContain('Included with Pro')
    expect(subCopy('Email')).toContain('1¢ each, 50¢ minimum')
  })

  it('shows one grid with no lock for a Pro campaign', () => {
    mockCampaign = { id: 9, isPro: true }
    renderGrid()

    expect(screen.queryByLabelText('Locked')).not.toBeInTheDocument()
    expect(subCopy('Phone banking')).toContain('Included')
    expect(subCopy('Phone banking')).not.toContain('with Pro')
  })

  it('locks the Pro channels again once a one-time plan has ended', () => {
    mockCampaign = {
      id: 9,
      isPro: false,
      plan: 'pro',
      planEndedAt: '2026-11-04T00:00:00.000Z',
    }
    renderGrid()

    expect(screen.getByLabelText('Locked')).toBeInTheDocument()
    expect(subCopy('Phone banking')).toContain('Included with Pro')
  })
})
