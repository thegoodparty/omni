import { describe, it, expect } from 'vitest'
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import {
  Popover,
  PopoverBody,
  PopoverContent,
  PopoverTitle,
  PopoverTrigger,
} from './popover'

const Fixture = ({
  variant,
  showArrow,
}: {
  variant?: 'default' | 'dark'
  showArrow?: boolean
}) => (
  <Popover>
    <PopoverTrigger>Open</PopoverTrigger>
    <PopoverContent variant={variant} showArrow={showArrow} aria-label="Hint">
      <PopoverTitle>Sources</PopoverTitle>
      <PopoverBody>Body</PopoverBody>
    </PopoverContent>
  </Popover>
)

describe('Popover', () => {
  it('opens on a click, not on hover, and closes on Escape', async () => {
    const user = userEvent.setup()
    render(<Fixture />)
    const trigger = screen.getByRole('button', { name: 'Open' })

    await user.hover(trigger)
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()

    await user.click(trigger)
    expect(screen.getByRole('dialog', { name: 'Hint' })).toBeInTheDocument()

    await user.keyboard('{Escape}')
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  })

  it('keeps the default motion and draws no arrow unless asked', async () => {
    const user = userEvent.setup()
    render(<Fixture />)
    await user.click(screen.getByRole('button', { name: 'Open' }))

    const content = screen.getByRole('dialog')
    expect(content).toHaveClass('data-[state=open]:animate-in')
    expect(content).not.toHaveClass(
      'data-[state=open]:animate-grow-from-anchor',
    )
    expect(content.querySelector('svg')).toBeNull()
  })

  it('gives the dark variant its look, its arrow and its own motion', async () => {
    const user = userEvent.setup()
    render(<Fixture variant="dark" showArrow />)
    await user.click(screen.getByRole('button', { name: 'Open' }))

    const content = screen.getByRole('dialog')
    expect(content).toHaveClass(
      'bg-components-tooltip-base',
      'data-[state=open]:animate-grow-from-anchor',
      'data-[state=closed]:animate-shrink-to-anchor',
    )
    expect(content).not.toHaveClass('data-[state=open]:animate-in')
    expect(content.querySelector('svg')).not.toBeNull()
  })

  it('renders the title and body as their own parts', async () => {
    const user = userEvent.setup()
    render(<Fixture variant="dark" />)
    await user.click(screen.getByRole('button', { name: 'Open' }))

    expect(screen.getByText('Sources')).toHaveAttribute(
      'data-slot',
      'popover-title',
    )
    expect(screen.getByText('Body')).toHaveAttribute(
      'data-slot',
      'popover-body',
    )
  })
})
