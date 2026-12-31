import { beforeEach, describe, expect, it, vi } from 'vitest'
import userEvent from '@testing-library/user-event'
import { screen, waitFor } from '@testing-library/react'
import { useIsMobile } from '@styleguide/hooks/use-mobile'
import { render } from 'helpers/test-utils/render'
import HowItWorks from './HowItWorks'

vi.mock('@styleguide/hooks/use-mobile', () => ({
  useIsMobile: vi.fn(() => false),
}))

const opensAndCloses = async () => {
  const user = userEvent.setup()
  render(<HowItWorks />)

  await user.click(screen.getByRole('button', { name: 'How it works' }))

  const panel = await screen.findByRole('dialog', { name: 'How it works' })
  expect(panel).toHaveTextContent('What you’ll need to join')
  expect(panel).toHaveTextContent(
    'Your name, email, mobile number and street address',
  )
  expect(panel).toHaveTextContent('What happens after you sign up')
  expect(panel).toHaveTextContent('reply STOP to any text')

  await user.click(screen.getByRole('button', { name: 'Got it' }))
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
}

describe('HowItWorks', () => {
  beforeEach(() => {
    vi.mocked(useIsMobile).mockReturnValue(false)
  })

  it('opens and closes as a dialog on a wide screen', async () => {
    await opensAndCloses()
    expect(document.querySelector('[data-slot="drawer-content"]')).toBeNull()
  })

  it('opens and closes as a drawer on a phone', async () => {
    vi.mocked(useIsMobile).mockReturnValue(true)
    const user = userEvent.setup()
    render(<HowItWorks />)
    await user.click(screen.getByRole('button', { name: 'How it works' }))
    await screen.findByRole('dialog', { name: 'How it works' })
    expect(
      document.querySelector('[data-slot="drawer-content"]'),
    ).not.toBeNull()
    await user.click(screen.getByRole('button', { name: 'Got it' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  })

  it('shows the same rows on a phone', async () => {
    vi.mocked(useIsMobile).mockReturnValue(true)
    await opensAndCloses()
  })
})
