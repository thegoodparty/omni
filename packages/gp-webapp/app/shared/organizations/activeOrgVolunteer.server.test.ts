import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { Organization } from 'gpApi/api-endpoints'

const { mockGetCurrentUserOrganizations, mockCookies } = vi.hoisted(() => ({
  mockGetCurrentUserOrganizations: vi.fn(),
  mockCookies: vi.fn(),
}))

vi.mock('helpers/getCurrentUserOrganizations', () => ({
  getCurrentUserOrganizations: () => mockGetCurrentUserOrganizations(),
}))
vi.mock('next/headers', () => ({
  cookies: () => mockCookies(),
}))

import { isActiveOrgVolunteer } from './activeOrgVolunteer.server'
import { residentOnlyOfficeSlug } from './activeOrgVolunteer.server'

const org = (slug: string, role: Organization['role']): Organization => ({
  slug,
  name: slug,
  positionName: null,
  position: null,
  district: null,
  electedOfficeId: null,
  campaignId: 1,
  status: 'active',
  role,
})

const cookieStore = (slug: string | undefined) => ({
  get: (name: string) =>
    name === 'organization-slug' && slug ? { value: slug } : undefined,
})

beforeEach(() => {
  vi.clearAllMocks()
  mockCookies.mockResolvedValue(cookieStore(undefined))
})

describe('isActiveOrgVolunteer', () => {
  it('returns true for the cookie-selected org when its role is volunteer', async () => {
    mockGetCurrentUserOrganizations.mockResolvedValue([
      org('org-one', 'owner'),
      org('org-two', 'volunteer'),
    ])
    mockCookies.mockResolvedValue(cookieStore('org-two'))

    await expect(isActiveOrgVolunteer()).resolves.toBe(true)
  })

  it('falls back to the first org when the cookie points at an unknown slug', async () => {
    mockGetCurrentUserOrganizations.mockResolvedValue([
      org('org-one', 'volunteer'),
      org('org-two', 'owner'),
    ])
    mockCookies.mockResolvedValue(cookieStore('stale-slug'))

    await expect(isActiveOrgVolunteer()).resolves.toBe(true)
  })

  it('returns false for an owner/manager active org', async () => {
    mockGetCurrentUserOrganizations.mockResolvedValue([
      org('org-one', 'campaignAdmin'),
    ])

    await expect(isActiveOrgVolunteer()).resolves.toBe(false)
  })

  it('returns false for a resident active org', async () => {
    mockGetCurrentUserOrganizations.mockResolvedValue([
      org('org-one', 'resident'),
    ])

    await expect(isActiveOrgVolunteer()).resolves.toBe(false)
  })
})

describe('residentOnlyOfficeSlug', () => {
  it('names the office when the panel is the only org the user holds', async () => {
    mockGetCurrentUserOrganizations.mockResolvedValue([
      org('eo-asheville', 'resident'),
    ])

    await expect(residentOnlyOfficeSlug()).resolves.toBe('eo-asheville')
  })

  it('is null when the user also holds a campaign, office or volunteer seat', async () => {
    // The regression: a resident row on a held office sorts ahead of campaigns,
    // so with a stale cookie the panel used to become the active org and these
    // users lost their own dashboard. Being a resident is not enough — it has
    // to be everything they are.
    mockGetCurrentUserOrganizations.mockResolvedValue([
      org('eo-asheville', 'resident'),
      org('campaign-1', 'owner'),
    ])
    mockCookies.mockResolvedValue(cookieStore('eo-asheville'))

    await expect(residentOnlyOfficeSlug()).resolves.toBeNull()
  })

  it('is null for a volunteer, a manager or an owner', async () => {
    mockGetCurrentUserOrganizations.mockResolvedValue([org('org-one', 'owner')])
    mockCookies.mockResolvedValue(cookieStore('org-one'))
    await expect(residentOnlyOfficeSlug()).resolves.toBeNull()

    mockGetCurrentUserOrganizations.mockResolvedValue([
      org('org-two', 'volunteer'),
    ])
    mockCookies.mockResolvedValue(cookieStore('org-two'))
    await expect(residentOnlyOfficeSlug()).resolves.toBeNull()
  })

  it('is null when the active org is not the resident one', async () => {
    mockGetCurrentUserOrganizations.mockResolvedValue([
      org('campaign-1', 'owner'),
      org('eo-asheville', 'resident'),
    ])
    mockCookies.mockResolvedValue(cookieStore('campaign-1'))

    await expect(residentOnlyOfficeSlug()).resolves.toBeNull()
  })
})
