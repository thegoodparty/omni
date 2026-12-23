import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { waitFor } from '@testing-library/react'
import { render } from 'helpers/test-utils/render'
import { api } from 'helpers/test-utils/api-mocking'
import * as resolverModule from 'helpers/resolvePostAuthRedirectPath.util'
import PostAuthRedirectPage from './page'

vi.mock('@clerk/nextjs', () => ({
  useUser: vi.fn(() => ({
    isSignedIn: true,
    isLoaded: true,
    user: {
      primaryEmailAddress: { emailAddress: 'clerk-fallback@example.com' },
    },
  })),
}))

const mockSetCookie = vi.fn<(name: string, value: string) => void>()
const mockGetCookie = vi.fn<(name: string) => string | false>(() => false)
vi.mock('helpers/cookieHelper', () => ({
  getCookie: (name: string) => mockGetCookie(name),
  setCookie: (name: string, value: string) => mockSetCookie(name, value),
  deleteCookie: vi.fn(),
}))

const mockTrackRegistration =
  vi.fn<(args: { userId: string; email?: string }) => void>()
vi.mock('helpers/analyticsHelper', () => ({
  trackRegistrationCompleted: (args: { userId: string; email?: string }) =>
    mockTrackRegistration(args),
}))
vi.mock('@shared/utils/analytics', () => ({
  getReadyAnalytics: vi.fn().mockResolvedValue(null),
}))

let replaceSpy: ReturnType<typeof vi.fn>

const setLocation = (search = '') => {
  Object.defineProperty(window, 'location', {
    configurable: true,
    value: { ...window.location, replace: replaceSpy, search },
  })
}

beforeEach(() => {
  mockSetCookie.mockClear()
  mockGetCookie.mockClear()
  mockGetCookie.mockImplementation(() => false)
  mockTrackRegistration.mockClear()
  replaceSpy = vi.fn()
  setLocation('')
  // Zero-org sessions probe gp-api for a pending invite on the invitee's
  // verified email (ENG-11027) — default it to none; the fallback-routing
  // tests below override it.
  api.mock('GET /v1/organizations/team/invites/mine', {
    status: 200,
    data: { invite: null },
  })
  api.mock('GET /v1/resident-join/panels', {
    status: 200,
    data: { panels: [] },
  })
})

afterEach(() => {
  vi.useRealTimers()
})

const orgFixture = {
  slug: 'org-one',
  name: 'Org One',
  positionName: null,
  position: null,
  district: null,
  electedOfficeId: null,
  campaignId: 1,
  status: 'active' as const,
}

const residentPanelFixture = (officeSlug = 'eo-resident-panel') => ({
  officeSlug,
  officeName: 'City Council',
  officialName: 'Dana Okafor',
  officialAvatarUrl: null,
})

// A resident holds a civic panel seat and no org membership, so a
// resident-only session is zero organizations plus one panel.
const mockResidentOnly = (officeSlug = 'eo-resident-panel') => {
  api.mock('GET /v1/organizations', {
    status: 200,
    data: { organizations: [] },
  })
  api.mock('GET /v1/resident-join/panels', {
    status: 200,
    data: { panels: [residentPanelFixture(officeSlug)] },
  })
}

