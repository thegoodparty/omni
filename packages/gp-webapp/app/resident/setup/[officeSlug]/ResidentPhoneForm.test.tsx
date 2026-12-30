import { describe, it, expect, vi, beforeEach } from 'vitest'
import userEvent from '@testing-library/user-event'
import { screen, waitFor } from '@testing-library/react'
import { render } from 'helpers/test-utils/render'
import { api } from 'helpers/test-utils/api-mocking'
import ResidentPhoneForm from './ResidentPhoneForm'

const {
  onVerified,
  createPhoneNumber,
  prepareVerification,
  attemptVerification,
  destroy,
  update,
} = vi.hoisted(() => ({
  onVerified: vi.fn(),
  createPhoneNumber: vi.fn(),
  prepareVerification: vi.fn(),
  attemptVerification: vi.fn(),
  destroy: vi.fn(),
  update: vi.fn(),
}))

const mockUseUser = vi.fn()
const mockUseReverification = vi.fn()

// Clerk's reverification hook is a pass-through here: the real one opens a
// step-up modal only when Clerk answers a sensitive call with a reverification
// error, which never happens against the mocked user below. The spy proves the
// two sensitive calls are wrapped at all, which is what makes that modal
// reachable for a real resident whose sign-in has gone stale.
vi.mock('@clerk/nextjs', () => ({
  useUser: () => mockUseUser(),
  useReverification: <F,>(fetcher: F): F => {
    mockUseReverification(fetcher)
    return fetcher
  },
}))

// The number Clerk holds for this account: a phone resource the step creates
// (or reuses) and then verifies, which is the whole Clerk half of the flow.
const phoneResource = (phoneNumber: string, id = 'phone_1') => ({
  id,
  phoneNumber,
  prepareVerification,
  attemptVerification,
  destroy,
})

let existingPhoneNumbers: ReturnType<typeof phoneResource>[] = []

const signedIn = () => ({
  isLoaded: true,
  isSignedIn: true,
  user: {
    phoneNumbers: existingPhoneNumbers,
    createPhoneNumber,
    update,
  },
})

beforeEach(() => {
  onVerified.mockReset()
  existingPhoneNumbers = []
  createPhoneNumber
    .mockReset()
    .mockImplementation(async ({ phoneNumber }: { phoneNumber: string }) =>
      phoneResource(phoneNumber),
    )
  prepareVerification
    .mockReset()
    .mockResolvedValue(phoneResource('+15551234567'))
  attemptVerification
    .mockReset()
    .mockResolvedValue({ id: 'phone_1', phoneNumber: '+15551234567' })
  destroy.mockReset().mockResolvedValue(undefined)
  update.mockReset().mockResolvedValue(undefined)
  mockUseUser.mockReset().mockImplementation(() => signedIn())
  mockUseReverification.mockReset()
  api.mock('POST /v1/resident-join/phone', {
    status: 200,
    data: {
      phone: { number: '+15551234567', verifiedAt: new Date() },
    },
  })
})

const renderForm = () =>
  render(
    <ResidentPhoneForm
      officeSlug="eo-city-council"
      officeName="City Council"
      onVerified={onVerified}
    />,
  )

const sendCode = async (user: ReturnType<typeof userEvent.setup>) => {
  await user.type(screen.getByPlaceholderText('(555) 555-0100'), '5551234567')
  await user.click(screen.getByTestId('resident-phone-send'))
  await waitFor(() =>
    expect(screen.getByTestId('resident-phone-otp-input')).toBeInTheDocument(),
  )
}

