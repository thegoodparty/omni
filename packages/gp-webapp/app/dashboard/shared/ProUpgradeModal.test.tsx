import { describe, it, expect, vi, beforeEach } from 'vitest'
import { screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { render } from 'helpers/test-utils/render'
import { router } from 'helpers/test-utils/router-mocking'
import { CampaignContext } from '@shared/hooks/CampaignProvider'
import type { Campaign } from 'helpers/types'
import { EVENTS, trackEvent } from 'helpers/analyticsHelper'
import { ProUpgradeModal } from './ProUpgradeModal'

vi.mock('helpers/analyticsHelper', async (importOriginal) => {
  const actual =
    await importOriginal<typeof import('helpers/analyticsHelper')>()
  return { ...actual, trackEvent: vi.fn() }
})

const mockPricingFlag = vi.hoisted(() => ({ ready: true, enabled: false }))
vi.mock('@shared/experiments/winPerCampaignPricingFlag', () => ({
  useWinPerCampaignPricingFlag: () => ({
    ready: mockPricingFlag.ready,
    enabled: mockPricingFlag.enabled,
  }),
}))

describe('ProUpgradeModal', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockPricingFlag.ready = true
    mockPricingFlag.enabled = false
  })

  it('points the upgrade CTA at the Pro upgrade wizard', () => {
    render(
      <ProUpgradeModal
        open
        variant="First"
        onClose={vi.fn()}
        source="auto_modal"
      />,
    )

    expect(screen.getByRole('link', { name: 'Upgrade now' })).toHaveAttribute(
      'href',
      '/dashboard/pro-upgrade?source=auto_modal&channel=generic&cta=Upgrade+now',
    )
  })

  it('renders nothing, and reports no view, until the pricing flag settles', () => {
    mockPricingFlag.ready = false
    const { rerender } = render(
      <ProUpgradeModal open variant="First" onClose={vi.fn()} />,
    )

    expect(screen.queryByRole('dialog')).toBeNull()
    expect(trackEvent).not.toHaveBeenCalledWith(
      EVENTS.ProUpgrade.Modal.Shown,
      expect.anything(),
    )

    mockPricingFlag.ready = true
    rerender(<ProUpgradeModal open variant="First" onClose={vi.fn()} />)

    expect(trackEvent).toHaveBeenCalledWith(
      EVENTS.ProUpgrade.Modal.Shown,
      expect.objectContaining({ variant: 'First' }),
    )
  })

  describe('with texting closed for the race', () => {
    const renderClosed = (
      variant: 'First' | 'Second_NonViable' | 'Second_Viable',
    ) =>
      render(
        <CampaignContext.Provider
          value={[{ smsCompliance: 'closed' } as Campaign]}
        >
          <ProUpgradeModal open variant={variant} onClose={vi.fn()} />
        </CampaignContext.Provider>,
      )

    it.each(['First', 'Second_NonViable', 'Second_Viable'] as const)(
      'makes no texting claim in the %s variant',
      (variant) => {
        renderClosed(variant)

        expect(screen.queryByText(/text/i)).toBeNull()
      },
    )

    it('offers voicemails in place of texts in the First variant', () => {
      renderClosed('First')

      expect(screen.getByText('voicemails')).toBeInTheDocument()
    })

    it('swaps the free texts offer for outreach tools in the Second_Viable variant', () => {
      renderClosed('Second_Viable')

      expect(screen.getByText('Voice and door-knocking')).toBeInTheDocument()
      expect(
        screen.getByText('Start today for just $10/month.'),
      ).toBeInTheDocument()
    })
  })

  describe('with per-campaign pricing on', () => {
    beforeEach(() => {
      mockPricingFlag.enabled = true
    })

    it.each(['First', 'Second_NonViable', 'Second_Viable', 'Third'] as const)(
      'shows the one Pro gate pitch for the %s tier',
      (variant) => {
        render(<ProUpgradeModal open variant={variant} onClose={vi.fn()} />)

        expect(
          screen.getByRole('dialog', { name: 'Join Pro to reach your voters' }),
        ).toBeInTheDocument()
        expect(
          screen.getByText('Unlock voter data and outreach tools'),
        ).toBeInTheDocument()
        expect(
          screen.getByText(
            'Pay $299 once for your plan, good for your whole campaign',
          ),
        ).toBeInTheDocument()
        expect(
          screen.getByText('Voter names, addresses and phone numbers'),
        ).toBeInTheDocument()
        expect(
          screen.getByText('Texts, robocalls, phone banking and door knocking'),
        ).toBeInTheDocument()
        expect(
          screen.getByText('$175 outreach credit to get started'),
        ).toBeInTheDocument()
        expect(screen.getByText('Bonus')).toBeInTheDocument()
        expect(
          screen.getByRole('link', { name: 'See all plans' }),
        ).toHaveAttribute('href', '/dashboard/plans')
        expect(screen.queryByText(/analysts/)).toBeNull()
        expect(screen.queryByText(/!/)).toBeNull()
      },
    )

    it('reports the tier and opens the Pro wizard on Join', async () => {
      const onUpgradeLinkClick = vi.fn()
      render(
        <ProUpgradeModal
          open
          variant="Second_NonViable"
          onClose={vi.fn()}
          onUpgradeLinkClick={onUpgradeLinkClick}
          defaultTrackingEnabled
          source="auto_modal"
        />,
      )

      await userEvent.click(
        screen.getByRole('button', { name: 'Join Pro for $299' }),
      )

      expect(trackEvent).toHaveBeenCalledWith(
        EVENTS.ProUpgrade.Modal.ClickButton,
        expect.objectContaining({ variant: 'Second_NonViable' }),
      )
      expect(onUpgradeLinkClick).toHaveBeenCalledTimes(1)
      expect(router.push).toHaveBeenCalledWith(
        '/dashboard/pro-upgrade?source=auto_modal&channel=generic&cta=Join+Pro+for+%24299&plan=pro',
      )
    })

    it('dismisses the tier when See all plans is followed', async () => {
      const onUpgradeLinkClick = vi.fn()
      render(
        <ProUpgradeModal
          open
          variant="First"
          onClose={vi.fn()}
          onUpgradeLinkClick={onUpgradeLinkClick}
        />,
      )

      await userEvent.click(screen.getByRole('link', { name: 'See all plans' }))

      expect(onUpgradeLinkClick).toHaveBeenCalledTimes(1)
    })

    it('closes on Escape like the X, reporting the exit', async () => {
      const onClose = vi.fn()
      render(
        <ProUpgradeModal
          open
          variant="Third"
          onClose={onClose}
          defaultTrackingEnabled
        />,
      )

      await userEvent.keyboard('{Escape}')

      expect(onClose).toHaveBeenCalledTimes(1)
      expect(trackEvent).toHaveBeenCalledWith(
        EVENTS.ProUpgrade.Modal.Exit,
        expect.objectContaining({ variant: 'Third' }),
      )
    })

    it('drops texting and shows the closed reason once texting has closed', () => {
      render(
        <CampaignContext.Provider
          value={[{ smsCompliance: 'closed' } as Campaign]}
        >
          <ProUpgradeModal open variant="First" onClose={vi.fn()} />
        </CampaignContext.Provider>,
      )

      expect(
        screen.getByText(
          'The deadline to get verified for texting has passed.',
        ),
      ).toBeInTheDocument()
      expect(
        screen.getByText('Robocalls, phone banking and door knocking'),
      ).toBeInTheDocument()
      expect(screen.queryByText(/^Texts,/)).toBeNull()
    })
  })
})
