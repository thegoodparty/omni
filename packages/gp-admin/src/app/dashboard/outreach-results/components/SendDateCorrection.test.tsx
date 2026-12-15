import { beforeEach, describe, expect, it, vi } from 'vitest'
import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { Theme } from '@radix-ui/themes'
import type { OutreachSendDate } from '@goodparty_org/contracts'
import { SendDateCorrection } from './SendDateCorrection'

const { refresh, correctSendDate, showToast } = vi.hoisted(() => ({
  refresh: vi.fn(),
  correctSendDate: vi.fn(),
  showToast: vi.fn(),
}))
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh }) }))
vi.mock('@/components/Toast', () => ({ useToast: () => ({ showToast }) }))
vi.mock('../actions', () => ({ correctSendDate }))

const SEND_DATE: OutreachSendDate = {
  sentOn: '2026-12-15',
  senderRecorded: false,
  scheduledOn: '2026-12-17',
  firstReplyOn: '2026-12-10',
  followUpOn: null,
  correctedAt: null,
  correctedBy: null,
}

const renderCard = (sendDate: Partial<OutreachSendDate> = {}) =>
  render(
    <Theme>
      <SendDateCorrection id="4321" sendDate={{ ...SEND_DATE, ...sendDate }} />
    </Theme>
  )

const pick = async (day: string) => {
  const input = document.querySelector('input[type="date"]')
  if (!input) throw new Error('no date input')
  await userEvent.clear(input)
  await userEvent.type(input, day)
}

const save = () => screen.getByRole('button', { name: 'Save date' })

describe('SendDateCorrection', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('offers no save until a different day is picked', () => {
    renderCard()

    expect(save()).toBeDisabled()
    expect(screen.queryByText(/will say it went out/)).toBeNull()
  })

  it('starts on the scheduled day and lets staff confirm it', async () => {
    correctSendDate.mockResolvedValue({ error: null })
    renderCard({ sentOn: null })

    expect(
      document.querySelector<HTMLInputElement>('input[type="date"]')?.value
    ).toBe('2026-12-17')
    await userEvent.click(save())

    await waitFor(() =>
      expect(correctSendDate).toHaveBeenCalledWith('4321', '2026-12-17')
    )
  })

  it('says what changes, then saves and refreshes', async () => {
    correctSendDate.mockResolvedValue({ error: null })
    renderCard()

    await pick('2026-12-10')

    expect(
      screen.getByText(
        "The official's outreach, contacts, home and priorities will say " +
          'it went out Thursday, December 10, 2026.'
      )
    ).toBeInTheDocument()
    expect(screen.queryByRole('alert')).toBeNull()
    await userEvent.click(save())

    await waitFor(() =>
      expect(showToast).toHaveBeenCalledWith('Send date saved')
    )
    expect(correctSendDate).toHaveBeenCalledWith('4321', '2026-12-10')
    expect(refresh).toHaveBeenCalled()
  })

  it('says a follow-up moves with it', async () => {
    renderCard({ followUpOn: '2026-12-29' })

    await pick('2026-12-10')

    expect(screen.getByText(/and its follow-up moves with it\./)).toBeTruthy()
  })

  it('warns, but still saves, a day after the first reply', async () => {
    correctSendDate.mockResolvedValue({ error: null })
    renderCard()

    await pick('2026-12-12')

    expect(
      screen.getByText(
        'The first reply came in Thursday, December 10, 2026, before this day.'
      )
    ).toBeInTheDocument()
    await userEvent.click(save())
    await waitFor(() =>
      expect(correctSendDate).toHaveBeenCalledWith('4321', '2026-12-12')
    )
  })

  it('warns about a day still to come on a text with replies', async () => {
    renderCard()

    await pick('2099-01-05')

    expect(
      screen.getByText(
        'This day is still to come, but people have already replied.'
      )
    ).toBeInTheDocument()
    expect(save()).toBeEnabled()
  })

  it('shows no warning for a text nobody has answered', async () => {
    renderCard({ firstReplyOn: null })

    await pick('2099-01-05')

    expect(screen.queryByText(/still to come/)).toBeNull()
  })

  it("shows gp-api's refusal", async () => {
    correctSendDate.mockResolvedValue({
      error: 'This text has not gone to fulfilment yet.',
    })
    renderCard()

    await pick('2026-12-10')
    await userEvent.click(save())

    await waitFor(() =>
      expect(screen.getByRole('alert').textContent).toContain(
        'has not gone to fulfilment yet'
      )
    )
    expect(refresh).not.toHaveBeenCalled()
  })

  it('shows the day Scale to Win recorded, with nothing to change', () => {
    renderCard({ senderRecorded: true, sentOn: '2026-12-09' })

    expect(
      screen.getByText(
        'Scale to Win recorded it going out Wednesday, December 9, 2026.'
      )
    ).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Save date' })).toBeNull()
    expect(document.querySelector('input[type="date"]')).toBeNull()
  })

  it('says who last changed it', () => {
    renderCard({
      correctedAt: new Date('2026-12-15T18:00:00Z'),
      correctedBy: 'staff@goodparty.org',
    })

    expect(
      screen.getByText(/Last changed by staff@goodparty.org on/)
    ).toBeInTheDocument()
  })
})
