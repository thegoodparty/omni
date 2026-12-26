import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import userEvent from '@testing-library/user-event'
import { screen, waitFor } from '@testing-library/react'
import type { ResidentFrameOffice } from 'app/join/ResidentFrame'
import { render } from 'helpers/test-utils/render'
import ResidentDone, { shareUrlFor } from './ResidentDone'

const { onShared, pour, createConfetti, reducedMotion } = vi.hoisted(() => ({
  onShared: vi.fn(),
  pour: vi.fn(),
  createConfetti: vi.fn(),
  reducedMotion: { value: false },
}))

let firstName: string | null = 'Jane'
vi.mock('@clerk/nextjs', () => ({
  useUser: () => ({ user: { firstName } }),
}))

// matter-js draws on a canvas jsdom does not have, so the physics and the
// confetti built on it are stubbed: the screen's job is only to pour once,
// and not at all under reduced motion.
vi.mock('matter-js', () => ({ default: {} }))
vi.mock('app/serve/onboarding/warmWelcome/confetti', () => ({
  createConfetti,
}))
vi.mock('app/serve/onboarding/warmWelcome/Reveal', () => ({
  prefersReducedMotion: () => reducedMotion.value,
}))

const OFFICE = {
  officialName: 'Dana Okafor',
  officeName: 'City Council',
  officialAvatarUrl: null,
  place: 'Asheville',
}

const SHARE_URL = `${window.location.origin}/join/eo-city-council?src=share`

const renderDone = (office: ResidentFrameOffice = OFFICE) =>
  render(
    <ResidentDone
      officeSlug="eo-city-council"
      office={office}
      onShared={onShared}
    />,
  )

const setShare = (value: ((data: ShareData) => Promise<void>) | undefined) =>
  Object.defineProperty(navigator, 'share', { value, configurable: true })

const setClipboard = (writeText: (text: string) => Promise<void>) =>
  Object.defineProperty(navigator, 'clipboard', {
    value: { writeText },
    configurable: true,
  })

beforeEach(() => {
  firstName = 'Jane'
  reducedMotion.value = false
  onShared.mockReset()
  pour.mockReset()
  createConfetti.mockReset().mockReturnValue({ pour, destroy: vi.fn() })
  setShare(undefined)
})

afterEach(() => {
  setShare(undefined)
})

describe('shareUrlFor', () => {
  it('points at the office’s join page and marks the link as shared', () => {
    expect(shareUrlFor('https://goodparty.org', 'eo-city-council')).toBe(
      'https://goodparty.org/join/eo-city-council?src=share',
    )
  })
})

describe('ResidentDone', () => {
  it('thanks the resident by first name, with no header or step bar', () => {
    renderDone()

    expect(
      screen.getByRole('heading', { name: 'Thanks for joining, Jane' }),
    ).toBeVisible()
    expect(
      screen.getByText(
        'Thank you for caring about Asheville. I’ll ask for your input about once a month.',
      ),
    ).toBeVisible()
    expect(screen.getByText('Dana Okafor')).toBeVisible()
    expect(screen.queryByTestId('resident-official')).toBeNull()
    expect(screen.queryByRole('progressbar')).toBeNull()
    expect(screen.getByTestId('resident-done-share')).toHaveTextContent(
      'Share with a neighbor',
    )
  })

  it('thanks a resident with no first name on file without one', () => {
    firstName = null
    renderDone({ ...OFFICE, place: null })

    expect(
      screen.getByRole('heading', { name: 'Thanks for joining' }),
    ).toBeVisible()
    expect(
      screen.getByText(/Thank you for caring about our community\./),
    ).toBeVisible()
  })

  it('opens the share sheet with the town in the title', async () => {
    const share = vi.fn().mockResolvedValue(undefined)
    setShare(share)
    const user = userEvent.setup()
    renderDone()

    await user.click(screen.getByTestId('resident-done-share'))

    expect(share).toHaveBeenCalledWith({
      title: 'Help make Asheville a better place to live',
      url: SHARE_URL,
    })
    await waitFor(() => expect(onShared).toHaveBeenCalledWith('share'))
  })

  it('names the official in the share title when no town is on file', async () => {
    const share = vi.fn().mockResolvedValue(undefined)
    setShare(share)
    const user = userEvent.setup()
    renderDone({ ...OFFICE, place: null })

    await user.click(screen.getByTestId('resident-done-share'))

    expect(share).toHaveBeenCalledWith({
      title: 'Get updates from Dana Okafor',
      url: SHARE_URL,
    })
  })

  it('says nothing and records nothing when the share sheet is closed', async () => {
    setShare(vi.fn().mockRejectedValue(new Error('AbortError')))
    const user = userEvent.setup()
    renderDone()

    await user.click(screen.getByTestId('resident-done-share'))

    expect(onShared).not.toHaveBeenCalled()
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('copies the link where there is no share sheet', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined)
    // userEvent.setup() puts its own clipboard on navigator, so ours goes after.
    const user = userEvent.setup()
    setClipboard(writeText)
    renderDone()

    await user.click(screen.getByTestId('resident-done-share'))

    expect(writeText).toHaveBeenCalledWith(SHARE_URL)
    expect(
      await screen.findByText('Link copied. Paste it anywhere to share.'),
    ).toBeVisible()
    expect(onShared).toHaveBeenCalledWith('copy')
  })

  it('shows the link to share by hand when copying fails', async () => {
    const user = userEvent.setup()
    setClipboard(vi.fn().mockRejectedValue(new Error('denied')))
    renderDone()

    await user.click(screen.getByTestId('resident-done-share'))

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'We couldn’t copy the link. Share /join/eo-city-council?src=share instead.',
    )
    expect(onShared).not.toHaveBeenCalled()
  })

  it('pours the confetti once', async () => {
    renderDone()

    await waitFor(() => expect(pour).toHaveBeenCalledOnce())
  })

  it('pours no confetti under reduced motion', async () => {
    reducedMotion.value = true
    renderDone()

    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(createConfetti).not.toHaveBeenCalled()
  })
})
