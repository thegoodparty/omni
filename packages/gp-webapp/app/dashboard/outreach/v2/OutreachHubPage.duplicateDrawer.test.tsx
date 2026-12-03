import { describe, expect, it, vi } from 'vitest'
import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { ReactNode } from 'react'
import { render } from 'helpers/test-utils/render'
import { api } from 'helpers/test-utils/api-mocking'
import type { Campaign } from 'helpers/types'
import { OutreachHubPage } from './OutreachHubPage'
import type { HistoryRow } from './historyStatus.util'

// OutreachHubPage.test.tsx stubs the drawer. This file mounts the real one,
// because the bug it pins lives between the drawer's own header menu and
// the hub clearing the row under it.

vi.mock('app/dashboard/shared/DashboardLayout', () => ({
  __esModule: true,
  default: ({ children }: { children: ReactNode }) => <div>{children}</div>,
}))
vi.mock('./ChannelTileGrid', () => ({
  ChannelTileGrid: () => null,
}))
vi.mock('./phone-banking/PhoneBankingFlow', () => ({
  PhoneBankingFlow: ({
    open,
    onClose,
  }: {
    open: boolean
    onClose: () => void
  }) =>
    open ? (
      <div data-testid="phone-banking-flow">
        <button type="button" onClick={onClose}>
          Exit
        </button>
      </div>
    ) : null,
}))
vi.mock('@shared/organization-picker', () => ({
  useOrganization: () => ({ slug: 'campaign-test' }),
}))
vi.mock('helpers/useSnackbar', () => ({
  useSnackbar: () => ({ errorSnackbar: vi.fn(), successSnackbar: vi.fn() }),
}))
vi.mock('helpers/analyticsHelper', async (importOriginal) => ({
  ...(await importOriginal<typeof import('helpers/analyticsHelper')>()),
  trackEvent: vi.fn(),
}))
vi.mock('app/dashboard/shared/membership/useMembershipState', () => ({
  useMembershipState: () => ({
    ready: true,
    state: {
      tier: 'pro',
      texting: 'cleared',
      pinDelivery: null,
      isElectedOffice: false,
    },
    tcrCompliance: null,
  }),
}))

const desktopTable = () => screen.getAllByRole('table')[0] as HTMLElement

const doneCalls: HistoryRow = {
  id: 8,
  createdAt: '2026-08-02T00:00:00Z',
  outreachType: 'nativePhoneBanking',
  name: 'Ward 2 calls',
  status: 'completed',
}

describe('OutreachHubPage — the drawer after a Duplicate', () => {
  it('closes again after a Duplicate from it was exited', async () => {
    api.mock('GET /v1/outreach', { status: 200, data: [doneCalls] })
    api.mock('GET /v1/outreach/:id', {
      status: 200,
      data: {
        id: 8,
        createdAt: new Date('2026-08-02T00:00:00Z'),
        updatedAt: new Date('2026-08-02T00:00:00Z'),
        campaignId: 1,
        outreachType: 'nativePhoneBanking' as const,
        projectId: null,
        name: 'Ward 2 calls',
        status: 'completed' as const,
        error: null,
        audienceRequest: null,
        script: 'Hi, this is Dana.',
        message: null,
        date: null,
        imageUrl: null,
        voterFileFilterId: 12,
        doorKnockingRouteId: null,
        phoneListId: null,
        identityId: null,
        didState: null,
        didNpaSubset: [],
        title: null,
        textCount: null,
        billableTextCount: null,
        campaignPlanDueDate: null,
        organizationSlug: 'campaign-test',
        archivedAt: null,
      },
    })
    render(
      <OutreachHubPage
        pathname="/dashboard/outreach"
        campaign={{ id: 1 } as Campaign}
        outreaches={[doneCalls]}
      />,
    )

    await userEvent.click(within(desktopTable()).getByText('Ward 2 calls'))
    const drawer = await screen.findByRole('dialog')
    await userEvent.click(
      within(drawer).getByRole('button', { name: 'More actions' }),
    )
    await userEvent.click(
      await screen.findByRole('menuitem', { name: 'Duplicate' }),
    )
    await userEvent.click(
      within(await screen.findByTestId('phone-banking-flow')).getByRole(
        'button',
        { name: 'Exit' },
      ),
    )

    await userEvent.click(within(desktopTable()).getByText('Ward 2 calls'))
    const reopened = await screen.findByRole('dialog')
    const [closeX] = within(reopened).getAllByRole('button', { name: 'Close' })
    await userEvent.click(closeX as HTMLElement)

    await waitFor(() =>
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument(),
    )
  })
})
