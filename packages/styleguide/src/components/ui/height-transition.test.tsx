import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, render, screen } from '@testing-library/react'
import { HeightTransition } from './height-transition'

// jsdom has no layout, ResizeObserver or Web Animations, so the test drives
// them: it sets the inner block's size and the wrapper's mid-glide height,
// fires the observer, and reads what was passed to animate(). Like the real
// API, cancel() leaves an animation idle.
let fire: () => void = () => {}
let size = { h: 0, w: 0 }
let wrapperH: number | null = null
const animate = vi.fn(() => {
  const a = { playState: 'running', cancel: () => (a.playState = 'idle') }
  return a
})
const heights = () =>
  animate.mock.calls.map((c) =>
    (c as unknown as [Keyframe[]])[0].map((f) => f.height),
  )

class FakeResizeObserver {
  constructor(cb: () => void) {
    fire = cb
  }
  observe = () => {}
  disconnect = () => {}
}

const settle = () =>
  act(async () => {
    await Promise.resolve()
    await new Promise((r) => setTimeout(r, 0))
  })

const resize = (h: number, w = 320) =>
  act(() => {
    size = { h, w }
    fire()
  })

const setup = async () => {
  render(
    <HeightTransition className="mt-2">
      <p>Body</p>
    </HeightTransition>,
  )
  await resize(100)
  await settle()
}

const reduce = (on: boolean) =>
  vi.stubGlobal(
    'matchMedia',
    vi.fn(() => ({ matches: on })),
  )

beforeEach(() => {
  vi.stubGlobal('ResizeObserver', FakeResizeObserver)
  vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => {
    cb(0)
    return 0
  })
  reduce(false)
  Object.defineProperty(HTMLElement.prototype, 'offsetHeight', {
    configurable: true,
    get(this: HTMLElement) {
      return this.dataset.slot === 'height-transition' && wrapperH !== null
        ? wrapperH
        : size.h
    },
  })
  Object.defineProperty(HTMLElement.prototype, 'offsetWidth', {
    configurable: true,
    get: () => size.w,
  })
  HTMLElement.prototype.animate = animate as unknown as HTMLElement['animate']
  animate.mockClear()
  wrapperH = null
})

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('HeightTransition', () => {
  it('renders its children in a slot that keeps its className', () => {
    render(
      <HeightTransition className="mt-2">
        <p>Body</p>
      </HeightTransition>,
    )
    const root = document.querySelector('[data-slot="height-transition"]')
    expect(root).toHaveClass('mt-2')
    expect(root).toContainElement(screen.getByText('Body'))
  })

  it('eases from the old height to the new one', async () => {
    await setup()
    await resize(180)
    expect(animate).toHaveBeenCalledTimes(1)
    const [frames, options] = animate.mock.calls[0] as unknown as [
      Keyframe[],
      KeyframeAnimationOptions,
    ]
    expect(frames.map((f) => f.height)).toEqual(['100px', '180px'])
    expect(options).toMatchObject({ duration: 250, easing: 'ease-out' })
  })

  it('starts an interrupted glide from where the wrapper is', async () => {
    await setup()
    await resize(180)
    wrapperH = 140
    await resize(220)
    expect(heights()).toEqual([
      ['100px', '180px'],
      ['140px', '220px'],
    ])
  })

  it('stops the glide when it unmounts', async () => {
    render(
      <HeightTransition>
        <p>Body</p>
      </HeightTransition>,
    )
    await resize(100)
    await settle()
    await resize(180)
    const glide = animate.mock.results[0]?.value as { playState: string }
    cleanup()
    expect(glide.playState).toBe('idle')
  })

  it('waits for fonts before it animates anything', async () => {
    let fontsLoaded: () => void = () => {}
    const ready = new Promise<void>((r) => (fontsLoaded = r))
    Object.defineProperty(document, 'fonts', {
      configurable: true,
      value: { ready },
    })
    render(
      <HeightTransition>
        <p>Body</p>
      </HeightTransition>,
    )
    await resize(100)
    await resize(120)
    expect(animate).not.toHaveBeenCalled()
    fontsLoaded()
    await settle()
    await resize(180)
    expect(heights()).toEqual([['120px', '180px']])
    Reflect.deleteProperty(document, 'fonts')
  })

  it("doesn't animate the first size it measures", async () => {
    render(
      <HeightTransition>
        <p>Body</p>
      </HeightTransition>,
    )
    await settle()
    await resize(100)
    expect(animate).not.toHaveBeenCalled()
  })

  it("doesn't animate when the width changes too", async () => {
    await setup()
    await resize(180, 600)
    expect(animate).not.toHaveBeenCalled()
  })

  it("doesn't animate for someone who asked for reduced motion", async () => {
    reduce(true)
    await setup()
    await resize(180)
    expect(animate).not.toHaveBeenCalled()
  })
})
