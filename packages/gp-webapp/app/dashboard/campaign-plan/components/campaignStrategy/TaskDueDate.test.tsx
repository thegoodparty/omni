import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { render } from 'helpers/test-utils/render'
import { api } from 'helpers/test-utils/api-mocking'
import type { CampaignTrackerTask } from 'gpApi/api-endpoints'
import TaskDueDate from './TaskDueDate'

const { mockSmsCompliance } = vi.hoisted(() => ({
  mockSmsCompliance: {
    current: {
      smsCompliance: 'open',
      smsCutoffDate: null as string | null,
      generalElectionDate: '2027-11-02' as string | null,
    },
  },
}))
vi.mock('app/dashboard/shared/smsCutoff/useSmsCompliance', () => ({
  useSmsCompliance: () => mockSmsCompliance.current,
}))
const { mockCampaign } = vi.hoisted(() => ({
  mockCampaign: {
    current: {
      id: 1,
      details: { electionDate: '2027-11-02' } as Record<string, string>,
    },
  },
}))
vi.mock('@shared/hooks/useCampaign', () => ({
  useCampaign: () => [mockCampaign.current],
}))

const { mockFlags } = vi.hoisted(() => ({
  mockFlags: { approve: false, review: false },
}))
vi.mock('app/shared/experiments/winSmsAutoApproveFlag', () => ({
  useWinSmsAutoApproveFlag: () => ({ ready: true, enabled: mockFlags.approve }),
}))
vi.mock('app/shared/experiments/winSmsAutoReviewFlag', () => ({
  useWinSmsAutoReviewFlag: () => ({ ready: true, enabled: mockFlags.review }),
}))

const task = {
  id: 't1',
  title: 'Knock on Doors',
  channel: 'doorKnocking',
  date: '2026-12-10T00:00:00.000Z',
} as const

const saved = (date: string): CampaignTrackerTask => ({
  id: task.id,
  title: task.title,
  description: '',
  cta: null,
  link: null,
  flowType: 'doorKnocking',
  week: 0,
  date: `${date}T00:00:00.000Z`,
  completed: false,
  phase: 'active',
  proRequired: null,
  isDefaultTask: true,
  rescheduledAt: '2026-12-01T12:00:00.000Z',
})

const dayButton = (name: RegExp) =>
  within(screen.getByRole('dialog')).getByRole('button', { name })

beforeEach(() => {
  mockFlags.approve = false
  mockFlags.review = false
  vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-01T12:00:00') })
  mockSmsCompliance.current = {
    smsCompliance: 'open',
    smsCutoffDate: null,
    generalElectionDate: '2027-11-02',
  }
  mockCampaign.current = { id: 1, details: { electionDate: '2027-11-02' } }
})

afterEach(() => {
  vi.useRealTimers()
})

