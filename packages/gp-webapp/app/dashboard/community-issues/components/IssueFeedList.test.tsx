import { beforeEach, describe, it, expect, vi } from 'vitest'
import { screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { render } from 'helpers/test-utils/render'
import { api } from 'helpers/test-utils/api-mocking'
import { router } from 'helpers/test-utils/router-mocking'
import { EVENTS, trackEvent } from 'helpers/analyticsHelper'
import type { CommunityIssueCard } from 'gpApi/api-endpoints'
import IssueFeedList from './IssueFeedList'

vi.mock('./CommunityIssuesChatDock', () => ({ default: () => null }))

vi.mock('helpers/analyticsHelper', async (importOriginal) => ({
  ...(await importOriginal<typeof import('helpers/analyticsHelper')>()),
  trackEvent: vi.fn(),
}))

vi.mock('@shared/hooks/useUser', () => ({
  useUser: () => [null, vi.fn(), false],
}))

vi.mock('helpers/useSnackbar', () => ({
  useSnackbar: () => ({
    successSnackbar: vi.fn(),
    errorSnackbar: vi.fn(),
    displaySnackbar: vi.fn(),
  }),
}))

const makeCard = (
  overrides: Partial<CommunityIssueCard> = {},
): CommunityIssueCard => ({
  id: 'issue-1',
  list: 'top_community',
  category: 'Housing',
  priority: 'high',
  title: 'Housing affordability',
  summary: 'Rising rents are a top concern.',
  rank: null,
  prioritized: false,
  dismissed: false,
  ...overrides,
})

const emptyFeed = {
  issues: [],
  refresh: { status: 'completed' as const, lastCompletedAt: null },
}

const runningFeed = {
  issues: [],
  refresh: { status: 'running' as const, lastCompletedAt: null },
}

beforeEach(() => {
  vi.mocked(trackEvent).mockClear()
  vi.mocked(router.refresh).mockClear()
})

describe('IssueFeedList', () => {
  it('renders issues from both feeds', () => {
    const topCommunity = {
      issues: [makeCard({ id: 'tc-1', title: 'Top Issue', rank: 1 })],
      refresh: { status: 'completed' as const, lastCompletedAt: null },
    }
    const trending = {
      issues: [
        makeCard({ id: 'tr-1', title: 'Trending Issue', list: 'trending' }),
      ],
      refresh: { status: 'completed' as const, lastCompletedAt: null },
    }

    render(<IssueFeedList topCommunity={topCommunity} trending={trending} />)

    expect(screen.getByText('Top Issue')).toBeInTheDocument()
    expect(screen.getByText('Trending Issue')).toBeInTheDocument()
  })

  it('shows rank badges in ascending order for top community issues', () => {
    const topCommunity = {
      issues: [
        makeCard({ id: 'tc-2', title: 'Second Issue', rank: 2 }),
        makeCard({ id: 'tc-1', title: 'First Issue', rank: 1 }),
        makeCard({ id: 'tc-3', title: 'Third Issue', rank: 3 }),
      ],
      refresh: { status: 'completed' as const, lastCompletedAt: null },
    }

    render(<IssueFeedList topCommunity={topCommunity} trending={emptyFeed} />)

    const rankBadges = screen.getAllByText(/^\d+$/)
    expect(rankBadges).toHaveLength(3)
    expect(rankBadges[0]).toHaveTextContent('1')
    expect(rankBadges[1]).toHaveTextContent('2')
    expect(rankBadges[2]).toHaveTextContent('3')
  })

  it('shows generating placeholder when feed is empty and refresh is running', () => {
    render(<IssueFeedList topCommunity={runningFeed} trending={emptyFeed} />)

    const skeletons = document.querySelectorAll('[data-slot="skeleton"]')
    expect(skeletons.length).toBeGreaterThan(0)
  })

  it('leaves out dismissed issues and keeps the ranks unbroken', () => {
    const topCommunity = {
      issues: [
        makeCard({ id: 'tc-1', title: 'First Issue', rank: 1 }),
        makeCard({ id: 'tc-2', title: 'Not mine', rank: 2, dismissed: true }),
        makeCard({ id: 'tc-3', title: 'Third Issue', rank: 3 }),
      ],
      refresh: { status: 'completed' as const, lastCompletedAt: null },
    }
    const trending = {
      issues: [
        makeCard({
          id: 'tr-1',
          title: 'Old news',
          list: 'trending',
          dismissed: true,
        }),
      ],
      refresh: { status: 'completed' as const, lastCompletedAt: null },
    }

    render(<IssueFeedList topCommunity={topCommunity} trending={trending} />)

    expect(screen.queryByText('Not mine')).not.toBeInTheDocument()
    expect(screen.queryByText('Old news')).not.toBeInTheDocument()
    expect(screen.getByText('No trending issues yet.')).toBeInTheDocument()
    const rankBadges = screen.getAllByText(/^\d+$/)
    expect(rankBadges.map((b) => b.textContent)).toEqual(['1', '2'])
  })

  it('dismisses an issue from its row and re-reads the list', async () => {
    const dismiss = vi.fn(() => ({ status: 200 as const, data: undefined }))
    api.mock('POST /v1/community-issues/:id/dismiss', dismiss)
    const topCommunity = {
      issues: [
        makeCard({ id: 'tc-1', title: 'First Issue', rank: 1 }),
        makeCard({ id: 'tc-2', title: 'Second Issue', rank: 2 }),
      ],
      refresh: { status: 'completed' as const, lastCompletedAt: null },
    }
    render(<IssueFeedList topCommunity={topCommunity} trending={emptyFeed} />)

    await userEvent.click(
      screen.getByRole('button', { name: 'Dismiss First Issue' }),
    )

    expect(dismiss).toHaveBeenCalledOnce()
    expect(screen.queryByText('First Issue')).not.toBeInTheDocument()
    expect(screen.getByText('Second Issue')).toBeInTheDocument()
    expect(router.refresh).toHaveBeenCalled()
    expect(trackEvent).toHaveBeenCalledWith(
      EVENTS.CommunityIssues.IssueDismissed,
      { communityIssueId: 'tc-1', rank: 1, source: 'issue_list' },
    )
  })

  it('keeps the row and says so when dismissing fails', async () => {
    api.mock('POST /v1/community-issues/:id/dismiss', {
      status: 500,
      data: undefined,
    })
    const topCommunity = {
      issues: [makeCard({ id: 'tc-1', title: 'First Issue', rank: 1 })],
      refresh: { status: 'completed' as const, lastCompletedAt: null },
    }
    render(<IssueFeedList topCommunity={topCommunity} trending={emptyFeed} />)

    await userEvent.click(
      screen.getByRole('button', { name: 'Dismiss First Issue' }),
    )

    expect(
      await screen.findByText(
        'Could not dismiss this issue. Please try again.',
      ),
    ).toBeInTheDocument()
    expect(screen.getByText('First Issue')).toBeInTheDocument()
  })

  it('does not count a dismissal as another list view', () => {
    const issues = [
      makeCard({ id: 'tc-1', title: 'First Issue', rank: 1 }),
      makeCard({ id: 'tc-2', title: 'Second Issue', rank: 2 }),
    ]
    const feed = (list: CommunityIssueCard[]) => ({
      issues: list,
      refresh: { status: 'completed' as const, lastCompletedAt: null },
    })
    const { rerender } = render(
      <IssueFeedList topCommunity={feed(issues)} trending={emptyFeed} />,
    )
    const dismissedFirst = issues.map((issue) =>
      issue.id === 'tc-1' ? { ...issue, dismissed: true } : issue,
    )
    rerender(
      <IssueFeedList
        topCommunity={feed(dismissedFirst)}
        trending={emptyFeed}
      />,
    )

    const views = vi
      .mocked(trackEvent)
      .mock.calls.filter(([name]) => name === EVENTS.CommunityIssues.ListViewed)
    expect(views).toHaveLength(1)
  })

  it('offers no dismiss on an issue already made a priority', () => {
    const topCommunity = {
      issues: [
        makeCard({
          id: 'tc-1',
          title: 'First Issue',
          rank: 1,
          prioritized: true,
        }),
      ],
      refresh: { status: 'completed' as const, lastCompletedAt: null },
    }
    render(<IssueFeedList topCommunity={topCommunity} trending={emptyFeed} />)

    expect(
      screen.queryByRole('button', { name: /Dismiss/ }),
    ).not.toBeInTheDocument()
  })

  it('offers no dismiss in the dev preview', () => {
    const topCommunity = {
      issues: [makeCard({ id: 'tc-1', title: 'First Issue', rank: 1 })],
      refresh: { status: 'completed' as const, lastCompletedAt: null },
    }
    render(
      <IssueFeedList
        topCommunity={topCommunity}
        trending={emptyFeed}
        devPreview
      />,
    )

    expect(
      screen.queryByRole('button', { name: /Dismiss/ }),
    ).not.toBeInTheDocument()
  })

  it('shows a sourced issue sources beside it, outside the link to the issue', async () => {
    const user = userEvent.setup()
    const sourced = {
      ...makeCard({ id: 'tc-1', title: 'First Issue', rank: 1 }),
      citations: [{ url: 'https://example.com/rents', label: 'Rents rising' }],
    }
    const topCommunity = {
      issues: [sourced],
      refresh: { status: 'completed' as const, lastCompletedAt: null },
    }
    render(<IssueFeedList topCommunity={topCommunity} trending={emptyFeed} />)

    const sources = screen.getByRole('button', {
      name: 'Sources for First Issue',
    })
    expect(
      screen.getByRole('link', { name: /First Issue/ }),
    ).not.toContainElement(sources)

    await user.hover(sources)
    expect(screen.getByRole('link', { name: /Rents rising/ })).toHaveAttribute(
      'href',
      'https://example.com/rents',
    )
  })

  it('shows no source mark on an issue the search did not cite', () => {
    const topCommunity = {
      issues: [makeCard({ id: 'tc-1', title: 'First Issue', rank: 1 })],
      refresh: { status: 'completed' as const, lastCompletedAt: null },
    }
    render(<IssueFeedList topCommunity={topCommunity} trending={emptyFeed} />)

    expect(
      screen.queryByRole('button', { name: /^Sources for/ }),
    ).not.toBeInTheDocument()
  })
})
