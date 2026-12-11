import { describe, expect, it, vi, beforeEach } from 'vitest'
import type { Organization } from 'gpApi/api-endpoints'

const { mockServerFetch, mockGetCurrentUserOrganizations, mockRedirect } =
  vi.hoisted(() => ({
    mockServerFetch: vi.fn(),
    mockGetCurrentUserOrganizations: vi.fn(),
    mockRedirect: vi.fn(),
  }))

vi.mock('gpApi/serverFetch', () => ({
  serverFetch: (...args: unknown[]) => mockServerFetch(...args),
}))

vi.mock('helpers/getCurrentUserOrganizations', () => ({
  getCurrentUserOrganizations: () => mockGetCurrentUserOrganizations(),
}))

// Real `isServeRoutePath` — the redirect's `next` is built from it.
vi.mock('next/navigation', async (importOriginal) => {
  const actual = await importOriginal<typeof import('next/navigation')>()
  return { ...actual, redirect: (url: string) => mockRedirect(url) }
})

vi.mock('next/headers', () => ({
  cookies: () => Promise.resolve({ get: () => undefined }),
  headers: () =>
    Promise.resolve({
      get: (name: string) =>
        name === 'x-pathname' ? '/dashboard/briefings' : '',
    }),
}))

import serveAccess from './serveAccess'

const org = (slug: string, role: Organization['role']): Organization => ({
  slug,
  name: slug,
  positionName: null,
  position: null,
  district: null,
  electedOfficeId: role === 'resident' ? 'eo-1' : null,
  campaignId: role === 'resident' ? null : 1,
  status: 'active',
  role,
})

beforeEach(() => {
  vi.clearAllMocks()
  // The selected org's office does not resolve — that is the branch that looks
  // for another org to switch to.
  mockServerFetch.mockResolvedValue({ ok: false, status: 404, data: null })
  mockRedirect.mockImplementation(() => undefined as never)
})

describe('serveAccess', () => {
  // A panel is an `eo-` org with an electedOfficeId, so an unfiltered
  // `find((o) => o.electedOfficeId)` picks it. Redirecting through
  // /post-auth-redirect on that slug makes the panel the ambient org, and every
  // org-scoped call on the way back 403s.
  it('does not adopt a resident panel as the elected-office org', async () => {
    mockGetCurrentUserOrganizations.mockResolvedValue([
      org('campaign-1', 'owner'),
      org('eo-resident-panel', 'resident'),
    ])

    await serveAccess()

    // No own office to switch to, so it falls back to the dashboard rather
    // than routing through the panel.
    expect(mockRedirect).toHaveBeenCalledWith('/dashboard')
  })

  it('still switches to the viewer own elected-office org', async () => {
    mockGetCurrentUserOrganizations.mockResolvedValue([
      org('campaign-1', 'owner'),
      { ...org('eo-mine', 'owner'), electedOfficeId: 'eo-9' },
    ])

    await serveAccess()

    expect(mockRedirect).toHaveBeenCalledWith(
      '/post-auth-redirect?next=%2Fdashboard%2Fbriefings',
    )
  })
})
