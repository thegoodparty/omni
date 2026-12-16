import { describe, it, expect, vi } from 'vitest'
import { screen, within } from '@testing-library/react'
import { render } from 'helpers/test-utils/render'
import SelfResearch from './SelfResearch'

vi.mock('helpers/useSnackbar', () => ({
  useSnackbar: () => ({
    successSnackbar: vi.fn(),
    errorSnackbar: vi.fn(),
    displaySnackbar: vi.fn(),
  }),
}))

describe('<SelfResearch>', () => {
  it('names the failed self research in an alert with Try again', () => {
    render(
      <SelfResearch initialStatus={{ status: 'failed', research: null }} />,
    )

    const alert = screen.getByRole('alert')
    expect(alert).toHaveTextContent("We couldn't finish your self research")
    expect(
      within(alert).getByRole('button', { name: 'Try again' }),
    ).toBeInTheDocument()
  })
})
