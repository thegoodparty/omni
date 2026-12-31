import { describe, it, expect, vi, beforeEach } from 'vitest'
import userEvent from '@testing-library/user-event'
import { screen, waitFor } from '@testing-library/react'
import type { ResidentMatchResponse } from '@goodparty_org/contracts'
import { render } from 'helpers/test-utils/render'
import { api } from 'helpers/test-utils/api-mocking'
import ResidentMatchStep from './ResidentMatchStep'

const { onDone, onBack } = vi.hoisted(() => ({
  onDone: vi.fn(),
  onBack: vi.fn(),
}))

const OFFICE = {
  officialName: 'Dana Okafor',
  officeName: 'City Council',
  officialAvatarUrl: null,
  place: 'Fayetteville',
}

const CANDIDATE = {
  firstName: 'Jane',
  lastName: 'Doe',
  age: null,
  addressLine: null,
}

const NOT_CONFIRMABLE = {
  outcome: 'verified',
  residentPersonId: null,
  confirmable: false,
  candidate: CANDIDATE,
  match: null,
} as const

const CONFIRMABLE = { ...NOT_CONFIRMABLE, confirmable: true } as const

const answered = (
  outcome: ResidentMatchResponse['outcome'],
): ResidentMatchResponse => ({
  outcome,
  residentPersonId:
    outcome === 'unavailable' ? null : '0a0a0a0a-0000-4000-8000-00000000000a',
  candidate: null,
  match: null,
  confirmable: false,
})

beforeEach(() => {
  onDone.mockReset()
  onBack.mockReset()
})

const renderStep = (addressLine: string | null = '12 Elm St') =>
  render(
    <ResidentMatchStep
      officeSlug="eo-city-council"
      office={OFFICE}
      step={4}
      addressLine={addressLine}
      onBack={onBack}
      onDone={onDone}
    />,
  )

