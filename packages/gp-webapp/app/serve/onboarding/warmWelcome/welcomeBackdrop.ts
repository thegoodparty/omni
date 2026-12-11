// The welcome's background, laid over the whole screen from the moment
// someone says they won until the welcome is up (Olly Farshi, Dec 9: no
// spinner, "can we just go straight to it?"). Creating the office, saving
// the win and switching organization take a second or two, across a change
// of page, so this is one element on the body that none of that touches. It
// fades in over what was on screen, and the welcome fades it out once its
// own frame, the same background, is underneath.
export const WELCOME_BACKGROUND =
  'linear-gradient(138deg, #dbeafe 25%, #ffebd8 100%)'

const BACKDROP_ID = 'gp-welcome-backdrop'
const FADE_MS = 240
// The welcome, the stepper and a failed handoff each take it down. This is
// for the day none of them runs, so nobody is left looking at a background.
const GIVE_UP_MS = 20_000

let giveUp: ReturnType<typeof setTimeout> | undefined

const still = (): boolean =>
  window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false

export const showWelcomeBackdrop = (): void => {
  if (document.getElementById(BACKDROP_ID)) return
  const fades = !still()
  const backdrop = document.createElement('div')
  backdrop.id = BACKDROP_ID
  backdrop.setAttribute('role', 'status')
  backdrop.setAttribute('aria-label', 'Loading')
  backdrop.style.cssText = `position:fixed;inset:0;z-index:2147483000;background:${WELCOME_BACKGROUND};opacity:${fades ? 0 : 1};transition:opacity ${FADE_MS}ms ease`
  document.body.appendChild(backdrop)
  if (fades) {
    // Read once, so the browser has a start to fade from.
    void backdrop.offsetWidth
    backdrop.style.opacity = '1'
  }
  clearTimeout(giveUp)
  giveUp = setTimeout(hideWelcomeBackdrop, GIVE_UP_MS)
}

export const hideWelcomeBackdrop = (): void => {
  clearTimeout(giveUp)
  const backdrop = document.getElementById(BACKDROP_ID)
  if (!backdrop) return
  backdrop.removeAttribute('id')
  backdrop.style.pointerEvents = 'none'
  if (still()) {
    backdrop.remove()
    return
  }
  backdrop.style.opacity = '0'
  setTimeout(() => backdrop.remove(), FADE_MS)
}
