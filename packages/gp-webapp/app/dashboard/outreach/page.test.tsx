import { beforeEach, describe, expect, it, vi } from 'vitest'
import { apiRoutes } from 'gpApi/routes'
import type { ApiRoute } from 'gpApi/routes'

const {
  mockCandidateAccess,
  mockFetchUserCampaign,
  mockServerFetch,
  mockRedirect,
} = vi.hoisted(() => ({
  mockCandidateAccess: vi.fn(),
  mockFetchUserCampaign: vi.fn(),
  mockServerFetch: vi.fn(),
  mockRedirect: vi.fn(),
}))

vi.mock('../shared/candidateAccess', () => ({
  default: () => mockCandidateAccess(),
}))
vi.mock('app/onboarding/shared/getCampaign', () => ({
  fetchUserCampaign: () => mockFetchUserCampaign(),
}))
vi.mock('gpApi/serverFetch', () => ({
  serverFetch: (endpoint: ApiRoute) => mockServerFetch(endpoint),
}))
vi.mock('next/navigation', () => ({
  redirect: (url: string) => mockRedirect(url),
}))
vi.mock('helpers/metadataHelper', () => ({
  default: () => ({}),
}))
vi.mock('./v2/OutreachHubPage', () => ({
  OutreachHubPage: () => null,
}))

import Page from './page'

class RedirectError extends Error {
  constructor(public url: string) {
    super(`redirect:${url}`)
    this.name = 'RedirectError'
  }
}

const ELECTED_OFFICE_PATH = apiRoutes.electedOffice.current.path

const params = { searchParams: Promise.resolve({}) }

// `hasElectedOffice` is what `/elected-office/current` answers for the org.
const wireElectedOffice = (hasElectedOffice: boolean) => {
  mockServerFetch.mockImplementation((endpoint: ApiRoute) => {
    if (endpoint.path === ELECTED_OFFICE_PATH) {
      return Promise.resolve(
        hasElectedOffice ? { ok: true, data: { id: 'eo-1' } } : { ok: false },
      )
    }
    return Promise.resolve({ ok: true, data: [] })
  })
}

const fetchedPaths = () =>
  mockServerFetch.mock.calls.map(([endpoint]) => (endpoint as ApiRoute).path)

beforeEach(() => {
  vi.clearAllMocks()
  mockCandidateAccess.mockResolvedValue(undefined)
  mockRedirect.mockImplementation((url: string) => {
    throw new RedirectError(url)
  })
})

// The guard is the ENG-11900 fix: an elected office has no campaign by
// design, so "no campaign" must not be read as "not a customer".
describe('outreach Page with no campaign', () => {
  it('lands an elected office on the Serve hub, not the marketing page', async () => {
    mockFetchUserCampaign.mockResolvedValue(null)
    wireElectedOffice(true)

    await expect(Page(params)).rejects.toMatchObject({
      name: 'RedirectError',
      url: '/dashboard/constituent-outreach',
    })

    expect(fetchedPaths()).toEqual([ELECTED_OFFICE_PATH])
  })

  it('lands an account that is neither on the dashboard', async () => {
    mockFetchUserCampaign.mockResolvedValue(null)
    wireElectedOffice(false)

    await expect(Page(params)).rejects.toMatchObject({
      name: 'RedirectError',
      url: '/dashboard',
    })

    expect(fetchedPaths()).toEqual([ELECTED_OFFICE_PATH])
  })
})

describe('outreach Page with a campaign', () => {
  it('renders the campaign hub and never asks for an elected office', async () => {
    mockFetchUserCampaign.mockResolvedValue({ id: 1 })
    wireElectedOffice(true)

    await expect(Page(params)).resolves.toBeDefined()

    expect(mockRedirect).not.toHaveBeenCalled()
    expect(fetchedPaths()).not.toContain(ELECTED_OFFICE_PATH)
  })
})
