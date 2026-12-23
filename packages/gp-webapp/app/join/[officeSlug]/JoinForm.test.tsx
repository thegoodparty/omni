import { describe, it, expect, vi, beforeEach } from 'vitest'
import userEvent from '@testing-library/user-event'
import { act, screen } from '@testing-library/react'
import { render } from 'helpers/test-utils/render'
import { RESIDENT_CONSENT_VERSION } from 'app/resident/setup/consentCopy'
import JoinForm from './JoinForm'

const {
  create,
  authenticateWithRedirect,
  prepareEmailAddressVerification,
  attemptEmailAddressVerification,
  setActive,
  onSignedIn,
  onBack,
} = vi.hoisted(() => ({
  create: vi.fn(),
  authenticateWithRedirect: vi.fn(),
  prepareEmailAddressVerification: vi.fn(),
  attemptEmailAddressVerification: vi.fn(),
  setActive: vi.fn(),
  onSignedIn: vi.fn(),
  onBack: vi.fn(),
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

const OFFICE = {
  officialName: 'Dana Okafor',
  officeName: 'City Council',
  officialAvatarUrl: null,
}

const fillRequiredFields = async (user: ReturnType<typeof userEvent.setup>) => {
  await user.type(screen.getByLabelText('First name'), 'Ada')
  await user.type(screen.getByLabelText('Last name'), 'Lovelace')
  await user.type(screen.getByLabelText('Email'), 'ada@goodparty.org')
  await user.click(screen.getByTestId('join-terms'))
}

const renderForm = () =>
  render(
    <JoinForm
      officeSlug="eo-abc"
      office={OFFICE}
      onBack={onBack}
      onSignedIn={onSignedIn}
    />,
  )

beforeEach(() => {
  create.mockReset().mockResolvedValue({ status: 'missing_requirements' })
  authenticateWithRedirect.mockReset().mockResolvedValue(undefined)
  prepareEmailAddressVerification.mockReset().mockResolvedValue(undefined)
  attemptEmailAddressVerification.mockReset()
  setActive.mockReset()
  onSignedIn.mockReset()
  onBack.mockReset()
})

const BACK = '/join/eo-abc'

describe('JoinForm', () => {
  it('asks for no password and sends a hidden one Clerk requires', async () => {
    const user = userEvent.setup()
    renderForm()

    expect(screen.queryByLabelText(/password/i)).toBeNull()
    await fillRequiredFields(user)
    await user.click(screen.getByTestId('join-submit'))

    const sent = create.mock.calls[0]?.[0] as { password: string }
    expect(sent.password.length).toBeGreaterThan(30)
    expect(create).toHaveBeenCalledWith(
      expect.objectContaining({
        emailAddress: 'ada@goodparty.org',
        firstName: 'Ada',
        lastName: 'Lovelace',
        legalAccepted: true,
      }),
    )
  })

  it('names the official in the consent line', () => {
    renderForm()

    expect(
      screen.getByText(/I agree to get texts from Dana Okafor/),
    ).toBeVisible()
  })

  it('says which field is missing and sends nothing', async () => {
    const user = userEvent.setup()
    renderForm()

    await user.click(screen.getByTestId('join-submit'))

    expect(screen.getByText('Enter your first name.')).toBeVisible()
    expect(screen.getByText('Enter your last name.')).toBeVisible()
    expect(screen.getByText('Enter a valid email.')).toBeVisible()
    expect(screen.getByText('Check the box to join.')).toBeVisible()
    expect(create).not.toHaveBeenCalled()
  })

  it('moves to its own code screen and joins with the consent version once the code verifies', async () => {
    const user = userEvent.setup()
    renderForm()

    await fillRequiredFields(user)
    await user.click(screen.getByTestId('join-submit'))
    expect(
      screen.getByRole('heading', { name: 'What code did we email you?' }),
    ).toBeVisible()
    expect(screen.getByText('ada@goodparty.org')).toBeVisible()
    expect(onSignedIn).not.toHaveBeenCalled()

    attemptEmailAddressVerification.mockResolvedValue({
      status: 'complete',
      createdSessionId: 'sess_1',
    })
    await user.type(screen.getByTestId('join-otp-input'), '123456')
    await user.click(screen.getByTestId('join-verify-submit'))

    expect(setActive).toHaveBeenCalledWith({ session: 'sess_1' })
    expect(onSignedIn).toHaveBeenCalledWith(RESIDENT_CONSENT_VERSION)
  })

  it.each([
    [
      'form_code_incorrect',
      'That code isn’t right. Check the email and try again.',
    ],
    ['verification_expired', 'That code has expired. Send a new one.'],
  ])('explains a %s code in plain words', async (code, message) => {
    attemptEmailAddressVerification.mockRejectedValue({ errors: [{ code }] })
    const user = userEvent.setup()
    renderForm()

    await fillRequiredFields(user)
    await user.click(screen.getByTestId('join-submit'))
    await user.type(screen.getByTestId('join-otp-input'), '123456')
    await user.click(screen.getByTestId('join-verify-submit'))

    expect(await screen.findByText(message)).toBeVisible()
    expect(onSignedIn).not.toHaveBeenCalled()
  })

  it('waits 30 seconds before offering a new code', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    try {
      const user = userEvent.setup({
        advanceTimers: vi.advanceTimersByTime.bind(vi),
      })
      renderForm()

      await fillRequiredFields(user)
      await user.click(screen.getByTestId('join-submit'))
      expect(screen.getByTestId('join-resend-wait')).toHaveTextContent(
        'Resend code in 0:30',
      )

      for (let i = 0; i < 30; i++) {
        await act(async () => {
          vi.advanceTimersByTime(1000)
        })
      }
      await user.click(screen.getByTestId('join-resend'))

      expect(prepareEmailAddressVerification).toHaveBeenCalledTimes(2)
    } finally {
      vi.useRealTimers()
    }
  })

  it('goes back to the form, with what was typed, to change the email', async () => {
    const user = userEvent.setup()
    renderForm()

    await fillRequiredFields(user)
    await user.click(screen.getByTestId('join-submit'))
    await user.click(screen.getByTestId('join-change-email'))

    expect(screen.getByLabelText('Email')).toHaveValue('ada@goodparty.org')
    expect(screen.getByLabelText('First name')).toHaveValue('Ada')
  })

  it('hides Back while the sign-up is in flight', async () => {
    let finish: (value: unknown) => void = () => undefined
    create.mockReturnValue(new Promise((resolve) => (finish = resolve)))
    const user = userEvent.setup()
    renderForm()

    await fillRequiredFields(user)
    expect(screen.getByTestId('resident-back')).toBeVisible()
    await user.click(screen.getByTestId('join-submit'))

    expect(screen.queryByTestId('resident-back')).toBeNull()
    await act(async () => finish({ status: 'missing_requirements' }))
  })

  it('sends Google straight to this office, never to a bare dashboard', async () => {
    const user = userEvent.setup()
    renderForm()

    await user.click(screen.getByTestId('join-google'))

    expect(authenticateWithRedirect).toHaveBeenCalledWith({
      strategy: 'oauth_google',
      redirectUrl: '/join/eo-abc/sso-callback',
      redirectUrlComplete: BACK,
    })
  })

  it('joins an account that completes outright, with the consent version', async () => {
    create.mockResolvedValue({ status: 'complete', createdSessionId: 'sess_2' })
    const user = userEvent.setup()
    renderForm()

    await fillRequiredFields(user)
    await user.click(screen.getByTestId('join-submit'))

    expect(setActive).toHaveBeenCalledWith({ session: 'sess_2' })
    expect(onSignedIn).toHaveBeenCalledWith(RESIDENT_CONSENT_VERSION)
  })

  it('offers sign in, pointed at this office, when the email already has an account', async () => {
    create.mockRejectedValue({
      errors: [{ code: 'form_identifier_exists', message: 'exists' }],
    })
    const user = userEvent.setup()
    renderForm()

    await fillRequiredFields(user)
    await user.click(screen.getByTestId('join-submit'))

    const signIn = screen.getByRole('link', { name: 'Sign in instead' })
    expect(signIn).toHaveAttribute(
      'href',
      `/login?redirect_url=${encodeURIComponent(BACK)}`,
    )
  })
})
