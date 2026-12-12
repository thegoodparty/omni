import { describe, it, expect } from 'vitest'
import { render, screen } from '@testing-library/react'
import { Badge } from './badge'

describe('Badge', () => {
  it.each([
    ['lavender', 'bg-tag-lavender'],
    ['blue', 'bg-tag-blue'],
    ['yellow', 'bg-tag-yellow'],
    ['waxflower', 'bg-tag-waxflower'],
    ['lightBlue', 'bg-tag-light-blue'],
    ['green', 'bg-tag-green'],
  ] as const)(
    'fills the %s variant with dark text and no border',
    (variant, fill) => {
      render(<Badge variant={variant}>Tag</Badge>)
      expect(screen.getByText('Tag')).toHaveClass(
        fill,
        'text-foreground',
        'border-transparent',
      )
    },
  )
})
