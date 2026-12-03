import { describe, it, expect, vi, beforeEach } from 'vitest'
import { screen } from '@testing-library/react'
import { render } from 'helpers/test-utils/render'
import userEvent from '@testing-library/user-event'
import { EVENTS, trackEvent } from 'helpers/analyticsHelper'
import {
  INTERSTITIAL_COPY,
  PITCH_PANEL_COPY,
  PRO_COPY,
} from 'app/dashboard/outreach/v2/gate/gateCopy'
import InterstitialStep from './InterstitialStep'
import { useProUpgradeWizard } from './ProUpgradeWizard'

vi.mock('helpers/analyticsHelper', async (importOriginal) => ({
  ...(await importOriginal<typeof import('helpers/analyticsHelper')>()),
  trackEvent: vi.fn(),
}))

vi.mock('./ProUpgradeWizard', () => ({
  useProUpgradeWizard: vi.fn(),
}))

const planFlag = vi.hoisted(() => ({ enabled: false }))
vi.mock('@shared/experiments/winPerCampaignPricingFlag', () => ({
  useWinPerCampaignPricingFlag: () => ({
    ready: true,
    enabled: planFlag.enabled,
  }),
}))

const mockUseProUpgradeWizard = vi.mocked(useProUpgradeWizard)
const goToNextStep = vi.fn()
const exit = vi.fn()

const setChannel = (channel: 'sms' | 'robocall' | 'door' | 'phone-bank') =>
  mockUseProUpgradeWizard.mockReturnValue({
    currentStep: 'interstitial',
    channel,
    goToStep: vi.fn(),
    goToNextStep,
    goToPreviousStep: vi.fn(),
    exit,
    complete: vi.fn(),
  })

describe('InterstitialStep', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    planFlag.enabled = false
    setChannel('sms')
  })

  it('renders the join title, the texting value card and the verification card', () => {
    render(<InterstitialStep />)

    expect(screen.getByText('Join Pro to send this text')).toBeInTheDocument()
    expect(screen.getByText(PRO_COPY.sms.headline)).toBeInTheDocument()
    PRO_COPY.sms.bullets.forEach((bullet) => {
      expect(screen.getByText(bullet)).toBeInTheDocument()
    })
    expect(screen.getByText(PITCH_PANEL_COPY.verifyTitle)).toBeInTheDocument()
  })

  it('renders the robocall value card and no verification card', () => {
    setChannel('robocall')
    render(<InterstitialStep />)

    expect(
      screen.getByText('Join Pro to send this robocall'),
    ).toBeInTheDocument()
    expect(screen.getByText(PRO_COPY.robocall.headline)).toBeInTheDocument()
    expect(screen.queryByText(PITCH_PANEL_COPY.verifyTitle)).toBeNull()
  })

  it('renders the door-knocking value card', () => {
    setChannel('door')
    render(<InterstitialStep />)

    expect(screen.getByText('Join Pro to start knocking')).toBeInTheDocument()
    expect(screen.getByText(PRO_COPY.door.headline)).toBeInTheDocument()
  })

  it('advances to the next step when the join CTA is clicked', () => {
    render(<InterstitialStep />)

    screen.getByRole('button', { name: INTERSTITIAL_COPY.cta }).click()

    expect(goToNextStep).toHaveBeenCalledTimes(1)
    expect(exit).not.toHaveBeenCalled()
  })

  it('keeps the same join CTA on every channel', () => {
    setChannel('robocall')
    render(<InterstitialStep />)

    expect(
      screen.getByRole('button', { name: INTERSTITIAL_COPY.cta }),
    ).toBeInTheDocument()
  })

  it('calls exit when Maybe later is clicked', () => {
    render(<InterstitialStep />)

    screen.getByRole('button', { name: INTERSTITIAL_COPY.dismiss }).click()

    expect(exit).toHaveBeenCalledTimes(1)
    expect(goToNextStep).not.toHaveBeenCalled()
  })
})

describe('InterstitialStep analytics', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    setChannel('robocall')
  })

  it('reports the view with its channel', () => {
    render(<InterstitialStep />)

    expect(trackEvent).toHaveBeenCalledWith(
      EVENTS.ProUpgrade.Compliance.InterstitialViewed,
      { channel: 'robocall', plan: 'free' },
    )
  })

  it('reports Join Pro and moves on', async () => {
    render(<InterstitialStep />)

    await userEvent.click(
      screen.getByRole('button', { name: INTERSTITIAL_COPY.cta }),
    )

    expect(trackEvent).toHaveBeenCalledWith(
      EVENTS.ProUpgrade.Compliance.InterstitialCompleted,
      { channel: 'robocall', plan: 'free' },
    )
    expect(goToNextStep).toHaveBeenCalled()
  })

  it('reports Maybe later and exits', async () => {
    render(<InterstitialStep />)

    await userEvent.click(
      screen.getByRole('button', { name: INTERSTITIAL_COPY.dismiss }),
    )

    expect(trackEvent).toHaveBeenCalledWith(
      EVENTS.ProUpgrade.Compliance.InterstitialDismissed,
      { channel: 'robocall' },
    )
    expect(exit).toHaveBeenCalled()
  })
})

describe('InterstitialStep with per-campaign pricing on', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    planFlag.enabled = true
    setChannel('robocall')
  })

  it('is the gate dialog: priced Join Pro, See all plans, no Maybe later', () => {
    render(<InterstitialStep />)

    expect(
      screen.getByRole('dialog', { name: 'Join Pro to send this robocall' }),
    ).toBeInTheDocument()
    expect(
      screen.getByRole('button', { name: 'Join Pro for $299' }),
    ).toBeInTheDocument()
    expect(
      screen.getByRole('link', { name: 'See all plans' }),
    ).toBeInTheDocument()
    expect(screen.queryByText(INTERSTITIAL_COPY.dismiss)).toBeNull()
    expect(screen.getByText('Bonus')).toBeInTheDocument()
  })

  it('reports one view, then Join Pro, and moves on', async () => {
    render(<InterstitialStep />)

    expect(trackEvent).toHaveBeenCalledWith(
      EVENTS.ProUpgrade.Compliance.InterstitialViewed,
      { channel: 'robocall', plan: 'free' },
    )
    expect(
      vi
        .mocked(trackEvent)
        .mock.calls.filter(
          ([name]) => name === EVENTS.ProUpgrade.Compliance.InterstitialViewed,
        ),
    ).toHaveLength(1)

    await userEvent.click(
      screen.getByRole('button', { name: 'Join Pro for $299' }),
    )

    expect(trackEvent).toHaveBeenCalledWith(
      EVENTS.ProUpgrade.Compliance.InterstitialCompleted,
      { channel: 'robocall', plan: 'free' },
    )
    expect(goToNextStep).toHaveBeenCalledTimes(1)
  })

  it('reports the X as a dismissal and exits', async () => {
    render(<InterstitialStep />)

    await userEvent.click(screen.getByRole('button', { name: 'Close' }))

    expect(trackEvent).toHaveBeenCalledWith(
      EVENTS.ProUpgrade.Compliance.InterstitialDismissed,
      { channel: 'robocall' },
    )
    expect(exit).toHaveBeenCalledTimes(1)
  })
})
