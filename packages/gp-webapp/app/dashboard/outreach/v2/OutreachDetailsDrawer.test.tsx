import type { OutreachDetail } from '@goodparty_org/contracts'
import { describe, expect, it, vi, beforeEach } from 'vitest'
import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { render } from 'helpers/test-utils/render'
import { api } from 'helpers/test-utils/api-mocking'
import { EVENTS, trackEvent } from 'helpers/analyticsHelper'

vi.mock('@shared/organization-picker', () => ({
  useOrganization: () => ({ slug: 'campaign-1' }),
}))

import { useSnackbar } from 'helpers/useSnackbar'
import { OutreachDetailsDrawer } from './OutreachDetailsDrawer'
import type { HistoryRow } from './historyStatus.util'
import type { MembershipState } from 'app/dashboard/shared/membership/deriveMembershipState'

vi.mock('helpers/analyticsHelper', async (importOriginal) => ({
  ...(await importOriginal<typeof import('helpers/analyticsHelper')>()),
  trackEvent: vi.fn(),
}))
vi.mock('helpers/useSnackbar', () => ({
  useSnackbar: vi.fn(),
}))

beforeEach(() => {
  vi.mocked(useSnackbar).mockReturnValue({
    displaySnackbar: vi.fn(),
    errorSnackbar: vi.fn(),
    successSnackbar: vi.fn(),
  })
  // OutreachAssigneesSection mounts unconditionally for every
  // nativePhoneBanking, non-Serve row now (ENG-11056 no longer sits behind a
  // flag) — default these to empty so a phone-banking row rendered outside
  // the "assignees" describe block below doesn't hit an unmocked request.
  api.mock('GET /v1/outreach/:id/assignments', {
    status: 200,
    data: { assignees: [] },
  })
  api.mock('GET /v1/organizations/team', {
    status: 200,
    data: { members: [], pendingInvites: [] },
  })
})

const baseDetail = {
  id: 30,
  createdAt: new Date('2026-08-10T00:00:00Z'),
  updatedAt: new Date('2026-08-10T00:00:00Z'),
  campaignId: 1,
  outreachType: 'nativePhoneBanking' as const,
  projectId: null,
  name: 'GOTV calls',
  error: null,
  audienceRequest: null,
  script: null,
  message: null,
  date: null,
  imageUrl: null,
  voterFileFilterId: null,
  doorKnockingRouteId: null,
  phoneListId: null,
  identityId: null,
  didState: null,
  didNpaSubset: [],
  title: null,
  textCount: null,
  billableTextCount: null,
  campaignPlanDueDate: null,
  organizationSlug: null,
  archivedAt: null,
}

const inProgressRow: HistoryRow = {
  id: 30,
  createdAt: '2026-08-10T00:00:00Z',
  outreachType: 'nativePhoneBanking',
  name: 'GOTV calls',
  status: 'in_progress',
}

const completedRow: HistoryRow = {
  ...inProgressRow,
  status: 'completed',
}

// The list endpoint joins the whole VoterFileFilter row onto each envelope, so
// a history row carries the saved list's name alongside its criteria flags.
const rowWithFilter = (voterFileFilter: Record<string, unknown>): HistoryRow =>
  ({ ...inProgressRow, voterFileFilter }) as HistoryRow

describe('OutreachDetailsDrawer — applied filters', () => {
  const mockDetail = () =>
    api.mock('GET /v1/outreach/:id', {
      status: 200,
      data: { ...baseDetail, status: 'in_progress' as const },
    })

  it('renders the saved list as an Audience pill alongside the Filters pills', async () => {
    mockDetail()

    render(
      <OutreachDetailsDrawer
        row={rowWithFilter({ name: 'Renters in 98103', age50Plus: true })}
        onOpenChange={vi.fn()}
      />,
    )

    expect(await screen.findByText('Applied filters')).toBeInTheDocument()
    expect(screen.getByText('Audience')).toBeInTheDocument()
    expect(screen.getByText('Renters in 98103')).toBeInTheDocument()
    expect(screen.getByText('Filters')).toBeInTheDocument()
  })

  it('drops the Audience group for a row with no saved list, keeping Filters', async () => {
    mockDetail()

    render(
      <OutreachDetailsDrawer
        row={rowWithFilter({ age50Plus: true })}
        onOpenChange={vi.fn()}
      />,
    )

    expect(await screen.findByText('Applied filters')).toBeInTheDocument()
    expect(screen.getByText('Filters')).toBeInTheDocument()
    expect(screen.queryByText('Audience')).not.toBeInTheDocument()
  })

  it("names an email's whole-district list for who gets it", async () => {
    api.mock('GET /v1/outreach/:id', {
      status: 200,
      data: { ...baseDetail, outreachType: 'email', status: 'draft' as const },
    })

    render(
      <OutreachDetailsDrawer
        row={
          {
            ...inProgressRow,
            outreachType: 'email',
            status: 'draft',
            voterFileFilter: { name: 'All constituents' },
          } as unknown as HistoryRow
        }
        onOpenChange={vi.fn()}
        isServe
      />,
    )

    expect(
      await screen.findByText('Everyone with an email'),
    ).toBeInTheDocument()
    expect(screen.queryByText('All constituents')).not.toBeInTheDocument()
  })

  it('shows a Serve text with a sample first name, not the merge tag', async () => {
    api.mock('GET /v1/outreach/:id', {
      status: 200,
      data: {
        ...baseDetail,
        outreachType: 'text',
        status: 'draft' as const,
        script: 'Hello {{first_name}}, the park reopens Monday.',
      },
    })

    render(
      <OutreachDetailsDrawer
        row={{ ...inProgressRow, outreachType: 'text', status: 'draft' }}
        onOpenChange={vi.fn()}
        isServe
      />,
    )

    expect(
      await screen.findByText('Hello Sam, the park reopens Monday.'),
    ).toBeInTheDocument()
    expect(screen.queryByText(/first_name/)).not.toBeInTheDocument()
  })

  it('hides the whole section when the row has neither a list nor filters', async () => {
    mockDetail()

    render(<OutreachDetailsDrawer row={inProgressRow} onOpenChange={vi.fn()} />)

    expect(await screen.findByText('Overview')).toBeInTheDocument()
    expect(screen.queryByText('Applied filters')).not.toBeInTheDocument()
  })
})

