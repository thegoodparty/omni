import { describe, it, expect, vi } from 'vitest'
import { screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { render } from 'helpers/test-utils/render'
import PinForm from './PinForm'

const getPinInput = (): HTMLInputElement =>
  screen.getByRole('textbox', { name: 'PIN' }) as HTMLInputElement

describe('PinForm', () => {
  it('renders one PIN field and autofocuses it', () => {
    render(
      <PinForm channels={['email', 'phone', 'address']} onSubmit={vi.fn()} />,
    )
    expect(getPinInput()).toHaveFocus()
  })

  it('rejects non-digit input', async () => {
    const user = userEvent.setup()
    render(<PinForm channels={['email']} onSubmit={vi.fn()} />)
    await user.type(getPinInput(), 'a1')
    expect(getPinInput()).toHaveValue('1')
  })

  it('removes the last digit on Backspace', async () => {
    const user = userEvent.setup()
    render(<PinForm channels={['email']} onSubmit={vi.fn()} />)
    await user.type(getPinInput(), '12')
    await user.keyboard('{Backspace}')
    expect(getPinInput()).toHaveValue('1')
  })

  it('builds helper text from the provided channels', () => {
    render(
      <PinForm channels={['email', 'phone', 'address']} onSubmit={vi.fn()} />,
    )
    expect(
      screen.getByText(
        /to either your email, phone or address from CampaignVerify\./i,
      ),
    ).toBeInTheDocument()
  })

  it('lists only the channels passed in', () => {
    render(<PinForm channels={['email']} onSubmit={vi.fn()} />)
    expect(
      screen.getByText(/to your email from CampaignVerify\./i),
    ).toBeInTheDocument()
    // "either" only makes sense with multiple channels; with one channel it
    // would misleadingly imply the user has a choice of delivery methods.
    expect(screen.queryByText(/either/i)).not.toBeInTheDocument()
    expect(screen.queryByText(/phone/i)).not.toBeInTheDocument()
    expect(screen.queryByText(/address/i)).not.toBeInTheDocument()
  })

  it('disables submit until all 6 digits are entered', async () => {
    const user = userEvent.setup()
    render(<PinForm channels={['email']} onSubmit={vi.fn()} />)
    const submit = screen.getByRole('button', { name: /submit/i })
    expect(submit).toBeDisabled()

    await user.type(getPinInput(), '12345')
    expect(submit).toBeDisabled()

    await user.type(getPinInput(), '6')
    await waitFor(() => expect(submit).toBeEnabled())
  })

  it('calls onSubmit with the PIN', async () => {
    const user = userEvent.setup()
    const onSubmit = vi.fn()
    render(<PinForm channels={['email']} onSubmit={onSubmit} />)
    await user.type(getPinInput(), '123456')
    const submit = screen.getByRole('button', { name: /submit/i })
    await waitFor(() => expect(submit).toBeEnabled())
    await user.click(submit)
    expect(onSubmit).toHaveBeenCalledWith('123456')
  })

  it('disables the form while loading', () => {
    render(<PinForm channels={['email']} onSubmit={vi.fn()} loading />)
    expect(getPinInput()).toBeDisabled()
    expect(screen.getByRole('button', { name: /submit/i })).toBeDisabled()
  })

  it('renders an inline error message when provided', () => {
    render(
      <PinForm
        channels={['email']}
        onSubmit={vi.fn()}
        error="That PIN didn’t match. Double-check and try again."
      />,
    )
    const alert = screen.getByRole('alert')
    expect(alert).toHaveTextContent(
      /that PIN didn’t match\. Double-check and try again\./i,
    )
  })

  it('accepts a pasted code', async () => {
    const user = userEvent.setup()
    render(<PinForm channels={['email']} onSubmit={vi.fn()} />)
    getPinInput().focus()
    await user.paste('123456')
    expect(getPinInput()).toHaveValue('123456')
  })

  it('keeps only the digits of a formatted pasted code', async () => {
    const user = userEvent.setup()
    render(<PinForm channels={['email']} onSubmit={vi.fn()} />)
    getPinInput().focus()
    await user.paste('Your PIN: 123-456')
    expect(getPinInput()).toHaveValue('123456')
  })
})
