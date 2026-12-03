import { describe, it, expect, vi } from 'vitest'
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { RadioGroup, RadioCardItem, RadioGroupItem } from './radio-group'

const renderCards = (onValueChange = vi.fn()) => {
  render(
    <RadioGroup value="" onValueChange={onValueChange}>
      <RadioCardItem
        value="in-office"
        id="status-in-office"
        title="I'm an elected official"
        description="I hold an elected office."
      />
      <RadioCardItem
        value="campaigning"
        id="status-campaigning"
        title="I'm still campaigning"
        indicator="check"
      />
    </RadioGroup>,
  )
  return onValueChange
}

describe('RadioCardItem', () => {
  it('selects with one click on its title', async () => {
    const user = userEvent.setup()
    const onValueChange = renderCards()

    await user.click(screen.getByText("I'm an elected official"))

    expect(onValueChange).toHaveBeenCalledTimes(1)
    expect(onValueChange).toHaveBeenCalledWith('in-office')
  })

  it('selects with one click on its description', async () => {
    const user = userEvent.setup()
    const onValueChange = renderCards()

    await user.click(screen.getByText('I hold an elected office.'))

    expect(onValueChange).toHaveBeenCalledWith('in-office')
  })

  it('selects with one click on a check card', async () => {
    const user = userEvent.setup()
    const onValueChange = renderCards()

    await user.click(screen.getByText("I'm still campaigning"))

    expect(onValueChange).toHaveBeenCalledWith('campaigning')
  })

  it('is the radio itself, named by its title and description', () => {
    renderCards()

    const radio = screen.getByRole('radio', {
      name: /I'm an elected official.*I hold an elected office\./,
    })
    expect(radio).toContainElement(screen.getByText("I'm an elected official"))
  })
})

describe('RadioGroupItem swatch', () => {
  it('draws each color as a 44px radio named by its label, and picks on click', async () => {
    const user = userEvent.setup()
    const onValueChange = vi.fn()
    render(
      <RadioGroup value="teal" aria-label="Color" onValueChange={onValueChange}>
        <RadioGroupItem
          variant="swatch"
          swatch="#0d9488"
          value="teal"
          aria-label="Teal"
        />
        <RadioGroupItem
          variant="swatch"
          swatch="#b45309"
          value="rust"
          aria-label="Rust"
        />
      </RadioGroup>,
    )
    const teal = screen.getByRole('radio', { name: 'Teal' })
    expect(teal).toBeChecked()
    expect(teal).toHaveClass('size-11')
    expect(teal).toHaveAttribute('data-variant', 'swatch')
    const dot = teal.querySelector('span[aria-hidden]')
    expect(dot).toHaveStyle({ backgroundColor: '#0d9488' })
    expect(dot).toHaveClass('size-6')
    await user.click(screen.getByRole('radio', { name: 'Rust' }))
    expect(onValueChange).toHaveBeenCalledWith('rust')
  })
})
