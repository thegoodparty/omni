import { describe, it, expect } from 'vitest'
import { render, screen } from '@testing-library/react'
import ThreatTierBadge, { threatTierLabel } from './ThreatTierBadge'

describe('ThreatTierBadge', () => {
  it.each([
    ['primary_threat', 'Main threat', 'text-primary'],
    ['watch_closely', 'Watch closely', 'text-warning-dark'],
    ['low_priority', 'Low priority', 'text-muted-foreground'],
  ] as const)(
    'renders the %s tier as status text with a circle icon',
    (tier, label, textClass) => {
      render(<ThreatTierBadge tier={tier} />)

      const status = screen.getByText(label)
      expect(status).toHaveAttribute('data-slot', 'status-text')
      expect(status).toHaveClass(textClass)
      expect(
        status.querySelector('[data-slot="status-text-icon"] svg'),
      ).not.toBeNull()
    },
  )

  it('exposes the same labels via threatTierLabel for the PDF export', () => {
    expect(threatTierLabel('primary_threat')).toBe('Main threat')
    expect(threatTierLabel('watch_closely')).toBe('Watch closely')
    expect(threatTierLabel('low_priority')).toBe('Low priority')
  })
})
