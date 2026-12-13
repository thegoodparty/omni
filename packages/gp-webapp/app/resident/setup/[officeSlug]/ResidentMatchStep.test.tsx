import { describe, it, expect, vi, beforeEach } from 'vitest'
import userEvent from '@testing-library/user-event'
import { screen, waitFor } from '@testing-library/react'
import { render } from 'helpers/test-utils/render'
import { api } from 'helpers/test-utils/api-mocking'
import ResidentMatchStep from './ResidentMatchStep'

const { replace } = vi.hoisted(() => ({ replace: vi.fn() }))

vi.mock('next/navigation', () => ({
  useRouter: () => ({ replace }),
}))

const CANDIDATE = {
  personId: '0a0a0a0a-0000-4000-8000-00000000000a',
  firstName: 'Jane',
  lastName: 'Doe',
  age: 41,
  addressLine: '123 Oak St',
}

const VERIFIED = {
  outcome: 'verified',
  residentPersonId: null,
  confirmable: false,
  candidate: CANDIDATE,
  match: {
    nameAgrees: true,
    phoneAgrees: false,
    addressAgrees: true,
    matchedOn: 'name_and_address',
  },
} as const

beforeEach(() => {
  replace.mockReset()
})

const renderStep = () =>
  render(
    <ResidentMatchStep
      officeSlug="eo-city-council"
      officeName="City Council"
    />,
  )