describe('PostAuthRedirectPage', () => {
  it('happy path: orgs returned, resolves to /dashboard for active candidate', async () => {
    api.mock('GET /v1/organizations', {
      status: 200,
      data: { organizations: [orgFixture] },
    })
    api.mock('GET /v1/users/me', { status: 200, data: {} as any })
    api.mock('GET /v1/campaigns/mine/status', {
      status: 200,
      data: { status: 'candidate', slug: 'org-one' },
    })
    api.mock('GET /v1/elected-office/current', {
      status: 404,
      data: { message: 'none' },
    })
    api.mock('GET /v1/elected-office/mine', { status: 200, data: [] as any })

    render(<PostAuthRedirectPage />)

    await waitFor(() => expect(replaceSpy).toHaveBeenCalledWith('/dashboard'))
    expect(mockSetCookie).toHaveBeenCalledWith('organization-slug', 'org-one')
  })

  it('retry path: first orgs call fails, second succeeds; uses retry orgs', async () => {
    api.mockOrdered('GET /v1/organizations', [
      { status: 500, data: { message: 'transient' } },
      { status: 200, data: { organizations: [orgFixture] } },
    ])
    api.mock('GET /v1/users/me', { status: 200, data: {} as any })
    api.mock('GET /v1/campaigns/mine/status', {
      status: 200,
      data: { status: 'candidate', slug: 'org-one' },
    })
    api.mock('GET /v1/elected-office/current', {
      status: 404,
      data: { message: 'none' },
    })
    api.mock('GET /v1/elected-office/mine', { status: 200, data: [] as any })

    render(<PostAuthRedirectPage />)

    await waitFor(() => expect(replaceSpy).toHaveBeenCalledWith('/dashboard'), {
      timeout: 3000,
    })
    expect(mockSetCookie).toHaveBeenCalledWith('organization-slug', 'org-one')
  })

  it('exhausted-retries path: orgs call fails on every attempt; falls through to /onboarding/office-selection', async () => {
    api.mock('GET /v1/organizations', {
      status: 500,
      data: { message: 'down' },
    })
    api.mock('GET /v1/users/me', { status: 500, data: { message: 'down' } })
    api.mock('GET /v1/campaigns/mine/status', {
      status: 500,
      data: { message: 'down' },
    })
    api.mock('GET /v1/elected-office/current', {
      status: 500,
      data: { message: 'down' },
    })
    api.mock('GET /v1/elected-office/mine', {
      status: 500,
      data: { message: 'down' },
    })

    render(<PostAuthRedirectPage />)

    await waitFor(
      () =>
        expect(replaceSpy).toHaveBeenCalledWith('/onboarding/office-selection'),
      { timeout: 4000 },
    )
    expect(mockSetCookie).not.toHaveBeenCalled()
  })

  it('redirects to /login when not signed in', async () => {
    const clerkMod = await import('@clerk/nextjs')
    vi.mocked(clerkMod.useUser).mockReturnValueOnce({
      isSignedIn: false,
      isLoaded: true,
    } as any)

    render(<PostAuthRedirectPage />)

    await waitFor(() => expect(replaceSpy).toHaveBeenCalledWith('/login'))
  })

  it('routes to /team-invite ahead of an otherwise-active candidate status when Clerk publicMetadata carries a valid pending invite', async () => {
    const clerkMod = await import('@clerk/nextjs')
    vi.mocked(clerkMod.useUser).mockReturnValueOnce({
      isSignedIn: true,
      isLoaded: true,
      user: {
        primaryEmailAddress: { emailAddress: 'invitee@example.com' },
        publicMetadata: {
          organizationSlug: 'org-one',
          role: 'campaignAdmin',
          name: 'Invitee Name',
          invitedByUserId: 7,
        },
      },
    } as any)
    api.mock('GET /v1/organizations', {
      status: 200,
      data: { organizations: [orgFixture] },
    })
    api.mock('GET /v1/users/me', { status: 200, data: {} as any })
    api.mock('GET /v1/campaigns/mine/status', {
      status: 200,
      data: { status: 'candidate', slug: 'org-one' },
    })
    api.mock('GET /v1/elected-office/current', {
      status: 404,
      data: { message: 'none' },
    })
    api.mock('GET /v1/elected-office/mine', { status: 200, data: [] as any })

    render(<PostAuthRedirectPage />)

    await waitFor(() => expect(replaceSpy).toHaveBeenCalledWith('/team-invite'))
  })

  it('routes to /team-invite even when a ?next= param is present (pending invite takes priority)', async () => {
    setLocation('?next=%2Fdashboard%2Fbriefings')
    const clerkMod = await import('@clerk/nextjs')
    vi.mocked(clerkMod.useUser).mockReturnValueOnce({
      isSignedIn: true,
      isLoaded: true,
      user: {
        primaryEmailAddress: { emailAddress: 'invitee@example.com' },
        publicMetadata: {
          organizationSlug: 'org-one',
          role: 'campaignAdmin',
          name: 'Invitee Name',
          invitedByUserId: 7,
        },
      },
    } as any)
    api.mock('GET /v1/organizations', {
      status: 200,
      data: { organizations: [orgFixture] },
    })
    api.mock('GET /v1/users/me', { status: 200, data: {} as any })
    api.mock('GET /v1/campaigns/mine/status', {
      status: 200,
      data: { status: 'candidate', slug: 'org-one' },
    })
    api.mock('GET /v1/elected-office/current', {
      status: 404,
      data: { message: 'none' },
    })
    api.mock('GET /v1/elected-office/mine', { status: 200, data: [] as any })

    render(<PostAuthRedirectPage />)

    await waitFor(() => expect(replaceSpy).toHaveBeenCalledWith('/team-invite'))
  })

  it('ignores malformed Clerk publicMetadata and falls through to the normal candidate routing', async () => {
    const clerkMod = await import('@clerk/nextjs')
    vi.mocked(clerkMod.useUser).mockReturnValueOnce({
      isSignedIn: true,
      isLoaded: true,
      user: {
        primaryEmailAddress: { emailAddress: 'user@example.com' },
        // Missing required fields (role, name, invitedByUserId) — must never
        // be treated as a pending invite.
        publicMetadata: { organizationSlug: 'org-one' },
      },
    } as any)
    api.mock('GET /v1/organizations', {
      status: 200,
      data: { organizations: [orgFixture] },
    })
    api.mock('GET /v1/users/me', { status: 200, data: {} as any })
    api.mock('GET /v1/campaigns/mine/status', {
      status: 200,
      data: { status: 'candidate', slug: 'org-one' },
    })
    api.mock('GET /v1/elected-office/current', {
      status: 404,
      data: { message: 'none' },
    })
    api.mock('GET /v1/elected-office/mine', { status: 200, data: [] as any })

    render(<PostAuthRedirectPage />)

    await waitFor(() => expect(replaceSpy).toHaveBeenCalledWith('/dashboard'))
  })

  it('routes to /team-invite when a zero-org session has a pending invitation on its email (ENG-11027 fallback)', async () => {
    api.mock('GET /v1/organizations', {
      status: 200,
      data: { organizations: [] },
    })
    api.mock('GET /v1/organizations/team/invites/mine', {
      status: 200,
      data: {
        invite: { organizationSlug: 'org-one', role: 'campaignAdmin' },
      },
    })
    api.mock('GET /v1/users/me', { status: 200, data: {} as any })
    api.mock('GET /v1/campaigns/mine/status', {
      status: 200,
      data: { status: false },
    })
    api.mock('GET /v1/elected-office/current', { status: 404, data: {} })
    api.mock('GET /v1/elected-office/mine', { status: 200, data: [] })

    render(<PostAuthRedirectPage />)

    await waitFor(() => expect(replaceSpy).toHaveBeenCalledWith('/team-invite'))
  })

  it('does not probe for a pending invitation when the session already has an org', async () => {
    let mineProbed = false
    api.mock('GET /v1/organizations/team/invites/mine', () => {
      mineProbed = true
      return { status: 200, data: { invite: null } }
    })
    api.mock('GET /v1/organizations', {
      status: 200,
      data: { organizations: [orgFixture] },
    })
    api.mock('GET /v1/users/me', { status: 200, data: {} as any })
    api.mock('GET /v1/campaigns/mine/status', {
      status: 200,
      data: { status: 'candidate' },
    })
    api.mock('GET /v1/elected-office/current', { status: 404, data: {} })
    api.mock('GET /v1/elected-office/mine', { status: 200, data: [] })

    render(<PostAuthRedirectPage />)

    await waitFor(() => expect(replaceSpy).toHaveBeenCalledWith('/dashboard'))
    expect(mineProbed).toBe(false)
  })

  it('signup source + fresh createdAt: fires trackRegistrationCompleted and submits the CRM registration with the hubspotutk', async () => {
    setLocation('?source=signup')
    mockGetCookie.mockImplementation((name) =>
      name === 'hubspotutk' ? 'test-hutk-cookie' : false,
    )
    const crmRegistrationBodies: Array<{ hutk?: string }> = []
    api.mock('POST /v1/users/me/crm-registration', ({ body }) => {
      crmRegistrationBodies.push(body)
      return { status: 200, data: {} }
    })
    api.mock('GET /v1/organizations', {
      status: 200,
      data: { organizations: [orgFixture] },
    })
    api.mock('GET /v1/users/me', {
      status: 200,
      data: {
        id: 42,
        email: 'new-user@example.com',
        phone: '5551234567',
        createdAt: new Date().toISOString(),
      } as any,
    })
    api.mock('GET /v1/campaigns/mine/status', {
      status: 200,
      data: { status: 'candidate', slug: 'org-one' },
    })
    api.mock('GET /v1/elected-office/current', {
      status: 404,
      data: { message: 'none' },
    })
    api.mock('GET /v1/elected-office/mine', { status: 200, data: [] as any })

    render(<PostAuthRedirectPage />)

    await waitFor(() => expect(replaceSpy).toHaveBeenCalledWith('/dashboard'))
    expect(crmRegistrationBodies).toEqual([{ hutk: 'test-hutk-cookie' }])
    expect(mockTrackRegistration).toHaveBeenCalledTimes(1)
    expect(mockTrackRegistration).toHaveBeenCalledWith(
      expect.objectContaining({
        userId: '42',
        email: 'new-user@example.com',
      }),
    )
  })

  it('signup source + fresh createdAt, no hubspotutk cookie: still submits the CRM registration without a hutk', async () => {
    setLocation('?source=signup')
    const crmRegistrationBodies: Array<{ hutk?: string }> = []
    api.mock('POST /v1/users/me/crm-registration', ({ body }) => {
      crmRegistrationBodies.push(body)
      return { status: 200, data: {} }
    })
    api.mock('GET /v1/organizations', {
      status: 200,
      data: { organizations: [orgFixture] },
    })
    api.mock('GET /v1/users/me', {
      status: 200,
      data: {
        id: 42,
        email: 'new-user@example.com',
        phone: '5551234567',
        createdAt: new Date().toISOString(),
      } as any,
    })
    api.mock('GET /v1/campaigns/mine/status', {
      status: 200,
      data: { status: 'candidate', slug: 'org-one' },
    })
    api.mock('GET /v1/elected-office/current', {
      status: 404,
      data: { message: 'none' },
    })
    api.mock('GET /v1/elected-office/mine', { status: 200, data: [] as any })

    render(<PostAuthRedirectPage />)

    await waitFor(() => expect(replaceSpy).toHaveBeenCalledWith('/dashboard'))
    expect(crmRegistrationBodies).toEqual([{}])
  })

  it('signup source + stale createdAt: does NOT fire (URL-tampering guard)', async () => {
    setLocation('?source=signup')
    const crmRegistrationBodies: Array<{ hutk?: string }> = []
    api.mock('POST /v1/users/me/crm-registration', ({ body }) => {
      crmRegistrationBodies.push(body)
      return { status: 200, data: {} }
    })
    api.mock('GET /v1/organizations', {
      status: 200,
      data: { organizations: [orgFixture] },
    })
    api.mock('GET /v1/users/me', {
      status: 200,
      data: {
        id: 42,
        email: 'old-user@example.com',
        phone: '5551234567',
        createdAt: new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString(),
      } as any,
    })
    api.mock('GET /v1/campaigns/mine/status', {
      status: 200,
      data: { status: 'candidate', slug: 'org-one' },
    })
    api.mock('GET /v1/elected-office/current', {
      status: 404,
      data: { message: 'none' },
    })
    api.mock('GET /v1/elected-office/mine', { status: 200, data: [] as any })

    render(<PostAuthRedirectPage />)

    await waitFor(() => expect(replaceSpy).toHaveBeenCalledWith('/dashboard'))
    expect(mockTrackRegistration).not.toHaveBeenCalled()
    expect(crmRegistrationBodies).toEqual([])
  })

  it('next param: honors a same-origin deep link over the resolved path', async () => {
    setLocation('?next=%2Fdashboard%2Fbriefings')
    api.mock('GET /v1/organizations', {
      status: 200,
      data: { organizations: [orgFixture] },
    })
    api.mock('GET /v1/users/me', { status: 200, data: {} as any })
    api.mock('GET /v1/campaigns/mine/status', {
      status: 200,
      data: { status: 'candidate', slug: 'org-one' },
    })
    api.mock('GET /v1/elected-office/current', {
      status: 404,
      data: { message: 'none' },
    })
    api.mock('GET /v1/elected-office/mine', { status: 200, data: [] as any })

    render(<PostAuthRedirectPage />)

    await waitFor(() =>
      expect(replaceSpy).toHaveBeenCalledWith('/dashboard/briefings'),
    )
    // Org context is still established before navigating to the deep link.
    expect(mockSetCookie).toHaveBeenCalledWith('organization-slug', 'org-one')
  })

  it('next param: selects the elected-office org for a briefings deep link', async () => {
    setLocation('?next=%2Fdashboard%2Fbriefings')
    const electedOfficeOrg = {
      ...orgFixture,
      slug: 'serve-org',
      name: 'Serve Org',
      electedOfficeId: 'eo-123',
    }
    api.mock('GET /v1/organizations', {
      status: 200,
      // Campaign org first (resolveSlug would otherwise pick this one).
      data: { organizations: [orgFixture, electedOfficeOrg] },
    })
    api.mock('GET /v1/users/me', { status: 200, data: {} as any })
    api.mock('GET /v1/campaigns/mine/status', {
      status: 200,
      data: { status: 'candidate', slug: 'org-one' },
    })
    api.mock('GET /v1/elected-office/current', {
      status: 200,
      data: { id: 'eo-123', swornInDate: '2026-01-01' } as any,
    })
    api.mock('GET /v1/elected-office/mine', {
      status: 200,
      data: [{ id: 'eo-123', onboardingCompletedAt: '2026-02-01' }] as any,
    })

    render(<PostAuthRedirectPage />)

    await waitFor(() =>
      expect(mockSetCookie).toHaveBeenCalledWith(
        'organization-slug',
        'serve-org',
      ),
    )
    expect(replaceSpy).toHaveBeenCalledWith('/dashboard/briefings')
  })

  it('next param: lands in the office just onboarded when the user holds several', async () => {
    setLocation('?next=%2Fdashboard%2Fchief-of-staff&org=eo-2')
    const firstOfficeOrg = {
      ...orgFixture,
      slug: 'eo-1',
      electedOfficeId: 'eo-1',
    }
    const newOfficeOrg = {
      ...orgFixture,
      slug: 'eo-2',
      electedOfficeId: 'eo-2',
    }
    api.mock('GET /v1/organizations', {
      status: 200,
      data: { organizations: [firstOfficeOrg, newOfficeOrg] },
    })
    api.mock('GET /v1/users/me', { status: 200, data: {} as any })
    api.mock('GET /v1/campaigns/mine/status', {
      status: 404,
      data: { message: 'none' },
    })
    api.mock('GET /v1/elected-office/current', {
      status: 404,
      data: { message: 'none' },
    })
    api.mock('GET /v1/elected-office/mine', {
      status: 200,
      data: [
        { id: 1, onboardingCompletedAt: '2026-02-01' },
        { id: 2, onboardingCompletedAt: '2026-03-01' },
      ] as any,
    })

    render(<PostAuthRedirectPage />)

    await waitFor(() =>
      expect(mockSetCookie).toHaveBeenCalledWith('organization-slug', 'eo-2'),
    )
    expect(replaceSpy).toHaveBeenCalledWith('/dashboard/chief-of-staff')
  })

  it('next param: ignores protocol-relative/open-redirect values', async () => {
    setLocation('?next=%2F%2Fevil.com')
    api.mock('GET /v1/organizations', {
      status: 200,
      data: { organizations: [orgFixture] },
    })
    api.mock('GET /v1/users/me', { status: 200, data: {} as any })
    api.mock('GET /v1/campaigns/mine/status', {
      status: 200,
      data: { status: 'candidate', slug: 'org-one' },
    })
    api.mock('GET /v1/elected-office/current', {
      status: 404,
      data: { message: 'none' },
    })
    api.mock('GET /v1/elected-office/mine', { status: 200, data: [] as any })

    render(<PostAuthRedirectPage />)

    await waitFor(() => expect(replaceSpy).toHaveBeenCalledWith('/dashboard'))
  })

  it('routes an incomplete serve-lead EO (no campaign) to serve onboarding even when a campaign org is listed first', async () => {
    const electedOfficeOrg = {
      ...orgFixture,
      slug: 'serve-org',
      name: 'Serve Org',
      electedOfficeId: 'eo-9',
    }
    api.mock('GET /v1/organizations', {
      status: 200,
      // Campaign org first; resolveSlug picks it so /current 404s for the EO.
      data: { organizations: [orgFixture, electedOfficeOrg] },
    })
    api.mock('GET /v1/users/me', { status: 200, data: {} as any })
    // No active campaign — the EO branch should take over.
    api.mock('GET /v1/campaigns/mine/status', {
      status: 404,
      data: { message: 'none' },
    })
    api.mock('GET /v1/elected-office/current', {
      status: 404,
      data: { message: 'none' },
    })
    // A genuine serve lead: incomplete onboarding AND no campaign of origin.
    api.mock('GET /v1/elected-office/mine', {
      status: 200,
      data: [
        { id: 'eo-9', onboardingCompletedAt: null, campaignId: null },
      ] as any,
    })

    render(<PostAuthRedirectPage />)

    await waitFor(() =>
      expect(replaceSpy).toHaveBeenCalledWith('/serve/onboarding'),
    )
  })

  it('routes a just-won, win-origin EO (has campaign, no term dates) to the dashboard, not serve onboarding', async () => {
    // The just-won routing bug: an office created by winning a campaign carries a
    // campaignId and has already onboarded as a candidate, so a missing
    // onboardingCompletedAt/term date must NOT drag it into serve onboarding.
    const electedOfficeOrg = {
      ...orgFixture,
      slug: 'serve-org',
      name: 'Serve Org',
      electedOfficeId: 'eo-win',
    }
    api.mock('GET /v1/organizations', {
      status: 200,
      data: { organizations: [orgFixture, electedOfficeOrg] },
    })
    api.mock('GET /v1/users/me', { status: 200, data: {} as any })
    api.mock('GET /v1/campaigns/mine/status', {
      status: 404,
      data: { message: 'none' },
    })
    api.mock('GET /v1/elected-office/current', {
      status: 404,
      data: { message: 'none' },
    })
    api.mock('GET /v1/elected-office/mine', {
      status: 200,
      data: [
        {
          id: 'eo-win',
          onboardingCompletedAt: null,
          campaignId: 7,
          termStartDate: null,
          termEndDate: null,
        },
      ] as any,
    })

    render(<PostAuthRedirectPage />)

    await waitFor(() => expect(replaceSpy).toHaveBeenCalledWith('/dashboard'))
  })

  it('routes to /dashboard (not serve onboarding) when an EO org exists but no EO record resolves', async () => {
    // Legacy win→serve user: an elected-office org is present, but /current
    // 404s (campaign org sorts first) and /mine returns empty. With no
    // resolvable EO record we must default to "complete" and land on
    // /dashboard rather than looping back into /serve/onboarding every login.
    const electedOfficeOrg = {
      ...orgFixture,
      slug: 'serve-org',
      name: 'Serve Org',
      electedOfficeId: 'eo-legacy',
    }
    api.mock('GET /v1/organizations', {
      status: 200,
      data: { organizations: [orgFixture, electedOfficeOrg] },
    })
    api.mock('GET /v1/users/me', { status: 200, data: {} as any })
    api.mock('GET /v1/campaigns/mine/status', {
      status: 404,
      data: { message: 'none' },
    })
    api.mock('GET /v1/elected-office/current', {
      status: 404,
      data: { message: 'none' },
    })
    api.mock('GET /v1/elected-office/mine', { status: 200, data: [] as any })

    render(<PostAuthRedirectPage />)

    await waitFor(() => expect(replaceSpy).toHaveBeenCalledWith('/dashboard'))
  })

  // ENG-11052: this is the client-side OTP counterpart to
  // candidateAccess.ts's server-side isActiveOrgVolunteer — a volunteer who
  // authenticates via /post-auth-redirect (rather than through a
  // server-rendered page) must land on /volunteer, not be misrouted into
  // onboarding because campaignStatus reads false for them.
  it('routes an active-org volunteer to /volunteer', async () => {
    const volunteerOrg = { ...orgFixture, role: 'volunteer' as const }
    api.mock('GET /v1/organizations', {
      status: 200,
      data: { organizations: [volunteerOrg] },
    })
    api.mock('GET /v1/users/me', { status: 200, data: {} as any })
    api.mock('GET /v1/campaigns/mine/status', {
      status: 200,
      data: { status: false },
    })
    api.mock('GET /v1/elected-office/current', {
      status: 404,
      data: { message: 'none' },
    })
    api.mock('GET /v1/elected-office/mine', { status: 200, data: [] as any })

    render(<PostAuthRedirectPage />)

    await waitFor(() => expect(replaceSpy).toHaveBeenCalledWith('/volunteer'))
  })

  // A candidate who also sits on a panel still routes to their own dashboard:
  // they hold organizations, so they are not resident-only and the panel stays
  // a shell destination, never their sign-in home.
  it('routes a candidate who also holds a panel seat to their dashboard', async () => {
    api.mock('GET /v1/organizations', {
      status: 200,
      data: { organizations: [orgFixture] },
    })
    api.mock('GET /v1/resident-join/panels', {
      status: 200,
      data: { panels: [residentPanelFixture('eo-resident-panel')] },
    })
    api.mock('GET /v1/users/me', { status: 200, data: { roles: [] } as any })
    api.mock('GET /v1/campaigns/mine/status', {
      status: 200,
      data: { status: 'candidate' },
    })
    api.mock('GET /v1/elected-office/current', {
      status: 200,
      data: { id: 'eo-1' } as any,
    })
    api.mock('GET /v1/elected-office/mine', {
      status: 200,
      data: [
        { id: 'eo-1', onboardingCompletedAt: '2026-01-01T00:00:00.000Z' },
      ] as any,
    })

    render(<PostAuthRedirectPage />)

    await waitFor(() => expect(replaceSpy).toHaveBeenCalledWith('/dashboard'))
  })

  // Residents sign up through /join with no phone by design, and the phone
  // step is not limited to fresh sign-ups. Without an exemption it gated their
  // one page behind a required form on every later login. The signal is the
  // panel seat, because a resident holds no org membership.
  it('does not force a resident-only account through the phone step', async () => {
    setLocation('')
    mockResidentOnly()
    api.mock('GET /v1/users/me', {
      status: 200,
      data: {
        roles: [],
        phone: null,
        createdAt: new Date().toISOString(),
      } as any,
    })
    api.mock('GET /v1/campaigns/mine/status', {
      status: 200,
      data: { status: false },
    })
    api.mock('GET /v1/elected-office/current', {
      status: 404,
      data: { message: 'none' },
    })
    api.mock('GET /v1/elected-office/mine', { status: 200, data: [] as any })

    render(<PostAuthRedirectPage />)

    await waitFor(() =>
      expect(replaceSpy).toHaveBeenCalledWith('/resident/eo-resident-panel'),
    )
    expect(replaceSpy).not.toHaveBeenCalledWith(
      expect.stringContaining('/sign-up/phone'),
    )
  })

  // A brand-new zero-org signup has no panel seat either, so it still collects
  // the phone — it must not be mistaken for a resident-only account.
  it('still forces a brand-new zero-org signup through the phone step', async () => {
    setLocation('')
    api.mock('GET /v1/organizations', {
      status: 200,
      data: { organizations: [] },
    })
    api.mock('GET /v1/resident-join/panels', {
      status: 200,
      data: { panels: [] },
    })
    api.mock('GET /v1/users/me', {
      status: 200,
      data: {
        phone: null,
        createdAt: new Date().toISOString(),
      } as any,
    })
    api.mock('GET /v1/campaigns/mine/status', {
      status: 200,
      data: { status: false },
    })
    api.mock('GET /v1/elected-office/current', {
      status: 404,
      data: { message: 'none' },
    })
    api.mock('GET /v1/elected-office/mine', { status: 200, data: [] as any })

    render(<PostAuthRedirectPage />)

    await waitFor(() =>
      expect(replaceSpy).toHaveBeenCalledWith('/sign-up/phone'),
    )
  })

  // A resident-only account is zero-org, so it still gets the pending-invite
  // probe (an invite is still for them). No invite means they land on their
  // panel page.
  it('sends a resident-only account to its panel when the invite probe finds no invite', async () => {
    setLocation('')
    mockResidentOnly()
    api.mock('GET /v1/users/me', {
      status: 200,
      data: {
        roles: [],
        phone: null,
        createdAt: '2025-01-01T00:00:00Z',
      } as any,
    })
    api.mock('GET /v1/campaigns/mine/status', {
      status: 200,
      data: { status: false },
    })
    api.mock('GET /v1/elected-office/current', {
      status: 404,
      data: { message: 'none' },
    })
    api.mock('GET /v1/elected-office/mine', { status: 200, data: [] as any })
    api.mock('GET /v1/organizations/team/invites/mine', {
      status: 200,
      data: { invite: null },
    })

    render(<PostAuthRedirectPage />)

    await waitFor(() =>
      expect(replaceSpy).toHaveBeenCalledWith('/resident/eo-resident-panel'),
    )
    expect(replaceSpy).not.toHaveBeenCalledWith('/team-invite')
  })

  it('routes a resident-only account to its panel page', async () => {
    mockResidentOnly()
    api.mock('GET /v1/users/me', { status: 200, data: { roles: [] } as any })
    api.mock('GET /v1/campaigns/mine/status', {
      status: 200,
      data: { status: false },
    })
    api.mock('GET /v1/elected-office/current', {
      status: 404,
      data: { message: 'none' },
    })
    api.mock('GET /v1/elected-office/mine', { status: 200, data: [] as any })

    render(<PostAuthRedirectPage />)

    await waitFor(() =>
      expect(replaceSpy).toHaveBeenCalledWith('/resident/eo-resident-panel'),
    )
  })

  // A failed org read is not proof of zero orgs. Every attempt fails while
  // the panel list still answers with a seat: the panel member must not be
  // classified resident-only and sent off their account on an unread answer.
  it('does not send a panel member to the resident page when the org list fails', async () => {
    api.mockOrdered('GET /v1/organizations', [
      { status: 500, data: { message: 'boom' } },
      { status: 500, data: { message: 'boom' } },
      { status: 500, data: { message: 'boom' } },
    ])
    api.mock('GET /v1/resident-join/panels', {
      status: 200,
      data: { panels: [residentPanelFixture()] },
    })
    api.mock('GET /v1/users/me', {
      status: 200,
      data: {
        roles: [],
        phone: '5551234567',
        createdAt: '2025-01-01T00:00:00Z',
      } as any,
    })
    api.mock('GET /v1/campaigns/mine/status', {
      status: 404,
      data: { message: 'none' },
    })
    api.mock('GET /v1/elected-office/current', {
      status: 404,
      data: { message: 'none' },
    })
    api.mock('GET /v1/elected-office/mine', { status: 200, data: [] as any })

    render(<PostAuthRedirectPage />)

    await waitFor(
      () =>
        expect(replaceSpy).toHaveBeenCalledWith('/onboarding/office-selection'),
      { timeout: 4000 },
    )
    expect(replaceSpy).not.toHaveBeenCalledWith(
      expect.stringContaining('/resident/'),
    )
  })

  // ENG-11071 repro (failure mode a): a cold login can race Clerk's
  // cookie/JWT propagation, failing the orgs fetch's single retry and
  // misrouting an established volunteer into candidate onboarding. Two
  // failures followed by a third, successful attempt exercises exactly the
  // gap the old single-retry code couldn't cover.
  it('cold-login race: orgs fetch fails twice, succeeds on a 3rd attempt; volunteer still routes to /volunteer', async () => {
    const volunteerOrg = { ...orgFixture, role: 'volunteer' as const }
    api.mockOrdered('GET /v1/organizations', [
      { status: 401, data: { message: 'auth not propagated yet' } },
      { status: 401, data: { message: 'auth not propagated yet' } },
      { status: 200, data: { organizations: [volunteerOrg] } },
    ])
    api.mock('GET /v1/users/me', { status: 200, data: {} as any })
    api.mock('GET /v1/campaigns/mine/status', {
      status: 403,
      data: { message: 'forbidden for volunteers' },
    })
    api.mock('GET /v1/elected-office/current', {
      status: 404,
      data: { message: 'none' },
    })
    api.mock('GET /v1/elected-office/mine', { status: 200, data: [] as any })

    render(<PostAuthRedirectPage />)

    await waitFor(() => expect(replaceSpy).toHaveBeenCalledWith('/volunteer'), {
      timeout: 4000,
    })
    expect(replaceSpy).not.toHaveBeenCalledWith('/onboarding/office-selection')
  })

  // ENG-11071: the outer catch's "onboarding is the safe default" fallback is
  // wrong for a confirmed volunteer — it would create them a campaign. Force
  // the resolver to throw after `activeOrgIsVolunteer` has already been
  // established (organizations resolved successfully) and confirm the catch
  // lands on /dashboard instead.
  it('outer catch: resolver throws after a volunteer-role org is confirmed; falls back to /dashboard, not onboarding', async () => {
    const resolverSpy = vi
      .spyOn(resolverModule, 'resolvePostAuthRedirectPath')
      .mockImplementationOnce(() => {
        throw new Error('boom')
      })
    const volunteerOrg = { ...orgFixture, role: 'volunteer' as const }
    api.mock('GET /v1/organizations', {
      status: 200,
      data: { organizations: [volunteerOrg] },
    })
    api.mock('GET /v1/users/me', { status: 200, data: {} as any })
    api.mock('GET /v1/campaigns/mine/status', {
      status: 403,
      data: { message: 'forbidden for volunteers' },
    })
    api.mock('GET /v1/elected-office/current', {
      status: 404,
      data: { message: 'none' },
    })
    api.mock('GET /v1/elected-office/mine', { status: 200, data: [] as any })

    render(<PostAuthRedirectPage />)

    await waitFor(() => expect(replaceSpy).toHaveBeenCalledWith('/dashboard'))
    expect(replaceSpy).not.toHaveBeenCalledWith('/onboarding/office-selection')
    resolverSpy.mockRestore()
  })

  // A resident-only account has no campaign and no seat, so candidate
  // onboarding here is the same actively-destructive default it is for a
  // volunteer. The catch reads `residentOnlySlug`, declared beside
  // `activeOrgIsVolunteer` for exactly this reason.
  it('outer catch: resolver throws after a resident-only panel seat is confirmed; sends them to their shell, not onboarding', async () => {
    const resolverSpy = vi
      .spyOn(resolverModule, 'resolvePostAuthRedirectPath')
      .mockImplementationOnce(() => {
        throw new Error('boom')
      })
    mockResidentOnly()
    api.mock('GET /v1/users/me', {
      status: 200,
      data: {
        roles: [],
        phone: null,
        createdAt: '2025-01-01T00:00:00Z',
      } as any,
    })
    api.mock('GET /v1/campaigns/mine/status', { status: 404, data: {} })
    api.mock('GET /v1/elected-office/current', { status: 404, data: {} })
    api.mock('GET /v1/elected-office/mine', { status: 200, data: [] })

    render(<PostAuthRedirectPage />)

    await waitFor(() =>
      expect(replaceSpy).toHaveBeenCalledWith('/resident/eo-resident-panel'),
    )
    expect(replaceSpy).not.toHaveBeenCalledWith('/onboarding/office-selection')
    resolverSpy.mockRestore()
  })

  // ENG-11072: gp-api's UseCampaignGuard fails closed on a volunteer
  // membership, so this call always 403s for one — skip it outright rather
  // than firing a request whose response is thrown away either way. The null
  // this produces behaves identically to the `{ status: false }` a real
  // 403/200-false response would produce, in every branch of
  // resolvePostAuthRedirectPath.
  it('does not request /v1/campaigns/mine/status for a volunteer-role active org', async () => {
    let statusProbed = false
    api.mock('GET /v1/campaigns/mine/status', () => {
      statusProbed = true
      return { status: 200, data: { status: false } }
    })
    const volunteerOrg = { ...orgFixture, role: 'volunteer' as const }
    api.mock('GET /v1/organizations', {
      status: 200,
      data: { organizations: [volunteerOrg] },
    })
    api.mock('GET /v1/users/me', { status: 200, data: {} as any })
    api.mock('GET /v1/elected-office/current', {
      status: 404,
      data: { message: 'none' },
    })
    api.mock('GET /v1/elected-office/mine', { status: 200, data: [] as any })

    render(<PostAuthRedirectPage />)

    await waitFor(() => expect(replaceSpy).toHaveBeenCalledWith('/volunteer'))
    expect(statusProbed).toBe(false)
  })

  it('login (no source param): does not fire trackRegistrationCompleted', async () => {
    api.mock('GET /v1/organizations', {
      status: 200,
      data: { organizations: [orgFixture] },
    })
    api.mock('GET /v1/users/me', {
      status: 200,
      data: {
        id: 42,
        email: 'returning@example.com',
        phone: '5551234567',
        createdAt: new Date().toISOString(),
      } as any,
    })
    api.mock('GET /v1/campaigns/mine/status', {
      status: 200,
      data: { status: 'candidate', slug: 'org-one' },
    })
    api.mock('GET /v1/elected-office/current', {
      status: 404,
      data: { message: 'none' },
    })
    api.mock('GET /v1/elected-office/mine', { status: 200, data: [] as any })

    render(<PostAuthRedirectPage />)

    await waitFor(() => expect(replaceSpy).toHaveBeenCalledWith('/dashboard'))
    expect(mockTrackRegistration).not.toHaveBeenCalled()
  })

  describe('phone step (ENG-11538)', () => {
    const mockRest = () => {
      api.mock('GET /v1/organizations', {
        status: 200,
        data: { organizations: [orgFixture] },
      })
      api.mock('GET /v1/campaigns/mine/status', {
        status: 200,
        data: { status: 'candidate', slug: 'org-one' },
      })
      api.mock('GET /v1/elected-office/current', {
        status: 404,
        data: { message: 'none' },
      })
      api.mock('GET /v1/elected-office/mine', { status: 200, data: [] as any })
    }

    it('sends a recent account with no phone to /sign-up/phone before registration tracking', async () => {
      setLocation('?source=signup')
      mockRest()
      api.mock('GET /v1/users/me', {
        status: 200,
        data: {
          id: 7,
          phone: null,
          createdAt: new Date().toISOString(),
        } as any,
      })

      render(<PostAuthRedirectPage />)

      await waitFor(() =>
        expect(replaceSpy).toHaveBeenCalledWith('/sign-up/phone'),
      )
      expect(mockTrackRegistration).not.toHaveBeenCalled()
    })

    it('keeps a deep link through the phone step', async () => {
      setLocation('?next=%2Fdashboard%2Fbriefings')
      mockRest()
      api.mock('GET /v1/users/me', {
        status: 200,
        data: { createdAt: new Date().toISOString() } as any,
      })

      render(<PostAuthRedirectPage />)

      await waitFor(() =>
        expect(replaceSpy).toHaveBeenCalledWith(
          '/sign-up/phone?next=%2Fdashboard%2Fbriefings',
        ),
      )
    })

    // A zero-org account is "every org is resident" too, because `[].every` is
    // true. The resident exemption has to require a panel actually held, or a
    // brand-new sign-up skips the phone step it was never exempted from.
    it('still sends a brand-new zero-org account with no phone to the phone step', async () => {
      api.mock('GET /v1/organizations', {
        status: 200,
        data: { organizations: [] },
      })
      api.mock('GET /v1/users/me', {
        status: 200,
        data: {
          id: 7,
          roles: [],
          phone: null,
          createdAt: new Date().toISOString(),
        } as any,
      })
      api.mock('GET /v1/campaigns/mine/status', { status: 404, data: {} })
      api.mock('GET /v1/elected-office/current', { status: 404, data: {} })
      api.mock('GET /v1/elected-office/mine', { status: 200, data: [] })

      render(<PostAuthRedirectPage />)

      await waitFor(() =>
        expect(replaceSpy).toHaveBeenCalledWith('/sign-up/phone'),
      )
      expect(replaceSpy).not.toHaveBeenCalledWith('/resident/null')
    })

    it('does not ask an account created before the phone step shipped', async () => {
      mockRest()
      api.mock('GET /v1/users/me', {
        status: 200,
        data: {
          phone: null,
          createdAt: '2025-01-01T00:00:00Z',
        } as any,
      })

      render(<PostAuthRedirectPage />)

      await waitFor(() => expect(replaceSpy).toHaveBeenCalledWith('/dashboard'))
    })
  })
})
