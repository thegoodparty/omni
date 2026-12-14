import { describe, expect, it, vi } from 'vitest'
import { screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { ReactNode } from 'react'
import { render } from 'helpers/test-utils/render'
import { api } from 'helpers/test-utils/api-mocking'
import { router } from 'helpers/test-utils/router-mocking'
import type { HistoryRow } from 'app/dashboard/outreach/v2/historyStatus.util'
import type { OutreachDetail } from '@goodparty_org/contracts'
import ConstituentOutreachPage from './ConstituentOutreachPage'

// A saved door knocking draft reopens on the door knocking page, which owns
// the map its turfs are drawn on, so the Serve page links there.

vi.mock('app/dashboard/shared/DashboardLayout', () => ({
  __esModule: true,
  default: ({ children }: { children: ReactNode }) => <div>{children}</div>,
}))

vi.mock('@shared/organization-picker', () => ({
  useOrganization: () => ({ slug: 'eo-test-org' }),
}))

vi.mock('helpers/useSnackbar', () => ({
  useSnackbar: () => ({
    displaySnackbar: vi.fn(),
    successSnackbar: vi.fn(),
    errorSnackbar: vi.fn(),
  }),
}))

const inviteFlowProps = vi.hoisted(() => ({
  current: null as null | { savedDraft: { id: number } | null },
}))
vi.mock(
  'app/dashboard/chief-of-staff/components/chat/managedPanelWidgets',
  () => ({
    ManagedPanelInviteFlow: (
      props: NonNullable<typeof inviteFlowProps.current>,
    ) => {
      inviteFlowProps.current = props
      return <div data-testid="invite-flow" />
    },
  }),
)

const desktopTable = () => screen.getAllByRole('table')[0] as HTMLElement

const walkDraft: HistoryRow = {
  id: 61,
  date: null,
  outreachType: 'nativeDoorKnocking',
  name: 'Saturday walk',
  status: 'draft',
}

describe('ConstituentOutreachPage door knocking drafts', () => {
  it('opens a saved walk on the door knocking page', async () => {
    api.mock('GET /v1/outreach/serve/:id', {
      status: 200,
      data: { ...walkDraft, draftState: null } as unknown as OutreachDetail,
    })
    router.push?.mockClear()
    render(<ConstituentOutreachPage outreaches={[walkDraft]} />)

    await userEvent.click(within(desktopTable()).getByText('Saturday walk'))
    await userEvent.click(
      await screen.findByRole('button', { name: 'Finish outreach' }),
    )

    expect(router.push).toHaveBeenCalledWith(
      '/dashboard/door-knocking?draftId=61',
    )
  })
})

const inviteDraft: HistoryRow = {
  id: 62,
  date: null,
  outreachType: 'text',
  name: 'Civic panel invite',
  status: 'draft',
  draftState: { channel: 'managed_invite' },
}

describe('ConstituentOutreachPage civic panel invite draft', () => {
  it('reopens in the invite review, not the text flow', async () => {
    api.mock('GET /v1/outreach/serve/:id', {
      status: 200,
      data: { ...inviteDraft } as unknown as OutreachDetail,
    })
    render(<ConstituentOutreachPage outreaches={[inviteDraft]} />)

    await userEvent.click(
      within(desktopTable()).getByText('Civic panel invite'),
    )
    await userEvent.click(
      await screen.findByRole('button', { name: 'Review the invite' }),
    )

    expect(await screen.findByTestId('invite-flow')).toBeInTheDocument()
    expect(inviteFlowProps.current?.savedDraft).toMatchObject({ id: 62 })
  })
})
