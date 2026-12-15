import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { Organization } from 'gpApi/api-endpoints'

const {
  mockGetCurrentUserOrganizations,
  mockGetCurrentUserOrganizationsResult,
  mockGetCurrentUserResidentPanels,
  mockCookies,
} = vi.hoisted(() => ({
  mockGetCurrentUserOrganizations: vi.fn(),
  mockGetCurrentUserOrganizationsResult: vi.fn(),
  mockGetCurrentUserResidentPanels: vi.fn(),
  mockCookies: vi.fn(),
}))

vi.mock('helpers/getCurrentUserOrganizations', () => ({
  getCurrentUserOrganizations: () => mockGetCurrentUserOrganizations(),
  getCurrentUserOrganizationsResult: () =>
    mockGetCurrentUserOrganizationsResult(),
}))
vi.mock('helpers/getCurrentUserResidentPanels', () => ({
  getCurrentUserResidentPanels: () => mockGetCurrentUserResidentPanels(),
}))
vi.mock('next/headers', () => ({
  cookies: () => mockCookies(),
}))

import { isActiveOrgVolunteer } from './activeOrgVolunteer.server'
import { residentOnlyOfficeSlug } from './activeOrgVolunteer.server'

const panel = (officeSlug: string) => ({
  officeSlug,
  officeName: 'City Council',
  officialName: 'Dana Okafor',
})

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
  mockGetCurrentUserResidentPanels.mockResolvedValue([])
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
})

describe('residentOnlyOfficeSlug', () => {
  const mockOrgs = (organizations: Organization[], ok = true) => {
    mockGetCurrentUserOrganizations.mockResolvedValue(organizations)
    mockGetCurrentUserOrganizationsResult.mockResolvedValue({
      ok,
      organizations,
    })
  }

  it('names the office when the user holds no org and a panel seat', async () => {
    mockOrgs([])
    mockGetCurrentUserResidentPanels.mockResolvedValue([panel('eo-asheville')])

    await expect(residentOnlyOfficeSlug()).resolves.toBe('eo-asheville')
  })

  it('names the first panel when the user holds more than one seat', async () => {
    mockOrgs([])
    mockGetCurrentUserResidentPanels.mockResolvedValue([
      panel('eo-first'),
      panel('eo-second'),
    ])

    await expect(residentOnlyOfficeSlug()).resolves.toBe('eo-first')
  })

  it('is null when the user also holds a campaign, office or volunteer seat', async () => {
    // A panel seat is not an org membership; an account that also has an org
    // is not resident-only, and the panel is a shell destination only.
    mockOrgs([org('campaign-1', 'owner')])
    mockGetCurrentUserResidentPanels.mockResolvedValue([panel('eo-asheville')])

    await expect(residentOnlyOfficeSlug()).resolves.toBeNull()
  })

  // A failed org list is not proof of zero orgs: a panel member whose org read
  // failed must never be classified resident-only and moved off their account.
  it('is null when the org list could not be read, even with a panel seat', async () => {
    mockOrgs([], false)
    mockGetCurrentUserResidentPanels.mockResolvedValue([panel('eo-asheville')])

    await expect(residentOnlyOfficeSlug()).resolves.toBeNull()
  })

  it('is null for a brand-new zero-org account with no panel seat', async () => {
    // The cohort a plain "zero orgs" test would misclassify as resident-only.
    mockOrgs([])
    mockGetCurrentUserResidentPanels.mockResolvedValue([])

    await expect(residentOnlyOfficeSlug()).resolves.toBeNull()
  })

  it('is null for a volunteer, a manager or an owner with no panel', async () => {
    mockOrgs([org('org-one', 'owner')])
    await expect(residentOnlyOfficeSlug()).resolves.toBeNull()

    mockOrgs([org('org-two', 'volunteer')])
    await expect(residentOnlyOfficeSlug()).resolves.toBeNull()
  })
})
