import { describe, it, expect, vi, beforeEach } from 'vitest'
import userEvent from '@testing-library/user-event'
import { screen } from '@testing-library/react'
import { render } from 'helpers/test-utils/render'
import JoinForm from './JoinForm'

const {
  create,
  authenticateWithRedirect,
  prepareEmailAddressVerification,
  attemptEmailAddressVerification,
  setActive,
  onSignedIn,
} = vi.hoisted(() => ({
  create: vi.fn(),
  authenticateWithRedirect: vi.fn(),
  prepareEmailAddressVerification: vi.fn(),
  attemptEmailAddressVerification: vi.fn(),
  setActive: vi.fn(),
  onSignedIn: vi.fn(),
}))

vi.mock('@clerk/nextjs/legacy', () => ({
  useSignUp: () => ({
    isLoaded: true,
    setActive,
    signUp: {
      create,
      authenticateWithRedirect,
      prepareEmailAddressVerification,
      attemptEmailAddressVerification,
    },
  }),
}))

const fillRequiredFields = async (user: ReturnType<typeof userEvent.setup>) => {
  await user.type(screen.getByPlaceholderText('First Name'), 'Ada')
  await user.type(screen.getByPlaceholderText('Last Name'), 'Lovelace')
  await user.type(screen.getByPlaceholderText('Email'), 'ada@goodparty.org')
  await user.type(
    screen.getByPlaceholderText('Create Password'),
    'hunter2hunter2',
  )
  await user.click(screen.getByTestId('join-terms'))
}

beforeEach(() => {
  create.mockReset().mockResolvedValue({ status: 'missing_requirements' })
  authenticateWithRedirect.mockReset().mockResolvedValue(undefined)
  prepareEmailAddressVerification.mockReset().mockResolvedValue(undefined)
  attemptEmailAddressVerification.mockReset()
  setActive.mockReset()
  onSignedIn.mockReset()
})

const BACK = '/join/eo-abc'

describe('JoinForm', () => {
  it('sends an email sign-up back to this office once the code verifies', async () => {
    const user = userEvent.setup()
    render(
      <JoinForm
        officeSlug="eo-abc"
        officeName="City Council"
        onSignedIn={onSignedIn}
      />,
    )

    await fillRequiredFields(user)
    await user.click(screen.getByTestId('join-submit'))
    expect(onSignedIn).not.toHaveBeenCalled()

    attemptEmailAddressVerification.mockResolvedValue({
      status: 'complete',
      createdSessionId: 'sess_1',
    })
    await user.type(screen.getByTestId('join-otp-input'), '123456')
    await user.click(screen.getByTestId('join-verify-submit'))

    expect(setActive).toHaveBeenCalledWith({ session: 'sess_1' })
    expect(onSignedIn).toHaveBeenCalledOnce()
  })

  it('sends Google straight to this office, never to a bare dashboard', async () => {
    const user = userEvent.setup()
    render(
      <JoinForm
        officeSlug="eo-abc"
        officeName="City Council"
        onSignedIn={onSignedIn}
      />,
    )

    await user.click(screen.getByTestId('join-google'))

    expect(authenticateWithRedirect).toHaveBeenCalledWith({
      strategy: 'oauth_google',
      redirectUrl: '/join/eo-abc/sso-callback',
      redirectUrlComplete: BACK,
    })
  })

  it('sends an account that completes outright to this office', async () => {
    create.mockResolvedValue({ status: 'complete', createdSessionId: 'sess_2' })
    const user = userEvent.setup()
    render(
      <JoinForm
        officeSlug="eo-abc"
        officeName="City Council"
        onSignedIn={onSignedIn}
      />,
    )

    await fillRequiredFields(user)
    await user.click(screen.getByTestId('join-submit'))

    expect(setActive).toHaveBeenCalledWith({ session: 'sess_2' })
    expect(onSignedIn).toHaveBeenCalledOnce()
  })

  it('offers log in, pointed at this office, when the email already has an account', async () => {
    create.mockRejectedValue({
      errors: [{ code: 'form_identifier_exists', message: 'exists' }],
    })
    const user = userEvent.setup()
    render(
      <JoinForm
        officeSlug="eo-abc"
        officeName="City Council"
        onSignedIn={onSignedIn}
      />,
    )

    await fillRequiredFields(user)
    await user.click(screen.getByTestId('join-submit'))

    const login = screen.getByRole('link', { name: 'Log in instead' })
    expect(login).toHaveAttribute(
      'href',
      `/login?redirect_url=${encodeURIComponent(BACK)}`,
    )
  })
})
