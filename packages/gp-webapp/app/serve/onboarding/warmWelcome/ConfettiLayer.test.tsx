import { useRef } from 'react'
import { render } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { ConfettiLayer } from './ConfettiLayer'

const Layer = ({ leaving }: { leaving: boolean }): React.JSX.Element => {
  const floorRef = useRef<HTMLDivElement>(null)
  return (
    <ConfettiLayer floorRef={floorRef} leaving={leaving}>
      <div ref={floorRef} />
    </ConfettiLayer>
  )
}

describe('the confetti canvas when the welcome closes', () => {
  it('is marked to fade out with the stage, and only then', () => {
    const { container, rerender } = render(<Layer leaving={false} />)
    const canvas = container.querySelector('canvas')!
    expect(canvas).toHaveClass('confetti')
    expect(canvas).not.toHaveClass('leave')

    rerender(<Layer leaving />)

    expect(canvas).toHaveClass('confetti', 'leave')
  })
})
