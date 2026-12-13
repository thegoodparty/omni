import { beforeEach, describe, expect, it, vi } from 'vitest'
import { screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { Button } from '@styleguide/components/ui/button'
import type { TextOptOutPerson } from '@goodparty_org/contracts'
import { render } from 'helpers/test-utils/render'
import { api } from 'helpers/test-utils/api-mocking'
import { EVENTS, trackEvent } from 'helpers/analyticsHelper'
import { makePerson } from '../../contacts/crm/shared/test-fixtures'
import type { Person } from '../../contacts/crm/shared/contacts-types'
import { TextOptOutList } from './TextOptOutList'

const SEARCHED = makePerson({ id: 'p_9', firstName: 'Sam', lastName: 'Lee' })

// The search is ContactTypeahead's own (tested beside it). This stands in
// for it: one result, picked with a button, with the reason it is disabled.
vi.mock('../../contacts/crm/ContactTypeahead', () => ({
  ContactTypeahead: ({
    onSelect,
    onResults,
    disabledReason,
  }: {
    onSelect: (person: Person) => void
    onResults: (people: Person[]) => void
    disabledReason: (person: Person) => string | null
  }) => {
    onResults([SEARCHED])
    const reason = disabledReason(SEARCHED)
    return (
      <Button disabled={reason !== null} onClick={() => onSelect(SEARCHED)}>
        {`Pick Sam Lee${reason ? ` (${reason})` : ''}`}
      </Button>
    )
  },
}))
vi.mock('helpers/analyticsHelper', async (importOriginal) => ({
  ...(await importOriginal<typeof import('helpers/analyticsHelper')>()),
  trackEvent: vi.fn(),
}))
vi.mock('@shared/organization-picker', () => ({
  useOrganization: () => ({ slug: 'test-org' }),
}))

const person = (n: number): TextOptOutPerson => ({
  personId: `p_${n}`,
  firstName: `First${n}`,
  lastName: `Last${n}`,
  cellPhone: `(555) 000-00${String(n).padStart(2, '0')}`,
  optedOutAt: new Date('2026-12-01T00:00:00Z'),
})

const mockList = (people: TextOptOutPerson[], listedIds: string[] = []) =>
  api.mock('GET /v1/contacts/opt-outs', ({ query }) => {
    if (query.personIds) {
      return {
        status: 200,
        data: {
          people: listedIds.map((id) => ({ ...person(9), personId: id })),
          total: listedIds.length,
        },
      }
    }
    const page = Number(query.page ?? 1)
    return {
      status: 200,
      data: {
        people: people.slice((page - 1) * 10, page * 10),
        total: people.length,
      },
    }
  })

const renderList = (onBack = vi.fn(), onAdded = vi.fn()) =>
  render(
    <TextOptOutList
      surface="account_settings"
      backLabel="Back to your text"
      onBack={onBack}
      onAdded={onAdded}
    />,
  )

describe('TextOptOutList', () => {
  beforeEach(() => {
    api.reset()
    vi.mocked(trackEvent).mockClear()
  })

  it('lists people with their phone, and a fallback for a missing name or phone', async () => {
    mockList([
      person(1),
      { ...person(2), firstName: null, lastName: null, cellPhone: null },
    ])
    renderList()

    expect(await screen.findByText('First1 Last1')).toBeInTheDocument()
    expect(screen.getByText('(555) 000-0001')).toBeInTheDocument()
    expect(screen.getByText('Name not on file')).toBeInTheDocument()
    expect(screen.getByText('No mobile number')).toBeInTheDocument()
    expect(screen.getByText('On your opt-out list')).toBeInTheDocument()
  })

  it('pages through the list', async () => {
    mockList(Array.from({ length: 12 }, (_, i) => person(i + 1)))
    renderList()

    expect(await screen.findByText('First1 Last1')).toBeInTheDocument()
    await userEvent.click(screen.getByRole('link', { name: '2' }))
    expect(await screen.findByText('First11 Last11')).toBeInTheDocument()
    expect(screen.queryByText('First1 Last1')).not.toBeInTheDocument()
  })

  it('shows the empty state with no one on the list', async () => {
    mockList([])
    renderList()

    expect(
      await screen.findByText('No one on your list yet'),
    ).toBeInTheDocument()
  })

  it('offers a retry when the list fails to load', async () => {
    api.mock('GET /v1/contacts/opt-outs', {
      status: 500,
      data: { message: 'boom' },
    })
    renderList()

    expect(
      await screen.findByText("Couldn't load your opt-out list"),
    ).toBeInTheDocument()
    mockList([person(1)])
    await userEvent.click(screen.getByRole('button', { name: 'Try again' }))
    expect(await screen.findByText('First1 Last1')).toBeInTheDocument()
  })

  it('confirms before adding a picked person as a manual text opt-out', async () => {
    mockList([])
    const bodies: unknown[] = []
    api.mock('POST /v1/contacts/:personId/interactions', ({ body }) => {
      bodies.push(body)
      return {
        status: 200,
        data: {
          id: 'i_1',
          personId: 'p_9',
          occurredAt: new Date('2026-12-10T00:00:00Z'),
          note: null,
          manual: true,
          channel: 'text',
          outcome: 'opted_out',
        },
      }
    })
    const onAdded = vi.fn()
    renderList(vi.fn(), onAdded)

    await userEvent.click(
      await screen.findByRole('button', { name: 'Pick Sam Lee' }),
    )
    expect(
      await screen.findByText('Add Sam Lee to your opt-out list?'),
    ).toBeInTheDocument()
    expect(bodies).toHaveLength(0)
    expect(trackEvent).not.toHaveBeenCalled()

    mockList([{ ...person(9), firstName: 'Sam', lastName: 'Lee' }], ['p_9'])
    await userEvent.click(screen.getByRole('button', { name: 'Add to list' }))

    await waitFor(() => expect(onAdded).toHaveBeenCalledTimes(1))
    expect(bodies).toEqual([{ channel: 'text', outcome: 'opted_out' }])
    expect(trackEvent).toHaveBeenCalledWith(
      EVENTS.Outreach.OptOutListUserAdded,
      { surface: 'account_settings', product: 'win' },
    )
    expect(await screen.findByText('Sam Lee')).toBeInTheDocument()
    expect(
      await screen.findByRole('button', {
        name: 'Pick Sam Lee (On your opt-out list)',
      }),
    ).toBeDisabled()
  })

  it('cancelling the confirm adds no one', async () => {
    mockList([])
    renderList()

    await userEvent.click(
      await screen.findByRole('button', { name: 'Pick Sam Lee' }),
    )
    await userEvent.click(await screen.findByRole('button', { name: 'Cancel' }))
    await waitFor(() =>
      expect(
        screen.queryByText('Add Sam Lee to your opt-out list?'),
      ).not.toBeInTheDocument(),
    )
  })

  it('says so when the add fails, and retries it', async () => {
    mockList([])
    api.mock('POST /v1/contacts/:personId/interactions', {
      status: 500,
      data: { message: 'boom' },
    })
    renderList()

    await userEvent.click(
      await screen.findByRole('button', { name: 'Pick Sam Lee' }),
    )
    await userEvent.click(
      await screen.findByRole('button', { name: 'Add to list' }),
    )
    expect(await screen.findByText("Couldn't add Sam Lee")).toBeInTheDocument()
    expect(
      screen.getByRole('button', { name: 'Try again' }),
    ).toBeInTheDocument()
  })

  it('goes back through its back button', async () => {
    mockList([])
    const onBack = vi.fn()
    renderList(onBack)

    await userEvent.click(
      screen.getByRole('button', { name: 'Back to your text' }),
    )
    expect(onBack).toHaveBeenCalledTimes(1)
  })
})
