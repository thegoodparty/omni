import { describe, it, expect, vi, beforeEach } from 'vitest'
import { screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { addDays, format, isWeekend, startOfDay } from 'date-fns'
import type { ManagedCivicPanelPlan } from '@goodparty_org/contracts'
import { SnackbarProvider } from '@shared/utils/Snackbar'
import { render, testQueryClient } from 'helpers/test-utils/render'
import { api } from 'helpers/test-utils/api-mocking'

let mockSelectedOrg:
  | { slug: string; electedOfficeId: string | null }
  | undefined
vi.mock('@shared/organization-picker', () => ({
  useOrganization: () => mockSelectedOrg,
}))

import { CivicPanelPlanConfirm, planSendDay } from './CivicPanelPlanConfirm'

const TODAY = startOfDay(new Date())
const iso = (day: Date): string => format(day, 'yyyy-MM-dd')
const weekday = (offset: number): Date => {
  let day = addDays(TODAY, offset)
  while (isWeekend(day)) day = addDays(day, 1)
  return day
}

const plan = (firstSendDate: string): ManagedCivicPanelPlan => ({
  inviteMessage: 'Hi {{first_name}}, the saved invite.',
  consentVersion: 'warm-welcome-set-it-up-2026-11-25',
  firstSendDate,
  createdAt: new Date('2026-11-30T00:00:00.000Z'),
})

const TITLE = 'Ready to invite residents to your civic panel?'

const renderIt = () =>
  render(
    <SnackbarProvider>
      <CivicPanelPlanConfirm />
    </SnackbarProvider>,
  )

beforeEach(() => {
  testQueryClient.clear()
  mockSelectedOrg = { slug: 'eo-1', electedOfficeId: '1' }
})

describe('planSendDay', () => {
  it('is the planned day once it can be scheduled', () => {
    const day = weekday(10)
    expect(planSendDay(iso(day), TODAY)).toEqual(day)
  })

  it('is nothing while the day is still more than 30 days away', () => {
    expect(planSendDay(iso(weekday(45)), TODAY)).toBeNull()
  })

  it('is the earliest day when the planned one has passed', () => {
    expect(planSendDay(iso(addDays(TODAY, -3)), TODAY)).toEqual(weekday(1))
  })
})

describe('CivicPanelPlanConfirm', () => {
  it('asks to send the invites once the planned day is within reach', async () => {
    const user = userEvent.setup()
    const day = weekday(10)
    const approvals: unknown[] = []
    api.mock('GET /v1/contacts/civic-panel/managed/plan', {
      status: 200,
      data: { plan: plan(iso(day)) },
    })
    api.mock('POST /v1/contacts/civic-panel/managed', ({ body }) => {
      approvals.push(body)
      return { status: 200, data: { panel: null } }
    })
    renderIt()

    expect(await screen.findByText(TITLE)).toBeInTheDocument()
    expect(
      screen.getByText(
        `The first invites go out ${format(day, 'EEEE, MMMM d')} at 11 am, as you chose when you set it up.`,
      ),
    ).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: 'Send the invites' }))
    await waitFor(() =>
      expect(approvals).toEqual([
        {
          inviteMessage: 'Hi {{first_name}}, the saved invite.',
          consentVersion: 'warm-welcome-set-it-up-2026-11-25',
          firstSendDate: iso(day),
        },
      ]),
    )
    await waitFor(() =>
      expect(screen.queryByText(TITLE)).not.toBeInTheDocument(),
    )
  })

  it('stays quiet while the planned day is still too far away', async () => {
    api.mock('GET /v1/contacts/civic-panel/managed/plan', {
      status: 200,
      data: { plan: plan(iso(weekday(45))) },
    })
    renderIt()

    await waitFor(() =>
      expect(
        testQueryClient.getQueryData(['civic-panel-plan', 'eo-1']),
      ).toBeTruthy(),
    )
    expect(screen.queryByText(TITLE)).not.toBeInTheDocument()
  })

  it('can be put off, and shows nothing without a plan or on a campaign', async () => {
    const user = userEvent.setup()
    api.mock('GET /v1/contacts/civic-panel/managed/plan', {
      status: 200,
      data: { plan: plan(iso(weekday(10))) },
    })
    const first = renderIt()
    await user.click(await screen.findByRole('button', { name: 'Not now' }))
    expect(screen.queryByText(TITLE)).not.toBeInTheDocument()
    first.unmount()

    testQueryClient.clear()
    api.mock('GET /v1/contacts/civic-panel/managed/plan', {
      status: 404,
      data: { message: 'Not Found' },
    })
    const second = renderIt()
    await waitFor(() =>
      expect(
        testQueryClient.getQueryState(['civic-panel-plan', 'eo-1'])?.status,
      ).toBe('success'),
    )
    expect(screen.queryByText(TITLE)).not.toBeInTheDocument()
    second.unmount()

    testQueryClient.clear()
    mockSelectedOrg = { slug: 'campaign-1', electedOfficeId: null }
    renderIt()
    expect(screen.queryByText(TITLE)).not.toBeInTheDocument()
  })

  it('says so and stays when the invites cannot be scheduled', async () => {
    const user = userEvent.setup()
    api.mock('GET /v1/contacts/civic-panel/managed/plan', {
      status: 200,
      data: { plan: plan(iso(weekday(10))) },
    })
    api.mock('POST /v1/contacts/civic-panel/managed', {
      status: 500,
      data: { message: 'boom' },
    })
    renderIt()

    await user.click(
      await screen.findByRole('button', { name: 'Send the invites' }),
    )
    expect(
      await screen.findByText(
        'We couldn’t schedule your invites. Please try again.',
      ),
    ).toBeInTheDocument()
    expect(screen.getByText(TITLE)).toBeInTheDocument()
  })
})
