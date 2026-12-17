import { describe, it, expect, vi, beforeEach } from 'vitest'
import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { usePathname, useSearchParams } from 'next/navigation'
import { render } from 'helpers/test-utils/render'
import { router } from 'helpers/test-utils/router-mocking'
import { SeeAllPlansLink } from '../shared/plan/SeeAllPlansLink'
import { EVENTS, trackEvent } from 'helpers/analyticsHelper'
import { PlansSheetProvider } from './PlansSheet'

vi.mock('@shared/experiments/winPerCampaignPricingFlag', () => ({
  useWinPerCampaignPricingFlag: () => ({ ready: true, enabled: true }),
}))
vi.mock('../shared/membership/deriveMembershipState', () => ({
  usePlan: () => ({ plan: 'free', heldPlan: 'free', onSubscription: false }),
}))

vi.mock('helpers/analyticsHelper', async (importActual) => {
  const actual = await importActual<typeof import('helpers/analyticsHelper')>()
  return { ...actual, trackEvent: vi.fn() }
})

const showSheet = (query: string) =>
  vi
    .mocked(useSearchParams)
    .mockReturnValue(
      new URLSearchParams(query) as unknown as ReturnType<
        typeof useSearchParams
      >,
    )

beforeEach(() => {
  vi.mocked(trackEvent).mockClear()
  vi.mocked(usePathname).mockReturnValue('/dashboard/contacts')
  showSheet('')
  window.history.replaceState(null, '', '/dashboard/contacts')
})

describe('PlansSheetProvider', () => {
  it('opens the plans over the current page instead of navigating away', async () => {
    const pushState = vi.spyOn(window.history, 'pushState')
    render(
      <PlansSheetProvider>
        <SeeAllPlansLink href="/dashboard/plans?highlight=team" />
      </PlansSheetProvider>,
    )

    await userEvent.click(screen.getByRole('link', { name: 'See all plans' }))

    expect(pushState).toHaveBeenCalledWith(
      { plansSheetPushed: true },
      '',
      '/dashboard/contacts?plans=team',
    )
    expect(router.push).not.toHaveBeenCalled()
  })

  it('shows the plans in a sheet while ?plans= is set, and closes it with the X', async () => {
    window.history.replaceState(null, '', '/dashboard/contacts?plans=pro')
    showSheet('plans=pro')
    const replaceState = vi.spyOn(window.history, 'replaceState')
    render(
      <PlansSheetProvider>
        <p>Voter data</p>
      </PlansSheetProvider>,
    )

    const sheet = await screen.findByRole('dialog')
    expect(sheet).toHaveTextContent('Unlock voter data and outreach')
    expect(
      screen.getAllByRole('link', { name: /Join Pro/ })[0],
    ).toHaveAttribute(
      'href',
      expect.stringContaining(
        `back=${encodeURIComponent('/dashboard/contacts?plans=pro')}`,
      ),
    )

    await userEvent.click(screen.getByRole('button', { name: 'Close' }))

    expect(replaceState).toHaveBeenCalledWith(null, '', '/dashboard/contacts')
  })

  it('steps back over the entry it pushed when closed, so Back leaves the page', async () => {
    window.history.pushState(
      { plansSheetPushed: true },
      '',
      '/dashboard/contacts?plans=pro',
    )
    showSheet('plans=pro')
    const back = vi.spyOn(window.history, 'back').mockReturnValue(undefined)
    const replaceState = vi.spyOn(window.history, 'replaceState')
    back.mockClear()
    replaceState.mockClear()
    render(
      <PlansSheetProvider>
        <p>Voter data</p>
      </PlansSheetProvider>,
    )

    await userEvent.click(
      within(await screen.findByRole('dialog')).getByRole('button', {
        name: 'Close',
      }),
    )

    expect(back).toHaveBeenCalledOnce()
    expect(replaceState).not.toHaveBeenCalled()
  })

  it('stays closed without the param', () => {
    render(
      <PlansSheetProvider>
        <p>Voter data</p>
      </PlansSheetProvider>,
    )

    expect(screen.queryByRole('dialog')).toBeNull()
    expect(trackEvent).not.toHaveBeenCalled()
  })

  it('reports the view each time the sheet opens', async () => {
    showSheet('plans=team')
    const { rerender } = render(
      <PlansSheetProvider>
        <p>Voter data</p>
      </PlansSheetProvider>,
    )
    await screen.findByRole('dialog')

    expect(trackEvent).toHaveBeenCalledOnce()
    expect(trackEvent).toHaveBeenCalledWith(
      EVENTS.ProUpgrade.Compliance.PlansViewed,
      { surface: 'sheet', highlightedPlan: 'team', currentPlan: 'free' },
    )

    showSheet('')
    rerender(
      <PlansSheetProvider>
        <p>Voter data</p>
      </PlansSheetProvider>,
    )
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    showSheet('plans=pro')
    rerender(
      <PlansSheetProvider>
        <p>Voter data</p>
      </PlansSheetProvider>,
    )
    await screen.findByRole('dialog')

    expect(trackEvent).toHaveBeenCalledTimes(2)
  })
})

describe('SeeAllPlansLink outside the dashboard layout', () => {
  it('is a plain link to the plans page', () => {
    render(<SeeAllPlansLink href="/dashboard/plans" />)

    expect(screen.getByRole('link', { name: 'See all plans' })).toHaveAttribute(
      'href',
      '/dashboard/plans',
    )
  })
})
