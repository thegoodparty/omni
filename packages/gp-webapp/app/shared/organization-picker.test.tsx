import { describe, it, expect, vi, beforeEach } from 'vitest'
import type { ReactNode } from 'react'
import { screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { useQuery } from '@tanstack/react-query'
import { render, testQueryClient } from 'helpers/test-utils/render'
import { api } from 'helpers/test-utils/api-mocking'
import { Eligibility, Organization } from 'gpApi/api-endpoints'
import { EVENTS, trackEvent } from 'helpers/analyticsHelper'
import { SidebarProvider } from '@styleguide'
import { outreachDetailQueryKey } from 'app/dashboard/outreach/v2/useOutreachDetail'
import {
  OrganizationProvider,
  OrganizationPicker,
  ResidentOrgSwitcher,
  orgHomePath,
  useOrganization,
} from './organization-picker'
import { FeatureFlagsContext } from './experiments/FeatureFlagsProvider'

const mockRouterPush = vi.fn()
const mockRouterReplace = vi.fn()
const mockRouterRefresh = vi.fn()

vi.mock('next/navigation', async (importOriginal) => {
  const actual = await importOriginal<typeof import('next/navigation')>()
  return {
    ...actual,
    useRouter: vi.fn(() => ({
      push: mockRouterPush,
      replace: mockRouterReplace,
      refresh: mockRouterRefresh,
    })),
    usePathname: vi.fn(() => '/dashboard'),
  }
})

vi.mock('@styleguide/hooks/use-mobile', () => ({
  useIsMobile: vi.fn(() => false),
}))

vi.mock('./layouts/navigation/HeaderLogo', () => ({
  HeaderLogo: () => <div data-testid="header-logo" />,
}))

const { mockBadgePlan } = vi.hoisted(() => ({
  mockBadgePlan: { current: 'free' as string },
}))
vi.mock('app/dashboard/shared/plan/useBadgePlan', () => ({
  useBadgePlan: () => mockBadgePlan.current,
}))

const mockSetCookie = vi.fn<(name: string, value: string) => void>()
const mockGetCookie = vi.fn<(name: string) => string | false>(() => false)
vi.mock('helpers/cookieHelper', () => ({
  getCookie: (name: string) => mockGetCookie(name),
  setCookie: (name: string, value: string) => mockSetCookie(name, value),
  deleteCookie: vi.fn(),
}))

// Keep EVENTS real (asserting on the registered name strings) but stub the
// network-bound tracker.
vi.mock('helpers/analyticsHelper', async (importOriginal) => {
  const actual =
    await importOriginal<typeof import('helpers/analyticsHelper')>()
  return { ...actual, trackEvent: vi.fn() }
})

const orgs: Organization[] = [
  {
    slug: 'org-one',
    name: 'Organization One',
    positionName: null,
    position: null,
    district: null,
    electedOfficeId: null,
    campaignId: 1,
    status: 'active',
  },
  {
    slug: 'org-two',
    name: 'Organization Two',
    positionName: null,
    position: null,
    district: null,
    electedOfficeId: 'eo-1',
    campaignId: 2,
    status: 'active',
  },
  {
    slug: 'org-three',
    name: 'Organization Three',
    positionName: null,
    position: null,
    district: null,
    electedOfficeId: null,
    campaignId: null,
    status: 'past',
  },
]

beforeEach(() => {
  testQueryClient.clear()
  mockSetCookie.mockClear()
  mockGetCookie.mockReset().mockReturnValue(false)
  mockRouterPush.mockClear()
  mockRouterReplace.mockClear()
  mockRouterRefresh.mockClear()
  vi.mocked(trackEvent).mockClear()
})

describe('OrganizationProvider', () => {
  it('provides the first organization as default when no initial slug is set', () => {
    const Probe = () => {
      const org = useOrganization()
      return <div data-testid="org">{org?.slug}</div>
    }

    render(
      <OrganizationProvider initialOrganizations={orgs}>
        <Probe />
      </OrganizationProvider>,
    )

    // gp-api orders the list so the default org is first — see
    // listOrganizations. The client does not re-rank it.
    expect(screen.getByTestId('org')).toHaveTextContent('org-one')
  })

  it('selects the org matching the initialSlug prop', () => {
    const Probe = () => {
      const org = useOrganization()
      return <div data-testid="org">{org?.slug}</div>
    }

    render(
      <OrganizationProvider initialOrganizations={orgs} initialSlug="org-two">
        <Probe />
      </OrganizationProvider>,
    )

    expect(screen.getByTestId('org')).toHaveTextContent('org-two')
  })

  it('falls back to the cookie when no initialSlug is provided', () => {
    mockGetCookie.mockImplementation((name: string) =>
      name === 'organization-slug' ? 'org-two' : false,
    )

    const Probe = () => {
      const org = useOrganization()
      return <div data-testid="org">{org?.slug}</div>
    }

    render(
      <OrganizationProvider initialOrganizations={orgs}>
        <Probe />
      </OrganizationProvider>,
    )

    expect(screen.getByTestId('org')).toHaveTextContent('org-two')
  })

  it('falls back to first org when initialSlug does not match any org', () => {
    const Probe = () => {
      const org = useOrganization()
      return <div data-testid="org">{org?.slug}</div>
    }

    render(
      <OrganizationProvider
        initialOrganizations={orgs}
        initialSlug="nonexistent"
      >
        <Probe />
      </OrganizationProvider>,
    )

    expect(screen.getByTestId('org')).toHaveTextContent('org-one')
  })

  it('renders children without context when no organizations exist', () => {
    render(
      <OrganizationProvider initialOrganizations={[]}>
        <div data-testid="child">hello</div>
      </OrganizationProvider>,
    )

    expect(screen.getByTestId('child')).toHaveTextContent('hello')
  })

  it('does not throw when reading electedOfficeId with no organizations (dashboard layout pattern)', () => {
    const Probe = () => {
      const organization = useOrganization()
      const isElectedOffice = !!organization?.electedOfficeId
      return <div data-testid="elected">{String(isElectedOffice)}</div>
    }

    render(
      <OrganizationProvider initialOrganizations={[]}>
        <Probe />
      </OrganizationProvider>,
    )

    expect(screen.getByTestId('elected')).toHaveTextContent('false')
  })

  it('resolves the org after initialOrganizations transitions from empty to populated', async () => {
    const Probe = () => {
      const org = useOrganization()
      return <div data-testid="org">{org?.slug ?? 'none'}</div>
    }

    const { rerender } = render(
      <OrganizationProvider initialOrganizations={[]}>
        <Probe />
      </OrganizationProvider>,
    )

    expect(screen.getByTestId('org')).toHaveTextContent('none')

    rerender(
      <OrganizationProvider initialOrganizations={orgs}>
        <Probe />
      </OrganizationProvider>,
    )

    await waitFor(() => {
      expect(screen.getByTestId('org')).toHaveTextContent('org-one')
    })
  })

  it('resolves to the cookie-pointed org after initialOrganizations populates (effect-path fallback)', async () => {
    mockGetCookie.mockImplementation((name: string) =>
      name === 'organization-slug' ? 'org-two' : false,
    )

    const Probe = () => {
      const org = useOrganization()
      return <div data-testid="org">{org?.slug ?? 'none'}</div>
    }

    const { rerender } = render(
      <OrganizationProvider initialOrganizations={[]}>
        <Probe />
      </OrganizationProvider>,
    )

    rerender(
      <OrganizationProvider initialOrganizations={orgs}>
        <Probe />
      </OrganizationProvider>,
    )

    await waitFor(() => {
      expect(screen.getByTestId('org')).toHaveTextContent('org-two')
    })
  })

  it('rewrites the cookie when initialSlug points to an org not in the list (stale-cookie fallback)', async () => {
    mockGetCookie.mockImplementation((name: string) =>
      name === 'organization-slug' ? 'stale-org' : false,
    )

    const Probe = () => {
      const org = useOrganization()
      return <div data-testid="org">{org?.slug ?? 'none'}</div>
    }

    render(
      <OrganizationProvider initialOrganizations={orgs} initialSlug="stale-org">
        <Probe />
      </OrganizationProvider>,
    )

    expect(screen.getByTestId('org')).toHaveTextContent('org-one')

    await waitFor(() => {
      expect(mockSetCookie).toHaveBeenCalledWith('organization-slug', 'org-one')
    })
  })

  it('throws when useOrganization is used outside the provider', () => {
    const Probe = () => {
      useOrganization()
      return null
    }

    expect(() => render(<Probe />)).toThrow(
      'useOrganization must be used within OrganizationProvider',
    )
  })
})

// Default: ineligible, so existing picker tests render no "run for" actions.
const ineligible: Eligibility = {
  hasActiveCampaign: true,
  holdsOffice: false,
  canStartCampaign: false,
  canGainOffice: true,
  reelectionOfficeSlug: null,
}

const renderPicker = (
  initialOrganizations: Organization[] = orgs,
  eligibility: Eligibility = ineligible,
) => {
  api.mock('GET /v1/eligibility', { status: 200, data: eligibility })
  return render(
    <SidebarProvider>
      <OrganizationProvider initialOrganizations={initialOrganizations}>
        <OrganizationPicker />
      </OrganizationProvider>
    </SidebarProvider>,
  )
}

describe('OrganizationPicker', () => {
  it('renders nothing when there are no organizations', () => {
    renderPicker([])
    expect(screen.queryByText('GoodParty.org')).not.toBeInTheDocument()
  })

  it('displays the selected organization name', () => {
    renderPicker()
    expect(screen.getByText('Organization One')).toBeInTheDocument()
  })

  it('shows all organizations in the dropdown', async () => {
    const user = userEvent.setup()
    renderPicker()

    await user.click(screen.getByText('Organization One'))

    const allOrgOneElements = screen.getAllByText('Organization One')
    expect(allOrgOneElements.length).toBeGreaterThanOrEqual(2)
    expect(screen.getByText('Organization Two')).toBeInTheDocument()
    expect(screen.getByText('Organization Three')).toBeInTheDocument()
  })

  it('sets the cookie when switching orgs', async () => {
    const user = userEvent.setup()
    renderPicker()

    await user.click(screen.getByText('Organization One'))
    await user.click(screen.getByText('Organization Two'))

    await waitFor(() => {
      expect(mockSetCookie).toHaveBeenCalledWith('organization-slug', 'org-two')
    })
  })

  it('routes to /dashboard/chief-of-staff when switching to an elected office org', async () => {
    const user = userEvent.setup()
    renderPicker()

    await user.click(screen.getByText('Organization One'))
    await user.click(screen.getByText('Organization Two'))

    await waitFor(() => {
      expect(mockRouterPush).toHaveBeenCalledWith('/dashboard/chief-of-staff')
    })
  })

  // The dashboard's own picker is the other way in, and it must apply the same
  // rule: picking a panel navigates to it without making it the ambient org,
  // or the next /dashboard/* request carries it as X-Organization-Slug and
  // 403s on every org-scoped call.
  it('visits a resident panel without writing it into the cookie', async () => {
    const user = userEvent.setup()
    const panel = {
      ...(orgs[0] as Organization),
      slug: 'eo-panel',
      name: 'Panel',
      electedOfficeId: 'eo-1',
      campaignId: null,
      role: 'resident' as const,
    }
    renderPicker([...orgs, panel])
    mockSetCookie.mockClear()

    await user.click(screen.getByText('Organization One'))
    await user.click(screen.getByText('Panel'))

    await waitFor(() => {
      expect(mockRouterPush).toHaveBeenCalledWith('/resident/eo-panel')
    })
    expect(mockSetCookie).not.toHaveBeenCalledWith(
      'organization-slug',
      'eo-panel',
    )
  })

  it('routes to /dashboard when switching to a non-elected-office org', async () => {
    const user = userEvent.setup()
    mockGetCookie.mockImplementation((name: string) =>
      name === 'organization-slug' ? 'org-two' : false,
    )
    renderPicker()

    await user.click(screen.getByText('Organization Two'))
    await user.click(screen.getByText('Organization One'))

    await waitFor(() => {
      expect(mockRouterPush).toHaveBeenCalledWith('/dashboard')
    })
    expect(mockRouterPush).not.toHaveBeenCalledWith('/dashboard/briefings')
  })

  // ENG-11052: a switch onto an org where the viewer is a volunteer lands on
  // the reductive /volunteer shell, not the campaign dashboard.
  it('routes to /volunteer when switching to an org where the viewer is a volunteer', async () => {
    const user = userEvent.setup()
    renderPicker(
      orgs.map((org, i) => ({
        ...org,
        role: i === 1 ? ('volunteer' as const) : ('owner' as const),
      })),
    )

    await user.click(screen.getByText('Organization One'))
    // Organization Two (index 1) is the volunteer-role destination.
    await user.click(screen.getByText('Organization Two'))

    await waitFor(() => {
      expect(mockRouterPush).toHaveBeenCalledWith('/volunteer')
    })
  })

  it('fetches organizations from the API', async () => {
    const updatedOrgs: Organization[] = [
      {
        slug: 'fetched',
        name: 'Fetched Org',
        positionName: null,
        position: null,
        district: null,
        electedOfficeId: null,
        campaignId: 10,
        status: 'active',
      },
    ]

    api.mock('GET /v1/organizations', {
      status: 200,
      data: { organizations: updatedOrgs },
    })

    testQueryClient.setDefaultOptions({
      queries: { staleTime: 0, retry: false },
    })

    renderPicker()

    await waitFor(() => {
      expect(screen.getByText('Fetched Org')).toBeInTheDocument()
    })

    testQueryClient.setDefaultOptions({
      queries: { staleTime: 1000 * 60 * 5, retry: 2 },
    })
  })

  it('badges the switcher by plan: TEAM on Team, PRO on Pro, none on Free', () => {
    mockBadgePlan.current = 'team'
    const { unmount } = renderPicker()
    expect(screen.getByRole('img', { name: 'TEAM' })).toBeInTheDocument()
    unmount()

    mockBadgePlan.current = 'pro'
    const pro = renderPicker()
    expect(screen.getByRole('img', { name: 'PRO' })).toBeInTheDocument()
    expect(screen.queryByRole('img', { name: 'TEAM' })).toBeNull()
    pro.unmount()

    mockBadgePlan.current = 'free'
    renderPicker()
    expect(screen.queryByRole('img', { name: 'PRO' })).toBeNull()
    expect(screen.queryByRole('img', { name: 'TEAM' })).toBeNull()
  })

  it('renders past organizations grayed with a "Past" label', async () => {
    const user = userEvent.setup()
    renderPicker()

    await user.click(screen.getByText('Organization One'))

    // Organization Three is the only `status: 'past'` org in the fixture.
    expect(screen.getByText('Past')).toBeInTheDocument()
    expect(screen.getByText('Organization Three')).toHaveClass(
      'text-muted-foreground',
    )
    expect(screen.getAllByText('Organization One')[1]).not.toHaveClass(
      'text-muted-foreground',
    )
  })

  // ENG-11041: identical org names (e.g. two "2026 Campaign" entries for a
  // multi-campaign member) must still be distinguishable in the dropdown.
  it('renders a distinguishing secondary line for orgs sharing the same name', async () => {
    const user = userEvent.setup()
    const sameNameOrgs: Organization[] = [
      {
        slug: 'org-mine',
        name: '2026 Campaign',
        positionName: 'Mayor',
        position: null,
        district: null,
        electedOfficeId: null,
        campaignId: 1,
        status: 'active',
        ownerName: 'Jane Candidate',
      },
      {
        slug: 'org-invited',
        name: '2026 Campaign',
        positionName: 'City Council',
        position: null,
        district: null,
        electedOfficeId: null,
        campaignId: 2,
        status: 'active',
        ownerName: 'Alex Owner',
      },
    ]
    renderPicker(sameNameOrgs)

    await user.click(screen.getByText('2026 Campaign'))

    expect(screen.getByText('Jane Candidate · Mayor')).toBeInTheDocument()
    expect(screen.getByText('Alex Owner · City Council')).toBeInTheDocument()
  })

  it('falls back to office-only when the owner has no name on file', async () => {
    const user = userEvent.setup()
    const noOwnerNameOrgs: Organization[] = [
      {
        slug: 'org-one',
        name: 'Organization One',
        positionName: 'Mayor',
        position: null,
        district: null,
        electedOfficeId: null,
        campaignId: 1,
        status: 'active',
        ownerName: null,
      },
    ]
    renderPicker(noOwnerNameOrgs)

    await user.click(screen.getByText('Organization One'))

    expect(screen.getByText('Mayor')).toBeInTheDocument()
  })

  it('renders no secondary line when neither owner name nor office exists', async () => {
    const user = userEvent.setup()
    const bareOrgs: Organization[] = [
      {
        slug: 'org-one',
        name: 'Organization One',
        positionName: null,
        position: null,
        district: null,
        electedOfficeId: null,
        campaignId: 1,
        status: 'active',
        ownerName: null,
      },
    ]
    renderPicker(bareOrgs)

    await user.click(screen.getByText('Organization One'))

    expect(screen.queryByTestId('org-secondary-line')).not.toBeInTheDocument()
  })

  it('prefers customPositionName over positionName for the secondary office line', async () => {
    const user = userEvent.setup()
    const customNameOrgs: Organization[] = [
      {
        slug: 'org-custom',
        name: 'My Campaign',
        customPositionName: 'Town Selectboard',
        positionName: 'Other Position',
        position: null,
        district: null,
        electedOfficeId: null,
        campaignId: 1,
        status: 'active',
        ownerName: 'Jane Candidate',
      },
    ]
    renderPicker(customNameOrgs)

    await user.click(screen.getByText('My Campaign'))

    expect(
      screen.getByText('Jane Candidate · Town Selectboard'),
    ).toBeInTheDocument()
    expect(
      screen.queryByText('Jane Candidate · Other Position'),
    ).not.toBeInTheDocument()
  })

  it('shows both run-for actions when eligible with a re-election office', async () => {
    const user = userEvent.setup()
    renderPicker(orgs, {
      ...ineligible,
      hasActiveCampaign: false,
      canStartCampaign: true,
      reelectionOfficeSlug: 'eo-1',
    })

    await user.click(screen.getByText('Organization One'))

    expect(await screen.findByText('Run for re-election')).toBeInTheDocument()
    expect(screen.getByText('Run for a new office')).toBeInTheDocument()
  })

  it('hides both run-for actions when not eligible to start a campaign', async () => {
    const user = userEvent.setup()
    renderPicker(orgs, { ...ineligible, reelectionOfficeSlug: 'eo-1' })

    await user.click(screen.getByText('Organization One'))

    // Wait for the dropdown to be open (org list visible) before asserting absence.
    expect(screen.getByText('Organization Two')).toBeInTheDocument()
    expect(screen.queryByText('Run for re-election')).not.toBeInTheDocument()
    expect(screen.queryByText('Run for a new office')).not.toBeInTheDocument()
  })

  it('shows only "Run for a new office" when there is no re-election office', async () => {
    const user = userEvent.setup()
    renderPicker(orgs, {
      ...ineligible,
      hasActiveCampaign: false,
      canStartCampaign: true,
      reelectionOfficeSlug: null,
    })

    await user.click(screen.getByText('Organization One'))

    expect(await screen.findByText('Run for a new office')).toBeInTheDocument()
    expect(screen.queryByText('Run for re-election')).not.toBeInTheDocument()
  })

  it('navigates to the follow-on entry with the same-office intent on re-election', async () => {
    const user = userEvent.setup()
    renderPicker(orgs, {
      ...ineligible,
      hasActiveCampaign: false,
      canStartCampaign: true,
      reelectionOfficeSlug: 'eo-held',
    })

    await user.click(screen.getByText('Organization One'))
    await user.click(await screen.findByText('Run for re-election'))

    expect(mockRouterPush).toHaveBeenCalledWith(
      '/onboarding/office-selection?intent=same-office&from=eo-held',
    )
  })

  it('navigates to the follow-on entry with the new-office intent', async () => {
    const user = userEvent.setup()
    renderPicker(orgs, {
      ...ineligible,
      hasActiveCampaign: false,
      canStartCampaign: true,
      reelectionOfficeSlug: null,
    })

    await user.click(screen.getByText('Organization One'))
    await user.click(await screen.findByText('Run for a new office'))

    expect(mockRouterPush).toHaveBeenCalledWith(
      '/onboarding/office-selection?intent=new-office',
    )
  })

  it('tracks an organization switch with the target status and office flag', async () => {
    const user = userEvent.setup()
    renderPicker()

    await user.click(screen.getByText('Organization One'))
    // Organization Three is past and not an elected-office org.
    await user.click(screen.getByText('Organization Three'))

    await waitFor(() => {
      expect(trackEvent).toHaveBeenCalledWith(
        EVENTS.OrgSwitcher.OrganizationSwitched,
        { toStatus: 'past', isElectedOfficeOrg: false },
      )
    })
  })

  it('does not fire Team - Campaign Switched for a solo owner (no membership role anywhere)', async () => {
    const user = userEvent.setup()
    renderPicker()

    await user.click(screen.getByText('Organization One'))
    await user.click(screen.getByText('Organization Three'))

    await waitFor(() => {
      expect(trackEvent).toHaveBeenCalledWith(
        EVENTS.OrgSwitcher.OrganizationSwitched,
        expect.any(Object),
      )
    })
    expect(trackEvent).not.toHaveBeenCalledWith(EVENTS.Team.CampaignSwitched)
  })

  it('fires Team - Campaign Switched when switching TO an org where the viewer is a non-owner member', async () => {
    const user = userEvent.setup()
    renderPicker(
      orgs.map((org, i) => ({
        ...org,
        role: i === 1 ? ('campaignAdmin' as const) : ('owner' as const),
      })),
    )

    await user.click(screen.getByText('Organization One'))
    // Organization Two (index 1) is the campaignAdmin-role destination.
    await user.click(screen.getByText('Organization Two'))

    await waitFor(() => {
      expect(trackEvent).toHaveBeenCalledWith(EVENTS.Team.CampaignSwitched)
    })
  })

  it('does not fire when switching between two owned orgs, even if the viewer is a manager elsewhere', async () => {
    const user = userEvent.setup()
    renderPicker(
      // The viewer is a manager on Organization Two, but never switches to
      // or from it here — the predicate must key off the destination org
      // (Organization Three, role owner), not "is the viewer a manager
      // anywhere" (delegate review, PR #1688).
      orgs.map((org, i) => ({
        ...org,
        role: i === 1 ? ('campaignAdmin' as const) : ('owner' as const),
      })),
    )

    await user.click(screen.getByText('Organization One'))
    await user.click(screen.getByText('Organization Three'))

    await waitFor(() => {
      expect(trackEvent).toHaveBeenCalledWith(
        EVENTS.OrgSwitcher.OrganizationSwitched,
        expect.any(Object),
      )
    })
    expect(trackEvent).not.toHaveBeenCalledWith(EVENTS.Team.CampaignSwitched)
  })

  it('does not track a switch when re-selecting the already-active org', async () => {
    const user = userEvent.setup()
    renderPicker()

    await user.click(screen.getByText('Organization One'))
    // Re-click the currently selected org (org-one) in the open dropdown
    // (index 0 is the trigger label, index 1 is the dropdown item).
    const dropdownItem = screen.getAllByText('Organization One').at(1)
    if (!dropdownItem) throw new Error('expected org-one dropdown item')
    await user.click(dropdownItem)

    // No analytics event should fire at all on a same-org re-click.
    expect(trackEvent).not.toHaveBeenCalled()
  })

  it('tracks the run-for CTA with intent and source office on re-election', async () => {
    const user = userEvent.setup()
    renderPicker(orgs, {
      ...ineligible,
      hasActiveCampaign: false,
      canStartCampaign: true,
      reelectionOfficeSlug: 'eo-held',
    })

    await user.click(screen.getByText('Organization One'))
    await user.click(await screen.findByText('Run for re-election'))

    expect(trackEvent).toHaveBeenCalledWith(
      EVENTS.OrgSwitcher.RunForOfficeClicked,
      { intent: 'same-office', fromOrganizationSlug: 'eo-held' },
    )
  })

  it('tracks the run-for CTA with no source office on a new-office run', async () => {
    const user = userEvent.setup()
    renderPicker(orgs, {
      ...ineligible,
      hasActiveCampaign: false,
      canStartCampaign: true,
      reelectionOfficeSlug: null,
    })

    await user.click(screen.getByText('Organization One'))
    await user.click(await screen.findByText('Run for a new office'))

    expect(trackEvent).toHaveBeenCalledWith(
      EVENTS.OrgSwitcher.RunForOfficeClicked,
      { intent: 'new-office' },
    )
  })
})

describe('outreach-detail query isolation on org switch (ENG-10991)', () => {
  it('does not refetch an active outreach-detail query when switching orgs', async () => {
    const user = userEvent.setup()
    const detailFetcher = vi.fn().mockResolvedValue({ id: 999 })

    const OutreachDetailProbe = () => {
      useQuery({
        queryKey: outreachDetailQueryKey(999),
        queryFn: detailFetcher,
      })
      return null
    }

    api.mock('GET /v1/eligibility', { status: 200, data: ineligible })

    render(
      <SidebarProvider>
        <OrganizationProvider initialOrganizations={orgs}>
          <OutreachDetailProbe />
          <OrganizationPicker />
        </OrganizationProvider>
      </SidebarProvider>,
    )

    // Simulates the just-saved row's "N platforms" metric being an active
    // observer at the moment of the org switch — the trigger in ENG-10991.
    await waitFor(() => expect(detailFetcher).toHaveBeenCalledTimes(1))

    await user.click(screen.getByText('Organization One'))
    await user.click(screen.getByText('Organization Two'))

    // The switch's broad invalidateQueries call has run by the time the
    // route push fires.
    await waitFor(() =>
      expect(mockRouterPush).toHaveBeenCalledWith('/dashboard/chief-of-staff'),
    )

    expect(detailFetcher).toHaveBeenCalledTimes(1)
  })

  it('does not refetch an active contact-notes query when switching orgs', async () => {
    const user = userEvent.setup()
    const notesFetcher = vi.fn().mockResolvedValue([])

    // Same shape as outreach-detail: PhoneBankingNotes keys per person id, so
    // an open caller panel is an active observer at the moment of the switch.
    const ContactNotesProbe = () => {
      useQuery({
        queryKey: ['contact-notes', 42],
        queryFn: notesFetcher,
      })
      return null
    }

    api.mock('GET /v1/eligibility', { status: 200, data: ineligible })

    render(
      <SidebarProvider>
        <OrganizationProvider initialOrganizations={orgs}>
          <ContactNotesProbe />
          <OrganizationPicker />
        </OrganizationProvider>
      </SidebarProvider>,
    )

    await waitFor(() => expect(notesFetcher).toHaveBeenCalledTimes(1))

    await user.click(screen.getByText('Organization One'))
    await user.click(screen.getByText('Organization Two'))

    await waitFor(() =>
      expect(mockRouterPush).toHaveBeenCalledWith('/dashboard/chief-of-staff'),
    )

    expect(notesFetcher).toHaveBeenCalledTimes(1)
  })
})

describe('X-Organization-Slug header attachment', () => {
  it('gpFetch attaches the header when the org cookie is set', async () => {
    mockGetCookie.mockImplementation((name: string) =>
      name === 'organization-slug' ? 'org-one' : false,
    )

    let capturedHeader: string | undefined
    api.mock('GET /v1/organizations', ({ headers }) => {
      capturedHeader = headers['x-organization-slug']
      return {
        status: 200,
        data: { organizations: orgs },
      }
    })

    const gpFetch = (await import('gpApi/gpFetch')).default
    await gpFetch({ url: '/api/v1/organizations', method: 'GET' })

    expect(capturedHeader).toBe('org-one')
  })

  it('gpFetch does not attach the header when no org cookie exists', async () => {
    mockGetCookie.mockReturnValue(false)

    let capturedHeader: string | undefined
    api.mock('GET /v1/organizations', ({ headers }) => {
      capturedHeader = headers['x-organization-slug']
      return {
        status: 200,
        data: { organizations: orgs },
      }
    })

    const gpFetch = (await import('gpApi/gpFetch')).default
    await gpFetch({ url: '/api/v1/organizations', method: 'GET' })

    expect(capturedHeader).toBeUndefined()
  })

  it('handleApiRequestRewrite attaches the header from cookies', async () => {
    const { handleApiRequestRewrite } =
      await import('helpers/handleApiRequestRewrite')

    const reqUrl = new URL('http://localhost:4000/api/v1/organizations')
    const request = new Request(reqUrl.toString())

    const headersSpy = vi.spyOn(request.headers, 'set')

    Object.defineProperty(request, 'cookies', {
      value: {
        get: (name: string) => {
          if (name === 'organization-slug') return { value: 'org-two' }
          return undefined
        },
      },
    })

    Object.defineProperty(request, 'nextUrl', {
      value: reqUrl,
    })

    await handleApiRequestRewrite(request as any, null)

    expect(headersSpy).toHaveBeenCalledWith('X-Organization-Slug', 'org-two')
  })

  it('handleApiRequestRewrite does not attach header when no org cookie exists', async () => {
    const { handleApiRequestRewrite } =
      await import('helpers/handleApiRequestRewrite')

    const reqUrl = new URL('http://localhost:4000/api/v1/organizations')
    const request = new Request(reqUrl.toString())

    const headersSpy = vi.spyOn(request.headers, 'set')

    Object.defineProperty(request, 'cookies', {
      value: {
        get: () => undefined,
      },
    })

    Object.defineProperty(request, 'nextUrl', {
      value: reqUrl,
    })

    await handleApiRequestRewrite(request as any, null)

    expect(headersSpy).not.toHaveBeenCalledWith(
      'X-Organization-Slug',
      expect.anything(),
    )
  })
})

// The split this whole change exists to prevent: the server component tree
// rendered against a cookie that names no org this user can see, while the
// client resolved a different one — campaign-manager content beneath a Serve
// sidebar, neither chat dock mounted. Repairing the cookie is not enough on its
// own; the already-rendered server half has to be re-run against it.
describe('stale org cookie repair (server/client divergence)', () => {
  const Probe = () => {
    const org = useOrganization()
    return <div data-testid="org">{org?.slug}</div>
  }

  it('rewrites the cookie and refreshes when the cookie names an unknown org', async () => {
    // A slug left behind by a previous session — the shape an impersonating
    // staff member's browser carries into the impersonated user's session.
    mockGetCookie.mockImplementation((name: string) =>
      name === 'organization-slug' ? 'org-from-another-user' : false,
    )

    render(
      <OrganizationProvider
        initialOrganizations={orgs}
        initialSlug="org-from-another-user"
      >
        <Probe />
      </OrganizationProvider>,
    )

    await waitFor(() => {
      expect(mockSetCookie).toHaveBeenCalledWith('organization-slug', 'org-one')
    })
    expect(mockRouterRefresh).toHaveBeenCalledTimes(1)
  })

  it('does not refresh when the cookie is valid', async () => {
    mockGetCookie.mockImplementation((name: string) =>
      name === 'organization-slug' ? 'org-one' : false,
    )

    render(
      <OrganizationProvider initialOrganizations={orgs} initialSlug="org-one">
        <Probe />
      </OrganizationProvider>,
    )

    await waitFor(() => {
      expect(screen.getByTestId('org')).toHaveTextContent('org-one')
    })
    expect(mockRouterRefresh).not.toHaveBeenCalled()
    expect(mockSetCookie).not.toHaveBeenCalled()
  })

  it('does not refresh when the user picks an org from the switcher', async () => {
    const user = userEvent.setup()
    mockGetCookie.mockImplementation((name: string) =>
      name === 'organization-slug' ? 'org-one' : false,
    )

    render(
      <SidebarProvider>
        <OrganizationProvider initialOrganizations={orgs} initialSlug="org-one">
          <OrganizationPicker />
        </OrganizationProvider>
      </SidebarProvider>,
    )

    await user.click(screen.getByRole('button', { name: /Organization One/ }))
    // setSelectedSlug writes the cookie itself, so the sync effect sees a
    // matching value and must stay out of the way — a refresh here would
    // re-run the server tree on top of the switcher's own router.push.
    mockGetCookie.mockImplementation((name: string) =>
      name === 'organization-slug' ? 'org-two' : false,
    )
    await user.click(screen.getByText('Organization Two'))

    await waitFor(() => {
      expect(mockSetCookie).toHaveBeenCalledWith('organization-slug', 'org-two')
    })
    expect(mockRouterRefresh).not.toHaveBeenCalled()
  })

  it('refreshes at most once even if the cookie write never lands', async () => {
    // Cookies blocked: getCookie keeps reporting the stale value however many
    // times we write it. The repair must not become a refresh loop.
    mockGetCookie.mockImplementation((name: string) =>
      name === 'organization-slug' ? 'org-from-another-user' : false,
    )

    const { rerender } = render(
      <OrganizationProvider
        initialOrganizations={orgs}
        initialSlug="org-from-another-user"
      >
        <Probe />
      </OrganizationProvider>,
    )

    await waitFor(() => expect(mockRouterRefresh).toHaveBeenCalledTimes(1))

    // Re-render the way a completed refresh does: same unusable cookie, a new
    // organizations array identity from the fresh server pass.
    rerender(
      <OrganizationProvider
        initialOrganizations={[...orgs]}
        initialSlug="org-from-another-user"
      >
        <Probe />
      </OrganizationProvider>,
    )

    await waitFor(() => {
      expect(screen.getByTestId('org')).toHaveTextContent('org-one')
    })
    expect(mockRouterRefresh).toHaveBeenCalledTimes(1)
  })
})

// issue-capture rolls out by org: gp-api resolves it for the org the cookie
// names. The flag provider sits above the org provider and cannot see the
// cookie change, so a change of org has to ask it to resolve again, after
// the cookie the request will carry is written.
describe('feature flags follow the org', () => {
  const Probe = () => {
    const org = useOrganization()
    return <div data-testid="org">{org?.slug}</div>
  }

  const withFlags = (ui: ReactNode) => {
    const refresh = vi.fn(() => Promise.resolve())
    render(
      <FeatureFlagsContext.Provider
        value={{
          ready: true,
          variant: () => ({ value: undefined }),
          all: () => ({}),
          exposure: vi.fn(),
          refresh,
          clear: vi.fn(),
        }}
      >
        {ui}
      </FeatureFlagsContext.Provider>,
    )
    return refresh
  }

  it('resolves the flags again when the user switches orgs', async () => {
    const user = userEvent.setup()
    api.mock('GET /v1/eligibility', { status: 200, data: ineligible })
    mockGetCookie.mockImplementation((name: string) =>
      name === 'organization-slug' ? 'org-one' : false,
    )
    const refresh = withFlags(
      <SidebarProvider>
        <OrganizationProvider initialOrganizations={orgs} initialSlug="org-one">
          <OrganizationPicker />
        </OrganizationProvider>
      </SidebarProvider>,
    )
    expect(refresh).not.toHaveBeenCalled()

    await user.click(screen.getByRole('button', { name: /Organization One/ }))
    mockGetCookie.mockImplementation((name: string) =>
      name === 'organization-slug' ? 'org-two' : false,
    )
    await user.click(screen.getByText('Organization Two'))

    await waitFor(() => expect(refresh).toHaveBeenCalledTimes(1))
    expect(mockSetCookie).toHaveBeenCalledWith('organization-slug', 'org-two')
    expect(mockSetCookie.mock.invocationCallOrder[0]).toBeLessThan(
      refresh.mock.invocationCallOrder[0] ?? 0,
    )
  })

  it('resolves the flags again when a stale cookie is repaired', async () => {
    mockGetCookie.mockImplementation((name: string) =>
      name === 'organization-slug' ? 'org-from-another-user' : false,
    )
    const refresh = withFlags(
      <OrganizationProvider
        initialOrganizations={orgs}
        initialSlug="org-from-another-user"
      >
        <Probe />
      </OrganizationProvider>,
    )

    await waitFor(() => expect(refresh).toHaveBeenCalledTimes(1))
    expect(mockSetCookie).toHaveBeenCalledWith('organization-slug', 'org-one')
  })

  it('leaves the server-resolved flags alone when the cookie is valid', async () => {
    mockGetCookie.mockImplementation((name: string) =>
      name === 'organization-slug' ? 'org-one' : false,
    )
    const refresh = withFlags(
      <OrganizationProvider initialOrganizations={orgs} initialSlug="org-one">
        <Probe />
      </OrganizationProvider>,
    )

    await waitFor(() => {
      expect(screen.getByTestId('org')).toHaveTextContent('org-one')
    })
    expect(refresh).not.toHaveBeenCalled()
  })
})

describe('ResidentOrgSwitcher', () => {
  const residentOrgs: Organization[] = [
    {
      slug: 'eo-asheville',
      name: 'Asheville City Council',
      positionName: 'City Council Member',
      position: null,
      district: null,
      electedOfficeId: 'eo-1',
      campaignId: null,
      status: 'active',
      role: 'resident',
      ownerName: 'Dana Okafor',
    },
    {
      slug: 'campaign-1',
      name: '2026 Campaign',
      positionName: null,
      position: null,
      district: null,
      electedOfficeId: null,
      campaignId: 1,
      status: 'active',
      role: 'owner',
    },
  ]

  const renderSwitcher = (initialOrganizations: Organization[]) =>
    render(
      <OrganizationProvider initialOrganizations={initialOrganizations}>
        <ResidentOrgSwitcher
          organizations={initialOrganizations}
          activeSlug={initialOrganizations[0]?.slug ?? ''}
        />
      </OrganizationProvider>,
    )

  it('renders no control at all for a resident-only account', () => {
    renderSwitcher([residentOrgs[0] as Organization])

    // Nothing to switch to: a control with one item is a dead end.
    expect(
      screen.queryByTestId('resident-org-picker-item'),
    ).not.toBeInTheDocument()
    expect(screen.queryByRole('button')).not.toBeInTheDocument()
  })

  it('lists every org for a resident who also has their own campaign', async () => {
    const user = userEvent.setup()
    renderSwitcher(residentOrgs)

    await user.click(screen.getByRole('button'))

    // The trigger names the active org too, so assert on the menu items.
    const items = await screen.findAllByTestId('resident-org-picker-item')
    expect(items.map((item) => item.textContent)).toEqual([
      expect.stringContaining('Asheville City Council'),
      expect.stringContaining('2026 Campaign'),
    ])
  })

  it('switches the active org and lands on its own home', async () => {
    const user = userEvent.setup()
    renderSwitcher(residentOrgs)

    await user.click(screen.getByRole('button'))
    const items = await screen.findAllByTestId('resident-org-picker-item')
    await user.click(items[1] as HTMLElement)

    await waitFor(() => {
      expect(mockSetCookie).toHaveBeenCalledWith(
        'organization-slug',
        'campaign-1',
      )
    })
    // The whole point: switching off the panel reaches the dashboard, not
    // another resident page.
    await waitFor(() => {
      expect(mockRouterPush).toHaveBeenCalledWith('/dashboard')
    })
  })

  // The invariant the whole fix rests on: a panel is a place to visit, never
  // the ambient org. Writing its slug into ORG_SLUG_COOKIE makes every later
  // /dashboard/* request carry the panel as X-Organization-Slug, and every
  // org-scoped route 403s — the original lockout, from the other side.
  it('never writes a panel into the org-slug cookie', async () => {
    const user = userEvent.setup()
    // Rendered from the account's own org, so picking the panel is a real
    // switch and the assertion is about where it lands, not a no-op.
    render(
      <OrganizationProvider initialOrganizations={residentOrgs}>
        <ResidentOrgSwitcher
          organizations={residentOrgs}
          activeSlug="campaign-1"
        />
      </OrganizationProvider>,
    )

    await user.click(screen.getByRole('button'))
    const items = await screen.findAllByTestId('resident-org-picker-item')
    await user.click(items[0] as HTMLElement)

    await waitFor(() => {
      expect(mockRouterPush).toHaveBeenCalledWith('/resident/eo-asheville')
    })
    expect(mockSetCookie).not.toHaveBeenCalledWith(
      'organization-slug',
      'eo-asheville',
    )
  })

  it('sends a volunteer destination to /volunteer and an office to chief of staff', () => {
    const base = orgs[0] as Organization
    expect(
      orgHomePath({ ...base, slug: 'campaign-2', role: 'volunteer' }),
    ).toBe('/volunteer')
    expect(
      orgHomePath({ ...base, slug: 'eo-2', electedOfficeId: 'eo-2' }),
    ).toBe('/dashboard/chief-of-staff')
    expect(orgHomePath({ ...base, slug: 'eo-3', role: 'resident' })).toBe(
      '/resident/eo-3',
    )
  })

  // Onboarding is a place a resident is sent through once, never where their
  // org lives. A resident who already answered the address step must not be
  // dropped back into the form just because they switched to their panel, so
  // the org's home is the shell and the setup path is never a destination.
  it('never sends an org switch into resident onboarding', async () => {
    const user = userEvent.setup()
    render(
      <OrganizationProvider initialOrganizations={residentOrgs}>
        <ResidentOrgSwitcher
          organizations={residentOrgs}
          activeSlug="campaign-1"
        />
      </OrganizationProvider>,
    )

    await user.click(screen.getByRole('button'))
    const items = await screen.findAllByTestId('resident-org-picker-item')
    await user.click(items[0] as HTMLElement)

    await waitFor(() => {
      expect(mockRouterPush).toHaveBeenCalledWith('/resident/eo-asheville')
    })
    expect(mockRouterPush).not.toHaveBeenCalledWith(
      '/resident/setup/eo-asheville',
    )
  })
})
