import { describe, expect, it } from 'vitest'
import userEvent from '@testing-library/user-event'
import { screen, waitFor } from '@testing-library/react'
import { render } from 'helpers/test-utils/render'
import HowItWorks from './HowItWorks'

describe('HowItWorks', () => {
  it('opens what joining asks for and what happens after', async () => {
    const user = userEvent.setup()
    render(<HowItWorks />)

    await user.click(screen.getByRole('button', { name: 'How it works' }))

    const dialog = await screen.findByRole('dialog', { name: 'How it works' })
    expect(dialog).toHaveTextContent('What you’ll need to join')
    expect(dialog).toHaveTextContent(
      'Your name, email, mobile number and street address',
    )
    expect(dialog).toHaveTextContent('What happens after you sign up')
    expect(dialog).toHaveTextContent('reply STOP to any text')
  })

  it('closes on Got it', async () => {
    const user = userEvent.setup()
    render(<HowItWorks />)

    await user.click(screen.getByRole('button', { name: 'How it works' }))
    await user.click(await screen.findByRole('button', { name: 'Got it' }))

    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  })
})