describe('OutreachDetailsDrawer — phone banking', () => {
  it('renders the in-progress section order, progress math, and the Continue calling footer', async () => {
    api.mock('GET /v1/outreach/:id', {
      status: 200,
      data: {
        ...baseDetail,
        status: 'in_progress',
        phoneBankingListId: 5,
        phoneBanking: {
          listId: 5,
          entriesTotal: 200,
          entriesCalled: 92,
          peopleTotal: 480,
          peopleCalled: 92,
          byOutcome: {
            answered: 60,
            no_answer: 20,
            voicemail: 8,
            wrong_number: 3,
            refused: 1,
            disconnected: 0,
            hung_up: 0,
          },
          supporters: 30,
          unsure: 10,
          nonSupporters: 20,
          byFollowUp: { yes: 0, no: 0 },
          callsBySupport: { supporter: 30, unsure: 10, non_supporter: 20 },
          callsByFollowUp: { yes: 0, no: 0 },
        },
      },
    })

    render(<OutreachDetailsDrawer row={inProgressRow} onOpenChange={vi.fn()} />)

    expect(await screen.findByText('92 of 480 reached')).toBeInTheDocument()
    // Design-canvas progress card shows the rounded percentage on the right.
    expect(screen.getByText('19%')).toBeInTheDocument()
    expect(screen.getByText('Completed')).toBeInTheDocument()
    expect(screen.getByText('Remaining')).toBeInTheDocument()
    // peopleTotal - peopleCalled = 388
    expect(screen.getByText('388')).toBeInTheDocument()
    expect(screen.getByText('Free')).toBeInTheDocument()

    const cta = screen.getByRole('link', { name: 'Continue calling' })
    expect(cta).toHaveAttribute(
      'href',
      '/dashboard/outreach/phone-banking/5?outreachId=30',
    )

    // In-progress drawer never shows the completed results table or Delete.
    expect(screen.queryByText(/Results/)).not.toBeInTheDocument()
    expect(
      screen.queryByRole('button', { name: 'Delete' }),
    ).not.toBeInTheDocument()
  })

  // ENG-11066's zero-progress rule (footerMode.ts's continueLabel): a list
  // nobody has called yet reads as a fresh CTA rather than "Continue" —
  // there is nothing to continue.
  it('reads "Call this list" instead of "Continue calling" when nobody has been called yet', async () => {
    api.mock('GET /v1/outreach/:id', {
      status: 200,
      data: {
        ...baseDetail,
        status: 'in_progress',
        phoneBankingListId: 5,
        phoneBanking: {
          listId: 5,
          entriesTotal: 200,
          entriesCalled: 0,
          peopleTotal: 480,
          peopleCalled: 0,
          byOutcome: {
            answered: 0,
            no_answer: 0,
            voicemail: 0,
            wrong_number: 0,
            refused: 0,
            disconnected: 0,
            hung_up: 0,
          },
          supporters: 0,
          unsure: 0,
          nonSupporters: 0,
          byFollowUp: { yes: 0, no: 0 },
          callsBySupport: { supporter: 0, unsure: 0, non_supporter: 0 },
          callsByFollowUp: { yes: 0, no: 0 },
        },
      },
    })

    render(<OutreachDetailsDrawer row={inProgressRow} onOpenChange={vi.fn()} />)

    const cta = await screen.findByRole('link', { name: 'Call this list' })
    expect(cta).toHaveAttribute(
      'href',
      '/dashboard/outreach/phone-banking/5?outreachId=30',
    )
    expect(
      screen.queryByRole('link', { name: 'Continue calling' }),
    ).not.toBeInTheDocument()
  })

  // The href is the phone list's id, which rides the detail rather than the
  // history row, so it is unknown for as long as that query is in flight. The
  // footer holds the slot instead of arriving a beat late under a thumb that
  // is already moving.
  it('holds the Continue calling slot while the detail is still loading', async () => {
    // Never resolves, so the drawer stays in the state this is about for the
    // length of the test rather than racing the assertion.
    api.mock('GET /v1/outreach/:id', () => new Promise<never>(() => undefined))

    render(<OutreachDetailsDrawer row={inProgressRow} onOpenChange={vi.fn()} />)

    const cta = await screen.findByRole('button', { name: 'Continue calling' })
    expect(cta).toBeDisabled()
  })

  // A detail that failed has no list id, so there is no CTA to enable — and a
  // button that can never enable is not a state to render. The recovery lives
  // in the body instead, which is why the two are asserted together: dropping
  // the message would leave the missing footer unexplained.
  it('explains a failed detail in the body rather than holding a dead CTA', async () => {
    api.mock('GET /v1/outreach/:id', {
      status: 500,
      data: undefined as never,
    })

    render(<OutreachDetailsDrawer row={inProgressRow} onOpenChange={vi.fn()} />)

    expect(
      await screen.findByText(/couldn't load the call progress/),
    ).toBeInTheDocument()
    expect(
      screen.queryByRole('button', { name: 'Continue calling' }),
    ).not.toBeInTheDocument()
    expect(
      screen.queryByRole('link', { name: 'Continue calling' }),
    ).not.toBeInTheDocument()
  })

  it('renders the completed results breakdown with percents and the Delete + Move to archive footer', async () => {
    api.mock('GET /v1/outreach/:id', {
      status: 200,
      data: {
        ...baseDetail,
        status: 'completed',
        phoneBankingListId: 5,
        phoneBanking: {
          listId: 5,
          entriesTotal: 10,
          entriesCalled: 10,
          peopleTotal: 16,
          peopleCalled: 16,
          byOutcome: {
            answered: 5,
            no_answer: 5,
            voicemail: 0,
            wrong_number: 0,
            refused: 0,
            disconnected: 0,
            hung_up: 0,
          },
          supporters: 8,
          unsure: 4,
          nonSupporters: 4,
          byFollowUp: { yes: 0, no: 0 },
          callsBySupport: { supporter: 6, unsure: 3, non_supporter: 1 },
          callsByFollowUp: { yes: 0, no: 0 },
        },
      },
    })

    render(<OutreachDetailsDrawer row={completedRow} onOpenChange={vi.fn()} />)

    expect(
      await screen.findByText('Based on 10 calls made'),
    ).toBeInTheDocument()
    expect(screen.getByText('Answered')).toBeInTheDocument()
    expect(screen.getByText('Refused')).toBeInTheDocument()
    // Answered: 5 of 10 entriesCalled = 50%
    expect(screen.getAllByText('50%').length).toBeGreaterThan(0)
    expect(screen.getByText('Support: Yes')).toBeInTheDocument()
    expect(screen.getByText('Support: Unsure')).toBeInTheDocument()
    expect(screen.getByText('Support: No')).toBeInTheDocument()
    // Answers count calls, not the 16 people: 6 of 10 calls made.
    expect(screen.getByText('60%')).toBeInTheDocument()
    expect(screen.getByText('30%')).toBeInTheDocument()

    expect(screen.getByRole('button', { name: 'Delete' })).toBeInTheDocument()
    expect(
      screen.getByRole('button', { name: 'Move to archive' }),
    ).toBeInTheDocument()
    expect(
      screen.queryByRole('link', { name: 'Continue calling' }),
    ).not.toBeInTheDocument()
  })

  // Serve callers are never asked for a stance, so its support tallies stay
  // zero forever — three rows reading "Support: Yes 0 (0%)" is what a
  // completed Serve list used to show an elected official. The table states
  // the question its callers were actually asked instead.
  it('a completed serve list reports follow-up, never support', async () => {
    api.mock('GET /v1/outreach/:id', {
      status: 200,
      data: {
        ...baseDetail,
        status: 'completed',
        phoneBankingListId: 5,
        phoneBanking: {
          listId: 5,
          entriesTotal: 10,
          entriesCalled: 10,
          peopleTotal: 10,
          peopleCalled: 10,
          byOutcome: {
            answered: 10,
            no_answer: 0,
            voicemail: 0,
            wrong_number: 0,
            refused: 0,
            disconnected: 0,
            hung_up: 0,
          },
          // A Serve list cannot carry these (the write schema refuses the
          // mix), so leaving them zero is the realistic fixture.
          supporters: 0,
          unsure: 0,
          nonSupporters: 0,
          byFollowUp: { yes: 4, no: 6 },
          callsBySupport: { supporter: 0, unsure: 0, non_supporter: 0 },
          callsByFollowUp: { yes: 4, no: 6 },
        },
      },
    })

    render(
      <OutreachDetailsDrawer
        row={completedRow}
        onOpenChange={vi.fn()}
        isServe
      />,
    )

    expect(
      await screen.findByText('Based on 10 calls made'),
    ).toBeInTheDocument()
    expect(screen.getByText('Needs follow-up: Yes')).toBeInTheDocument()
    expect(screen.getByText('Needs follow-up: No')).toBeInTheDocument()
    // 4 and 6 of 10 calls made.
    expect(screen.getByText('40%')).toBeInTheDocument()
    expect(screen.getByText('60%')).toBeInTheDocument()

    for (const label of ['Support: Yes', 'Support: Unsure', 'Support: No']) {
      expect(screen.queryByText(label)).not.toBeInTheDocument()
    }
    // Never an "Unsure" row either — the question is binary on this surface.
    expect(screen.queryByText(/Unsure/)).not.toBeInTheDocument()
  })

  it('shows Restore from archive for an already-archived completed row and fires the archive endpoint with archived: false', async () => {
    api.mock('GET /v1/outreach/:id', {
      status: 200,
      data: {
        ...baseDetail,
        status: 'completed',
        phoneBankingListId: 5,
        archivedAt: new Date('2026-08-15T00:00:00Z'),
        phoneBanking: {
          listId: 5,
          entriesTotal: 10,
          entriesCalled: 10,
          peopleTotal: 16,
          peopleCalled: 16,
          byOutcome: {
            answered: 10,
            no_answer: 0,
            voicemail: 0,
            wrong_number: 0,
            refused: 0,
            disconnected: 0,
            hung_up: 0,
          },
          supporters: 16,
          unsure: 0,
          nonSupporters: 0,
          byFollowUp: { yes: 0, no: 0 },
          callsBySupport: { supporter: 16, unsure: 0, non_supporter: 0 },
          callsByFollowUp: { yes: 0, no: 0 },
        },
      },
    })
    let archiveBody: unknown
    api.mock('PATCH /v1/outreach/:id/archive', ({ params, body }) => {
      archiveBody = body
      expect(params.id).toBe('30')
      return { status: 200, data: { id: 30, archivedAt: null } }
    })

    const archivedRow: HistoryRow = {
      ...completedRow,
      archivedAt: '2026-08-15T00:00:00Z',
    }
    const onOpenChange = vi.fn()
    render(
      <OutreachDetailsDrawer row={archivedRow} onOpenChange={onOpenChange} />,
    )

    const restoreButton = await screen.findByRole('button', {
      name: 'Restore from archive',
    })
    await userEvent.click(restoreButton)

    expect(archiveBody).toEqual({ archived: false })
    expect(onOpenChange).toHaveBeenCalledWith(false)
  })

  it('archives a completed row and updates it in context', async () => {
    api.mock('GET /v1/outreach/:id', {
      status: 200,
      data: {
        ...baseDetail,
        status: 'completed',
        phoneBankingListId: 5,
        phoneBanking: {
          listId: 5,
          entriesTotal: 10,
          entriesCalled: 10,
          peopleTotal: 16,
          peopleCalled: 16,
          byOutcome: {
            answered: 10,
            no_answer: 0,
            voicemail: 0,
            wrong_number: 0,
            refused: 0,
            disconnected: 0,
            hung_up: 0,
          },
          supporters: 16,
          unsure: 0,
          nonSupporters: 0,
          byFollowUp: { yes: 0, no: 0 },
          callsBySupport: { supporter: 16, unsure: 0, non_supporter: 0 },
          callsByFollowUp: { yes: 0, no: 0 },
        },
      },
    })
    let archiveBody: unknown
    api.mock('PATCH /v1/outreach/:id/archive', ({ params, body }) => {
      archiveBody = body
      expect(params.id).toBe('30')
      return {
        status: 200,
        data: { id: 30, archivedAt: new Date('2026-08-20T00:00:00Z') },
      }
    })

    const onOpenChange = vi.fn()
    render(
      <OutreachDetailsDrawer row={completedRow} onOpenChange={onOpenChange} />,
    )

    await userEvent.click(
      await screen.findByRole('button', { name: 'Move to archive' }),
    )

    expect(archiveBody).toEqual({ archived: true })
    expect(onOpenChange).toHaveBeenCalledWith(false)
  })

  it('a completed non-phone-banking row gets Move to archive but no Delete', async () => {
    api.mock('GET /v1/outreach/:id', {
      status: 200,
      data: {
        ...baseDetail,
        outreachType: 'robocall',
        status: 'completed',
      },
    })

    const robocallRow: HistoryRow = {
      id: 30,
      createdAt: '2026-08-10T00:00:00Z',
      outreachType: 'robocall',
      name: 'Budget hearing reminder',
      status: 'completed',
    }
    render(<OutreachDetailsDrawer row={robocallRow} onOpenChange={vi.fn()} />)

    expect(
      await screen.findByRole('button', { name: 'Move to archive' }),
    ).toBeInTheDocument()
    expect(
      screen.queryByRole('button', { name: 'Delete' }),
    ).not.toBeInTheDocument()
  })

  it('confirms before deleting and calls the delete endpoint', async () => {
    api.mock('GET /v1/outreach/:id', {
      status: 200,
      data: {
        ...baseDetail,
        status: 'completed',
        phoneBankingListId: 5,
        phoneBanking: {
          listId: 5,
          entriesTotal: 10,
          entriesCalled: 10,
          peopleTotal: 16,
          peopleCalled: 16,
          byOutcome: {
            answered: 10,
            no_answer: 0,
            voicemail: 0,
            wrong_number: 0,
            refused: 0,
            disconnected: 0,
            hung_up: 0,
          },
          supporters: 16,
          unsure: 0,
          nonSupporters: 0,
          byFollowUp: { yes: 0, no: 0 },
          callsBySupport: { supporter: 16, unsure: 0, non_supporter: 0 },
          callsByFollowUp: { yes: 0, no: 0 },
        },
      },
    })
    let deleteCalled = false
    api.mock('DELETE /v1/phone-banking/lists/:id', ({ params }) => {
      deleteCalled = true
      expect(params.id).toBe('5')
      return { status: 200, data: undefined }
    })

    const onOpenChange = vi.fn()
    render(
      <OutreachDetailsDrawer row={completedRow} onOpenChange={onOpenChange} />,
    )

    await userEvent.click(await screen.findByRole('button', { name: 'Delete' }))
    const dialog = await screen.findByRole('alertdialog')
    await userEvent.click(
      within(dialog).getByRole('button', { name: 'Delete' }),
    )

    expect(deleteCalled).toBe(true)
    expect(onOpenChange).toHaveBeenCalledWith(false)
  })

  it("opens on the delete confirm when a row's menu picked Delete", async () => {
    api.mock('GET /v1/outreach/:id', {
      status: 200,
      data: {
        ...baseDetail,
        status: 'completed',
        phoneBankingListId: 5,
        phoneBanking: {
          listId: 5,
          entriesTotal: 10,
          entriesCalled: 10,
          peopleTotal: 16,
          peopleCalled: 16,
          byOutcome: {
            answered: 10,
            no_answer: 0,
            voicemail: 0,
            wrong_number: 0,
            refused: 0,
            disconnected: 0,
            hung_up: 0,
          },
          supporters: 16,
          unsure: 0,
          nonSupporters: 0,
          byFollowUp: { yes: 0, no: 0 },
          callsBySupport: { supporter: 16, unsure: 0, non_supporter: 0 },
          callsByFollowUp: { yes: 0, no: 0 },
        },
      },
    })

    render(
      <OutreachDetailsDrawer
        row={completedRow}
        onOpenChange={vi.fn()}
        initialAction="deleteList"
      />,
    )

    expect(await screen.findByText('Delete this list?')).toBeInTheDocument()
  })
})

// Milestone 2's saved drafts: the drawer is where a draft is discarded, and
// its footer CTA is the way back into the flow (design: the `verify` footer).
describe('OutreachDetailsDrawer — draft rows', () => {
  const draftRow: HistoryRow = {
    id: 40,
    createdAt: '2026-09-01T00:00:00Z',
    outreachType: 'p2p',
    name: 'Draft blast',
    status: 'draft',
    phoneListId: null,
  }
  const membership = (
    overrides: Partial<MembershipState>,
  ): MembershipState => ({
    tier: 'free',
    texting: 'needs_verification',
    pinDelivery: null,
    isElectedOffice: false,
    ...overrides,
  })
  beforeEach(() => {
    api.mock('GET /v1/outreach/:id', {
      status: 200,
      data: {
        ...baseDetail,
        id: 40,
        outreachType: 'p2p',
        name: 'Draft blast',
        status: 'draft',
        script: 'Hi there',
      },
    })
  })

  it('offers Delete and Upgrade to Pro for a free tier draft, resuming through the CTA', async () => {
    const onOpenChange = vi.fn()
    const onResumeDraft = vi.fn()
    render(
      <OutreachDetailsDrawer
        row={draftRow}
        onOpenChange={onOpenChange}
        membership={membership({})}
        onResumeDraft={onResumeDraft}
      />,
    )

    expect(
      await screen.findByRole('button', { name: 'Delete' }),
    ).toBeInTheDocument()
    await userEvent.click(
      screen.getByRole('button', { name: 'Upgrade to Pro' }),
    )

    expect(onResumeDraft).toHaveBeenCalledWith(draftRow)
    expect(onOpenChange).toHaveBeenCalledWith(false)
  })

  it("opens on the delete confirm when a row's menu picked Delete", async () => {
    render(
      <OutreachDetailsDrawer
        row={draftRow}
        onOpenChange={vi.fn()}
        membership={membership({})}
        initialAction="deleteDraft"
      />,
    )

    expect(await screen.findByText('Delete this draft?')).toBeInTheDocument()
  })

  it('opens no dialog for an action the row does not allow', async () => {
    render(
      <OutreachDetailsDrawer
        row={draftRow}
        onOpenChange={vi.fn()}
        membership={membership({})}
        initialAction="cancelSend"
      />,
    )

    expect(
      await screen.findByRole('button', { name: 'Delete' }),
    ).toBeInTheDocument()
    expect(screen.queryByText('Cancel this text?')).not.toBeInTheDocument()
  })

  it('names an email draft Schedule email, never falling through to text', async () => {
    const emailType: string = 'email'
    const emailDraftRow = {
      ...draftRow,
      outreachType: emailType,
      name: 'Draft email',
    } as HistoryRow
    const onResumeDraft = vi.fn()
    render(
      <OutreachDetailsDrawer
        row={emailDraftRow}
        onOpenChange={vi.fn()}
        membership={membership({ tier: 'pro', texting: 'cleared' })}
        onResumeDraft={onResumeDraft}
      />,
    )

    await userEvent.click(
      await screen.findByRole('button', { name: 'Schedule email' }),
    )

    expect(screen.queryByRole('button', { name: 'Schedule text' })).toBeNull()
    expect(onResumeDraft).toHaveBeenCalledWith(emailDraftRow)
  })

  it('names a saved social post Finish post, with no Pro step', async () => {
    const socialDraftRow = {
      ...draftRow,
      outreachType: 'socialMedia',
      name: 'Town hall posts',
    } as HistoryRow
    const onResumeDraft = vi.fn()
    render(
      <OutreachDetailsDrawer
        row={socialDraftRow}
        onOpenChange={vi.fn()}
        membership={membership({ tier: 'pro', texting: 'needs_verification' })}
        onResumeDraft={onResumeDraft}
      />,
    )

    await userEvent.click(
      await screen.findByRole('button', { name: 'Finish post' }),
    )

    expect(onResumeDraft).toHaveBeenCalledWith(socialDraftRow)
  })

  it('offers Finish outreach on a saved walk and reads none of its turfs', async () => {
    const walkDraftRow = {
      ...draftRow,
      outreachType: 'nativeDoorKnocking',
      name: 'Saturday walk',
    } as HistoryRow
    let turfReads = 0
    api.mock('GET /v1/door-knocking/campaigns/:anchorId', () => {
      turfReads += 1
      return { status: 200, data: [] }
    })
    api.mock('GET /v1/outreach/:id', {
      status: 200,
      data: { ...walkDraftRow, draftState: null } as unknown as OutreachDetail,
    })
    const onResumeDraft = vi.fn()
    render(
      <OutreachDetailsDrawer
        row={walkDraftRow}
        onOpenChange={vi.fn()}
        onResumeDraft={onResumeDraft}
      />,
    )

    await userEvent.click(
      await screen.findByRole('button', { name: 'Finish outreach' }),
    )

    expect(onResumeDraft).toHaveBeenCalledWith(walkDraftRow)
    expect(screen.queryByText(/Add another turf/)).not.toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: 'Delete' }))
    expect(
      await screen.findByText(/This deletes the saved outreach/),
    ).toBeInTheDocument()
    expect(turfReads).toBe(0)
  })

  it("deletes an office's call list draft through the Serve route", async () => {
    const callDraftRow = {
      ...draftRow,
      outreachType: 'nativePhoneBanking',
      name: 'Saturday calls',
    } as HistoryRow
    let deleted = false
    api.mock('DELETE /v1/outreach/serve/drafts/:id', () => {
      deleted = true
      return { status: 200, data: undefined }
    })
    render(
      <OutreachDetailsDrawer
        row={callDraftRow}
        onOpenChange={vi.fn()}
        isServe
        onResumeDraft={vi.fn()}
      />,
    )

    expect(
      await screen.findByRole('button', { name: 'Finish outreach' }),
    ).toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: 'Delete' }))
    expect(
      await screen.findByText(/This deletes the saved call list/),
    ).toBeInTheDocument()
    const dialog = screen.getByRole('alertdialog')
    await userEvent.click(
      within(dialog).getByRole('button', { name: 'Delete' }),
    )

    await waitFor(() => expect(deleted).toBe(true))
  })

  it("deletes an office's walk draft through the Serve route", async () => {
    const walkDraftRow = {
      ...draftRow,
      outreachType: 'nativeDoorKnocking',
      name: 'Saturday walk',
    } as HistoryRow
    api.mock('GET /v1/outreach/:id', {
      status: 200,
      data: { ...walkDraftRow, draftState: null } as unknown as OutreachDetail,
    })
    let deleted = false
    api.mock('DELETE /v1/outreach/serve/drafts/:id', () => {
      deleted = true
      return { status: 200, data: undefined }
    })
    render(
      <OutreachDetailsDrawer
        row={walkDraftRow}
        onOpenChange={vi.fn()}
        isServe
        onResumeDraft={vi.fn()}
      />,
    )

    await screen.findByRole('button', { name: 'Finish outreach' })
    await userEvent.click(screen.getByRole('button', { name: 'Delete' }))
    const dialog = await screen.findByRole('alertdialog')
    await userEvent.click(
      within(dialog).getByRole('button', { name: 'Delete' }),
    )

    await waitFor(() => expect(deleted).toBe(true))
  })

  it('holds a closed texting draft disabled and explains why on hover', async () => {
    const user = userEvent.setup()
    const onResumeDraft = vi.fn()
    render(
      <OutreachDetailsDrawer
        row={draftRow}
        onOpenChange={vi.fn()}
        membership={membership({ tier: 'pro', texting: 'closed' })}
        onResumeDraft={onResumeDraft}
      />,
    )

    const cta = await screen.findByRole('button', { name: 'Texting closed' })
    expect(cta).toBeDisabled()

    await user.hover(cta.parentElement!)

    expect(
      (
        await screen.findAllByText(
          /deadline to get verified for texting has passed/,
        )
      ).length,
    ).toBeGreaterThan(0)
    expect(onResumeDraft).not.toHaveBeenCalled()
  })

  it('holds the CTA disabled while verification is in review', async () => {
    render(
      <OutreachDetailsDrawer
        row={draftRow}
        onOpenChange={vi.fn()}
        membership={membership({ tier: 'pro', texting: 'in_review' })}
      />,
    )

    expect(
      await screen.findByRole('button', { name: /Verification in progress/ }),
    ).toBeDisabled()
  })

  it('confirms before deleting a draft and calls the outreach delete endpoint', async () => {
    const deleted: string[] = []
    api.mock('DELETE /v1/outreach/:id', ({ params }) => {
      deleted.push(params.id)
      return { status: 200, data: undefined }
    })
    const onOpenChange = vi.fn()
    const onDraftDeleted = vi.fn().mockResolvedValue(undefined)
    render(
      <OutreachDetailsDrawer
        row={draftRow}
        onOpenChange={onOpenChange}
        membership={membership({})}
        onDraftDeleted={onDraftDeleted}
      />,
    )

    await userEvent.click(await screen.findByRole('button', { name: 'Delete' }))
    const dialog = await screen.findByRole('alertdialog')
    await userEvent.click(
      within(dialog).getByRole('button', { name: 'Delete' }),
    )

    await waitFor(() => expect(deleted).toEqual(['40']))
    expect(onOpenChange).toHaveBeenCalledWith(false)
    await waitFor(() => expect(onDraftDeleted).toHaveBeenCalledTimes(1))
  })

  // The confirm portals outside the drawer, so its click empties the drawer's
  // row before the delete lands; the event must not read the row then.
  it('reports the deleted draft with its channel, list and size', async () => {
    vi.mocked(trackEvent).mockClear()
    api.mock('DELETE /v1/outreach/:id', { status: 200, data: undefined })
    const saved: HistoryRow = {
      ...draftRow,
      voterFileFilterId: 12,
      plannedRecipientCount: 7275,
    }
    const { rerender } = render(
      <OutreachDetailsDrawer
        row={saved}
        onOpenChange={vi.fn()}
        membership={membership({})}
      />,
    )

    await userEvent.click(await screen.findByRole('button', { name: 'Delete' }))
    const dialog = await screen.findByRole('alertdialog')
    await userEvent.click(
      within(dialog).getByRole('button', { name: 'Delete' }),
    )
    rerender(
      <OutreachDetailsDrawer
        row={null}
        onOpenChange={vi.fn()}
        membership={membership({})}
      />,
    )

    await waitFor(() =>
      expect(trackEvent).toHaveBeenCalledWith(
        EVENTS.Outreach.Draft.Deleted,
        expect.objectContaining({
          medium: 'text',
          listId: 12,
          recipientCount: 7275,
          outreachCampaignId: 40,
        }),
      ),
    )
  })

  it('shows a draft its planned day and list size', async () => {
    render(
      <OutreachDetailsDrawer
        row={{
          ...draftRow,
          createdAt: '2026-12-01T12:00:00Z',
          plannedSendAt: '2026-12-15T17:00:00Z',
          plannedRecipientCount: 7275,
        }}
        onOpenChange={vi.fn()}
        membership={membership({})}
      />,
    )

    expect(await screen.findAllByText(/Dec 15/)).not.toHaveLength(0)
    expect(screen.queryByText(/Dec 1\b/)).toBeNull()
    expect(screen.getAllByText('7,275')).not.toHaveLength(0)
  })

  it('renders no footer for a draft when no membership is passed', async () => {
    render(<OutreachDetailsDrawer row={draftRow} onOpenChange={vi.fn()} />)

    await screen.findByRole('heading', { name: 'Draft blast' })
    expect(screen.queryByRole('button', { name: 'Delete' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Upgrade to Pro' })).toBeNull()
  })
})

// A robocall whose pay-time hold was declined: pending_payment on the spine,
// hold_failed on the satellite. The drawer surfaces the failed payment and the
// one way forward — update the card and resend through the same resume path a
// draft takes.
describe('OutreachDetailsDrawer — payment-failed robocall', () => {
  const holdFailedRow: HistoryRow = {
    id: 55,
    createdAt: '2026-09-05T00:00:00Z',
    outreachType: 'robocall',
    name: 'Declined call',
    status: 'pending_payment',
    robocall: {
      audioKey: 'audio/55.mp3',
      callbackNumber: '+15125550155',
      billableCount: 120,
      settleState: 'hold_failed',
    },
  }
  beforeEach(() => {
    api.mock('GET /v1/outreach/:id', {
      status: 200,
      data: {
        ...baseDetail,
        id: 55,
        outreachType: 'robocall',
        name: 'Declined call',
        status: 'pending_payment',
        robocall: holdFailedRow.robocall,
      },
    })
  })

  it('shows the payment failed state and resends through the CTA', async () => {
    const onOpenChange = vi.fn()
    const onResumeDraft = vi.fn()
    render(
      <OutreachDetailsDrawer
        row={holdFailedRow}
        onOpenChange={onOpenChange}
        onResumeDraft={onResumeDraft}
      />,
    )

    expect(
      (await screen.findAllByText('Payment failed')).length,
    ).toBeGreaterThan(0)
    expect(screen.getByText(/payment didn.t go through/i)).toBeInTheDocument()

    await userEvent.click(
      screen.getByRole('button', { name: 'Update card and resend' }),
    )

    expect(onResumeDraft).toHaveBeenCalledWith(holdFailedRow)
    expect(onOpenChange).toHaveBeenCalledWith(false)
  })

  it('offers no cancel on a payment-failed robocall', async () => {
    render(<OutreachDetailsDrawer row={holdFailedRow} onOpenChange={vi.fn()} />)

    await screen.findByRole('button', { name: 'Update card and resend' })
    expect(
      screen.queryByRole('button', { name: 'Cancel robocall' }),
    ).not.toBeInTheDocument()
  })
})

// ENG-11056: the manager assign/remove/invite surface for a self-run list.
// Full interaction coverage (search, role filter, assign/unassign toggling,
// invite entry point, retry) lives in OutreachAssigneesSection.test.tsx,
// which exercises the section directly — these are the integration points
// unique to mounting it inside this drawer: the Serve exclusion and
// threading the row's name into the modal's title (ENG-11059).
describe('OutreachDetailsDrawer — assignees (ENG-11056 / ENG-11059)', () => {
  const mockOutreachDetail = () =>
    api.mock('GET /v1/outreach/:id', {
      status: 200,
      data: {
        ...baseDetail,
        status: 'in_progress',
        phoneBankingListId: 5,
        phoneBanking: {
          listId: 5,
          entriesTotal: 200,
          entriesCalled: 92,
          peopleTotal: 480,
          peopleCalled: 92,
          byOutcome: {
            answered: 60,
            no_answer: 20,
            voicemail: 8,
            wrong_number: 3,
            refused: 1,
            disconnected: 0,
            hung_up: 0,
          },
          supporters: 30,
          unsure: 10,
          nonSupporters: 20,
          byFollowUp: { yes: 0, no: 0 },
          callsBySupport: { supporter: 30, unsure: 10, non_supporter: 20 },
          callsByFollowUp: { yes: 0, no: 0 },
        },
      },
    })

  beforeEach(() => {
    mockOutreachDetail()
    api.mock('GET /v1/outreach/:id/assignments', {
      status: 200,
      data: { assignees: [] },
    })
    api.mock('GET /v1/organizations/team', {
      status: 200,
      data: { members: [], pendingInvites: [] },
    })
  })

  it('offers no assignment on a call list that is still a draft', async () => {
    api.mock('GET /v1/outreach/:id', {
      status: 200,
      data: { ...baseDetail, status: 'draft' },
    })
    render(
      <OutreachDetailsDrawer
        row={{ ...inProgressRow, status: 'draft' }}
        onOpenChange={vi.fn()}
      />,
    )

    await screen.findAllByText('GOTV calls')
    expect(screen.queryByText('Assign someone')).not.toBeInTheDocument()
  })

  it("shows a social draft's picked platforms", async () => {
    api.mock('GET /v1/outreach/:id', {
      status: 200,
      data: {
        ...baseDetail,
        outreachType: 'socialMedia',
        status: 'draft',
        draftState: {
          channel: 'social',
          step: 'platforms',
          purpose: 'introduce_myself',
          tone: 'warm',
          message: 'Hello.',
          ownWords: true,
          platforms: ['facebook', 'instagram', 'x', 'nextdoor'],
        },
      },
    })
    render(
      <OutreachDetailsDrawer
        row={{ ...inProgressRow, outreachType: 'socialMedia', status: 'draft' }}
        onOpenChange={vi.fn()}
      />,
    )

    expect(await screen.findByText('4 platforms')).toBeInTheDocument()
  })

  it("names a Serve post's purpose in Serve's words", async () => {
    render(
      <OutreachDetailsDrawer
        row={{ ...inProgressRow, outreachType: 'socialMedia', status: 'paid' }}
        onOpenChange={vi.fn()}
        isServe
        detailFetcher={async () => ({
          ...baseDetail,
          outreachType: 'socialMedia',
          status: 'paid',
          social: {
            purpose: 'community_input',
            draftMessage: 'What should we fix first?',
            assets: [],
          },
        })}
      />,
    )

    expect(
      await screen.findByText('Ask for community input'),
    ).toBeInTheDocument()
    expect(screen.queryByText('Social post')).not.toBeInTheDocument()
  })

  // Team accounts are a Win feature — the roles being assigned are campaign
  // roles — so an elected official is offered no assignment at all rather
  // than one labelled in Win's vocabulary.
  it('does not render the Assignees section on serve', async () => {
    render(
      <OutreachDetailsDrawer
        row={inProgressRow}
        onOpenChange={vi.fn()}
        isServe
      />,
    )

    await screen.findByText('92 of 480 reached')
    expect(screen.queryByText('Assigned to')).not.toBeInTheDocument()
    expect(screen.queryByText('Assign someone')).not.toBeInTheDocument()
  })

  it('opens the assign modal titled with the row name, and lets an owner-inclusive roster be assigned', async () => {
    const user = userEvent.setup()
    api.mock('GET /v1/organizations/team', {
      status: 200,
      data: {
        members: [
          {
            userId: 1,
            name: 'Owner Person',
            email: 'owner@example.com',
            role: 'owner',
            createdAt: '2026-08-01T00:00:00.000Z',
          },
          {
            userId: 9,
            name: 'Cam Manager',
            email: 'cam@example.com',
            role: 'campaignAdmin',
            createdAt: '2026-08-01T00:00:00.000Z',
          },
        ],
        pendingInvites: [],
      },
    })
    let assignedBody: unknown
    api.mock('POST /v1/outreach/:id/assignments', ({ body }) => {
      assignedBody = body
      return {
        status: 200,
        data: {
          userId: 9,
          name: 'Cam Manager',
          role: 'campaignAdmin' as const,
          createdAt: '2026-08-02T00:00:00.000Z',
          assignedByUserId: 1,
          assignedByName: 'Owner Person',
          loggedCount: null,
        },
      }
    })

    render(<OutreachDetailsDrawer row={inProgressRow} onOpenChange={vi.fn()} />)

    await user.click(await screen.findByText('Assign someone'))
    const dialog = await screen.findByRole('dialog', {
      name: 'Assign to GOTV calls',
    })
    // The picker this replaced excluded the owner — ENG-11059's correction.
    expect(within(dialog).getByText('Owner Person')).toBeInTheDocument()
    await user.click(within(dialog).getByText('Cam Manager'))

    await waitFor(() => expect(assignedBody).toEqual({ assigneeUserId: 9 }))
  })

  it('lists a current assignee on the section card and removes it via the overflow menu, after confirming', async () => {
    const user = userEvent.setup()
    api.mock('GET /v1/outreach/:id/assignments', {
      status: 200,
      data: {
        assignees: [
          {
            userId: 2,
            name: 'Manager Person',
            role: 'campaignAdmin',
            createdAt: '2026-08-01T00:00:00.000Z',
            assignedByUserId: 1,
            assignedByName: 'Owner Person',
            loggedCount: null,
          },
        ],
      },
    })
    let removedUserId: string | undefined
    api.mock('DELETE /v1/outreach/:id/assignments/:userId', ({ params }) => {
      removedUserId = params.userId
      return { status: 200, data: undefined }
    })

    render(<OutreachDetailsDrawer row={inProgressRow} onOpenChange={vi.fn()} />)

    expect(await screen.findByText('Manager Person')).toBeInTheDocument()
    expect(screen.getByText('Campaign Manager')).toBeInTheDocument()

    await user.click(
      screen.getByRole('button', { name: 'Manage Manager Person' }),
    )
    await user.click(await screen.findByText('Remove'))
    const confirmDialog = await screen.findByRole('alertdialog')
    await user.click(
      within(confirmDialog).getByRole('button', { name: 'Remove' }),
    )

    await waitFor(() => expect(removedUserId).toBe('2'))
  })

  it('invites a brand-new volunteer for this outreach from the assign modal', async () => {
    const user = userEvent.setup()
    let inviteBody: unknown
    api.mock('POST /v1/organizations/team/invites', ({ body }) => {
      inviteBody = body
      return {
        status: 200,
        data: {
          status: 'pending',
          invite: {
            id: 'invite-9',
            email: body.email,
            name: body.name,
            role: 'volunteer',
            createdAt: '2026-08-02T00:00:00.000Z',
            outreachId: 30,
          },
        },
      }
    })

    render(<OutreachDetailsDrawer row={inProgressRow} onOpenChange={vi.fn()} />)

    await user.click(await screen.findByText('Assign someone'))
    await screen.findByRole('dialog', { name: 'Assign to GOTV calls' })
    await user.click(screen.getByText('Invite a volunteer'))

    expect(
      await screen.findByRole('dialog', { name: 'Invite a volunteer' }),
    ).toBeInTheDocument()
    await user.type(screen.getByLabelText('Name'), 'Val Volunteer')
    await user.type(screen.getByLabelText('Email'), 'val@example.com')
    await user.click(screen.getByRole('button', { name: 'Send invite' }))

    await waitFor(() =>
      expect(inviteBody).toEqual({
        email: 'val@example.com',
        name: 'Val Volunteer',
        role: 'volunteer',
        outreachId: 30,
      }),
    )
  })

  // inProgressRow.id is 30 — the team endpoint's pendingInvites is org-wide,
  // so a volunteer invite scoped to a DIFFERENT outreach (here 99) must be
  // filtered out rather than bleeding into this list's section.
  it("shows only this outreach's own pending volunteer invite, not one scoped elsewhere", async () => {
    api.mock('GET /v1/organizations/team', {
      status: 200,
      data: {
        members: [],
        pendingInvites: [
          {
            id: 'invite-a',
            name: 'Val Volunteer',
            email: 'val@example.com',
            role: 'volunteer',
            createdAt: '2026-08-01T00:00:00.000Z',
            outreachId: 30,
          },
          {
            id: 'invite-b',
            name: 'Other Volunteer',
            email: 'other@example.com',
            role: 'volunteer',
            createdAt: '2026-08-01T00:00:00.000Z',
            outreachId: 99,
          },
        ],
      },
    })

    render(<OutreachDetailsDrawer row={inProgressRow} onOpenChange={vi.fn()} />)

    expect(await screen.findByText('Val Volunteer')).toBeInTheDocument()
    expect(screen.queryByText('Other Volunteer')).not.toBeInTheDocument()
  })
})

// Door knocking arrived in this table as its own channel in #1374, and its
// rows opened a drawer built for envelopes that carry their own figures — a
// walk's live on the turf the other side of its route. The detail's
// `doorKnocking` block is that hop, and these are the things that had to be
// true for a walk to read like its peers on a campaign-reporting surface.
describe('OutreachDetailsDrawer — door knocking', () => {
  // Doors and people are two numbers, and both come from the rail's own counts
  // aggregate: 4 doors holding 9 knockable people, 6 of them logged.
  const doorKnockingBlock = {
    turfId: 12,
    routeId: 7,
    turfName: 'Elm St & 5th',
    stopCount: 3,
    doorCount: 4,
    peopleCount: 9,
    loggedCount: 6,
    completed: false,
    archivedAt: null,
  }

  // The sibling list this drawer has always mounted, and which every test in
  // this block now needs answered: the drawer reads the campaign's turfs for
  // the Continue destination, the unfinished count and the archive gate.
  const campaignTurf = (fields: Record<string, unknown> = {}) => ({
    id: 12,
    outreachId: 30,
    voterFileFilterId: 4,
    name: 'Elm St & 5th',
    color: '#2563eb',
    geoPoly: { type: 'Polygon', coordinates: [] },
    stopCount: 3,
    doorCount: 4,
    knockedDoorCount: 3,
    peopleCount: 9,
    loggedCount: 6,
    routeSeconds: 900,
    priorityId: null,
    completed: false,
    archivedAt: null,
    createdAt: new Date('2026-08-10T00:00:00Z'),
    updatedAt: new Date('2026-08-10T00:00:00Z'),
    ...fields,
  })

  const mockCampaignTurfs = (turfs = [campaignTurf()]) =>
    api.mock('GET /v1/door-knocking/campaigns/:anchorId', {
      status: 200,
      data: turfs as never,
    })

  beforeEach(() => {
    mockCampaignTurfs()
  })

  // `null` rather than `undefined` for "no block": an explicit `undefined`
  // argument takes the default, which would silently send the block anyway.
  const doorKnockingDetail = (
    status: 'in_progress' | 'completed',
    doorKnocking: typeof doorKnockingBlock | null = doorKnockingBlock,
  ) => ({
    ...baseDetail,
    outreachType: 'nativeDoorKnocking' as const,
    name: 'Elm St & 5th',
    status,
    doorKnockingRouteId: 7,
    doorKnocking: doorKnocking ?? undefined,
  })

  const doorKnockingRow = (
    status: 'in_progress' | 'completed',
  ): HistoryRow => ({
    id: 30,
    createdAt: '2026-08-10T00:00:00Z',
    outreachType: 'nativeDoorKnocking',
    name: 'Elm St & 5th',
    status,
  })

  // A campaign is several turfs, so the drawer has no walk of its own to
  // offer: "Walk this route" would have to pick one of them for the
  // candidate. Each turf row carries its own Continue instead, and the only
  // bottom CTA left is the one act that is about the campaign.
  it('offers no walk CTA of its own, only the campaign act', async () => {
    api.mock('GET /v1/outreach/:id', {
      status: 200,
      data: doorKnockingDetail('in_progress'),
    })
    mockCampaignTurfs([campaignTurf({ id: 12 }), campaignTurf({ id: 13 })])

    render(
      <OutreachDetailsDrawer
        row={{ ...doorKnockingRow('in_progress'), turfCount: 2 }}
        onOpenChange={vi.fn()}
      />,
    )

    expect(
      await screen.findByRole('button', { name: 'Mark outreach done' }),
    ).toBeInTheDocument()
    // Every way into a walk belongs to a turf. Counted rather than queried
    // for absence, because the rows carry the same label: what must not
    // exist is a walk link OUTSIDE the turfs.
    const turfs = screen
      .getByText('Turfs in this outreach')
      .closest('section') as HTMLElement
    expect(
      within(turfs).getAllByRole('link', { name: 'Continue knocking' }),
    ).toHaveLength(2)
    expect(
      screen.getAllByRole('link', { name: 'Continue knocking' }),
    ).toHaveLength(2)
    expect(
      screen.queryByRole('link', { name: 'Walk this route' }),
    ).not.toBeInTheDocument()
  })

  // The PDF is a walk-time artifact: it is the sheet a canvasser carries
  // down the street, and it names one turf. It lives on the walk view,
  // which is the surface that knows which turf that is.
  it('leaves the walk sheet export to the walk view', async () => {
    api.mock('GET /v1/outreach/:id', {
      status: 200,
      data: doorKnockingDetail('in_progress'),
    })

    render(
      <OutreachDetailsDrawer
        row={doorKnockingRow('in_progress')}
        onOpenChange={vi.fn()}
      />,
    )

    await screen.findByText('Turfs in this outreach')
    expect(
      screen.queryByRole('link', { name: 'Export this list to PDF' }),
    ).not.toBeInTheDocument()
  })

  it('renders doors, people and logged progress from the block', async () => {
    api.mock('GET /v1/outreach/:id', {
      status: 200,
      data: doorKnockingDetail('in_progress'),
    })

    render(
      <OutreachDetailsDrawer
        row={doorKnockingRow('in_progress')}
        onOpenChange={vi.fn()}
      />,
    )

    // ONCE, on the turf's own card. There used to be a drawer-level
    // Progress card under this section saying the same thing again, shown
    // only on a solo campaign — which is the one shape where the card above
    // it already answered. Its figures were the anchor turf's, so it could
    // never have become the multi-turf rollup either.
    expect(await screen.findByText('3 stops, 9 people')).toBeInTheDocument()
    expect(screen.getAllByText('67%')).toHaveLength(1)
    expect(screen.queryByText('6 of 9 people logged')).not.toBeInTheDocument()
    expect(screen.queryByText('Remaining')).not.toBeInTheDocument()
    // And no Overview beside it. Its cells were Date, Name and Channel —
    // all three in the header two inches above — with a Doors/People pair
    // that was the ANCHOR turf's and so was withheld on every multi-turf
    // campaign anyway.
    expect(screen.queryByText('Overview')).not.toBeInTheDocument()
    expect(screen.queryByText('Doors')).not.toBeInTheDocument()
  })

  // A finished walk keeps its progress rather than swapping it for a Results
  // table, because door knocking has no outcomes surface here and a walk is
  // routinely ended with doors left unlogged.
  it('keeps its progress on a finished walk', async () => {
    api.mock('GET /v1/outreach/:id', {
      status: 200,
      data: doorKnockingDetail('completed'),
    })

    render(
      <OutreachDetailsDrawer
        row={doorKnockingRow('completed')}
        onOpenChange={vi.fn()}
      />,
    )

    // On the turf card now, but still there: a done walk is routinely one
    // with doors left unlogged, so how much got covered is the answer here
    // too and must not be swapped for a Results table.
    expect(await screen.findByText('3 stops, 9 people')).toBeInTheDocument()
    expect(screen.getByText('67%')).toBeInTheDocument()
  })

  // The archive seam. There is one `archivedAt` for a walk and it is the
  // envelope's, but the write goes through the TURF's endpoint — that is the
  // route the door-knocking rail invalidates against, and two writers for one
  // act is how a rail and a drawer come to disagree about one list.
  it('archives a finished walk through door knocking, not the envelope', async () => {
    api.mock('GET /v1/outreach/:id', {
      status: 200,
      data: doorKnockingDetail('completed'),
    })
    mockCampaignTurfs([campaignTurf({ completed: true })])
    let campaignArchiveBody: unknown
    let campaignArchiveId: string | undefined
    api.mock(
      'POST /v1/door-knocking/campaigns/:anchorId/archive',
      ({ params, body }) => {
        campaignArchiveId = params.anchorId
        campaignArchiveBody = body
        return {
          status: 200,
          data: [
            campaignTurf({
              completed: true,
              archivedAt: new Date('2026-08-20T00:00:00Z'),
            }),
          ] as never,
        }
      },
    )
    let envelopeArchiveCalled = false
    api.mock('PATCH /v1/outreach/:id/archive', () => {
      envelopeArchiveCalled = true
      return { status: 200, data: { id: 30, archivedAt: null } }
    })
    let turfArchiveCalled = false
    api.mock('POST /v1/door-knocking/turfs/:id/archive', () => {
      turfArchiveCalled = true
      return { status: 200, data: { ...doorKnockingBlock } as never }
    })

    const onOpenChange = vi.fn()
    render(
      <OutreachDetailsDrawer
        row={doorKnockingRow('completed')}
        onOpenChange={onOpenChange}
      />,
    )

    await userEvent.click(
      await screen.findByRole('button', { name: 'Move to archive' }),
    )

    // The ANCHOR's id, and the campaign route rather than the per-turf one:
    // the turf endpoint is the walk's own, and pointing this button at it
    // would shelve the anchor and leave every sibling on the rail.
    expect(campaignArchiveId).toBe('30')
    expect(campaignArchiveBody).toEqual({ archived: true })
    expect(turfArchiveCalled).toBe(false)
    expect(envelopeArchiveCalled).toBe(false)
    expect(onOpenChange).toHaveBeenCalledWith(false)
    expect(
      screen.getByText(/This archives the saved list too/),
    ).toBeInTheDocument()
  })

  // Read off the BLOCK rather than off the history row, which is what makes
  // the button right when this drawer was opened by a deep link and there is
  // no cached table row to consult.
  it('reads archived state off the detail block', async () => {
    api.mock('GET /v1/outreach/:id', {
      status: 200,
      data: doorKnockingDetail('completed', {
        ...doorKnockingBlock,
        archivedAt: new Date('2026-08-15T00:00:00Z') as never,
      }),
    })
    mockCampaignTurfs([
      campaignTurf({
        completed: true,
        archivedAt: new Date('2026-08-15T00:00:00Z'),
      }),
    ])
    let campaignArchiveBody: unknown
    api.mock(
      'POST /v1/door-knocking/campaigns/:anchorId/archive',
      ({ body }) => {
        campaignArchiveBody = body
        return { status: 200, data: [campaignTurf()] as never }
      },
    )

    render(
      <OutreachDetailsDrawer
        row={doorKnockingRow('completed')}
        onOpenChange={vi.fn()}
      />,
    )

    await userEvent.click(
      await screen.findByRole('button', { name: 'Restore from archive' }),
    )
    expect(campaignArchiveBody).toEqual({ archived: false })
  })

  // A tombstoned list leaves the envelope and its paid route standing with
  // nothing to describe. That is the one case the old id-only rendering was
  // right about, and it keeps it — including no archive button, since there is
  // no turf left to write.
  // A campaign reads `in_progress` until EVERY turf is done, so an anchor
  // finished ahead of its siblings still gets the `continue` footer. The
  // destination has to be a turf with something left in it.
  it('counts the unfinished turfs and says the press cannot be undone', async () => {
    api.mock('GET /v1/outreach/:id', {
      status: 200,
      data: doorKnockingDetail('in_progress'),
    })
    // One done, one archived, two active. An archived turf is one the
    // candidate already put away, so it is not outstanding work.
    mockCampaignTurfs([
      campaignTurf({ id: 12, completed: true }),
      campaignTurf({ id: 13, archivedAt: new Date('2026-08-12T00:00:00Z') }),
      campaignTurf({ id: 14 }),
      campaignTurf({ id: 15 }),
    ])

    render(
      <OutreachDetailsDrawer
        row={{ ...doorKnockingRow('in_progress'), turfCount: 4 }}
        onOpenChange={vi.fn()}
      />,
    )

    await userEvent.click(
      await screen.findByRole('button', { name: 'Mark outreach done' }),
    )

    expect(
      await screen.findByText('Mark this outreach done?'),
    ).toBeInTheDocument()
    expect(
      screen.getByText(
        "2 turfs aren't done yet. This marks them done too, and it can't be undone.",
      ),
    ).toBeInTheDocument()
  })

  it('marks the campaign done through the campaign route, not the turf one', async () => {
    api.mock('GET /v1/outreach/:id', {
      status: 200,
      data: doorKnockingDetail('in_progress'),
    })
    mockCampaignTurfs([campaignTurf({ id: 12 }), campaignTurf({ id: 13 })])
    let completedAnchorId: string | undefined
    api.mock(
      'POST /v1/door-knocking/campaigns/:anchorId/complete',
      ({ params }) => {
        completedAnchorId = params.anchorId
        return {
          status: 200,
          data: [campaignTurf({ completed: true })] as never,
        }
      },
    )
    let turfCompleteCalled = false
    api.mock('POST /v1/door-knocking/turfs/:id/complete', () => {
      turfCompleteCalled = true
      return { status: 200, data: { ...doorKnockingBlock } as never }
    })

    const onOpenChange = vi.fn()
    render(
      <OutreachDetailsDrawer
        row={{ ...doorKnockingRow('in_progress'), turfCount: 2 }}
        onOpenChange={onOpenChange}
      />,
    )

    await userEvent.click(
      await screen.findByRole('button', { name: 'Mark outreach done' }),
    )
    const dialog = await screen.findByRole('alertdialog')
    await userEvent.click(
      within(dialog).getByRole('button', { name: 'Mark done' }),
    )

    expect(completedAnchorId).toBe('30')
    expect(turfCompleteCalled).toBe(false)
    await waitFor(() => expect(onOpenChange).toHaveBeenCalledWith(false))
  })

  it('writes nothing when the confirm is dismissed', async () => {
    api.mock('GET /v1/outreach/:id', {
      status: 200,
      data: doorKnockingDetail('in_progress'),
    })
    mockCampaignTurfs([campaignTurf({ id: 12 }), campaignTurf({ id: 13 })])
    let completeCalled = false
    api.mock('POST /v1/door-knocking/campaigns/:anchorId/complete', () => {
      completeCalled = true
      return { status: 200, data: [campaignTurf()] as never }
    })

    render(
      <OutreachDetailsDrawer
        row={{ ...doorKnockingRow('in_progress'), turfCount: 2 }}
        onOpenChange={vi.fn()}
      />,
    )

    await userEvent.click(
      await screen.findByRole('button', { name: 'Mark outreach done' }),
    )
    const dialog = await screen.findByRole('alertdialog')
    await userEvent.click(
      within(dialog).getByRole('button', { name: 'Keep knocking' }),
    )

    expect(completeCalled).toBe(false)
  })

  it("opens on the Mark outreach done confirm when a row's menu picked it", async () => {
    api.mock('GET /v1/outreach/:id', {
      status: 200,
      data: doorKnockingDetail('in_progress'),
    })
    mockCampaignTurfs([campaignTurf({ id: 12 }), campaignTurf({ id: 13 })])

    render(
      <OutreachDetailsDrawer
        row={{ ...doorKnockingRow('in_progress'), turfCount: 2 }}
        onOpenChange={vi.fn()}
        initialAction="markDone"
      />,
    )

    expect(
      await screen.findByText('Mark this outreach done?'),
    ).toBeInTheDocument()
  })

  it('opens no confirm from the row menu once every turf is done', async () => {
    api.mock('GET /v1/outreach/:id', {
      status: 200,
      data: doorKnockingDetail('in_progress'),
    })
    mockCampaignTurfs([
      campaignTurf({ id: 12, completed: true }),
      campaignTurf({ id: 13, completed: true }),
    ])

    render(
      <OutreachDetailsDrawer
        row={{ ...doorKnockingRow('in_progress'), turfCount: 2 }}
        onOpenChange={vi.fn()}
        initialAction="markDone"
      />,
    )

    await screen.findByText('Turfs in this outreach')
    await waitFor(() =>
      expect(screen.queryByText(/Loading turfs/)).not.toBeInTheDocument(),
    )
    expect(screen.queryByText('Mark this outreach done?')).toBeNull()
  })

  // Already done, so there is nothing to finish and nothing to continue into.
  it('offers neither Continue nor Mark outreach done once every turf is done', async () => {
    api.mock('GET /v1/outreach/:id', {
      status: 200,
      data: doorKnockingDetail('in_progress'),
    })
    mockCampaignTurfs([
      campaignTurf({ id: 12, completed: true }),
      campaignTurf({ id: 13, completed: true }),
    ])

    render(
      <OutreachDetailsDrawer
        row={{ ...doorKnockingRow('in_progress'), turfCount: 2 }}
        onOpenChange={vi.fn()}
      />,
    )

    await screen.findByText('Turfs in this outreach')
    expect(
      screen.queryByRole('link', { name: 'Continue knocking' }),
    ).not.toBeInTheDocument()
    expect(
      screen.queryByRole('button', { name: 'Mark outreach done' }),
    ).not.toBeInTheDocument()
  })

  // The guard this replaced withheld Archive entirely on a multi-turf
  // campaign, because the write it had took a turf id.
  it('offers archive on a multi-turf campaign and pluralizes its note', async () => {
    api.mock('GET /v1/outreach/:id', {
      status: 200,
      data: doorKnockingDetail('completed'),
    })
    mockCampaignTurfs([
      campaignTurf({ id: 12, completed: true }),
      campaignTurf({ id: 13, completed: true }),
      campaignTurf({ id: 14, completed: true }),
    ])

    render(
      <OutreachDetailsDrawer
        row={{ ...doorKnockingRow('completed'), turfCount: 3 }}
        onOpenChange={vi.fn()}
      />,
    )

    expect(
      await screen.findByRole('button', { name: 'Move to archive' }),
    ).toBeInTheDocument()
    expect(
      screen.getByText(/This archives all 3 saved lists too/),
    ).toBeInTheDocument()
  })

  it('says so when the walk has no list left to report on', async () => {
    api.mock('GET /v1/outreach/:id', {
      status: 200,
      data: doorKnockingDetail('completed', null),
    })
    // A tombstoned turf is excluded by the campaign read's own
    // `deletedAt: null` scope, so the campaign has no turfs left either.
    // That empty list is now what withholds the button, which is a strictly
    // wider gate than the old one: a campaign whose ANCHOR was deleted but
    // whose siblings live can still be archived.
    mockCampaignTurfs([])

    render(
      <OutreachDetailsDrawer
        row={doorKnockingRow('completed')}
        onOpenChange={vi.fn()}
      />,
    )

    expect(
      await screen.findByText(/saved list is no longer available/),
    ).toBeInTheDocument()
    expect(
      screen.queryByRole('button', { name: 'Move to archive' }),
    ).not.toBeInTheDocument()
  })
})

// The canvas's fourth footer mode, which no channel had ported. A paid
// campaign is sent by Peerly on a schedule we bought; there is no edit
// endpoint, no delete endpoint and nothing to drive, so the footer says the
// campaign needs nothing rather than rendering buttons that cannot work.
describe('OutreachDetailsDrawer — automatic campaigns', () => {
  it('tells a scheduled paid campaign it is sending automatically', async () => {
    api.mock('GET /v1/outreach/:id', {
      status: 200,
      data: { ...baseDetail, outreachType: 'text' as const, status: 'paid' },
    })

    const scheduledText: HistoryRow = {
      id: 30,
      createdAt: '2026-08-10T00:00:00Z',
      outreachType: 'text',
      name: 'Election day reminder',
      status: 'paid',
    }
    render(<OutreachDetailsDrawer row={scheduledText} onOpenChange={vi.fn()} />)

    expect(await screen.findByText(/sending automatically/)).toBeInTheDocument()
    expect(
      screen.queryByRole('button', { name: 'Move to archive' }),
    ).not.toBeInTheDocument()
  })

  // Draft, In review and Denied have no canvas position: nothing to
  // continue, and nothing automatic to promise. They DO get the shelf — see
  // below. No phone list on purpose: a pending row WITH one is the
  // cancel-before-send set, which carries the Cancel footer covered below.
  //
  // A non-p2p row at `pending` renders "In review", which is what a legacy
  // request submitted before VO 2.0 and never fulfilled still reads today.
  const reviewRow: HistoryRow = {
    id: 30,
    createdAt: '2026-08-10T00:00:00Z',
    outreachType: 'text',
    name: 'Untitled',
    status: 'pending',
  }

  const mockDetail = (status: string, archivedAt: Date | null = null) =>
    api.mock('GET /v1/outreach/:id', {
      status: 200,
      data: {
        ...baseDetail,
        outreachType: 'text' as const,
        status,
        archivedAt,
      } as never,
    })

  it('offers the shelf on an In review row, and still no primary', async () => {
    mockDetail('pending')
    render(<OutreachDetailsDrawer row={reviewRow} onOpenChange={vi.fn()} />)

    expect(
      await screen.findByRole('button', { name: 'Move to archive' }),
    ).toBeInTheDocument()
    // The closed set is intact: archive is ours, and no canvas CTA was
    // invented for a state the canvas has no position for.
    expect(screen.queryByText(/sending automatically/)).not.toBeInTheDocument()
    expect(
      screen.queryByRole('link', { name: /Continue|Walk|Call/ }),
    ).not.toBeInTheDocument()
  })

  // A saved outreach draft (server status `draft`, milestone 2) draws its own
  // footer (`draftFooterAction`) or, with no membership read, nothing: the
  // shared footer, and with it the archive shelf the In review rows below
  // get, never stands in for it.
  it('leaves a saved outreach draft with no footer either', async () => {
    api.mock('GET /v1/outreach/:id', {
      status: 200,
      data: { ...baseDetail, outreachType: 'p2p' as const, status: 'draft' },
    })

    const savedDraft: HistoryRow = {
      id: 30,
      createdAt: '2026-08-10T00:00:00Z',
      outreachType: 'p2p',
      name: 'Untitled',
      status: 'draft',
      phoneListId: null,
    }
    render(<OutreachDetailsDrawer row={savedDraft} onOpenChange={vi.fn()} />)

    expect(await screen.findByText('Overview')).toBeInTheDocument()
    expect(screen.queryByText(/sending automatically/)).not.toBeInTheDocument()
    expect(
      screen.queryByRole('button', { name: 'Move to archive' }),
    ).not.toBeInTheDocument()
  })

  it('archives an In review row through the envelope endpoint', async () => {
    mockDetail('pending')
    let archiveParams: unknown
    let archiveBody: unknown
    api.mock('PATCH /v1/outreach/:id/archive', ({ params, body }) => {
      archiveParams = params
      archiveBody = body
      return {
        status: 200,
        data: { id: 30, archivedAt: new Date('2026-09-24T00:00:00Z') },
      }
    })

    const onOpenChange = vi.fn()
    render(
      <OutreachDetailsDrawer row={reviewRow} onOpenChange={onOpenChange} />,
    )

    await userEvent.click(
      await screen.findByRole('button', { name: 'Move to archive' }),
    )

    expect(archiveParams).toEqual({ id: '30' })
    expect(archiveBody).toEqual({ archived: true })
    await waitFor(() => expect(onOpenChange).toHaveBeenCalledWith(false))
  })

  it('offers the shelf on a Denied row too', async () => {
    mockDetail('denied')
    render(
      <OutreachDetailsDrawer
        row={{ ...reviewRow, status: 'denied' }}
        onOpenChange={vi.fn()}
      />,
    )

    expect(
      await screen.findByRole('button', { name: 'Move to archive' }),
    ).toBeInTheDocument()
  })

  // Restore has to work from the same slot, or archiving one of these would
  // be the one-way trip the "history is never hard-deleted" rule exists to
  // avoid.
  it('restores an archived footerless row', async () => {
    mockDetail('pending', new Date('2026-09-01T00:00:00Z'))
    let archiveBody: unknown
    api.mock('PATCH /v1/outreach/:id/archive', ({ body }) => {
      archiveBody = body
      return { status: 200, data: { id: 30, archivedAt: null } }
    })

    render(
      <OutreachDetailsDrawer
        row={{ ...reviewRow, archivedAt: '2026-09-01T00:00:00Z' }}
        onOpenChange={vi.fn()}
      />,
    )

    await userEvent.click(
      await screen.findByRole('button', { name: 'Restore from archive' }),
    )
    expect(archiveBody).toEqual({ archived: false })
  })
})

describe('OutreachDetailsDrawer — SMS statistics', () => {
  const completedSmsRow: HistoryRow = {
    id: 51,
    createdAt: '2026-08-20T00:00:00Z',
    outreachType: 'p2p',
    name: 'Likely voters — SMS',
    status: 'completed',
    phoneListId: 9,
  }

  it('renders the Statistics card for a completed text campaign', async () => {
    api.mock('GET /v1/outreach/:id', {
      status: 200,
      data: {
        ...baseDetail,
        id: 51,
        outreachType: 'p2p' as const,
        status: 'completed' as const,
        phoneListId: 9,
      },
    })
    api.mock('GET /v1/outreach/:id/receipt', {
      status: 404,
      data: { message: 'No receipt' },
    })
    api.mock('GET /v1/outreach/:id/results', {
      status: 200,
      data: { contacts: 1204, responded: 186, optedOut: 9, notDelivered: null },
    })

    render(
      <OutreachDetailsDrawer row={completedSmsRow} onOpenChange={vi.fn()} />,
    )

    expect(
      await screen.findByText(/Based on 1,204 texts sent/),
    ).toBeInTheDocument()
    expect(screen.getByText('Responded')).toBeInTheDocument()
    expect(screen.getByText('186')).toBeInTheDocument()
    expect(screen.getByText('15%')).toBeInTheDocument()
    expect(screen.getByText('No response')).toBeInTheDocument()
    expect(screen.getByText('1,009')).toBeInTheDocument()
    expect(screen.getAllByText('Opted out')).toHaveLength(2)
    expect(screen.getByText('1%')).toBeInTheDocument()
  })
  it('splits delivered from not delivered when the send has receipts', async () => {
    api.mock('GET /v1/outreach/:id', {
      status: 200,
      data: {
        ...baseDetail,
        id: 51,
        outreachType: 'p2p' as const,
        status: 'completed' as const,
        phoneListId: 9,
      },
    })
    api.mock('GET /v1/outreach/:id/receipt', {
      status: 404,
      data: { message: 'No receipt' },
    })
    api.mock('GET /v1/outreach/:id/results', {
      status: 200,
      data: { contacts: 1000, responded: 150, optedOut: 10, notDelivered: 40 },
    })

    render(
      <OutreachDetailsDrawer row={completedSmsRow} onOpenChange={vi.fn()} />,
    )

    expect(
      await screen.findByText(/Based on 1,000 texts sent/),
    ).toBeInTheDocument()
    expect(screen.getByText('Delivered')).toBeInTheDocument()
    expect(screen.getByText('960')).toBeInTheDocument()
    expect(screen.getByText('Not delivered')).toBeInTheDocument()
    expect(screen.getByText('40')).toBeInTheDocument()
    // 960 delivered, less 150 responded and 10 opted out.
    expect(screen.getByText('800')).toBeInTheDocument()
  })
})

describe('OutreachDetailsDrawer — cancel before send', () => {
  const scheduledSmsRow: HistoryRow = {
    id: 41,
    createdAt: '2026-08-20T00:00:00Z',
    outreachType: 'p2p',
    name: 'Likely voters — SMS',
    status: 'pending',
    phoneListId: 9,
  }
  const smsDetail = {
    ...baseDetail,
    id: 41,
    outreachType: 'p2p' as const,
    name: 'Likely voters — SMS',
    status: 'pending' as const,
    phoneListId: 9,
  }
  const mockNoReceipt = () =>
    api.mock('GET /v1/outreach/:id/receipt', {
      status: 404,
      data: { message: 'No receipt' },
    })

  // Candidate editing was removed (product decision 2026-09-02): a
  // cancel-window row offers Cancel and nothing else.
  it('offers Cancel text only — never Edit — on a cancelable row', async () => {
    mockNoReceipt()
    api.mock('GET /v1/outreach/:id', {
      status: 200,
      data: {
        ...smsDetail,
        script: 'Hello {first_name}, hi.\n\nReply STOP to opt out.',
        date: new Date('2026-09-06T14:00:00Z'),
        imageUrl: 'https://assets.example.org/img.png',
      },
    })
    render(
      <OutreachDetailsDrawer row={scheduledSmsRow} onOpenChange={vi.fn()} />,
    )
    expect(
      await screen.findByRole('button', { name: 'Cancel text' }),
    ).toBeInTheDocument()
    expect(
      screen.queryByRole('button', { name: 'Edit campaign' }),
    ).not.toBeInTheDocument()
  })

  it("opens on the cancel confirm when a row's menu picked Cancel text", async () => {
    mockNoReceipt()
    api.mock('GET /v1/outreach/:id', { status: 200, data: smsDetail })
    render(
      <OutreachDetailsDrawer
        row={scheduledSmsRow}
        onOpenChange={vi.fn()}
        initialAction="cancelSend"
      />,
    )

    expect(await screen.findByText('Cancel this text?')).toBeInTheDocument()
  })

  it('confirms, cancels, updates the row, and notes the refund', async () => {
    mockNoReceipt()
    const successSnackbar = vi.fn()
    vi.mocked(useSnackbar).mockReturnValue({
      displaySnackbar: vi.fn(),
      errorSnackbar: vi.fn(),
      successSnackbar,
    })
    api.mock('GET /v1/outreach/:id', { status: 200, data: smsDetail })
    let cancelParams: unknown
    api.mock('POST /v1/outreach/:id/cancel', ({ params }) => {
      cancelParams = params
      return {
        status: 200,
        data: {
          outreach: { ...smsDetail, status: 'canceled' },
          refunded: true,
        },
      }
    })

    const onOpenChange = vi.fn()
    render(
      <OutreachDetailsDrawer
        row={scheduledSmsRow}
        onOpenChange={onOpenChange}
      />,
    )

    await userEvent.click(
      await screen.findByRole('button', { name: 'Cancel text' }),
    )
    expect(await screen.findByText('Cancel this text?')).toBeInTheDocument()

    // The dialog's destructive action shares the trigger's name.
    const dialogButtons = screen.getAllByRole('button', {
      name: 'Cancel text',
    })
    await userEvent.click(
      dialogButtons[dialogButtons.length - 1] as HTMLElement,
    )

    expect(cancelParams).toEqual({ id: '41' })
    expect(onOpenChange).toHaveBeenCalledWith(false)
    expect(successSnackbar).toHaveBeenCalledWith(
      'Text canceled. Your refund will arrive in 5-10 business days.',
    )
  })

  it('offers no cancel action on a completed row', async () => {
    mockNoReceipt()
    api.mock('GET /v1/outreach/:id', {
      status: 200,
      data: { ...smsDetail, status: 'completed' },
    })
    render(
      <OutreachDetailsDrawer
        row={{ ...scheduledSmsRow, status: 'completed' }}
        onOpenChange={vi.fn()}
      />,
    )
    expect(
      (await screen.findAllByText('Likely voters — SMS')).length,
    ).toBeGreaterThan(0)
    expect(
      screen.queryByRole('button', { name: 'Cancel text' }),
    ).not.toBeInTheDocument()
  })

  it('shows an error state instead of a computed amount when the receipt read fails', async () => {
    api.mock('GET /v1/outreach/:id', { status: 200, data: smsDetail })
    // 500, not 502: the mocker's error union stops at 500, and the drawer
    // treats every non-404 failure the same way.
    api.mock('GET /v1/outreach/:id/receipt', {
      status: 500,
      data: { message: 'Stripe unreachable' },
    })

    render(
      <OutreachDetailsDrawer row={scheduledSmsRow} onOpenChange={vi.fn()} />,
    )

    expect(
      await screen.findByText(/couldn't load the payment details/),
    ).toBeInTheDocument()
    expect(screen.queryByText('Total cost')).not.toBeInTheDocument()
    expect(
      screen.queryByRole('button', { name: 'View receipt' }),
    ).not.toBeInTheDocument()
  })

  it('offers Move to archive on a canceled row — history is never hard-deleted', async () => {
    mockNoReceipt()
    api.mock('GET /v1/outreach/:id', {
      status: 200,
      data: { ...smsDetail, status: 'canceled' },
    })
    let archiveBody: unknown
    api.mock('PATCH /v1/outreach/:id/archive', ({ body }) => {
      archiveBody = body
      return {
        status: 200,
        data: { id: 41, archivedAt: new Date('2026-08-27T00:00:00Z') },
      }
    })

    const onOpenChange = vi.fn()
    render(
      <OutreachDetailsDrawer
        row={{ ...scheduledSmsRow, status: 'canceled' }}
        onOpenChange={onOpenChange}
      />,
    )

    expect(
      screen.queryByRole('button', { name: 'Cancel text' }),
    ).not.toBeInTheDocument()
    expect(
      screen.queryByRole('button', { name: 'Delete' }),
    ).not.toBeInTheDocument()
    await userEvent.click(
      await screen.findByRole('button', { name: 'Move to archive' }),
    )
    expect(archiveBody).toEqual({ archived: true })
    expect(onOpenChange).toHaveBeenCalledWith(false)
  })

  it('shows Payment details from the receipt with View receipt opening in a new tab', async () => {
    api.mock('GET /v1/outreach/:id', { status: 200, data: smsDetail })
    api.mock('GET /v1/outreach/:id/receipt', {
      status: 200,
      data: {
        amount: 42,
        cardBrand: 'visa',
        cardLast4: '4242',
        receiptUrl: 'https://pay.stripe.com/receipts/rcpt_1',
        paidAt: '2026-08-24T12:00:00.000Z',
      },
    })
    const open = vi.spyOn(window, 'open').mockReturnValue(null)

    render(
      <OutreachDetailsDrawer row={scheduledSmsRow} onOpenChange={vi.fn()} />,
    )

    // The receipt amount is the charge of record, in dollars.
    expect(await screen.findByText('$42.00')).toBeInTheDocument()
    expect(screen.getByText('Payment details')).toBeInTheDocument()
    expect(screen.getByText('Cost per outreach')).toBeInTheDocument()
    expect(screen.getByText('$0.035')).toBeInTheDocument()
    expect(screen.getByText('Opted out')).toBeInTheDocument()

    await userEvent.click(screen.getByRole('button', { name: 'View receipt' }))
    expect(open).toHaveBeenCalledWith(
      'https://pay.stripe.com/receipts/rcpt_1',
      '_blank',
      'noopener',
    )
    open.mockRestore()
  })

  it('reads Free with no receipt and renders the composed script verbatim', async () => {
    mockNoReceipt()
    api.mock('GET /v1/outreach/:id', { status: 200, data: smsDetail })

    const script =
      'Hello {first_name}, this is Ada, candidate for City Council.\nReply STOP to opt out.'
    render(
      <OutreachDetailsDrawer
        row={{ ...scheduledSmsRow, script }}
        onOpenChange={vi.fn()}
      />,
    )

    // No receipt + no billable count = a fully free send.
    expect(await screen.findByText('Free')).toBeInTheDocument()
    expect(
      screen.queryByRole('button', { name: 'View receipt' }),
    ).not.toBeInTheDocument()

    expect(screen.getByText('Message')).toBeInTheDocument()
    // Line breaks survive: the script renders as one pre-wrap block, not
    // re-composed copy.
    expect(
      screen.getByText((_, el) => el?.textContent === script, {
        selector: 'p',
      }),
    ).toBeInTheDocument()
  })
})

describe('OutreachDetailsDrawer — poll rows', () => {
  const pollRow: HistoryRow = {
    id: 52,
    createdAt: '2026-08-10T00:00:00Z',
    outreachType: 'poll',
    name: 'Budget poll',
    status: 'completed',
    message: 'Hi there, this is Dana. Should we fund the pool? Reply STOP',
  }

  it('links a completed poll to its results page by outreach id', () => {
    render(
      <OutreachDetailsDrawer row={pollRow} onOpenChange={vi.fn()} isServe />,
    )

    expect(screen.getByText(/Should we fund the pool\?/)).toBeInTheDocument()
    expect(
      screen.getByRole('link', { name: 'View full results' }),
    ).toHaveAttribute('href', '/dashboard/polls/results/52')
  })

  it('says responses are still coming in for a poll in progress, with no results link', () => {
    render(
      <OutreachDetailsDrawer
        row={{ ...pollRow, status: 'in_progress' }}
        onOpenChange={vi.fn()}
        isServe
      />,
    )

    expect(
      screen.getByText('Sent, now gathering responses. No action needed.'),
    ).toBeInTheDocument()
    expect(
      screen.queryByRole('link', { name: 'View full results' }),
    ).not.toBeInTheDocument()
  })

  it('offers no footer action while a poll is in review', () => {
    render(
      <OutreachDetailsDrawer
        row={{ ...pollRow, status: 'pending' }}
        onOpenChange={vi.fn()}
        isServe
      />,
    )

    expect(screen.getByText('In review')).toBeInTheDocument()
    expect(
      screen.queryByRole('link', { name: 'View full results' }),
    ).not.toBeInTheDocument()
    expect(screen.queryByText(/Move to archive/)).not.toBeInTheDocument()
  })
})
