import { afterEach, describe, expect, it, vi } from 'vitest'
import { screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { render } from 'helpers/test-utils/render'
import { api } from 'helpers/test-utils/api-mocking'
import { OutreachHistoryTable } from './OutreachHistoryTable'
import type { HistoryRow } from './historyStatus.util'

const pricing = vi.hoisted(() => ({ on: false }))
vi.mock('@shared/experiments/winPerCampaignPricingFlag', () => ({
  useWinPerCampaignPricingFlag: () => ({ ready: true, enabled: pricing.on }),
}))

const desktopTable = () => screen.getAllByRole('table')[0] as HTMLElement

describe('OutreachHistoryTable — unified history', () => {
  it('shows clicks and click-through rate in Results', async () => {
    api.mock('GET /v1/outreach/email/:id', {
      status: 200,
      data: {
        id: 31,
        status: 'completed',
        goal: 'Introduce myself',
        layout: 'newsletter',
        theme: 'neutral',
        subject: 'Hello',
        headline: null,
        body: 'Hi',
        imageUrl: null,
        buttonLabel: null,
        buttonUrl: null,
        paidForBy: null,
        date: null,
        voterFileFilterId: 1,
        recipientCount: 1000,
        recipientCap: 1000,
        priceCents: 1000,
        sentCount: 1000,
        pauseReason: null,
        stopping: false,
        cardDeclined: false,
        estimate: null,
        content: {
          layout: 'personal_letter',
          theme: 'neutral',
          subject: 'Hello',
          blocks: [],
        },
        deliveryCounts: {
          sent: 1000,
          delivered: 978,
          bounced: 22,
          complained: 2,
          opened: 412,
          clicked: 87,
          optedOut: 3,
        },
      },
    })
    const rows = [
      {
        id: 31,
        date: '2026-11-03',
        outreachType: 'email',
        name: 'Neighbor letter',
        status: 'completed',
      },
    ] as unknown as HistoryRow[]

    render(<OutreachHistoryTable rows={rows} onRowClick={vi.fn()} />)

    expect(
      await within(desktopTable()).findByText('87 clicked (9% CTR)'),
    ).toBeInTheDocument()
  })

  it('renders both legacy status vocabularies', () => {
    const rows: HistoryRow[] = [
      // P2P row (phoneListId set): a completed spine reads Done whatever
      // the vendor job is doing (its status has no "finished" value).
      {
        id: 1,
        date: '2026-07-02',
        outreachType: 'p2p',
        name: 'July rent-cap push',
        status: 'completed',
        phoneListId: 42,
        projectId: 'job-1',
        textCount: 1204,
      },
      // P2P pending with a vendor job is a scheduled send awaiting its
      // send time (draft-first finalize leaves the spine at pending).
      {
        id: 2,
        date: '2099-01-01T00:00:00.000Z',
        outreachType: 'text',
        name: 'Scheduled blast',
        status: 'pending',
        phoneListId: 43,
        projectId: 'job-2',
      },
      // A robocall pending row is a paid, scheduled send → Scheduled.
      {
        id: 3,
        date: '2026-06-24',
        outreachType: 'robocall',
        name: 'Budget hearing reminder',
        status: 'pending',
      },
      // Other non-P2P pending (social) means "request submitted" → In review.
      {
        id: 4,
        date: '2026-06-20',
        outreachType: 'socialMedia',
        name: 'Issue update post',
        status: 'pending',
      },
    ]

    render(<OutreachHistoryTable rows={rows} onRowClick={vi.fn()} />)

    const table = within(desktopTable())
    expect(table.getByText('Done')).toBeInTheDocument()
    // Both the p2p vendor-job send and the paid robocall render Scheduled.
    expect(table.getAllByText('Scheduled')).toHaveLength(2)
    expect(table.getByText('In review')).toBeInTheDocument()
    expect(table.getAllByText('SMS')).toHaveLength(2)
    expect(table.getByText('Robocall')).toBeInTheDocument()
    // The people cell splits the number from the unit.
    expect(table.getByText('1,204')).toBeInTheDocument()
    expect(table.getByText('people')).toBeInTheDocument()
  })

  it('shows the people a draft list reached when it was saved', () => {
    const rows: HistoryRow[] = [
      {
        id: 7,
        createdAt: '2026-12-01T00:00:00Z',
        outreachType: 'p2p',
        name: 'Weekend texts',
        status: 'draft',
        textCount: null,
        billableTextCount: null,
        plannedRecipientCount: 31705,
      },
      {
        id: 8,
        createdAt: '2026-12-01T00:00:00Z',
        outreachType: 'robocall',
        name: 'Robocall draft',
        status: 'draft',
        plannedRecipientCount: 1200,
      },
    ]

    render(<OutreachHistoryTable rows={rows} onRowClick={vi.fn()} />)

    const table = within(desktopTable())
    expect(table.getByText('31,705')).toBeInTheDocument()
    expect(table.getByText('1,200')).toBeInTheDocument()
  })

  it('dates a paid draft by the day it is planned for', () => {
    const rows: HistoryRow[] = [
      {
        id: 9,
        createdAt: '2026-12-01T00:00:00Z',
        outreachType: 'p2p',
        name: 'Early vote reminder',
        status: 'draft',
        plannedSendAt: '2026-12-15T00:00:00Z',
      },
    ]

    render(<OutreachHistoryTable rows={rows} onRowClick={vi.fn()} />)

    const table = within(desktopTable())
    expect(table.getByText('Dec 15')).toBeInTheDocument()
    expect(table.queryByText('Dec 1')).not.toBeInTheDocument()
  })

  it('filters by channel and status and can clear', async () => {
    const rows: HistoryRow[] = [
      {
        id: 1,
        date: '2026-07-02',
        outreachType: 'socialMedia',
        name: 'Intro post',
        status: 'completed',
      },
      {
        id: 2,
        date: '2026-07-01',
        outreachType: 'robocall',
        name: 'Budget hearing reminder',
        status: 'pending',
      },
    ]

    render(<OutreachHistoryTable rows={rows} onRowClick={vi.fn()} />)

    await userEvent.click(screen.getByRole('button', { name: 'Filters' }))
    await userEvent.click(screen.getByLabelText('Robocall'))

    let table = within(desktopTable())
    expect(table.getByText('Intro post')).toBeInTheDocument()
    expect(table.queryByText('Budget hearing reminder')).not.toBeInTheDocument()

    await userEvent.click(screen.getByLabelText('Social media'))
    expect(
      within(desktopTable()).getAllByText('Nothing matches your filters.'),
    ).toHaveLength(1)

    await userEvent.click(screen.getByRole('button', { name: 'Clear filters' }))
    table = within(desktopTable())
    expect(table.getByText('Intro post')).toBeInTheDocument()
    expect(table.getByText('Budget hearing reminder')).toBeInTheDocument()
  })

  it('filters by status label', async () => {
    const rows: HistoryRow[] = [
      {
        id: 1,
        date: '2026-07-02',
        outreachType: 'robocall',
        name: 'Done call',
        status: 'completed',
      },
      {
        id: 2,
        date: '2026-07-01',
        outreachType: 'robocall',
        name: 'Reviewing call',
        status: 'pending',
      },
    ]

    render(<OutreachHistoryTable rows={rows} onRowClick={vi.fn()} />)

    await userEvent.click(screen.getByRole('button', { name: 'Filters' }))
    await userEvent.click(screen.getByLabelText('Done'))

    const table = within(desktopTable())
    expect(table.getByText('Reviewing call')).toBeInTheDocument()
    expect(table.queryByText('Done call')).not.toBeInTheDocument()
  })

  // The knock transaction writes a nativeDoorKnocking envelope, but the type
  // was missing from CHANNEL_META, so getChannelLabel fell through to its
  // capitalize fallback and every walk rendered as a grey "NativeDoorKnocking".
  it('labels a nativeDoorKnocking row as Door knocking', () => {
    const rows: HistoryRow[] = [
      {
        id: 1,
        date: '2026-08-20',
        outreachType: 'nativeDoorKnocking',
        name: 'Elm & Cedar',
        status: 'in_progress',
      },
    ]

    render(<OutreachHistoryTable rows={rows} onRowClick={vi.fn()} />)

    const table = within(desktopTable())
    expect(table.getByText('Door knocking')).toBeInTheDocument()
    expect(table.queryByText('NativeDoorKnocking')).not.toBeInTheDocument()
  })

  it('shows doors answered across the whole campaign, multi-turf included', async () => {
    const anchorsAsked: string[] = []
    api.mock(
      'GET /v1/door-knocking/campaigns/:anchorId/results',
      ({ params }) => {
        anchorsAsked.push(String(params.anchorId))
        return {
          status: 200,
          data: {
            doorsKnocked: 40,
            byOutcome: {
              answered: 12,
              not_home: 25,
              refused_to_engage: 2,
              inaccessible: 1,
              not_a_voter: 0,
            },
            bySupport: { supporter: 0, unsure: 0, non_supporter: 0 },
            byWillVote: { yes: 0, no: 0, unsure: 0, already_voted: 0 },
            byFollowUp: { yes: 0, no: 0 },
          },
        }
      },
    )
    const rows: HistoryRow[] = [
      {
        id: 7,
        date: '2026-08-20',
        outreachType: 'nativeDoorKnocking',
        name: 'Elm & Cedar',
        status: 'in_progress',
        turfCount: 3,
      },
    ]

    render(<OutreachHistoryTable rows={rows} onRowClick={vi.fn()} />)

    expect(
      await within(desktopTable()).findByText('12 answered'),
    ).toBeInTheDocument()
    expect(anchorsAsked).toContain('7')
  })

  // in_progress means a canvasser is walking, not the non-p2p map's
  // "Scheduled" — the same call nativePhoneBanking already makes.
  it('renders in_progress as In progress for a nativeDoorKnocking row', () => {
    const rows: HistoryRow[] = [
      {
        id: 1,
        date: '2026-08-20',
        outreachType: 'nativeDoorKnocking',
        name: 'Elm & Cedar',
        status: 'in_progress',
      },
    ]

    render(<OutreachHistoryTable rows={rows} onRowClick={vi.fn()} />)

    expect(within(desktopTable()).getByText('In progress')).toBeInTheDocument()
    expect(within(desktopTable()).queryByText('Scheduled')).toBeNull()
  })

  // Rows the filters cannot name always show, so before nativeDoorKnocking
  // joined the door channel and "In progress" joined the status list, neither
  // pill could hide a walk. Both directions are asserted because "always
  // visible" passes a naive presence check.
  it('lets the door and In progress filters hide a native walk', async () => {
    const rows: HistoryRow[] = [
      {
        id: 1,
        date: '2026-08-20',
        outreachType: 'nativeDoorKnocking',
        name: 'Elm & Cedar',
        status: 'in_progress',
      },
      {
        id: 2,
        date: '2026-08-19',
        outreachType: 'robocall',
        name: 'Budget hearing reminder',
        status: 'pending',
      },
    ]

    render(<OutreachHistoryTable rows={rows} onRowClick={vi.fn()} />)

    await userEvent.click(screen.getByRole('button', { name: 'Filters' }))

    await userEvent.click(screen.getByLabelText('Door knocking'))
    expect(within(desktopTable()).queryByText('Elm & Cedar')).toBeNull()
    expect(
      within(desktopTable()).getByText('Budget hearing reminder'),
    ).toBeInTheDocument()

    await userEvent.click(screen.getByLabelText('Door knocking'))
    expect(within(desktopTable()).getByText('Elm & Cedar')).toBeInTheDocument()

    await userEvent.click(screen.getByLabelText('In progress'))
    expect(within(desktopTable()).queryByText('Elm & Cedar')).toBeNull()
  })

  it('shows the platform count for a social row from the detail fetch', async () => {
    api.mock('GET /v1/outreach/:id', {
      status: 200,
      data: {
        id: 9,
        createdAt: new Date('2026-08-01T00:00:00Z'),
        updatedAt: new Date('2026-08-01T00:00:00Z'),
        campaignId: 1,
        outreachType: 'socialMedia',
        projectId: null,
        name: 'Introduce myself',
        status: 'completed',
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
        social: {
          purpose: 'introduce_myself',
          draftMessage: 'Hello neighbors',
          assets: [
            {
              platform: 'facebook',
              kind: 'post_copy',
              text: 'Post',
              caption: null,
            },
            { platform: 'x', kind: 'post_copy', text: 'Post', caption: null },
            {
              platform: 'tiktok',
              kind: 'video_script',
              text: 'Script',
              caption: 'Caption',
            },
          ],
        },
      },
    })

    const rows: HistoryRow[] = [
      {
        id: 9,
        createdAt: '2026-08-01T00:00:00Z',
        outreachType: 'socialMedia',
        name: 'Introduce myself',
        status: 'completed',
      },
    ]

    render(<OutreachHistoryTable rows={rows} onRowClick={vi.fn()} />)

    expect(
      await within(desktopTable()).findByText('3 platforms'),
    ).toBeInTheDocument()
    expect(within(desktopTable()).getByText('Social media')).toBeInTheDocument()
  })

  it('paginates at 10 rows and pages newest-first', async () => {
    const rows: HistoryRow[] = Array.from({ length: 12 }, (_, i) => ({
      id: i + 1,
      date: `2026-06-${String(i + 1).padStart(2, '0')}`,
      outreachType: 'robocall',
      name: `Campaign ${i + 1}`,
      status: 'completed',
    }))

    render(<OutreachHistoryTable rows={rows} onRowClick={vi.fn()} />)

    const table = within(desktopTable())
    // Newest first: campaign 12 on page one, campaign 1 pushed to page two.
    expect(table.getByText('Campaign 12')).toBeInTheDocument()
    expect(table.queryByText('Campaign 1')).not.toBeInTheDocument()

    await userEvent.click(screen.getByRole('link', { name: '2' }))

    expect(within(desktopTable()).getByText('Campaign 1')).toBeInTheDocument()
    expect(
      within(desktopTable()).queryByText('Campaign 12'),
    ).not.toBeInTheDocument()
  })

  it('opens the row on click', async () => {
    const onRowClick = vi.fn()
    const rows: HistoryRow[] = [
      {
        id: 5,
        date: '2026-06-24',
        outreachType: 'robocall',
        name: 'Budget hearing reminder',
        status: 'completed',
      },
    ]

    render(<OutreachHistoryTable rows={rows} onRowClick={onRowClick} />)

    await userEvent.click(
      within(desktopTable()).getByText('Budget hearing reminder'),
    )

    expect(onRowClick).toHaveBeenCalledWith(expect.objectContaining({ id: 5 }))
  })

  it('shows people-called and supporters for a nativePhoneBanking row from the detail fetch', async () => {
    api.mock('GET /v1/outreach/:id', {
      status: 200,
      data: {
        id: 11,
        createdAt: new Date('2026-08-10T00:00:00Z'),
        updatedAt: new Date('2026-08-10T00:00:00Z'),
        campaignId: 1,
        outreachType: 'nativePhoneBanking',
        projectId: null,
        name: 'GOTV calls',
        status: 'in_progress',
        error: null,
        audienceRequest: null,
        script: null,
        message: null,
        date: null,
        imageUrl: null,
        voterFileFilterId: null,
        doorKnockingRouteId: null,
        phoneBankingListId: 5,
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
        phoneBanking: {
          listId: 5,
          entriesTotal: 10,
          entriesCalled: 4,
          peopleTotal: 16,
          peopleCalled: 6,
          byOutcome: {
            answered: 3,
            no_answer: 1,
            voicemail: 0,
            wrong_number: 0,
            refused: 0,
            disconnected: 0,
            hung_up: 0,
          },
          supporters: 2,
          unsure: 1,
          nonSupporters: 0,
          byFollowUp: { yes: 0, no: 0 },
          callsBySupport: { supporter: 2, unsure: 1, non_supporter: 0 },
          callsByFollowUp: { yes: 0, no: 0 },
        },
      },
    })

    const rows: HistoryRow[] = [
      {
        id: 11,
        createdAt: '2026-08-10T00:00:00Z',
        outreachType: 'nativePhoneBanking',
        name: 'GOTV calls',
        status: 'in_progress',
      },
    ]

    render(<OutreachHistoryTable rows={rows} onRowClick={vi.fn()} />)

    expect(
      await within(desktopTable()).findByText('6 people called'),
    ).toBeInTheDocument()
    expect(within(desktopTable()).getByText('2 supporters')).toBeInTheDocument()
    expect(
      within(desktopTable()).getByText('Phone banking'),
    ).toBeInTheDocument()
    // in_progress means callers are actively dialing — never the non-p2p
    // map's "Scheduled".
    expect(within(desktopTable()).getByText('In progress')).toBeInTheDocument()
    expect(
      within(desktopTable()).queryByText('Scheduled'),
    ).not.toBeInTheDocument()
  })

  it('shows the priced landline count for a robocall row from the detail fetch', async () => {
    api.mock('GET /v1/outreach/:id', {
      status: 200,
      data: {
        id: 29,
        createdAt: new Date('2026-09-23T00:00:00Z'),
        updatedAt: new Date('2026-09-23T00:00:00Z'),
        campaignId: 1,
        outreachType: 'robocall',
        projectId: null,
        name: 'Meet voters robocall',
        status: 'pending',
        error: null,
        audienceRequest: null,
        script: null,
        message: null,
        date: new Date('2026-09-30T16:00:00Z'),
        imageUrl: null,
        voterFileFilterId: 6,
        doorKnockingRouteId: null,
        phoneBankingListId: null,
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
        robocall: {
          audioKey: 'robocall/audio.mp3',
          callbackNumber: '13032250691',
          billableCount: 3634,
        },
      },
    })
    const rows: HistoryRow[] = [
      {
        id: 29,
        createdAt: '2026-09-23T00:00:00Z',
        date: '2026-09-30T16:00:00Z',
        outreachType: 'robocall',
        name: 'Meet voters robocall',
        status: 'pending',
      },
    ]

    render(<OutreachHistoryTable rows={rows} onRowClick={vi.fn()} />)

    expect(await within(desktopTable()).findByText('3,634')).toBeInTheDocument()
    // Still scheduled: it reaches people, the way a scheduled text does;
    // "called" is for a call that has run.
    expect(within(desktopTable()).getByText('people')).toBeInTheDocument()
    expect(
      within(desktopTable()).queryByText('people called'),
    ).not.toBeInTheDocument()
  })

  it('reads people called once the robocall has run', async () => {
    api.mock('GET /v1/outreach/:id', {
      status: 200,
      data: {
        id: 31,
        createdAt: new Date('2026-09-01T00:00:00Z'),
        updatedAt: new Date('2026-09-01T00:00:00Z'),
        campaignId: 1,
        outreachType: 'robocall',
        projectId: null,
        name: 'Done robocall',
        status: 'completed',
        error: null,
        audienceRequest: null,
        script: null,
        message: null,
        date: new Date('2026-09-02T16:00:00Z'),
        imageUrl: null,
        voterFileFilterId: 6,
        doorKnockingRouteId: null,
        phoneBankingListId: null,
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
        robocall: {
          audioKey: 'robocall/audio.mp3',
          callbackNumber: '13032250691',
          billableCount: 120,
        },
      },
    })
    const rows: HistoryRow[] = [
      {
        id: 31,
        createdAt: '2026-09-01T00:00:00Z',
        date: '2026-09-02T16:00:00Z',
        outreachType: 'robocall',
        name: 'Done robocall',
        status: 'completed',
      },
    ]

    render(<OutreachHistoryTable rows={rows} onRowClick={vi.fn()} />)

    expect(await within(desktopTable()).findByText('120')).toBeInTheDocument()
    expect(
      within(desktopTable()).getByText('people called'),
    ).toBeInTheDocument()
  })

  it('reads n/a for a robocall draft, which has not been priced', async () => {
    api.mock('GET /v1/outreach/:id', {
      status: 200,
      data: {
        id: 30,
        createdAt: new Date('2026-09-23T00:00:00Z'),
        updatedAt: new Date('2026-09-23T00:00:00Z'),
        campaignId: 1,
        outreachType: 'robocall',
        projectId: null,
        name: 'Draft robocall',
        status: 'draft',
        error: null,
        audienceRequest: null,
        script: null,
        message: null,
        date: null,
        imageUrl: null,
        voterFileFilterId: 6,
        doorKnockingRouteId: null,
        phoneBankingListId: null,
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
        robocall: {
          audioKey: 'robocall/audio.mp3',
          callbackNumber: '13032250691',
          billableCount: null,
        },
      },
    })
    const rows: HistoryRow[] = [
      {
        id: 30,
        createdAt: '2026-09-23T00:00:00Z',
        outreachType: 'robocall',
        name: 'Draft robocall',
        status: 'draft',
      },
    ]

    render(<OutreachHistoryTable rows={rows} onRowClick={vi.fn()} />)

    // People and Results both read n/a: a draft saved before its list count
    // was kept has nothing to show in either.
    expect(await within(desktopTable()).findAllByText('n/a')).toHaveLength(2)
  })

  describe('on the Serve surface', () => {
    const serveRow = (overrides: Partial<HistoryRow> = {}): HistoryRow => ({
      id: 21,
      createdAt: '2026-08-10T00:00:00Z',
      outreachType: 'nativePhoneBanking',
      name: 'Introduction calls',
      status: 'in_progress',
      ...overrides,
    })

    it('names the history outreach, never campaigns', () => {
      render(<OutreachHistoryTable rows={[serveRow()]} isServe />)

      expect(
        screen.getByRole('heading', { name: 'Your outreach' }),
      ).toBeInTheDocument()
      expect(
        screen.getByText("Everything you've sent, most recent first."),
      ).toBeInTheDocument()
      expect(
        within(desktopTable()).getByRole('columnheader', { name: 'Outreach' }),
      ).toBeInTheDocument()
      expect(document.body.textContent).not.toMatch(/campaign|supporter/i)
    })

    it('reads a call list by who needs a follow-up, not by supporters', async () => {
      api.mock('GET /v1/outreach/:id', {
        status: 200,
        data: {
          id: 21,
          createdAt: new Date('2026-08-10T00:00:00Z'),
          updatedAt: new Date('2026-08-10T00:00:00Z'),
          campaignId: null,
          outreachType: 'nativePhoneBanking',
          projectId: null,
          name: 'Introduction calls',
          status: 'in_progress',
          error: null,
          audienceRequest: null,
          script: null,
          message: null,
          date: null,
          imageUrl: null,
          voterFileFilterId: null,
          doorKnockingRouteId: null,
          phoneBankingListId: 5,
          phoneListId: null,
          identityId: null,
          didState: null,
          didNpaSubset: [],
          title: null,
          textCount: null,
          billableTextCount: null,
          campaignPlanDueDate: null,
          organizationSlug: 'eo-1',
          archivedAt: null,
          phoneBanking: {
            listId: 5,
            entriesTotal: 10,
            entriesCalled: 4,
            peopleTotal: 10,
            peopleCalled: 4,
            byOutcome: {
              answered: 4,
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
            byFollowUp: { yes: 3, no: 1 },
            callsBySupport: { supporter: 0, unsure: 0, non_supporter: 0 },
            callsByFollowUp: { yes: 3, no: 1 },
          },
        },
      })

      render(<OutreachHistoryTable rows={[serveRow()]} isServe />)

      expect(
        await within(desktopTable()).findByText('3 need follow-up'),
      ).toBeInTheDocument()
      expect(
        within(desktopTable()).queryByText(/supporter/),
      ).not.toBeInTheDocument()
    })

    it('says the empty and archived states in outreach', () => {
      render(<OutreachHistoryTable rows={[]} isServe />)

      expect(
        screen.getAllByText(
          'No outreach yet. Pick a channel above to send your first.',
        ),
      ).toHaveLength(2)
    })
  })

  it('singularizes the supporter count when exactly one supporter is logged', async () => {
    api.mock('GET /v1/outreach/:id', {
      status: 200,
      data: {
        id: 12,
        createdAt: new Date('2026-08-10T00:00:00Z'),
        updatedAt: new Date('2026-08-10T00:00:00Z'),
        campaignId: 1,
        outreachType: 'nativePhoneBanking',
        projectId: null,
        name: 'GOTV calls',
        status: 'in_progress',
        error: null,
        audienceRequest: null,
        script: null,
        message: null,
        date: null,
        imageUrl: null,
        voterFileFilterId: null,
        doorKnockingRouteId: null,
        phoneBankingListId: 6,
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
        phoneBanking: {
          listId: 6,
          entriesTotal: 10,
          entriesCalled: 1,
          peopleTotal: 16,
          peopleCalled: 1,
          byOutcome: {
            answered: 1,
            no_answer: 0,
            voicemail: 0,
            wrong_number: 0,
            refused: 0,
            disconnected: 0,
            hung_up: 0,
          },
          supporters: 1,
          unsure: 0,
          nonSupporters: 0,
          byFollowUp: { yes: 0, no: 0 },
          callsBySupport: { supporter: 1, unsure: 0, non_supporter: 0 },
          callsByFollowUp: { yes: 0, no: 0 },
        },
      },
    })

    const rows: HistoryRow[] = [
      {
        id: 12,
        createdAt: '2026-08-10T00:00:00Z',
        outreachType: 'nativePhoneBanking',
        name: 'GOTV calls',
        status: 'in_progress',
      },
    ]

    render(<OutreachHistoryTable rows={rows} onRowClick={vi.fn()} />)

    expect(
      await within(desktopTable()).findByText('1 supporter'),
    ).toBeInTheDocument()
    expect(
      within(desktopTable()).queryByText('1 supporters'),
    ).not.toBeInTheDocument()
  })

  it('leaves a legacy phoneBanking row rendering n/a and an em-dash', () => {
    const rows: HistoryRow[] = [
      {
        id: 12,
        date: '2026-07-15',
        outreachType: 'phoneBanking',
        name: 'Legacy phone bank',
        status: 'completed',
      },
    ]

    render(<OutreachHistoryTable rows={rows} onRowClick={vi.fn()} />)

    const table = within(desktopTable())
    expect(table.getByText('n/a')).toBeInTheDocument()
    expect(table.getByText('—')).toBeInTheDocument()
    expect(table.getByText('Phone banking')).toBeInTheDocument()
  })

  it('sorts a freshly created row (createdAt, no date — the phone-banking optimistic-prepend shape) above older dated rows', () => {
    const rows: HistoryRow[] = [
      {
        id: 20,
        date: '2020-01-01',
        outreachType: 'robocall',
        name: 'Old campaign',
        status: 'completed',
      },
      {
        id: 21,
        createdAt: new Date().toISOString(),
        outreachType: 'phoneBanking',
        name: 'Freshly created',
        status: 'in_progress',
      },
    ]

    render(<OutreachHistoryTable rows={rows} onRowClick={vi.fn()} />)

    const names = within(desktopTable())
      .getAllByText(/^(Old campaign|Freshly created)$/)
      .map((el) => el.textContent)
    expect(names).toEqual(['Freshly created', 'Old campaign'])
  })

  it('hides archived rows by default and shows only them once toggled', async () => {
    const rows: HistoryRow[] = [
      {
        id: 30,
        date: '2026-08-01',
        outreachType: 'robocall',
        name: 'Active campaign',
        status: 'completed',
      },
      {
        id: 31,
        date: '2026-07-01',
        outreachType: 'robocall',
        name: 'Archived campaign',
        status: 'completed',
        archivedAt: '2026-08-10T00:00:00Z',
      },
    ]

    render(<OutreachHistoryTable rows={rows} onRowClick={vi.fn()} />)

    let table = within(desktopTable())
    expect(table.getByText('Active campaign')).toBeInTheDocument()
    expect(table.queryByText('Archived campaign')).not.toBeInTheDocument()

    const toggle = screen.getByRole('button', { name: 'Archive' })
    expect(toggle).toHaveAttribute('aria-pressed', 'false')

    await userEvent.click(toggle)

    expect(
      screen.getByRole('heading', { name: 'Archived outreach' }),
    ).toBeInTheDocument()
    expect(
      screen.getByText('Completed and cancelled outreach you have archived.'),
    ).toBeInTheDocument()
    expect(
      screen.getByRole('button', { name: 'Back to active' }),
    ).toHaveAttribute('aria-pressed', 'true')

    table = within(desktopTable())
    expect(table.getByText('Archived campaign')).toBeInTheDocument()
    expect(table.queryByText('Active campaign')).not.toBeInTheDocument()
  })

  it('an active filter hiding every archived row reads as a filter miss, not an empty archive', async () => {
    const rows: HistoryRow[] = [
      {
        id: 32,
        date: '2026-07-01',
        outreachType: 'robocall',
        name: 'Archived robocall',
        status: 'completed',
        archivedAt: '2026-08-10T00:00:00Z',
      },
    ]

    render(<OutreachHistoryTable rows={rows} onRowClick={vi.fn()} />)

    await userEvent.click(screen.getByRole('button', { name: 'Filters' }))
    await userEvent.click(screen.getByLabelText('Robocall'))
    await userEvent.click(screen.getByRole('button', { name: 'Archive' }))

    expect(
      within(desktopTable()).getByText('Nothing matches your filters.'),
    ).toBeInTheDocument()
    expect(screen.queryByText('No archived outreach.')).not.toBeInTheDocument()
  })

  it('goes back to active once the last archived row is restored', async () => {
    const archived: HistoryRow = {
      id: 34,
      date: '2026-07-01',
      outreachType: 'robocall',
      name: 'Archived robocall',
      status: 'completed',
      archivedAt: '2026-08-10T00:00:00Z',
    }
    const { rerender } = render(
      <OutreachHistoryTable rows={[archived]} onRowClick={vi.fn()} />,
    )
    await userEvent.click(screen.getByRole('button', { name: 'Archive' }))
    expect(
      screen.getByRole('button', { name: 'Back to active' }),
    ).toBeInTheDocument()

    rerender(
      <OutreachHistoryTable
        rows={[{ ...archived, archivedAt: null }]}
        onRowClick={vi.fn()}
      />,
    )

    expect(
      await screen.findByRole('button', { name: 'Archive' }),
    ).toHaveAttribute('aria-pressed', 'false')
    expect(
      within(desktopTable()).getByText('Archived robocall'),
    ).toBeInTheDocument()
  })

  it('stays on an archive that was already empty', async () => {
    render(
      <OutreachHistoryTable
        rows={[
          {
            id: 35,
            date: '2026-07-01',
            outreachType: 'robocall',
            name: 'Active robocall',
            status: 'completed',
          },
        ]}
        onRowClick={vi.fn()}
      />,
    )
    await userEvent.click(screen.getByRole('button', { name: 'Archive' }))

    expect(
      screen.getByRole('button', { name: 'Back to active' }),
    ).toBeInTheDocument()
  })

  it('an all-archived history points at the Archive toggle, not the filters', () => {
    const rows: HistoryRow[] = [
      {
        id: 33,
        date: '2026-07-01',
        outreachType: 'robocall',
        name: 'Archived robocall',
        status: 'completed',
        archivedAt: '2026-08-10T00:00:00Z',
      },
    ]

    render(<OutreachHistoryTable rows={rows} onRowClick={vi.fn()} />)

    expect(
      within(desktopTable()).getByText(
        'All your outreach is archived. Click “Archive” to view it.',
      ),
    ).toBeInTheDocument()
    expect(
      screen.queryByText('Nothing matches your filters.'),
    ).not.toBeInTheDocument()
  })
})

describe('OutreachHistoryTable — draft rows', () => {
  const draftRow: HistoryRow = {
    id: 40,
    date: '2026-08-01',
    outreachType: 'p2p',
    name: 'Draft blast',
    status: 'draft',
    phoneListId: null,
  }

  it('labels a draft Pro needed for a free candidate, in both the desktop row and the mobile card', () => {
    render(
      <OutreachHistoryTable
        rows={[draftRow]}
        onRowClick={vi.fn()}
        membership={{
          tier: 'free',
          texting: 'needs_verification',
          pinDelivery: null,
          isElectedOffice: false,
        }}
      />,
    )

    // One in the desktop table, one in the mobile card — both in the DOM,
    // the mobile one hidden via CSS (same convention as desktopTable()).
    expect(screen.getAllByText('Pro needed')).toHaveLength(2)
  })

  it('explains a Texting closed draft on hover', async () => {
    const user = userEvent.setup()
    render(
      <OutreachHistoryTable
        rows={[draftRow]}
        onRowClick={vi.fn()}
        membership={{
          tier: 'pro',
          texting: 'closed',
          pinDelivery: null,
          isElectedOffice: false,
        }}
      />,
    )

    const [desktopLabel] = screen.getAllByText('Texting closed')
    await user.hover(desktopLabel!)

    expect(
      (
        await screen.findAllByText(
          /deadline to get verified for texting has passed/,
        )
      ).length,
    ).toBeGreaterThan(0)
  })

  // Without membership the five labels naming a draft's next step cannot be
  // worked out, so they must not be offered.
  it('offers the draft statuses only when membership is passed', async () => {
    const { unmount } = render(
      <OutreachHistoryTable rows={[draftRow]} onRowClick={vi.fn()} />,
    )

    await userEvent.click(screen.getByRole('button', { name: 'Filters' }))
    expect(screen.queryByLabelText('Pro needed')).not.toBeInTheDocument()
    expect(
      screen.queryByLabelText('Verification needed'),
    ).not.toBeInTheDocument()
    expect(
      screen.queryByLabelText('Verification in review'),
    ).not.toBeInTheDocument()
    expect(screen.queryByLabelText('PIN needed')).not.toBeInTheDocument()
    unmount()

    render(
      <OutreachHistoryTable
        rows={[draftRow]}
        onRowClick={vi.fn()}
        membership={{
          tier: 'free',
          texting: 'needs_verification',
          pinDelivery: null,
          isElectedOffice: false,
        }}
      />,
    )

    await userEvent.click(screen.getByRole('button', { name: 'Filters' }))
    expect(screen.getByLabelText('Pro needed')).toBeInTheDocument()
    expect(screen.getByLabelText('PIN needed')).toBeInTheDocument()
  })

  // `useMembershipState` derives a fresh object on every call, so the hub
  // hands this table a new-but-equal `membership` on every re-render (a rows
  // refetch, a window focus, a sheet opening). Re-seeding the filter set off
  // that identity restored every box the candidate had just unchecked.
  it('keeps unchecked filters through a re-render with a new membership object', async () => {
    const membership = () =>
      ({
        tier: 'free',
        texting: 'needs_verification',
        pinDelivery: null,
        isElectedOffice: false,
      }) as const

    const { rerender } = render(
      <OutreachHistoryTable
        rows={[draftRow]}
        onRowClick={vi.fn()}
        membership={membership()}
      />,
    )

    await userEvent.click(screen.getByRole('button', { name: 'Filters' }))
    await userEvent.click(screen.getByLabelText('Pro needed'))
    expect(screen.getByLabelText('Pro needed')).not.toBeChecked()
    expect(screen.getByRole('button', { name: /Filters/ })).toHaveTextContent(
      '1',
    )

    rerender(
      <OutreachHistoryTable
        rows={[draftRow]}
        onRowClick={vi.fn()}
        membership={membership()}
      />,
    )

    expect(screen.getByLabelText('Pro needed')).not.toBeChecked()
    expect(screen.getByRole('button', { name: /Filters/ })).toHaveTextContent(
      '1',
    )
  })

  it('reads no label for a draft when no membership is passed', () => {
    render(<OutreachHistoryTable rows={[draftRow]} onRowClick={vi.fn()} />)

    // Status cell falls back to "n/a" (HistoryStatusText's null-label case);
    // the People metric cell renders the same fallback text (no textCount on
    // this row), so both occurrences are expected rather than one.
    expect(within(desktopTable()).getAllByText('n/a')).toHaveLength(2)
    expect(screen.queryByText('Pro needed')).not.toBeInTheDocument()
  })
})

describe('OutreachHistoryTable — per-campaign pricing copy', () => {
  afterEach(() => {
    pricing.on = false
  })

  const legacyPhoneRow: HistoryRow = {
    id: 12,
    date: '2026-07-15',
    outreachType: 'phoneBanking',
    name: 'Legacy phone bank',
    status: 'completed',
  }
  const undatedRow: HistoryRow = {
    id: 13,
    outreachType: 'text',
    name: 'Undated',
    status: 'completed',
  }

  it('titles the history Your outreach with the flag on', () => {
    pricing.on = true
    render(
      <OutreachHistoryTable rows={[legacyPhoneRow]} onRowClick={vi.fn()} />,
    )

    expect(
      screen.getByRole('heading', { name: 'Your outreach' }),
    ).toBeInTheDocument()
  })

  it('keeps Your outreach with the flag off', () => {
    render(
      <OutreachHistoryTable rows={[legacyPhoneRow]} onRowClick={vi.fn()} />,
    )

    expect(
      screen.getByRole('heading', { name: 'Your outreach' }),
    ).toBeInTheDocument()
  })

  it('shows empty values as an em dash, never n/a, with the flag on', () => {
    pricing.on = true
    render(
      <OutreachHistoryTable
        rows={[legacyPhoneRow, undatedRow]}
        onRowClick={vi.fn()}
      />,
    )

    expect(screen.queryByText('n/a')).not.toBeInTheDocument()
    expect(within(desktopTable()).getAllByText('—').length).toBeGreaterThan(1)
  })
})