describe('ResidentMatchStep', () => {
  it('shows the one candidate, the plain-language reason and the question', async () => {
    api.mock('POST /v1/resident-join/match', { status: 200, data: VERIFIED })
    renderStep()

    expect(await screen.findByText('Jane Doe')).toBeInTheDocument()
    expect(screen.getByText('123 Oak St, 41')).toBeInTheDocument()
    expect(
      screen.getByText('We matched your name and your address.'),
    ).toBeInTheDocument()
    expect(
      screen.getByRole('heading', { name: 'Is this you?' }),
    ).toBeInTheDocument()
  })

  // Confirming is off until a second channel can corroborate the answer: the
  // name and address compared here are both typed by the resident. The card
  // offers the one safe answer and says why the other is missing, rather than
  // leaving a button that quietly does nothing.
  it('offers only the reject answer and says why, even on a verified match', async () => {
    api.mock('POST /v1/resident-join/match', { status: 200, data: VERIFIED })
    renderStep()
    await screen.findByText('Jane Doe')

    expect(screen.queryByTestId('resident-match-confirm')).toBeNull()
    expect(screen.getByTestId('resident-match-reject')).toBeInTheDocument()
    expect(
      screen.getByText(
        "We can only check this against your name and address, so we can't ask you to confirm it.",
      ),
    ).toBeInTheDocument()
  })

  it('rejects the candidate with no person id and lands on the shell', async () => {
    const user = userEvent.setup()
    api.mock('POST /v1/resident-join/match', { status: 200, data: VERIFIED })
    renderStep()
    await screen.findByText('Jane Doe')
    const writes: unknown[] = []

    api.mock('POST /v1/resident-join/match', ({ body }) => {
      writes.push(body)
      return {
        status: 200,
        data: {
          outcome: 'new',
          residentPersonId: '0c0c0c0c-0000-4000-8000-00000000000c',
          candidate: null,
          match: null,
          confirmable: false,
        },
      }
    })
    await user.click(screen.getByTestId('resident-match-reject'))

    expect(writes).toEqual([
      { officeSlug: 'eo-city-council', decision: 'reject', personId: null },
    ])
    await waitFor(() =>
      expect(replace).toHaveBeenCalledWith('/resident/eo-city-council'),
    )
  })

  // A resident who has already answered, for this office or another one, has
  // no question here: `residentPersonId` is one column on the user. Neither
  // does one nobody was found for: `new` was minted and recorded before the
  // response was sent. `unavailable` is retryable later. None of the three
  // holds the resident on a step with nothing to decide.
  it.each(['settled', 'unavailable', 'new'] as const)(
    'sends a %s answer straight to the shell',
    async (outcome) => {
      api.mock('POST /v1/resident-join/match', {
        status: 200,
        data: {
          outcome,
          residentPersonId:
            outcome === 'new' ? '0c0c0c0c-0000-4000-8000-00000000000c' : null,
          candidate: null,
          match: null,
          confirmable: false,
        },
      })
      renderStep()

      await waitFor(() =>
        expect(replace).toHaveBeenCalledWith('/resident/eo-city-council'),
      )
    },
  )

  it('sends the resident on when the match request itself fails', async () => {
    api.mock('POST /v1/resident-join/match', {
      status: 500,
      data: { message: 'warehouse down' },
    })
    renderStep()

    await waitFor(() =>
      expect(replace).toHaveBeenCalledWith('/resident/eo-city-council'),
    )
  })

  it('keeps the resident on the step when saving an answer fails', async () => {
    const user = userEvent.setup()
    api.mock('POST /v1/resident-join/match', { status: 200, data: VERIFIED })
    renderStep()
    await screen.findByText('Jane Doe')

    api.mock('POST /v1/resident-join/match', {
      status: 500,
      data: { message: 'nope' },
    })
    await user.click(screen.getByTestId('resident-match-reject'))

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'We could not save your answer. Please try again.',
    )
    expect(replace).not.toHaveBeenCalled()
  })

  // `unavailable` on the FIRST read is "retry next visit" and sends them on.
  // The same answer to a decision means the answer itself was not saved, so
  // sending them on would let them believe it was.
  it('keeps the resident on the step when their answer comes back unavailable', async () => {
    const user = userEvent.setup()
    api.mock('POST /v1/resident-join/match', { status: 200, data: VERIFIED })
    renderStep()
    await screen.findByText('Jane Doe')

    api.mock('POST /v1/resident-join/match', {
      status: 200,
      data: {
        outcome: 'unavailable',
        residentPersonId: null,
        candidate: null,
        match: null,
        confirmable: false,
      },
    })
    await user.click(screen.getByTestId('resident-match-reject'))

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'We could not save your answer. Please try again.',
    )
    expect(replace).not.toHaveBeenCalled()
  })

  it('says only the name matched when neither address nor phone agrees', async () => {
    api.mock('POST /v1/resident-join/match', {
      status: 200,
      data: {
        ...VERIFIED,
        outcome: 'needs_confirmation',
        confirmable: false,
        candidate: { ...CANDIDATE, age: null, addressLine: null },
        match: {
          nameAgrees: true,
          phoneAgrees: false,
          addressAgrees: false,
          matchedOn: 'name_only',
        },
      },
    })
    renderStep()

    expect(await screen.findByText('We matched your name.')).toBeInTheDocument()
    // Only "That's not me": a name-only card cannot be confirmed, because the
    // name is the resident's own and anyone could type a stranger's.
    expect(screen.queryByTestId('resident-match-confirm')).toBeNull()
    expect(screen.getByTestId('resident-match-reject')).toBeInTheDocument()
    // A name-only candidate withholds the stranger's street and age, so the
    // card carries nothing but the name.
    expect(screen.queryByText(/123 Oak St/)).not.toBeInTheDocument()
  })

  it('explains an address-and-phone match when both agree', async () => {
    api.mock('POST /v1/resident-join/match', {
      status: 200,
      data: {
        ...VERIFIED,
        match: {
          nameAgrees: true,
          phoneAgrees: true,
          addressAgrees: true,
          matchedOn: 'name_and_phone',
        },
      },
    })
    renderStep()

    expect(
      await screen.findByText(
        'We matched your name, your address and your phone.',
      ),
    ).toBeInTheDocument()
  })

  // A candidate whose first name is one edit away is still offered, and still
  // shows its street and age, so the card must not claim the resident's own
  // name matched. `nameAgrees` is what says which of the two it is.
  it('says a similar name matched when the first name did not', async () => {
    api.mock('POST /v1/resident-join/match', {
      status: 200,
      data: {
        ...VERIFIED,
        match: {
          nameAgrees: false,
          phoneAgrees: false,
          addressAgrees: true,
          matchedOn: 'name_and_address',
        },
      },
    })
    renderStep()

    expect(
      await screen.findByText('We matched a similar name and your address.'),
    ).toBeInTheDocument()
    expect(
      screen.queryByText('We matched your name and your address.'),
    ).toBeNull()
  })

  it('offers a way to skip, pointed at the shell', async () => {
    api.mock('POST /v1/resident-join/match', { status: 200, data: VERIFIED })
    renderStep()

    expect(screen.getByRole('link', { name: 'Skip for now' })).toHaveAttribute(
      'href',
      '/resident/eo-city-council',
    )
  })
})
