import { describe, expect, it } from 'vitest'
import { screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { render } from 'helpers/test-utils/render'
import { SourceInfo, citationsOf } from './SourceInfo'

const CITATIONS = [
  { url: 'https://example.com/a', label: 'Example A' },
  { url: 'https://example.org/b', label: 'Example B' },
]

describe('SourceInfo', () => {
  it('renders nothing when the answer cited no page', () => {
    const { container } = render(<SourceInfo citations={[]} />)
    expect(container).toBeEmptyDOMElement()
  })

  it('stays closed on hover, and opens its sources as links on a click', async () => {
    const user = userEvent.setup()
    render(<SourceInfo citations={CITATIONS} label="Sources for the rule" />)

    const trigger = screen.getByRole('button', { name: 'Sources for the rule' })
    expect(trigger).toHaveAttribute('aria-expanded', 'false')

    await user.hover(trigger)
    expect(trigger).toHaveAttribute('aria-expanded', 'false')
    expect(screen.queryByRole('link')).not.toBeInTheDocument()

    await user.click(trigger)
    expect(trigger).toHaveAttribute('aria-expanded', 'true')
    expect(screen.getByRole('link', { name: /Example A/ })).toHaveAttribute(
      'href',
      'https://example.com/a',
    )
    expect(screen.getAllByRole('link')).toHaveLength(2)

    await user.keyboard('{Escape}')
    await waitFor(() =>
      expect(trigger).toHaveAttribute('aria-expanded', 'false'),
    )
  })

  it('stays open when the pointer leaves, and closes on a second click', async () => {
    const user = userEvent.setup()
    render(<SourceInfo citations={CITATIONS} />)

    const trigger = screen.getByRole('button', { name: 'Sources' })
    await user.click(trigger)
    expect(trigger).toHaveAttribute('aria-expanded', 'true')

    await user.unhover(trigger)
    expect(trigger).toHaveAttribute('aria-expanded', 'true')

    await user.click(trigger)
    await waitFor(() =>
      expect(trigger).toHaveAttribute('aria-expanded', 'false'),
    )
  })

  it('opens from the keyboard, and its links are in the tab order', async () => {
    const user = userEvent.setup()
    render(<SourceInfo citations={CITATIONS} />)

    await user.tab()
    const trigger = screen.getByRole('button', { name: 'Sources' })
    expect(trigger).toHaveFocus()

    await user.keyboard('{Enter}')
    expect(trigger).toHaveAttribute('aria-expanded', 'true')

    await user.tab()
    expect(screen.getByRole('link', { name: /Example A/ })).toHaveFocus()
  })

  it('reads the citations list off a response, and none off a response without one', () => {
    expect(citationsOf({ citations: CITATIONS })).toEqual(CITATIONS)
    expect(citationsOf({})).toEqual([])
  })
})
