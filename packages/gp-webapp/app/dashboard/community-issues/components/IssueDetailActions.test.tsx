import { describe, it, expect, vi, beforeEach } from 'vitest'
import { screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { render } from 'helpers/test-utils/render'
import { api } from 'helpers/test-utils/api-mocking'
import { router } from 'helpers/test-utils/router-mocking'
import { EVENTS, trackEvent } from 'helpers/analyticsHelper'
import IssueDetail from './IssueDetail'
import type {
  CommunityIssueDetail,
  CommunityIssueContent,
} from 'gpApi/api-endpoints'

vi.mock('helpers/analyticsHelper', async (importOriginal) => {
  const actual =
    await importOriginal<typeof import('helpers/analyticsHelper')>()
  return { ...actual, trackEvent: vi.fn() }
})

vi.mock('./PrioritizeButton', () => ({
  default: ({ issueId }: { issueId: string }) => (
    <div data-testid="prioritize-button">{issueId}</div>
  ),
}))

vi.mock('./CommunityIssuesChatDock', () => ({ default: () => null }))

const pollsFlag = vi.hoisted(() => ({ ready: true, enabled: false }))
vi.mock('@shared/experiments/serveSelfServePollsFlag', () => ({
  SERVE_SELF_SERVE_POLLS_FLAG_KEY: 'serve-self-serve-polls',
  useServeSelfServePollsFlag: () => pollsFlag,
}))

const makeDetail = (): CommunityIssueContent => ({
  sources: [],
  overview: { summary: 'Overview text', source_ids: [] },
})

const makeFeedDetail = (
  overrides: Partial<CommunityIssueDetail> = {},
): CommunityIssueDetail => ({
  id: 'issue-1',
  list: 'top_community',
  category: 'Housing',
  priority: 'high',
  title: 'Housing Crisis',
  summary: 'Rising rents are a top concern.',
  rank: 1,
  prioritized: false,
  dismissed: false,
  archived: false,
  detail: makeDetail(),
  relatedBriefings: [],
  priorityId: null,
  ...overrides,
})

beforeEach(() => {
  vi.mocked(trackEvent).mockClear()
  router.push?.mockClear()
  vi.mocked(router.refresh).mockClear()
  pollsFlag.enabled = false
})

describe('IssueDetail actions', () => {
  it('points "Run a poll" at the Outreach poll flow when self-serve polls are on', () => {
    pollsFlag.enabled = true
    render(<IssueDetail issue={makeFeedDetail()} />)
    const link = screen.getByRole('link', { name: /run a poll/i })
    expect(link).toHaveAttribute(
      'href',
      '/dashboard/constituent-outreach?compose=poll',
    )
  })

  it('renders a "Run a poll" link pointing to the poll create route', () => {
    render(<IssueDetail issue={makeFeedDetail()} />)
    const link = screen.getByRole('link', { name: /run a poll/i })
    expect(link).toHaveAttribute('href', '/dashboard/polls/create')
  })

  it('fires RunPollClicked event when "Run a poll" is clicked', async () => {
    render(<IssueDetail issue={makeFeedDetail()} />)
    await userEvent.click(screen.getByRole('link', { name: /run a poll/i }))
    expect(vi.mocked(trackEvent)).toHaveBeenCalledWith(
      EVENTS.CommunityIssues.RunPollClicked,
      { issueId: 'issue-1' },
    )
  })

  it('dismisses the issue and goes back to the list', async () => {
    const dismiss = vi.fn(() => ({ status: 200 as const, data: undefined }))
    api.mock('POST /v1/community-issues/:id/dismiss', dismiss)
    render(<IssueDetail issue={makeFeedDetail()} />)

    await userEvent.click(screen.getByRole('button', { name: 'Dismiss' }))

    expect(dismiss).toHaveBeenCalledOnce()
    expect(router.push).toHaveBeenCalledWith('/dashboard/community-issues')
    expect(router.refresh).toHaveBeenCalled()
    expect(vi.mocked(trackEvent)).toHaveBeenCalledWith(
      EVENTS.CommunityIssues.IssueDismissed,
      { communityIssueId: 'issue-1', rank: 1, source: 'issue_detail' },
    )
  })

  it('stays put and says so when dismissing fails', async () => {
    api.mock('POST /v1/community-issues/:id/dismiss', {
      status: 500,
      data: undefined,
    })
    render(<IssueDetail issue={makeFeedDetail()} />)

    await userEvent.click(screen.getByRole('button', { name: 'Dismiss' }))

    expect(
      await screen.findByText(
        'Could not dismiss this issue. Please try again.',
      ),
    ).toBeInTheDocument()
    expect(router.push).not.toHaveBeenCalled()
  })

  it('marks a dismissed issue and offers no second dismiss', () => {
    render(<IssueDetail issue={makeFeedDetail({ dismissed: true })} />)

    expect(screen.getByText('Dismissed')).toBeInTheDocument()
    expect(
      screen.queryByRole('button', { name: 'Dismiss' }),
    ).not.toBeInTheDocument()
  })
})
