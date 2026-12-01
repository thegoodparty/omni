import { describe, it, expect, vi } from 'vitest'
import { screen } from '@testing-library/react'
import { render } from 'helpers/test-utils/render'
import { TestModeSheet } from './TestModeSheet'

const { mockUseTestMode } = vi.hoisted(() => ({ mockUseTestMode: vi.fn() }))

vi.mock('./useTestMode', () => ({
  useTestMode: () => mockUseTestMode(),
}))

vi.mock('@shared/organization-picker', () => ({
  useOrganization: () => null,
  useSetOrganizationSlug: () => vi.fn(),
}))

const mutation = (isError = false) => ({
  isError,
  isPending: false,
  mutate: vi.fn(),
  reset: vi.fn(),
})

const withTestMode = ({
  queryError = false,
  createError = false,
}: { queryError?: boolean; createError?: boolean } = {}) =>
  mockUseTestMode.mockReturnValue({
    query: {
      isError: queryError,
      data: { organizations: [], active: null },
    },
    createMutation: mutation(createError),
    applyMutation: mutation(),
    deleteMutation: mutation(),
  })

const renderSheet = () => render(<TestModeSheet open onOpenChange={vi.fn()} />)

describe('TestModeSheet failures', () => {
  it('shows the read failure instead of an empty list', () => {
    withTestMode({ queryError: true })

    renderSheet()

    expect(screen.getByRole('alert')).toHaveTextContent(
      'Could not load your test organizations',
    )
  })

  it('shows a create failure', () => {
    withTestMode({ createError: true })

    renderSheet()

    expect(screen.getByRole('alert')).toHaveTextContent(
      'Could not create the test organization.',
    )
  })

  it('shows no alert while the read succeeds', () => {
    withTestMode()

    renderSheet()

    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  })
})