describe('ResidentPhoneForm', () => {
  // Adding a number and setting it primary are Clerk sensitive actions: a
  // resident whose last sign-in is older than the reverification window gets a
  // session_reverification_required answer, and only a fetcher wrapped in the
  // hook opens the step-up modal and retries. Unwrapped, the resident sees
  // Clerk's raw error and never reaches the code step.
  it('wraps both sensitive Clerk calls in reverification', async () => {
    const user = userEvent.setup()
    renderForm()

    await sendCode(user)

    // The hook is called on every render, so the assertion is that it is
    // wired at all: without either wrapper the sensitive call would be bare.
    expect(mockUseReverification).toHaveBeenCalled()
    expect(
      mockUseReverification.mock.calls.map(([fetcher]) => typeof fetcher),
    ).toEqual(expect.arrayContaining(['function', 'function']))
  })

  // The reverification modal was cancelled, Clerk refused the step-up, or the
  // send failed: the step says so with a way to try again, and stays on the
  // number rather than moving to a code step nobody sent.
  it('offers a retry and stays put when the code cannot be sent', async () => {
    const user = userEvent.setup()
    createPhoneNumber.mockRejectedValueOnce({
      code: 'reverification_cancelled',
    })
    renderForm()

    await user.type(screen.getByPlaceholderText('(555) 555-0100'), '5551234567')
    await user.click(screen.getByTestId('resident-phone-send'))

    expect(
      await screen.findByTestId('resident-phone-send-failed'),
    ).toHaveTextContent(
      'Couldn’t send the code. Check your connection and try again.',
    )
    expect(screen.queryByTestId('resident-phone-otp-input')).toBeNull()

    await user.click(screen.getByRole('button', { name: 'Try again' }))

    await waitFor(() =>
      expect(
        screen.getByTestId('resident-phone-otp-input'),
      ).toBeInTheDocument(),
    )
  })

  // Clerk's own words would name a column; a resident can fix this by signing
  // in to the account that has the number, or by using another one.
  it('says the number is on another account, with a way to sign in', async () => {
    const user = userEvent.setup()
    createPhoneNumber.mockRejectedValue({
      errors: [{ code: 'form_identifier_exists' }],
    })
    renderForm()

    await user.type(screen.getByPlaceholderText('(555) 555-0100'), '5551234567')
    await user.click(screen.getByTestId('resident-phone-send'))

    const message = await screen.findByTestId('resident-phone-in-use')
    expect(message).toHaveTextContent(
      'This number is on another GoodParty account. Sign in or use a different number.',
    )
    expect(screen.getByRole('link', { name: 'Sign in' })).toHaveAttribute(
      'href',
      '/login',
    )
  })

  it('asks the question and sends the code in E.164', async () => {
    const user = userEvent.setup()
    renderForm()

    expect(
      screen.getByRole('heading', { name: 'What’s your mobile number?' }),
    ).toBeInTheDocument()
    expect(
      screen.getByText('We’ll text you a code to confirm it’s yours.'),
    ).toBeInTheDocument()

    await sendCode(user)

    expect(createPhoneNumber).toHaveBeenCalledWith({
      phoneNumber: '+15551234567',
    })
    expect(prepareVerification).toHaveBeenCalledTimes(1)
  })

  it('asks for a full number instead of sending a short one', async () => {
    const user = userEvent.setup()
    renderForm()

    expect(screen.getByTestId('resident-phone-send')).toBeDisabled()

    await user.type(screen.getByPlaceholderText('(555) 555-0100'), '555123')
    await user.click(screen.getByTestId('resident-phone-send'))

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Enter a 10-digit mobile number, like (555) 555-0100.',
    )
    expect(createPhoneNumber).not.toHaveBeenCalled()
  })

  it('verifies the code with Clerk, records the number, and advances', async () => {
    const user = userEvent.setup()
    const bodies: unknown[] = []
    api.mock('POST /v1/resident-join/phone', ({ body }) => {
      bodies.push(body)
      return {
        status: 200,
        data: {
          phone: {
            number: '+15551234567',
            verifiedAt: new Date(),
          },
        },
      }
    })
    renderForm()
    await sendCode(user)

    expect(screen.getByTestId('resident-phone-verify')).toBeDisabled()
    await user.type(screen.getByTestId('resident-phone-otp-input'), '123456')
    expect(screen.getByTestId('resident-phone-verify')).toBeEnabled()
    await user.click(screen.getByTestId('resident-phone-verify'))

    await waitFor(() => expect(onVerified).toHaveBeenCalledTimes(1))
    expect(attemptVerification).toHaveBeenCalledWith({ code: '123456' })
    expect(update).toHaveBeenCalledWith({ primaryPhoneNumberId: 'phone_1' })
    expect(bodies).toEqual([{ officeSlug: 'eo-city-council' }])
  })

  // A number already on the account from an abandoned attempt is the same
  // number again, and Clerk refuses a second copy of one it already holds.
  it('reuses a matching phone number already on the Clerk account', async () => {
    const user = userEvent.setup()
    existingPhoneNumbers = [phoneResource('+15551234567')]
    renderForm()

    await sendCode(user)

    expect(createPhoneNumber).not.toHaveBeenCalled()
    expect(prepareVerification).toHaveBeenCalledTimes(1)
  })

  it('says the code is wrong in its own words and stays on the code step', async () => {
    const user = userEvent.setup()
    attemptVerification.mockRejectedValue({
      errors: [{ code: 'form_code_incorrect', longMessage: 'Incorrect code' }],
    })
    renderForm()
    await sendCode(user)

    await user.type(screen.getByTestId('resident-phone-otp-input'), '123456')
    await user.click(screen.getByTestId('resident-phone-verify'))

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'That code isn’t right. Check the text and try again.',
    )
    expect(update).not.toHaveBeenCalled()
    expect(onVerified).not.toHaveBeenCalled()
  })

  it('falls back to its own message when Clerk gives none for a bad code', async () => {
    const user = userEvent.setup()
    attemptVerification.mockRejectedValue(new Error(''))
    renderForm()
    await sendCode(user)

    await user.type(screen.getByTestId('resident-phone-otp-input'), '123456')
    await user.click(screen.getByTestId('resident-phone-verify'))

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'We couldn’t check that code. Try again.',
    )
    expect(onVerified).not.toHaveBeenCalled()
  })

  it('says so and stays put when the number cannot be recorded', async () => {
    const user = userEvent.setup()
    api.mock('POST /v1/resident-join/phone', { status: 500, data: {} })
    renderForm()
    await sendCode(user)

    await user.type(screen.getByTestId('resident-phone-otp-input'), '123456')
    await user.click(screen.getByTestId('resident-phone-verify'))

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'We couldn’t save your number. Try again.',
    )
    expect(onVerified).not.toHaveBeenCalled()
  })

  // A retry after the record failed must not verify the same number twice in
  // Clerk: the code is spent, and the number is already verified there.
  it('retries only the record when the number was already verified', async () => {
    const user = userEvent.setup()
    api.mock('POST /v1/resident-join/phone', { status: 500, data: {} })
    renderForm()
    await sendCode(user)

    await user.type(screen.getByTestId('resident-phone-otp-input'), '123456')
    await user.click(screen.getByTestId('resident-phone-verify'))
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'We couldn’t save your number. Try again.',
    )

    api.mock('POST /v1/resident-join/phone', {
      status: 200,
      data: {
        phone: { number: '+15551234567', verifiedAt: new Date() },
      },
    })
    await user.click(screen.getByTestId('resident-phone-verify'))

    await waitFor(() => expect(onVerified).toHaveBeenCalledTimes(1))
    expect(attemptVerification).toHaveBeenCalledTimes(1)
  })

  it('goes back to the number and drops the pending one', async () => {
    const user = userEvent.setup()
    renderForm()
    await sendCode(user)

    await user.click(screen.getByTestId('resident-phone-back'))

    await waitFor(() =>
      expect(screen.getByTestId('resident-phone-form')).toBeInTheDocument(),
    )
    expect(destroy).toHaveBeenCalledTimes(1)
  })
})
