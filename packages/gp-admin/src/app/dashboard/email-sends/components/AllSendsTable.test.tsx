import { describe, it, expect } from 'vitest'
import { render, screen } from '@testing-library/react'
import { Theme } from '@radix-ui/themes'
import type { EmailAdminSend } from '@goodparty_org/contracts'
import { AllSendsTable } from './AllSendsTable'

const send = (overrides: Partial<EmailAdminSend>): EmailAdminSend => ({
  outreachId: 91906,
  organizationSlug: 'campaign-1',
  senderName: 'Jane Doe',
  subject: 'Town hall',
  stage: 'sending',
  sendAt: '2026-12-11T20:54:00.000Z',
  pauseReason: null,
  recipientCap: 4,
  sentCount: 0,
  stallAlertedAt: null,
  error: null,
  progress: {
    queuedCount: 4,
    lastSentAt: null,
    deliveryCounts: {
      sent: 0,
      delivered: 0,
      bounced: 0,
      complained: 0,
      opened: 0,
      clicked: 0,
      optedOut: 0,
    },
  },
  ...overrides,
})

describe('AllSendsTable', () => {
  it('shows a paused, stalled send with its reason and progress', () => {
    render(
      <Theme>
        <AllSendsTable
          items={[
            send({
              stage: 'paused',
              pauseReason: 'manual',
              stallAlertedAt: '2026-12-11T21:30:00.000Z',
            }),
          ]}
        />
      </Theme>
    )
    const row = screen.getByTestId('send-row')
    expect(row.textContent).toContain('Paused')
    expect(row.textContent).toContain('Paused by staff')
    expect(row.textContent).toContain('Stalled')
    expect(row.textContent).toContain('0 of 4')
    expect(row.textContent).toContain('outreach 91906')
  })

  it('shows dashes for a finished send, which carries no progress', () => {
    render(
      <Theme>
        <AllSendsTable
          items={[send({ stage: 'completed', sentCount: 4, progress: null })]}
        />
      </Theme>
    )
    const row = screen.getByTestId('send-row')
    expect(row.textContent).toContain('Done')
    expect(row.textContent).toContain('4 of 4')
    expect(row.textContent).toContain('—')
  })

  it('says so when there are no sends', () => {
    render(
      <Theme>
        <AllSendsTable items={[]} />
      </Theme>
    )
    expect(screen.getByText(/No email sends/)).toBeTruthy()
  })
})
