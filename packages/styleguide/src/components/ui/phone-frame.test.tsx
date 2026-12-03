import { describe, it, expect } from 'vitest'
import { render, screen } from '@testing-library/react'

import { PhoneFrame } from './phone-frame'

describe('PhoneFrame', () => {
  it('frames its content under a status bar', () => {
    const { container } = render(<PhoneFrame>Email</PhoneFrame>)

    expect(
      container.querySelector('[data-slot="phone-frame-status-bar"]'),
    ).toHaveTextContent('9:41')
    expect(
      container.querySelector('[data-slot="phone-frame-screen"]'),
    ).toHaveTextContent('Email')
  })

  it('pins a header and a footer around the scrolling screen', () => {
    const { container } = render(
      <PhoneFrame header="Inbox" footer="Reply">
        Email
      </PhoneFrame>,
    )
    const slots = [
      ...container.querySelectorAll('[data-slot^="phone-frame-"]'),
    ].map((node) => node.getAttribute('data-slot'))

    expect(slots).toEqual([
      'phone-frame-status-bar',
      'phone-frame-header',
      'phone-frame-screen',
      'phone-frame-footer',
    ])
    expect(screen.getByText('Inbox')).toBeInTheDocument()
    expect(screen.getByText('Reply')).toBeInTheDocument()
  })

  it('gives the screen a muted ground a tint can replace', () => {
    const { container, rerender } = render(<PhoneFrame>Email</PhoneFrame>)
    const frame = container.querySelector('[data-slot="phone-frame"]')
    expect(frame).toHaveClass('bg-muted')

    rerender(
      <PhoneFrame style={{ backgroundColor: 'rgb(1, 2, 3)' }}>
        Email
      </PhoneFrame>,
    )
    expect(frame).toHaveStyle({ backgroundColor: 'rgb(1, 2, 3)' })
  })

  it('leaves the status bar out when asked', () => {
    const { container } = render(
      <PhoneFrame statusBar={false}>Email</PhoneFrame>,
    )

    expect(
      container.querySelector('[data-slot="phone-frame-status-bar"]'),
    ).toBeNull()
  })
})