describe('ResidentMatchStep', () => {
  // The card shows the name and the street the resident typed; the API
  // withholds the voter file's own street and the fact flags.
  it('asks about a confirmable candidate with the name and the typed street', async () => {
    api.mock('POST /v1/resident-join/match', { status: 200, data: CONFIRMABLE })
    renderStep()

    expect(await screen.findByText('Jane Doe')).toBeInTheDocument()
    expect(screen.getByText('12 Elm St')).toBeInTheDocument()
    expect(
      screen.getByRole('heading', { name: 'Is this you?' }),
    ).toBeInTheDocument()
    expect(
      screen.getByText(
        'We found this name at your address in public records. If it isn’t you, that’s fine.',
      ),
    ).toBeInTheDocument()
    expect(screen.getByTestId('resident-match-confirm')).toBeEnabled()
    expect(screen.getByTestId('resident-match-reject')).toBeEnabled()
    expect(screen.queryByRole('link', { name: 'Skip for now' })).toBeNull()
    // The answers sit in the bottom bar, and this is the last of four steps.
    const bar = screen.getByTestId('resident-bottom-bar')
    expect(bar).toContainElement(screen.getByTestId('resident-match-confirm'))
    expect(bar).toContainElement(screen.getByTestId('resident-match-reject'))
    expect(
      screen.getByRole('progressbar', { name: 'Progress' }),
    ).toHaveAttribute('aria-valuetext', 'Step 4 of 4')
  })

  it('shows only the name when no typed address came along', async () => {
    api.mock('POST /v1/resident-join/match', { status: 200, data: CONFIRMABLE })
    renderStep(null)

    expect(await screen.findByTestId('resident-match-card')).toHaveTextContent(
      /^Jane Doe$/,
    )
  })

  it('offers no answers while the lookup runs, and goes back on Back', async () => {
    const user = userEvent.setup()
    api.mock('POST /v1/resident-join/match', { status: 200, data: CONFIRMABLE })
    renderStep()

    expect(screen.getByText('Looking you up…')).toBeInTheDocument()
    expect(screen.queryByTestId('resident-match-confirm')).toBeNull()
    await screen.findByText('Jane Doe')

    await user.click(screen.getByTestId('resident-back'))

    expect(onBack).toHaveBeenCalledOnce()
  })

  // The resident's word alone is not evidence, and the person id is
  // write-once: a "yes" we cannot confirm records nobody.
  it('shows a candidate it cannot confirm, and a yes writes nothing', async () => {
    const user = userEvent.setup()
    const writes: unknown[] = []
    api.mock('POST /v1/resident-join/match', ({ body }) => {
      writes.push(body)
      return { status: 200, data: NOT_CONFIRMABLE }
    })
    renderStep()
    await screen.findByText('Jane Doe')

    await user.click(screen.getByTestId('resident-match-confirm'))

    expect(onDone).toHaveBeenCalledWith('unconfirmed')
    expect(writes).toEqual([{ officeSlug: 'eo-city-council' }])
  })

  it('records "That’s not me" on a candidate it cannot confirm', async () => {
    const user = userEvent.setup()
    api.mock('POST /v1/resident-join/match', {
      status: 200,
      data: NOT_CONFIRMABLE,
    })
    renderStep()
    await screen.findByText('Jane Doe')
    const writes: unknown[] = []
    api.mock('POST /v1/resident-join/match', ({ body }) => {
      writes.push(body)
      return { status: 200, data: answered('new') }
    })

    await user.click(screen.getByTestId('resident-match-reject'))

    expect(writes).toEqual([
      { officeSlug: 'eo-city-council', decision: 'reject' },
    ])
    await waitFor(() => expect(onDone).toHaveBeenCalledWith('reject'))
  })

  it.each(['settled', 'new', 'unavailable'] as const)(
    'moves on from a %s answer without asking',
    async (outcome) => {
      api.mock('POST /v1/resident-join/match', {
        status: 200,
        data: answered(outcome),
      })
      renderStep()

      await waitFor(() => expect(onDone).toHaveBeenCalledWith(null))
    },
  )

  it('moves on when the match request itself fails', async () => {
    api.mock('POST /v1/resident-join/match', { status: 500, data: {} as never })
    renderStep()

    await waitFor(() => expect(onDone).toHaveBeenCalledWith(null))
  })

  it.each(['confirm', 'reject'] as const)(
    'sends the %s answer and moves on',
    async (decision) => {
      const user = userEvent.setup()
      api.mock('POST /v1/resident-join/match', {
        status: 200,
        data: CONFIRMABLE,
      })
      renderStep()
      await screen.findByText('Jane Doe')
      const writes: unknown[] = []
      api.mock('POST /v1/resident-join/match', ({ body }) => {
        writes.push(body)
        return {
          status: 200,
          data: answered(decision === 'confirm' ? 'settled' : 'new'),
        }
      })

      await user.click(
        screen.getByTestId(
          decision === 'confirm'
            ? 'resident-match-confirm'
            : 'resident-match-reject',
        ),
      )

      expect(writes).toEqual([{ officeSlug: 'eo-city-council', decision }])
      await waitFor(() => expect(onDone).toHaveBeenCalledWith(decision))
    },
  )

  // `unavailable` after an answer wrote nothing, so the resident must not be
  // told it was saved.
  it('keeps the resident on the step when their answer comes back unavailable', async () => {
    const user = userEvent.setup()
    api.mock('POST /v1/resident-join/match', { status: 200, data: CONFIRMABLE })
    renderStep()
    await screen.findByText('Jane Doe')
    api.mock('POST /v1/resident-join/match', {
      status: 200,
      data: answered('unavailable'),
    })

    await user.click(screen.getByTestId('resident-match-confirm'))

    expect(
      await screen.findByText('We couldn’t save your answer. Try again.'),
    ).toBeInTheDocument()
    expect(onDone).not.toHaveBeenCalled()
  })

  it('keeps the resident on the step when saving an answer fails', async () => {
    const user = userEvent.setup()
    api.mock('POST /v1/resident-join/match', { status: 200, data: CONFIRMABLE })
    renderStep()
    await screen.findByText('Jane Doe')
    api.mock('POST /v1/resident-join/match', { status: 500, data: {} as never })

    await user.click(screen.getByTestId('resident-match-reject'))

    expect(
      await screen.findByText('We couldn’t save your answer. Try again.'),
    ).toBeInTheDocument()
    expect(onDone).not.toHaveBeenCalled()
  })
})