describe('TaskDueDate', () => {
  it('moves the task to the day picked', async () => {
    let body: { date: string; source?: string } | null = null
    api.mock('PUT /v1/campaigns/tracker-tasks/reschedule/:id', (request) => {
      body = request.body
      return { status: 200, data: saved(request.body.date) }
    })
    const onMoved = vi.fn()
    render(<TaskDueDate task={task} source="campaign_plan" onMoved={onMoved} />)

    await userEvent.click(
      screen.getByRole('button', { name: 'Due Dec 10, change date' }),
    )
    expect(
      screen.getByText('When do you want to schedule it?'),
    ).toBeInTheDocument()
    expect(
      screen.getByRole('button', { name: 'Keep Thu, Dec 10' }),
    ).toBeInTheDocument()
    await userEvent.click(dayButton(/December 14/))
    await userEvent.click(
      screen.getByRole('button', { name: 'Move to Mon, Dec 14' }),
    )

    await waitFor(() => expect(onMoved).toHaveBeenCalled())
    expect(body).toEqual({ date: '2026-12-14', source: 'campaign_plan' })
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  })

  it('keeps the picker open and says so when the save fails', async () => {
    api.mock('PUT /v1/campaigns/tracker-tasks/reschedule/:id', {
      status: 400,
      data: saved('2026-12-10'),
    })
    render(<TaskDueDate task={task} source="campaign_plan" />)

    await userEvent.click(
      screen.getByRole('button', { name: 'Due Dec 10, change date' }),
    )
    await userEvent.click(dayButton(/December 14/))
    await userEvent.click(
      screen.getByRole('button', { name: 'Move to Mon, Dec 14' }),
    )

    expect(
      await screen.findByText('Couldn’t change the date. Try again.'),
    ).toBeInTheDocument()
    expect(screen.getByRole('dialog')).toBeInTheDocument()
  })

  it('holds a send to 48 hours out', async () => {
    render(
      <TaskDueDate
        task={{ ...task, title: 'Introduction Text', channel: 'text' }}
        source="campaign_plan"
      />,
    )

    await userEvent.click(
      screen.getByRole('button', { name: 'Due Dec 10, change date' }),
    )

    expect(dayButton(/December 2nd/)).toBeDisabled()
    expect(dayButton(/December 3rd/)).toBeEnabled()
  })

  const openTextPicker = async (channel: 'text' | 'robocall' = 'text') => {
    render(
      <TaskDueDate
        task={{ ...task, title: 'Introduction Text', channel }}
        source="campaign_plan"
      />,
    )
    await userEvent.click(
      screen.getByRole('button', { name: 'Due Dec 10, change date' }),
    )
  }

  it('lets a text move to 24 hours out when review and approve are both on', async () => {
    mockFlags.approve = true
    mockFlags.review = true
    await openTextPicker()

    expect(dayButton(/December 1st/)).toBeDisabled()
    expect(dayButton(/December 2nd/)).toBeEnabled()
  })

  it.each([
    { approve: true, review: false },
    { approve: false, review: true },
  ])('keeps a text at 48 hours with only one flag on (%o)', async (flags) => {
    mockFlags.approve = flags.approve
    mockFlags.review = flags.review
    await openTextPicker()

    expect(dayButton(/December 2nd/)).toBeDisabled()
    expect(dayButton(/December 3rd/)).toBeEnabled()
  })

  it('holds a robocall to 48 hours with both flags on', async () => {
    mockFlags.approve = true
    mockFlags.review = true
    await openTextPicker('robocall')

    expect(dayButton(/December 2nd/)).toBeDisabled()
    expect(dayButton(/December 3rd/)).toBeEnabled()
  })

  it('names the texting cutoff for a text while the window is closing', async () => {
    mockSmsCompliance.current = {
      smsCompliance: 'closing',
      smsCutoffDate: '2026-12-20',
      generalElectionDate: '2027-11-02',
    }
    render(
      <TaskDueDate
        task={{ ...task, title: 'Introduction Text', channel: 'text' }}
        source="campaign_plan"
      />,
    )

    await userEvent.click(
      screen.getByRole('button', { name: 'Due Dec 10, change date' }),
    )

    expect(screen.getByText(/Get verified to send SMS by/)).toBeInTheDocument()
  })

  // The picker caps at the election gp-api checks against: the general, or
  // the primary once the general is past or unset.
  it.each([
    ['a primary-only campaign', { primaryElectionDate: '2026-12-20' }],
    [
      'a past general with a primary ahead',
      { electionDate: '2025-11-04', primaryElectionDate: '2026-12-20' },
    ],
  ])('caps the calendar at the primary for %s', async (_case, details) => {
    mockCampaign.current = { id: 1, details }
    render(<TaskDueDate task={task} source="campaign_plan" />)

    await userEvent.click(
      screen.getByRole('button', { name: 'Due Dec 10, change date' }),
    )

    expect(dayButton(/December 20th/)).toBeEnabled()
    expect(dayButton(/December 21st/)).toBeDisabled()
  })

  it('leaves the calendar open when every election date is past', async () => {
    mockCampaign.current = { id: 1, details: { electionDate: '2025-11-04' } }
    render(<TaskDueDate task={task} source="campaign_plan" />)

    await userEvent.click(
      screen.getByRole('button', { name: 'Due Dec 10, change date' }),
    )

    expect(dayButton(/December 31st/)).toBeEnabled()
  })

  it('keeps a date set by the election plain', () => {
    render(
      <TaskDueDate
        task={{ ...task, title: 'Election Day', channel: 'general' }}
        source="campaign_plan"
      />,
    )

    expect(screen.queryByRole('button')).not.toBeInTheDocument()
    expect(screen.getByText('Due Dec 10')).toBeInTheDocument()
  })
})
