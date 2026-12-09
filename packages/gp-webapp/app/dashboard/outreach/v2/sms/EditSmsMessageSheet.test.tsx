import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { render } from 'helpers/test-utils/render'
import { api } from 'helpers/test-utils/api-mocking'
import type {
  SmsReviewRequest,
  SmsReviewResult,
} from '@goodparty_org/contracts'
import { EditSmsMessageSheet } from './EditSmsMessageSheet'

vi.mock('helpers/analyticsHelper', async (importOriginal) => ({
  ...(await importOriginal<typeof import('helpers/analyticsHelper')>()),
  trackEvent: vi.fn(),
}))

const autoApproveFlag = vi.hoisted(() => ({ enabled: false }))
vi.mock('app/shared/experiments/winSmsAutoApproveFlag', () => ({
  useWinSmsAutoApproveFlag: () => ({
    ready: true,
    enabled: autoApproveFlag.enabled,
  }),
}))

vi.mock('@shared/hooks/useCampaign', () => ({
  useCampaign: () => [
    { id: 9, ownerName: 'Jane Doe', details: { normalizedOffice: 'Mayor' } },
    vi.fn(),
  ],
}))

const SCRIPT =
  'Hi {first_name}, this is Jane Doe, your Mayor. The park opens Saturday. Paid for by Friends of Jane. Reply STOP to opt out.'

const FAIL_REVIEW: SmsReviewResult = {
  verdict: 'fail',
  findings: [
    { rule: 'voice_and_voting_claims', source: 'ai', verdict: 'fail' },
  ],
}

describe('EditSmsMessageSheet compose-time review', () => {
  let reviewCalls: SmsReviewRequest[]
  let user: ReturnType<typeof userEvent.setup>

  const renderSheet = () =>
    render(
      <EditSmsMessageSheet
        outreachId={55}
        script={SCRIPT}
        imageUrl={null}
        onClose={vi.fn()}
        onSaved={vi.fn()}
        onLocked={vi.fn()}
      />,
    )

  beforeEach(() => {
    reviewCalls = []
    user = userEvent.setup({ skipHover: true })
    autoApproveFlag.enabled = true
  })

  afterEach(() => {
    vi.clearAllMocks()
  })

  it('reviews the edited text and stays on the edit when it fails', async () => {
    api.mock('POST /v1/outreach/sms/review', ({ body }) => {
      reviewCalls.push(body)
      return { status: 200, data: FAIL_REVIEW }
    })
    renderSheet()

    await user.click(screen.getByRole('button', { name: 'Continue' }))

    expect(
      await screen.findByText(/claims about voting or the voter/),
    ).toBeVisible()
    expect(reviewCalls).toEqual([{ script: SCRIPT }])
    expect(
      screen.queryByRole('button', { name: 'Save changes' }),
    ).not.toBeInTheDocument()
  })

  it('goes on to the preview when the review is a pass', async () => {
    api.mock('POST /v1/outreach/sms/review', ({ body }) => {
      reviewCalls.push(body)
      return { status: 200, data: { verdict: 'pass', findings: [] } }
    })
    renderSheet()

    await user.click(screen.getByRole('button', { name: 'Continue' }))

    expect(
      await screen.findByRole('button', { name: 'Save changes' }),
    ).toBeVisible()
    expect(reviewCalls).toHaveLength(1)
  })

  it('goes on to the preview without a review call when the flag is off', async () => {
    autoApproveFlag.enabled = false
    api.mock('POST /v1/outreach/sms/review', ({ body }) => {
      reviewCalls.push(body)
      return { status: 200, data: FAIL_REVIEW }
    })
    renderSheet()

    await user.click(screen.getByRole('button', { name: 'Continue' }))

    expect(
      await screen.findByRole('button', { name: 'Save changes' }),
    ).toBeVisible()
    expect(reviewCalls).toHaveLength(0)
  })
})
