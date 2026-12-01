import * as React from 'react'

// Timed like --animate-collapsible-* and --animate-accordion-* in
// tailwind-theme.css, so a block growing in place moves like one opening. The
// heights are only known at run time, so this plays through the Web Animations
// API rather than a CSS keyframe.
const DURATION_MS = 250
const EASING = 'ease-out'

const reducedMotion = () =>
  typeof window.matchMedia === 'function' &&
  window.matchMedia('(prefers-reduced-motion: reduce)').matches

/**
 * Only a height change at the same width animates. The first measure, a
 * resize or a remount just records the size, and nothing animates until
 * fonts have loaded, so text settling after mount doesn't glide.
 *
 * @summary Use around a block whose height changes with its content (text wraps, a photo or button is added), so what follows glides instead of jumping. To show and hide a section, use Collapsible or Accordion.
 */
const HeightTransition = ({
  className,
  children,
  ...props
}: React.ComponentProps<'div'>) => {
  const outer = React.useRef<HTMLDivElement>(null)
  const inner = React.useRef<HTMLDivElement>(null)
  React.useLayoutEffect(() => {
    const o = outer.current
    const i = inner.current
    if (!o || !i || typeof ResizeObserver === 'undefined') return
    let last: { h: number; w: number } | null = null
    let anim: Animation | null = null
    let armed = false
    let gone = false
    const ready = document.fonts?.ready ?? Promise.resolve()
    ready.then(() =>
      requestAnimationFrame(() => requestAnimationFrame(() => (armed = !gone))),
    )
    const ro = new ResizeObserver(() => {
      const h = i.offsetHeight
      const w = i.offsetWidth
      const prev = last
      last = { h, w }
      if (!armed || !prev || w === 0 || prev.w !== w || prev.h === h) return
      // Interrupted mid-glide: start from where the wrapper is now, read before
      // cancel() drops the animated height.
      const from = anim?.playState === 'running' ? o.offsetHeight : prev.h
      anim?.cancel()
      if (reducedMotion() || typeof o.animate !== 'function') return
      // Clip to the easing height, leaving room for focus rings.
      const frame = { overflow: 'clip', overflowClipMargin: '8px' }
      anim = o.animate(
        [
          { ...frame, height: `${from}px` },
          { ...frame, height: `${h}px` },
        ],
        { duration: DURATION_MS, easing: EASING },
      )
    })
    ro.observe(i)
    return () => {
      gone = true
      ro.disconnect()
      anim?.cancel()
    }
  }, [])
  return (
    <div
      ref={outer}
      data-slot="height-transition"
      className={className}
      {...props}
    >
      <div ref={inner}>{children}</div>
    </div>
  )
}

export { HeightTransition }
