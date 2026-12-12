import { describe, expect, it } from 'vitest'
import { createRouteMatcher } from '@clerk/nextjs/server'
import {
  PUBLIC_PATH_PREFIXES,
  isPublicPath,
  publicPathMatcher,
} from '@shared/auth/publicPaths'

// The matcher `middleware.ts` actually builds. A path it answers `false` for is
// one a visitor with no session is redirected to /login from, so asserting on
// the matcher itself is the auth boundary, not a restatement of the list.
const isPublicRoute = createRouteMatcher([
  '/',
  ...PUBLIC_PATH_PREFIXES.map(publicPathMatcher),
])
const matchesPublicRoute = (pathname: string): boolean =>
  isPublicRoute({ nextUrl: { pathname } } as never)

// middleware.ts builds its Clerk matcher from this list and the 401 guard reads
// the same one, so a page can't be public on one side and session-gated on the
// other (ENG-11674).
describe('isPublicPath', () => {
  it('matches the routes a visitor with no session can see, and their children', () => {
    expect(isPublicPath('/')).toBe(true)
    expect(isPublicPath('/sign-up')).toBe(true)
    expect(isPublicPath('/login')).toBe(true)
    expect(isPublicPath('/email/unsubscribe')).toBe(true)
    expect(isPublicPath('/serve/welcome')).toBe(true)
    expect(isPublicPath('/team-invite')).toBe(true)
  })

  it('does not match pages that require a session', () => {
    expect(isPublicPath('/dashboard/campaign-plan')).toBe(false)
    expect(isPublicPath('/onboarding/onboarding-1/office')).toBe(false)
    expect(isPublicPath('/serve/onboarding')).toBe(false)
    expect(isPublicPath('/dashboard/email')).toBe(false)
  })

  // The rule the route restructure rests on: `/join` is the ONLY public resident
  // path. Everything a resident does past the landing page lives under
  // `/resident`, which is authenticated by its absence from the list — so a new
  // resident page is private by default, not by anybody remembering to gate it.
  it('makes the office landing page public and every other resident page private', () => {
    expect(isPublicPath('/join/eo-city-council')).toBe(true)
    expect(isPublicPath('/join/eo-city-council/sso-callback')).toBe(true)

    expect(isPublicPath('/resident/eo-city-council')).toBe(false)
    expect(isPublicPath('/resident/setup/eo-city-council')).toBe(false)
  })

  it('does not put /resident in the public list', () => {
    expect(PUBLIC_PATH_PREFIXES).not.toContain('/resident')
  })

  // The boundary itself, through the matcher the middleware hands Clerk: an
  // anonymous visitor reaches the office's landing page and is bounced from
  // every resident page.
  it('bounces an anonymous visitor from every resident page and only from those', () => {
    expect(matchesPublicRoute('/join/eo-city-council')).toBe(true)

    expect(matchesPublicRoute('/resident/eo-city-council')).toBe(false)
    expect(matchesPublicRoute('/resident/setup/eo-city-council')).toBe(false)
  })

  it('does not make a longer sibling public', () => {
    expect(isPublicPath('/developers')).toBe(false)
    expect(isPublicPath('/login-help')).toBe(false)
  })

  it('spells the same prefixes for the Clerk matcher', () => {
    for (const prefix of PUBLIC_PATH_PREFIXES) {
      expect(prefix.endsWith('/')).toBe(false)
      expect(publicPathMatcher(prefix)).toBe(`${prefix}(/.*)?`)
    }
  })
})
