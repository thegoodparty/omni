import { describe, it, expect } from 'vitest'
import type { Organization } from 'gpApi/api-endpoints'
import { canBeAmbientOrg, resolveOrgSlug } from './resolveOrgSlug'

const org = (slug: string): Organization => ({
  slug,
  name: slug,
  positionName: null,
  position: null,
  district: null,
  electedOfficeId: null,
  campaignId: 1,
  status: 'active',
})

// gp-api returns the default org first, so these fixtures are in server order.
const heldOffice = org('eo-9')
const campaign = org('campaign-1')

describe('resolveOrgSlug', () => {
  it('honors a valid cookie over the server default', () => {
    // The user's own pick from the switcher. Nothing may override it, or
    // switching to your campaign would bounce you back to Serve on reload.
    expect(resolveOrgSlug([heldOffice, campaign], 'campaign-1')).toBe(
      'campaign-1',
    )
  })

  it('takes the first org when the cookie is absent', () => {
    expect(resolveOrgSlug([heldOffice, campaign], null)).toBe('eo-9')
  })

  it('takes the first org when the cookie names an org this user cannot see', () => {
    // The impersonation case: a slug left by whoever used this browser last.
    expect(resolveOrgSlug([heldOffice, campaign], 'campaign-999')).toBe('eo-9')
  })

  it('treats `false` from the cookie helper as no cookie', () => {
    // getCookie returns false, not null, when the cookie is missing.
    expect(resolveOrgSlug([heldOffice, campaign], false)).toBe('eo-9')
  })

  it('returns null when the user has no organizations', () => {
    expect(resolveOrgSlug([], 'anything')).toBeNull()
  })

  // A resident membership is a row on somebody else's office, so naming it as
  // the ambient org makes every /dashboard/* call 403 under that header. The
  // panel is somewhere you visit, never where the account lives.
  describe('a resident panel', () => {
    const panel = { ...org('eo-panel'), role: 'resident' as const }

    it('is never the ambient org', () => {
      expect(canBeAmbientOrg(panel)).toBe(false)
      expect(canBeAmbientOrg({ ...org('campaign-1'), role: 'owner' })).toBe(
        true,
      )
      expect(canBeAmbientOrg(undefined)).toBe(true)
    })

    it('does not win when the cookie names it', () => {
      expect(resolveOrgSlug([panel, campaign], 'eo-panel')).toBe('campaign-1')
    })

    it('never falls back to it', () => {
      // gp-api already ranks it last, but the client rule is what makes the
      // invariant hold regardless of server order.
      expect(resolveOrgSlug([panel, campaign], null)).toBe('campaign-1')
    })

    it('leaves a resident-only account with no ambient org at all', () => {
      // Nothing to be ambient: they hold no org-scoped surface, and their one
      // page is /resident/<slug>, which the redirect resolves from the org
      // list directly rather than from this slug.
      expect(resolveOrgSlug([panel], null)).toBeNull()
      expect(resolveOrgSlug([panel], 'eo-panel')).toBeNull()
    })
  })
})
