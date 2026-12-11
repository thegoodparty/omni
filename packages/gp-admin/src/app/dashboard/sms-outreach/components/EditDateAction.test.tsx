import { beforeEach, describe, it, expect, vi } from 'vitest'
import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { Theme } from '@radix-ui/themes'
import { EditDateAction } from './EditDateAction'

const { refresh, editSmsDate, showToast } = vi.hoisted(() => ({
  refresh: vi.fn(),
  editSmsDate: vi.fn(),
  showToast: vi.fn(),
}))
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh }) }))
vi.mock('@/components/Toast', () => ({ useToast: () => ({ showToast }) }))
vi.mock('../actions', () => ({ editSmsDate }))

// A day well ahead, so the future-date check never trips on the runner clock.
const NEW_DAY = '2099-11-03'

const renderAction = (scheduledLocalTime: string | null = '10:00') =>
  render(
    <Theme>
      <EditDateAction
        id={90487}
        sendAt="2026-11-20T15:00:00.000Z"
        scheduledLocalDate="2026-11-20"
        scheduledLocalTime={scheduledLocalTime}
      />
    </Theme>
  )

const dialog = () => within(screen.getByRole('dialog'))
const button = (name: string) =>
  dialog().getByRole('button', { name }) as HTMLButtonElement

const open = async () => {
  renderAction()
  await userEvent.click(screen.getByRole('button', { name: 'Edit date' }))
}

const dateInput = () => {
  const input = screen.getByRole('dialog').querySelector('input[type="date"]')
  if (!input) throw new Error('no date input')
  return input
}

const timeInput = () => {
  const input = screen.getByRole('dialog').querySelector('input[type="time"]')
  if (!input) throw new Error('no time input')
  return input as HTMLInputElement
}

const openAndSave = async () => {
  await open()
  await userEvent.clear(dateInput())
  await userEvent.type(dateInput(), NEW_DAY)
  await userEvent.click(button('Save'))
}

describe('EditDateAction', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it("shows gp-api's refusal inside the open dialog", async () => {
    editSmsDate.mockResolvedValue({
      error: 'This campaign is already sending and cannot be rescheduled',
    })

    await openAndSave()

    await waitFor(() =>
      expect(dialog().getByRole('alert').textContent).toContain(
        'already sending and cannot be rescheduled'
      )
    )
    // The time was untouched, so the action is called without one: a day-only
    // reschedule must leave the candidate's stored wall clock alone.
    expect(editSmsDate).toHaveBeenCalledWith(
      90487,
      expect.any(String),
      NEW_DAY,
      undefined
    )
    expect(showToast).not.toHaveBeenCalled()
    expect(refresh).not.toHaveBeenCalled()
  })

  it('confirms with a toast and refreshes on success', async () => {
    editSmsDate.mockResolvedValue({ error: null })

    await openAndSave()

    await waitFor(() =>
      expect(showToast).toHaveBeenCalledWith(
        'Send date updated — the vendor window moved with it'
      )
    )
    expect(refresh).toHaveBeenCalled()
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  })

  // The whole point of the change: staff can move the clock and the day in
  // one save, and gp-api moves GoodParty and Peerly together.
  it('sends the picked time alongside the day', async () => {
    editSmsDate.mockResolvedValue({ error: null })

    await open()
    await userEvent.clear(dateInput())
    await userEvent.type(dateInput(), NEW_DAY)
    await userEvent.clear(timeInput())
    await userEvent.type(timeInput(), '09:00')
    await userEvent.click(button('Save'))

    await waitFor(() =>
      expect(editSmsDate).toHaveBeenCalledWith(
        90487,
        expect.any(String),
        NEW_DAY,
        '09:00'
      )
    )
    await waitFor(() =>
      expect(showToast).toHaveBeenCalledWith(
        'Send time updated — the vendor window moved with it'
      )
    )
  })

  // A candidate can pick a custom minute; moving the day must not snap it to
  // the nearest hour.
  it('opens on the row’s stored custom time', async () => {
    renderAction('14:30')

    await userEvent.click(screen.getByRole('button', { name: 'Edit date' }))

    expect(timeInput().value).toBe('14:30')
    expect(dialog().getByText(/Texts start at/).textContent).toContain(
      '2:30 PM'
    )
  })

  // A legacy row has no stored time, and gp-api opens its window at the 09:00
  // floor. `sendAt` is the ET reading of the send (for a row stored at
  // midnight UTC that lands the evening before), so echoing it would name a
  // window Peerly never used.
  it('shows the 09:00 floor for a row with no stored time', async () => {
    renderAction(null)

    await userEvent.click(screen.getByRole('button', { name: 'Edit date' }))

    expect(timeInput().value).toBe('09:00')
  })

  it('says whose time it is when staff move it', async () => {
    await open()

    expect(timeInput().value).toBe('10:00')
    expect(dialog().queryByText(/The candidate chose/)).toBeNull()

    await userEvent.clear(timeInput())
    await userEvent.type(timeInput(), '11:00')

    expect(dialog().getByText(/The candidate chose/).textContent).toContain(
      '10am'
    )
  })

  it('disables save until the day or the time actually changes', async () => {
    await open()

    expect(button('Save')).toBeDisabled()

    await userEvent.clear(timeInput())
    await userEvent.type(timeInput(), '09:00')

    expect(button('Save')).toBeEnabled()
  })
})
