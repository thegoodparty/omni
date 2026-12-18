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
  firstName: 'Jane',
  lastName: 'Doe',
  age: null,
  addressLine: null,
}

const VERIFIED = {
  outcome: 'verified',
  residentPersonId: null,
  confirmable: false,
  candidate: CANDIDATE,
  match: null,
} as const

const CONFIRMABLE = {
  ...VERIFIED,
  confirmable: true,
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
  it('shows the one candidate and the question, with no street or match facts', async () => {
    api.mock('POST /v1/resident-join/match', { status: 200, data: VERIFIED })
    renderStep()

    expect(await screen.findByText('Jane Doe')).toBeInTheDocument()
    expect(
      screen.getByRole('heading', { name: 'Is this you?' }),
    ).toBeInTheDocument()
    // The API withholds the street and the fact flags, so the card carries only
    // the name we think they are.
    expect(screen.queryByText(/123 Oak St/)).not.toBeInTheDocument()
    expect(screen.queryByText(/We matched/)).not.toBeInTheDocument()
  })

  // Confirming needs a second channel to corroborate the answer, and the API
  // marks a candidate confirmable only when the resident's verified phone
  // agrees with the phone on file for that person. Without it the card offers
  // the one safe answer and says why the other is missing, rather than leaving
  // a button that quietly does nothing.
  it('offers only the reject answer and says why when the match is not confirmable', async () => {
    api.mock('POST /v1/resident-join/match', { status: 200, data: VERIFIED })
    renderStep()
    await screen.findByText('Jane Doe')

    expect(screen.queryByTestId('resident-match-confirm')).toBeNull()
    expect(screen.getByTestId('resident-match-reject')).toBeInTheDocument()
    expect(
      screen.getByText(
        "We couldn't match the phone you verified to this person, so we can't ask you to confirm it.",
      ),
    ).toBeInTheDocument()
  })

  it('confirms a confirmable candidate and lands on the shell', async () => {
    const user = userEvent.setup()
    api.mock('POST /v1/resident-join/match', { status: 200, data: CONFIRMABLE })
    renderStep()
    await screen.findByText('Jane Doe')
    const writes: unknown[] = []

    api.mock('POST /v1/resident-join/match', ({ body }) => {
      writes.push(body)
      return {
        status: 200,
        data: {
          outcome: 'new',
          residentPersonId: '0a0a0a0a-0000-4000-8000-00000000000a',
          candidate: null,
          match: null,
          confirmable: false,
        },
      }
    })
    const confirm = screen.getByTestId('resident-match-confirm')
    expect(confirm).toBeEnabled()
    await user.click(confirm)

    expect(writes).toEqual([
      { officeSlug: 'eo-city-council', decision: 'confirm' },
    ])
    await waitFor(() =>
      expect(replace).toHaveBeenCalledWith('/resident/eo-city-council'),
    )
  })

  it('keeps the resident on the step when a confirm comes back unavailable', async () => {
    const user = userEvent.setup()
    api.mock('POST /v1/resident-join/match', { status: 200, data: CONFIRMABLE })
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
    await user.click(screen.getByTestId('resident-match-confirm'))

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'We could not save your answer. Please try again.',
    )
    expect(replace).not.toHaveBeenCalled()
  })

  it('rejects the candidate and lands on the shell', async () => {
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
          residentPersonId: '0a0a0a0a-0000-4000-8000-00000000000a',
          candidate: null,
          match: null,
          confirmable: false,
        },
      }
    })
    await user.click(screen.getByTestId('resident-match-reject'))

    expect(writes).toEqual([
      { officeSlug: 'eo-city-council', decision: 'reject' },
    ])
    await waitFor(() =>
      expect(replace).toHaveBeenCalledWith('/resident/eo-city-council'),
    )
  })

  // A resident who has already answered, for this office or another one, has
  // no question here: `residentPersonId` is one column on the user. Neither
  // does one nobody was found for: `new` has no question left. `unavailable` is
  // retryable later. None of the three holds the resident on a step with
  // nothing to decide.
  it.each(['settled', 'unavailable', 'new'] as const)(
    'sends a %s answer straight to the shell',
    async (outcome) => {
      api.mock('POST /v1/resident-join/match', {
        status: 200,
        data: {
          outcome,
          residentPersonId: null,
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

  // A weaker candidate is still a question the resident answers, and the card
  // asks it the same way: name and "That's not me", never a confirm.
  it('offers only the reject answer on a needs_confirmation candidate', async () => {
    api.mock('POST /v1/resident-join/match', {
      status: 200,
      data: { ...VERIFIED, outcome: 'needs_confirmation' },
    })
    renderStep()

    expect(await screen.findByText('Jane Doe')).toBeInTheDocument()
    expect(screen.queryByTestId('resident-match-confirm')).toBeNull()
    expect(screen.getByTestId('resident-match-reject')).toBeInTheDocument()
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
