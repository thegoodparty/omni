import { WIN_EMAIL_SURFACE } from './emailSurface'
import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest'
import { act, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { format } from 'date-fns'
import { http, HttpResponse } from 'msw'
import type { ContactUpload } from '@goodparty_org/contracts'
import { api, mswServer } from 'helpers/test-utils/api-mocking'
import { render } from 'helpers/test-utils/render'
import { Toaster } from '@styleguide'
import { EVENTS, trackEvent } from 'helpers/analyticsHelper'
import { EmailFlow } from './EmailFlow'
import { SERVE_EMAIL_SURFACE } from './emailSurface'
import { initialCompose, toContent } from './emailForm.util'
import type { SegmentResponse } from 'app/dashboard/contacts/crm/shared/contacts-types'

vi.mock('@shared/organization-picker', () => ({
  useOrganization: () => ({ slug: 'test-org' }),
}))

const mockImportOn = vi.hoisted(() => ({ on: false }))
vi.mock('app/shared/experiments/serveImportContactsFlag', () => ({
  useServeImportContactsFlag: () => ({ ready: true, enabled: mockImportOn.on }),
}))

// `win-email-photo-letter-editor`, off unless a test turns it on.
const mockLetterOn = vi.hoisted(() => ({ on: false }))
vi.mock('app/shared/experiments/emailPhotoLetterEditorFlag', () => ({
  useEmailPhotoLetterEditorFlag: () => ({
    ready: true,
    enabled: mockLetterOn.on,
  }),
}))

vi.mock('helpers/analyticsHelper', async (importOriginal) => ({
  ...(await importOriginal<typeof import('helpers/analyticsHelper')>()),
  trackEvent: vi.fn(),
}))

const { confirmSetupMock } = vi.hoisted(() => ({ confirmSetupMock: vi.fn() }))

vi.mock('@stripe/stripe-js', () => ({
  loadStripe: vi.fn(() => Promise.resolve(null)),
}))

vi.mock('@stripe/react-stripe-js', () => ({
  Elements: ({ children }: { children: React.ReactNode }) => (
    <div>{children}</div>
  ),
  PaymentElement: () => <div data-testid="payment-element" />,
  useStripe: () => ({ confirmSetup: confirmSetupMock }),
  useElements: () => ({}),
}))

const sender = {
  localPart: 'renee.wells',
  address: 'renee.wells@outreachmail.goodparty.org',
  displayName: 'Renee Wells',
  forwardToEmail: 'renee@example.com',
  pendingForwardToEmail: null,
  warmingStep: 0,
  availableCap: 1000,
}

const draft = {
  id: 11,
  status: 'draft',
  goal: 'Introduce myself to voters',
  layout: 'newsletter',
  theme: 'classic_blue',
  subject: 'Hello',
  headline: null,
  body: 'Hi there',
  imageUrl: null,
  buttonLabel: null,
  buttonUrl: null,
  paidForBy: null,
  date: null,
  voterFileFilterId: null,
  recipientCount: 0,
  content: {
    layout: 'long_update' as const,
    theme: 'classic_blue' as const,
    subject: 'Hello',
    blocks: [],
  },
}

const sendShape = {
  ...draft,
  recipientCap: null,
  priceCents: null,
  sentCount: 0,
  pauseReason: null,
  stopping: false,
  cardDeclined: false,
  estimate: null,
  deliveryCounts: null,
}

// Narrowed by imports, so email's picker lists it under Your lists.
const RENTERS: SegmentResponse = {
  id: 1,
  name: 'Renters in 98103',
  contactUploadIds: ['upload-7', 'upload-8'],
}

// The people with an email address in a saved list come off the list
// detail's email count, as robocall's landlines do.
const mockLists = (email: number, newContactsWithEmail = 0) => {
  api.mock('GET /v1/voters/voter-file/filters', {
    status: 200,
    data: [RENTERS],
  })
  api.mock('GET /v1/contacts/list-detail', {
    status: 200,
    data: {
      demographics: { people: 6000, avgAge: null, avgIncome: null },
      reachability: {
        sms: 500,
        robocall: 500,
        phoneBanking: 500,
        doorKnocking: 700,
        email,
        polls: 500,
      },
      newContactsReachable: {
        sms: 0,
        robocall: 0,
        phoneBanking: 0,
        doorKnocking: 0,
        email: newContactsWithEmail,
        polls: 0,
      },
      outreachHistory: [],
    },
  })
}

// Once the product is known (Win here) the whole-constituency row exists,
// and email offers it as everyone with an email.
const mockEveryone = (everyone = 4800) => {
  api.mock('GET /v1/elected-office/current', {
    status: 404,
    data: { message: 'No elected office' },
  })
  const counted: {
    everyone: boolean
    listIds: number[]
    uploadIds?: string[]
  }[] = []
  api.mock('POST /v1/outreach/email/audience-counts', ({ body }) => {
    const input = body as {
      everyone: boolean
      listIds: number[]
      uploadIds?: string[]
    }
    counted.push(input)
    return {
      status: 200,
      data: {
        anyoneWithEmail: everyone > 0,
        everyone: input.everyone ? everyone : null,
        lists: input.listIds.map((id) => ({ id, count: 3 })),
        uploads: (input.uploadIds ?? []).map((id) => ({ id, count: 7 })),
      },
    }
  })
  return counted
}

// The audience picker's trigger: everyone with an email until a list is
// picked, once the product is known.
const PICKER = /Everyone with an email|Choose a (voter|constituent) list/

const pickList = async (user: ReturnType<typeof userEvent.setup>) => {
  await user.click(await screen.findByText(PICKER))
  await user.click(await screen.findByText('Renters in 98103'))
}

const mockApi = () => {
  // Registered first so `/sender` is not read as an id.
  api.mock('GET /v1/outreach/email/:id', {
    status: 200,
    data: {
      ...draft,
      recipientCap: null,
      priceCents: null,
      sentCount: 0,
      pauseReason: null,
      stopping: false,
      cardDeclined: false,
      estimate: {
        audienceCount: 4800,
        warmingCap: 1000,
        recipientCap: 1000,
        priceCents: 1000,
      },
      deliveryCounts: null,
    },
  })
  api.mock('GET /v1/outreach/email/sender', { status: 200, data: sender })
  const saves: unknown[] = []
  api.mock('POST /v1/outreach/email', ({ body }) => {
    saves.push(body)
    return { status: 200, data: draft }
  })
  mockLists(4800)
  mockEveryone()
  // The write step asks for an AI draft on open. Failing it here keeps the
  // request off the network and leaves the fields to the test.
  api.mock('POST /v1/outreach/email/draft', {
    status: 502,
    data: { message: 'We could not draft that. Try again.' },
  })
  api.mock('POST /v1/outreach/email/:id/confirm', {
    status: 200,
    data: {
      outcome: 'scheduled',
      email: { ...sendShape, status: 'pending', estimate: null },
    },
  })
  return saves
}

const writeLetter = async (user: ReturnType<typeof userEvent.setup>) => {
  await user.type(await screen.findByLabelText('Subject'), 'Hello')
  // The message is read-only until the AI draft settles, so typing before
  // then is dropped.
  await waitFor(() =>
    expect(
      screen.getByRole('textbox', { name: 'Message' }),
    ).not.toHaveAttribute('aria-readonly'),
  )
  await user.click(screen.getByRole('textbox', { name: 'Message' }))
  await user.keyboard('Hi there')
}

// Goal, then a list, landing on the write step.
const pickAudience = async (
  user: ReturnType<typeof userEvent.setup>,
  goal = 'Introduce myself to voters',
) => {
  await user.click(screen.getByText(goal))
  await pickList(user)
  await screen.findByText(/people with an email address/)
  await user.click(screen.getByRole('button', { name: /^Continue/ }))
  await screen.findByRole('heading', {
    level: 3,
    name: 'What do you want to say?',
  })
}

// Write the letter, then Next through the look step, which saves.
const writeAndLook = async (user: ReturnType<typeof userEvent.setup>) => {
  await writeLetter(user)
  await user.click(screen.getByRole('button', { name: /^Continue/ }))
  await screen.findByRole('heading', { level: 3, name: 'How should it look?' })
  await user.click(screen.getByRole('button', { name: /^Continue/ }))
}

const toReview = async (user: ReturnType<typeof userEvent.setup>) => {
  await pickAudience(user)
  await writeAndLook(user)
  await screen.findByRole('heading', {
    level: 3,
    name: 'When should it go out?',
  })
  await user.click(screen.getByRole('button', { name: /^Continue/ }))
  await screen.findByRole('heading', { level: 3, name: 'Ready to send?' })
}

// Typing into the message field scrolls to the cursor, which jsdom cannot
// measure.
beforeAll(() => {
  Object.defineProperty(Range.prototype, 'getClientRects', {
    configurable: true,
    value: () => [],
  })
  Object.defineProperty(Range.prototype, 'getBoundingClientRect', {
    configurable: true,
    value: () => new DOMRect(),
  })
})

describe('EmailFlow', () => {
  afterEach(() => vi.restoreAllMocks())

  it('goes goal, audience, write, then look, with the button on the look step', async () => {
    const saves = mockApi()
    const user = userEvent.setup()
    render(<EmailFlow open onClose={vi.fn()} />)

    expect(
      screen.getByRole('heading', {
        level: 3,
        name: 'What do you want to do?',
      }),
    ).toBeInTheDocument()
    await pickAudience(user)
    expect(saves).toHaveLength(0)

    expect(await screen.findByLabelText('Subject')).toBeInTheDocument()
    expect(screen.getByTestId('email-ai-draft')).toBeInTheDocument()
    expect(screen.getByRole('textbox', { name: 'Message' })).toBeInTheDocument()
    expect(screen.getByTestId('email-photo')).toBeInTheDocument()
    expect(screen.queryByTestId('email-button')).toBeNull()

    await writeLetter(user)
    await user.click(screen.getByRole('button', { name: /^Continue/ }))
    expect(
      await screen.findByRole('heading', {
        level: 3,
        name: 'How should it look?',
      }),
    ).toBeInTheDocument()
    expect(screen.getByTestId('email-button')).toBeInTheDocument()
    expect(screen.getByRole('radio', { name: 'Personal letter' })).toBeChecked()
    expect(screen.queryByLabelText('Subject')).toBeNull()
  })

  it('sends on payment when the time is left at as soon as it is paid', async () => {
    const saves = mockApi()
    const user = userEvent.setup()
    render(<EmailFlow open onClose={vi.fn()} />)

    await pickAudience(user)
    await writeAndLook(user)
    await screen.findByRole('heading', {
      level: 3,
      name: 'When should it go out?',
    })
    expect(screen.getByLabelText('Send date')).toHaveTextContent(
      new Date().toLocaleDateString('en-US', {
        weekday: 'short',
        month: 'short',
        day: 'numeric',
        year: 'numeric',
      }),
    )
    expect(
      screen.getByRole('combobox', { name: 'Send time' }),
    ).toHaveTextContent("As soon as it's paid")
    await user.click(screen.getByRole('button', { name: /^Continue/ }))
    await screen.findByRole('heading', { level: 3, name: 'Ready to send?' })

    expect(saves).toHaveLength(2)
    expect(saves[1]).not.toHaveProperty('date')
    expect(screen.getByText("As soon as it's paid")).toBeInTheDocument()
  })

  it('asks for a time after a later day is picked, then schedules it', async () => {
    const saves = mockApi()
    const user = userEvent.setup()
    render(<EmailFlow open onClose={vi.fn()} />)

    await pickAudience(user)
    await writeAndLook(user)
    await screen.findByRole('heading', {
      level: 3,
      name: 'When should it go out?',
    })
    const today = new Date()
    const tomorrow = new Date(today)
    tomorrow.setDate(tomorrow.getDate() + 1)
    await user.click(screen.getByLabelText('Send date'))
    if (tomorrow.getMonth() !== today.getMonth()) {
      await user.click(screen.getByRole('button', { name: /next month/i }))
    }
    await user.click(
      screen.getByRole('button', { name: format(tomorrow, 'PPPP') }),
    )

    const timeTrigger = screen.getByRole('combobox', { name: 'Send time' })
    expect(timeTrigger).toHaveTextContent('Select time')
    await user.click(screen.getByRole('button', { name: /^Continue/ }))
    expect(await screen.findByText('Pick a time.')).toBeInTheDocument()
    expect(saves).toHaveLength(1)

    await user.click(timeTrigger)
    expect(
      screen.queryByRole('option', { name: "As soon as it's paid" }),
    ).toBeNull()
    expect(screen.getByRole('option', { name: '12:00 AM' })).toBeInTheDocument()
    await user.click(screen.getByRole('option', { name: '9:00 AM' }))
    await user.click(screen.getByRole('button', { name: /^Continue/ }))
    await screen.findByRole('heading', { level: 3, name: 'Ready to send?' })

    expect(saves).toHaveLength(2)
    expect(saves[1]).toHaveProperty(
      'date',
      new Date(
        tomorrow.getFullYear(),
        tomorrow.getMonth(),
        tomorrow.getDate(),
        9,
      ).toISOString(),
    )
    expect(screen.queryByText("As soon as it's paid")).toBeNull()
    expect(
      screen.getByText(
        new Date(
          tomorrow.getFullYear(),
          tomorrow.getMonth(),
          tomorrow.getDate(),
          9,
        ).toLocaleString('en-US', {
          weekday: 'short',
          month: 'short',
          day: 'numeric',
          hour: 'numeric',
          minute: '2-digit',
          timeZoneName: 'short',
        }),
      ),
    ).toBeInTheDocument()
  })

  it('keeps a saved send time when Exit leaves the picker without one', async () => {
    const saves = mockApi()
    const onClose = vi.fn()
    const user = userEvent.setup()
    render(<EmailFlow open onClose={onClose} />)

    await pickAudience(user)
    await writeAndLook(user)
    await screen.findByRole('heading', {
      level: 3,
      name: 'When should it go out?',
    })
    const tomorrow = new Date()
    tomorrow.setDate(tomorrow.getDate() + 1)
    await user.click(screen.getByLabelText('Send date'))
    if (tomorrow.getMonth() !== new Date().getMonth()) {
      await user.click(screen.getByRole('button', { name: /next month/i }))
    }
    await user.click(
      screen.getByRole('button', { name: format(tomorrow, 'PPPP') }),
    )
    const timeTrigger = screen.getByRole('combobox', { name: 'Send time' })
    await user.click(timeTrigger)
    await user.click(screen.getByRole('option', { name: '9:00 AM' }))
    await user.click(screen.getByRole('button', { name: /^Continue/ }))
    await screen.findByRole('heading', { level: 3, name: 'Ready to send?' })
    const saved = saves.at(-1)
    expect(saved).toHaveProperty('date')

    await user.click(screen.getByRole('button', { name: 'Back' }))
    await user.click(await screen.findByRole('combobox', { name: 'Send time' }))
    await user.click(screen.getByRole('option', { name: 'Custom time…' }))
    await user.click(screen.getByRole('button', { name: /Exit/ }))

    await waitFor(() => expect(onClose).toHaveBeenCalled())
    expect(saves.at(-1)).toHaveProperty(
      'date',
      (saved as { date: string }).date,
    )
  })

  it('keeps the email across Back and Next between write and look', async () => {
    mockApi()
    const user = userEvent.setup()
    render(<EmailFlow open onClose={vi.fn()} />)

    await pickAudience(user)
    await writeLetter(user)
    await user.click(screen.getByRole('button', { name: /^Continue/ }))
    await screen.findByRole('heading', {
      level: 3,
      name: 'How should it look?',
    })
    await user.click(screen.getByRole('radio', { name: 'Long update' }))
    await user.click(screen.getByRole('button', { name: 'Back' }))

    expect(await screen.findByLabelText('Subject')).toHaveValue('Hello')
    expect(screen.getByRole('textbox', { name: 'Message' })).toHaveTextContent(
      'Hi there',
    )
    expect(screen.getByLabelText('Headline')).toBeInTheDocument()
  })

  it('saves a short email with no title, no button and a long message', async () => {
    const saves = mockApi()
    const user = userEvent.setup({ delay: null })
    render(<EmailFlow open onClose={vi.fn()} />)

    await pickAudience(user)
    await user.type(await screen.findByLabelText('Subject'), 'Hello')
    await waitFor(() =>
      expect(
        screen.getByRole('textbox', { name: 'Message' }),
      ).not.toHaveAttribute('aria-readonly'),
    )
    await user.click(screen.getByRole('textbox', { name: 'Message' }))
    await user.keyboard(
      `${'a'.repeat(300)}{Enter}{Enter}${'b'.repeat(301)}{Enter}{Enter}c`,
    )
    await user.click(screen.getByRole('button', { name: /^Continue/ }))
    await screen.findByRole('heading', {
      level: 3,
      name: 'How should it look?',
    })
    expect(saves).toHaveLength(1)
    await user.click(screen.getByRole('radio', { name: 'Short' }))

    expect(
      screen.getByRole('heading', { level: 4, name: 'Button' }),
    ).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: /^Continue/ }))
    await waitFor(() => expect(saves).toHaveLength(2))
  })

  it('saves the write step when it is left', async () => {
    const saves = mockApi()
    const user = userEvent.setup()
    render(<EmailFlow open onClose={vi.fn()} />)

    await pickAudience(user)
    await writeLetter(user)
    expect(saves).toHaveLength(0)
    await user.click(screen.getByRole('button', { name: /^Continue/ }))

    await waitFor(() => expect(saves).toHaveLength(1))
    expect(saves[0]).toMatchObject({ content: { subject: 'Hello' } })
  })

  it('asks before discarding an email that was never saved', async () => {
    const saves = mockApi()
    const onClose = vi.fn()
    const user = userEvent.setup()
    render(<EmailFlow open onClose={onClose} />)

    await pickAudience(user)
    await writeLetter(user)
    await user.click(screen.getByRole('button', { name: /Exit/ }))

    expect(await screen.findByText('Discard changes?')).toBeInTheDocument()
    expect(onClose).not.toHaveBeenCalled()
    expect(saves).toHaveLength(0)
  })

  it('saves an edit to a saved draft on Exit, without asking', async () => {
    const saves = mockApi()
    const onClose = vi.fn()
    const user = userEvent.setup()
    render(
      <>
        <Toaster />
        <EmailFlow open onClose={onClose} />
      </>,
    )

    await pickAudience(user)
    await writeAndLook(user)
    await screen.findByRole('heading', {
      level: 3,
      name: 'When should it go out?',
    })
    await user.click(screen.getByRole('button', { name: 'Back' }))
    await user.click(screen.getByRole('button', { name: 'Back' }))
    await user.type(await screen.findByLabelText('Subject'), ' again')
    const before = saves.length
    await user.click(screen.getByRole('button', { name: /Exit/ }))

    await waitFor(() => expect(onClose).toHaveBeenCalled())
    expect(screen.queryByText('Discard changes?')).toBeNull()
    expect(saves).toHaveLength(before + 1)
    expect(saves.at(-1)).toMatchObject({
      content: { subject: 'Hello again' },
    })
    expect(await screen.findByText('Draft saved')).toBeInTheDocument()
  })

  it('saves an edit to a saved draft when the page is left', async () => {
    const saves = mockApi()
    const user = userEvent.setup()
    const { unmount } = render(<EmailFlow open onClose={vi.fn()} />)

    await pickAudience(user)
    await writeLetter(user)
    await user.click(screen.getByRole('button', { name: /^Continue/ }))
    await screen.findByRole('heading', {
      level: 3,
      name: 'How should it look?',
    })
    await waitFor(() => expect(saves).toHaveLength(1))
    await user.click(screen.getByRole('radio', { name: 'Long update' }))
    unmount()

    await waitFor(() => expect(saves).toHaveLength(2))
  })

  it('saves one at a time, so a save on leaving never lands after a later one', async () => {
    const saves = mockApi()
    const onClose = vi.fn()
    const user = userEvent.setup()
    render(<EmailFlow open onClose={onClose} />)

    await pickAudience(user)
    await writeLetter(user)
    await user.click(screen.getByRole('button', { name: /^Continue/ }))
    await screen.findByRole('heading', {
      level: 3,
      name: 'How should it look?',
    })
    await waitFor(() => expect(saves).toHaveLength(1))
    let release: (() => void) | null = null
    api.mock('POST /v1/outreach/email', async ({ body }) => {
      saves.push(body)
      await new Promise<void>((resolve) => {
        release = resolve
      })
      return { status: 200, data: { ...draft } }
    })
    await user.click(screen.getByRole('radio', { name: 'Long update' }))
    const visibility = vi
      .spyOn(document, 'visibilityState', 'get')
      .mockReturnValue('hidden')
    act(() => {
      document.dispatchEvent(new Event('visibilitychange'))
    })
    visibility.mockRestore()
    await waitFor(() => expect(saves).toHaveLength(2))
    await user.click(screen.getByRole('radio', { name: 'Short' }))
    await user.click(screen.getByRole('button', { name: /Exit/ }))
    await new Promise((resolve) => setTimeout(resolve, 50))

    expect(saves).toHaveLength(2)
    act(() => release?.())
    await waitFor(() => expect(saves).toHaveLength(3))
    act(() => release?.())
    await waitFor(() => expect(onClose).toHaveBeenCalled())
  })

  it('closes a saved, unchanged draft without asking', async () => {
    mockApi()
    const onClose = vi.fn()
    const user = userEvent.setup()
    render(
      <>
        <Toaster />
        <EmailFlow open onClose={onClose} />
      </>,
    )

    await pickAudience(user)
    await writeAndLook(user)
    await screen.findByRole('heading', {
      level: 3,
      name: 'When should it go out?',
    })
    await user.click(screen.getByRole('button', { name: /Exit/ }))

    expect(onClose).toHaveBeenCalled()
    expect(screen.queryByText('Discard changes?')).toBeNull()
    expect(await screen.findByText('Draft saved')).toBeInTheDocument()
  })

  it('keeps Continue on the look step and shows what an added button needs', async () => {
    const saves = mockApi()
    const user = userEvent.setup()
    render(<EmailFlow open onClose={vi.fn()} />)

    await pickAudience(user)
    await writeLetter(user)
    await user.click(screen.getByRole('button', { name: /^Continue/ }))
    await screen.findByRole('heading', {
      level: 3,
      name: 'How should it look?',
    })

    await user.click(screen.getByRole('button', { name: 'Add a button' }))
    await user.type(screen.getByLabelText('Text'), 'Sign up')
    expect(screen.getByTestId('email-link-prompt')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /^Continue/ })).toBeEnabled()
    await user.click(screen.getByRole('button', { name: /^Continue/ }))
    expect(saves).toHaveLength(1)
    expect(screen.queryByTestId('email-link-prompt')).toBeNull()
    expect(screen.getByTestId('email-button')).toHaveTextContent(
      'Add the link this button opens.',
    )

    await user.clear(screen.getByLabelText('Text'))
    await user.click(screen.getByRole('button', { name: /^Continue/ }))
    expect(saves).toHaveLength(1)
    expect(screen.getByTestId('email-button')).toHaveTextContent(
      'Add the button text.',
    )
    await user.type(screen.getByLabelText('Text'), 'Sign up')

    await user.type(screen.getByLabelText('Link'), 'example.org')
    expect(screen.getByTestId('email-button')).toHaveTextContent(/https:\/\//)

    await user.clear(screen.getByLabelText('Link'))
    await user.type(screen.getByLabelText('Link'), 'https://example.org')
    await user.click(screen.getByRole('button', { name: /^Continue/ }))
    await waitFor(() => expect(saves).toHaveLength(2))
  })

  it('saves once a half-filled button is removed', async () => {
    const saves = mockApi()
    const user = userEvent.setup()
    render(<EmailFlow open onClose={vi.fn()} />)

    await pickAudience(user)
    await writeLetter(user)
    await user.click(screen.getByRole('button', { name: /^Continue/ }))
    await screen.findByRole('heading', {
      level: 3,
      name: 'How should it look?',
    })
    await user.click(screen.getByRole('button', { name: 'Add a button' }))
    await user.type(screen.getByLabelText('Text'), 'Sign up')
    await user.click(screen.getByRole('button', { name: /^Continue/ }))
    expect(saves).toHaveLength(1)

    await user.click(screen.getByRole('button', { name: 'Remove' }))
    expect(screen.queryByLabelText('Text')).toBeNull()
    await user.click(screen.getByRole('button', { name: /^Continue/ }))
    // Nothing changed since the write step saved it.
    await screen.findByRole('heading', {
      level: 3,
      name: 'When should it go out?',
    })
    expect(saves).toHaveLength(1)
  })

  it('holds the write step until the subject and message are written', async () => {
    mockApi()
    const user = userEvent.setup()
    render(<EmailFlow open onClose={vi.fn()} />)

    await pickAudience(user)
    await user.click(screen.getByRole('button', { name: /^Continue/ }))

    expect(await screen.findByText('Add a subject line.')).toBeInTheDocument()
    expect(
      screen.queryByRole('heading', { level: 3, name: 'How should it look?' }),
    ).toBeNull()
  })

  it('drafts with AI, redrafts on a tone pick, and fills the fields', async () => {
    mockApi()
    const requests: unknown[] = []
    api.mock('POST /v1/outreach/email/draft', ({ body }) => {
      requests.push(body)
      return {
        status: 200,
        data: {
          subject: 'Meet your neighbor',
          headline: null,
          body: 'Hi {{first_name}}, I am running.',
          buttonLabel: null,
          content: {
            layout: 'personal_letter',
            theme: 'cream_and_forest',
            subject: 'Meet your neighbor',
            blocks: [
              { type: 'paragraph', text: 'Hi {{first_name}}, I am running.' },
            ],
          },
        },
      }
    })
    const user = userEvent.setup()
    render(<EmailFlow open onClose={vi.fn()} />)

    await pickAudience(user)
    await waitFor(() =>
      expect(screen.getByLabelText('Subject')).toHaveValue(
        'Meet your neighbor',
      ),
    )
    expect(requests).toHaveLength(1)
    // A tone pick redrafts right away, as in the other channels.
    await user.click(screen.getByText('Urgent'))
    await waitFor(() => expect(requests).toHaveLength(2))
    expect(requests[1]).toEqual({
      goal: 'Introduce myself to voters',
      tone: 'urgent',
      layout: 'personal_letter',
      theme: 'neutral',
    })

    await user.click(screen.getByRole('button', { name: 'Improve with AI' }))
    await waitFor(() => expect(requests).toHaveLength(3))
    expect(requests[2]).toMatchObject({
      currentDraft: {
        subject: 'Meet your neighbor',
        headline: null,
        body: 'Hi {{first_name}}, I am running.',
      },
    })
  })

  it('says the AI draft failed and offers to try again', async () => {
    mockApi()
    api.mock('POST /v1/outreach/email/draft', {
      status: 502,
      data: { message: 'We could not draft that. Try again.' },
    })
    const user = userEvent.setup()
    render(<EmailFlow open onClose={vi.fn()} />)

    await pickAudience(user)

    expect(
      await screen.findByText(
        "We couldn't draft your email just now. Try again, or write your own below.",
      ),
    ).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Try again' })).toBeEnabled()
  })

  it('uploads the image to the presigned URL and saves the public URL', async () => {
    const saves = mockApi()
    const publicUrl = 'https://assets.example.com/email-images/org/abc.png'
    api.mock('POST /v1/outreach/email/images/presign', {
      status: 200,
      data: {
        url: 'https://s3.example.com/bucket',
        fields: {
          key: 'email-images/org/abc.png',
          'Content-Type': 'image/png',
        },
        publicUrl,
        expiresIn: 600,
      },
    })
    const posted: FormData[] = []
    const realFetch = globalThis.fetch
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      if (String(input) === 'https://s3.example.com/bucket') {
        posted.push(init?.body as FormData)
        return new Response(null, { status: 204 })
      }
      return realFetch(input, init)
    })
    const user = userEvent.setup()
    render(<EmailFlow open onClose={vi.fn()} />)

    await pickAudience(user)
    await user.upload(
      screen.getByLabelText('Photo (optional)'),
      new File(['x'], 'logo.png', { type: 'image/png' }),
    )
    await screen.findByAltText('Photo preview')
    expect([...posted[0]!.keys()]).toEqual(['key', 'Content-Type', 'file'])

    await writeAndLook(user)
    await waitFor(() => expect(saves).toHaveLength(1))
    expect(saves[0]).toMatchObject({
      content: {
        blocks: [
          { type: 'image', url: publicUrl, alt: '' },
          { type: 'paragraph', text: 'Hi there' },
        ],
      },
    })
  })

  it('picks a list, says only imported people with email count, and saves it', async () => {
    const saves = mockApi()
    const user = userEvent.setup()
    render(<EmailFlow open onClose={vi.fn()} />)

    await user.click(screen.getByText('Introduce myself to voters'))
    expect(
      await screen.findByText(
        /Only people you imported with an email address can get email\./,
      ),
    ).toBeInTheDocument()
    // Import is off here, so nothing offers an upload.
    expect(
      screen.queryByRole('button', { name: 'Import contacts' }),
    ).not.toBeInTheDocument()
    await pickList(user)
    expect(
      await screen.findByText('4,800 people with an email address'),
    ).toBeInTheDocument()
    expect(
      screen.getByText(/This send can reach up to 1,000 people/),
    ).toBeInTheDocument()
    expect(screen.getByText('1,000 of 4,800')).toBeInTheDocument()
    expect(screen.queryByRole('checkbox')).not.toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: /^Continue/ }))
    await screen.findByRole('heading', {
      level: 3,
      name: 'What do you want to say?',
    })
    expect(saves).toHaveLength(0)

    await writeAndLook(user)
    await waitFor(() => expect(saves).toHaveLength(1))
    expect(saves[0]).toEqual({
      goal: 'Introduce myself to voters',
      content: {
        layout: 'personal_letter',
        theme: 'neutral',
        subject: 'Hello',
        blocks: [{ type: 'paragraph', text: 'Hi there' }],
      },
      voterFileFilterId: 1,
    })
    expect(
      await screen.findByRole('heading', {
        level: 3,
        name: 'When should it go out?',
      }),
    ).toBeInTheDocument()
  })

  it('says so and stops when no one in the list has an email address', async () => {
    mockApi()
    mockLists(0)
    const user = userEvent.setup()
    render(<EmailFlow open onClose={vi.fn()} />)

    await user.click(screen.getByText('Introduce myself to voters'))
    await pickList(user)

    expect(
      await screen.findByText(
        'No one in this list has an email address yet. Pick another list to keep going.',
      ),
    ).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /^Continue/ })).toBeDisabled()
  })

  it('counts imported new contacts in one plain email count', async () => {
    mockApi()
    mockLists(10, 10)
    const user = userEvent.setup()
    render(<EmailFlow open onClose={vi.fn()} />)

    await user.click(screen.getByText('Introduce myself to voters'))
    await pickList(user)

    expect(
      await screen.findByText('10 people with an email address'),
    ).toBeInTheDocument()
    expect(screen.queryByText(/new contacts/)).not.toBeInTheDocument()
  })

  it('reaches review with the reply-to line and the price', async () => {
    mockApi()
    const user = userEvent.setup()
    render(<EmailFlow open onClose={vi.fn()} />)

    await toReview(user)
    expect(
      await screen.findByText(/Replies go to renee@example.com/),
    ).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Change' })).toBeInTheDocument()
    expect(await screen.findByTestId('email-reach')).toHaveTextContent(
      '1,000 of 4,800',
    )
    expect(screen.getByTestId('email-price')).toHaveTextContent('Up to $10.00')
    expect(screen.getByTestId('email-summary')).not.toHaveTextContent('Subject')
    expect(screen.getByTestId('email-preview-subject')).toHaveTextContent(
      'Subject: Hello',
    )
    expect(
      screen
        .getByTestId('email-reach')
        .compareDocumentPosition(screen.getByTestId('email-preview')),
    ).toBe(Node.DOCUMENT_POSITION_FOLLOWING)
    await user.click(
      screen.getByRole('button', { name: 'Continue to payment' }),
    )
    expect(
      await screen.findByRole('heading', {
        level: 3,
        name: 'How do you want to pay?',
      }),
    ).toBeInTheDocument()
  })

  it('sends a test email for the saved draft from the review step', async () => {
    mockApi()
    api.mock('POST /v1/outreach/email/:id/test', {
      status: 200,
      data: { sentTo: 'renee@example.com' },
    })
    const user = userEvent.setup()
    render(<EmailFlow open onClose={vi.fn()} />)

    await toReview(user)

    await user.click(screen.getByRole('button', { name: 'Send me a test' }))
    expect(
      await screen.findByText('Test sent to renee@example.com.'),
    ).toBeInTheDocument()
  })

  it('takes a refused test send back to the field it names', async () => {
    mockApi()
    api.mock('POST /v1/outreach/email/:id/test', {
      status: 400,
      data: {
        message:
          'Finish the email before sending it. Block 1: Keep this to one line',
      },
    })
    const user = userEvent.setup()
    render(<EmailFlow open onClose={vi.fn()} />)

    await toReview(user)
    await user.click(screen.getByRole('button', { name: 'Send me a test' }))
    await user.click(
      await screen.findByRole('button', { name: 'Fix the email' }),
    )

    expect(
      await screen.findByText('Keep this to one line.'),
    ).toBeInTheDocument()
    expect(screen.getByRole('textbox', { name: 'Message' })).toHaveAttribute(
      'aria-invalid',
      'true',
    )
  })

  it('sends the Serve surface through the office-scoped routes with constituent copy', async () => {
    api.mock('GET /v1/outreach/serve/email/sender', {
      status: 200,
      data: sender,
    })
    const saves: unknown[] = []
    api.mock('POST /v1/outreach/serve/email', ({ body }) => {
      saves.push(body)
      return { status: 200, data: draft }
    })
    api.mock('POST /v1/outreach/serve/email/draft', {
      status: 502,
      data: { message: 'We could not draft that. Try again.' },
    })
    mockLists(40)
    api.mock('GET /v1/elected-office/current', {
      status: 200,
      data: {
        id: 'eo-1',
        swornInDate: null,
        electedDate: null,
        termStartDate: null,
        termEndDate: null,
        termLengthDays: null,
        isActive: true,
        party: null,
        pledgedAt: null,
        onboardingCompletedAt: null,
        selfReported: true,
        onboardingStep: null,
        campaignId: null,
      },
    })
    api.mock('POST /v1/outreach/serve/email/audience-counts', {
      status: 200,
      data: { anyoneWithEmail: true, everyone: 55, lists: [], uploads: [] },
    })
    const user = userEvent.setup()
    render(<EmailFlow open onClose={vi.fn()} surface={SERVE_EMAIL_SURFACE} />)

    await user.click(screen.getByText('Introduce myself to constituents'))

    expect(
      await screen.findByText(
        /Only people you imported with an email address can get email\./,
      ),
    ).toBeInTheDocument()
    expect(await screen.findByText('Everyone with an email')).toBeVisible()
    expect(
      await screen.findByText('55 people with an email address'),
    ).toBeVisible()
    await pickList(user)
    expect(
      await screen.findByText('40 people with an email address'),
    ).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: /^Continue/ }))
    await writeAndLook(user)
    await waitFor(() => expect(saves).toHaveLength(1))
    expect(saves[0]).toMatchObject({ voterFileFilterId: 1 })
    expect(saves[0]).not.toHaveProperty('consentConfirmed')
  })
})

// A reopened draft: every save replaces the whole draft, so anything the flow
// doesn't load back would be erased by the next save.
describe('EmailFlow reopening a draft', () => {
  afterEach(() => vi.restoreAllMocks())

  const tomorrowAt3 = () => {
    const d = new Date()
    d.setDate(d.getDate() + 1)
    d.setHours(15, 0, 0, 0)
    return d.toISOString()
  }
  const content = toContent({
    ...initialCompose(),
    layout: 'short_cta',
    theme: 'classic_blue',
    subject: 'Meet me Saturday',
    title: 'Town hall',
    message: 'Hi {{first_name}},\n\n## Where\n\nThe library, at noon.',
    photoUrl: 'https://cdn.example.com/a.png',
    buttonLabel: 'RSVP',
    buttonUrl: 'https://example.com/rsvp',
  })
  const fullDraft = (date: string | null, listId: number) => ({
    ...sendShape,
    id: 42,
    goal: 'Introduce myself to voters',
    date,
    voterFileFilterId: listId,
    content,
  })

  it('loads every step, opens on review, and saves back what it loaded', async () => {
    const saves = mockApi()
    const date = tomorrowAt3()
    const user = userEvent.setup()
    render(<EmailFlow open onClose={vi.fn()} draft={fullDraft(date, 1)} />)

    expect(
      await screen.findByRole('heading', { level: 3, name: 'Ready to send?' }),
    ).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Back' }))
    await screen.findByRole('heading', {
      level: 3,
      name: 'When should it go out?',
    })
    await user.click(screen.getByRole('button', { name: /^Continue/ }))
    await screen.findByRole('heading', { level: 3, name: 'Ready to send?' })

    await waitFor(() => expect(saves).toHaveLength(1))
    expect(saves[0]).toEqual({
      id: 42,
      goal: 'Introduce myself to voters',
      content,
      date,
      voterFileFilterId: 1,
    })
  })

  it('copies a send into a new draft on the audience step, with no id or date', async () => {
    const saves = mockApi()
    const user = userEvent.setup()
    render(
      <EmailFlow
        open
        onClose={vi.fn()}
        duplicateOf={{ ...fullDraft(tomorrowAt3(), 1), status: 'sent' }}
      />,
    )

    expect(
      await screen.findByRole('heading', {
        level: 3,
        name: WIN_EMAIL_SURFACE.audience.picker.pickerTitle,
      }),
    ).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: /^Continue/ }))
    await screen.findByRole('heading', {
      level: 3,
      name: 'What do you want to say?',
    })
    expect(screen.getByDisplayValue('Meet me Saturday')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: /^Continue/ }))
    await screen.findByRole('heading', {
      level: 3,
      name: 'How should it look?',
    })
    await user.click(screen.getByRole('button', { name: /^Continue/ }))

    await waitFor(() => expect(saves).toHaveLength(1))
    expect(saves[0]).toEqual({
      goal: 'Introduce myself to voters',
      content,
      voterFileFilterId: 1,
    })
  })

  it('shows a saved button on the look step', async () => {
    mockApi()
    const user = userEvent.setup()
    render(
      <EmailFlow open onClose={vi.fn()} draft={fullDraft(tomorrowAt3(), 1)} />,
    )

    await screen.findByRole('heading', { level: 3, name: 'Ready to send?' })
    await user.click(screen.getByRole('button', { name: 'Back' }))
    await screen.findByRole('heading', {
      level: 3,
      name: 'When should it go out?',
    })
    await user.click(screen.getByRole('button', { name: 'Back' }))
    await screen.findByRole('heading', {
      level: 3,
      name: 'How should it look?',
    })
    expect(screen.getByDisplayValue('RSVP')).toBeInTheDocument()
    expect(
      screen.getByDisplayValue('https://example.com/rsvp'),
    ).toBeInTheDocument()
  })

  it('closes an untouched draft whose list is gone without asking', async () => {
    mockApi()
    const onClose = vi.fn()
    const user = userEvent.setup()
    render(
      <EmailFlow open onClose={onClose} draft={fullDraft(tomorrowAt3(), 99)} />,
    )

    await screen.findByText(PICKER)
    await user.click(screen.getByRole('button', { name: /Exit/ }))

    expect(onClose).toHaveBeenCalled()
    expect(screen.queryByText('Discard changes?')).toBeNull()
  })

  it('opens on the audience step when the list is gone', async () => {
    mockApi()
    render(
      <EmailFlow open onClose={vi.fn()} draft={fullDraft(tomorrowAt3(), 99)} />,
    )

    expect(await screen.findByText(PICKER)).toBeInTheDocument()
    expect(
      screen.queryByRole('heading', { level: 3, name: 'Ready to send?' }),
    ).not.toBeInTheDocument()
  })

  it('opens on the schedule step, sending once paid, when the time has passed', async () => {
    const saves = mockApi()
    const user = userEvent.setup()
    render(
      <EmailFlow
        open
        onClose={vi.fn()}
        draft={fullDraft('2020-01-01T15:00:00.000Z', 1)}
      />,
    )

    expect(
      await screen.findByRole('heading', {
        level: 3,
        name: 'When should it go out?',
      }),
    ).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: /^Continue/ }))
    await waitFor(() => expect(saves).toHaveLength(1))
    expect(saves[0]).not.toHaveProperty('date')
  })
})

describe('EmailFlow everyone with an email', () => {
  afterEach(() => vi.restoreAllMocks())

  it('is the audience until a list is picked, and saves as the whole list', async () => {
    const saves = mockApi()
    const counted = mockEveryone(40)
    let lists: SegmentResponse[] = [RENTERS]
    api.mock('GET /v1/voters/voter-file/filters', () => ({
      status: 200,
      data: lists,
    }))
    const created: unknown[] = []
    api.mock('POST /v1/voters/voter-file/filter', ({ body }) => {
      created.push(body)
      lists = [...lists, { id: 2, name: 'All voters' }]
      return { status: 200, data: { id: 2, name: 'All voters' } }
    })
    const user = userEvent.setup()
    render(<EmailFlow open onClose={vi.fn()} />)

    await user.click(screen.getByText('Introduce myself to voters'))
    expect(await screen.findByText('Everyone with an email')).toBeVisible()
    expect(
      await screen.findByText('40 people with an email address'),
    ).toBeVisible()
    expect(created).toHaveLength(0)
    expect(counted).toEqual(
      expect.arrayContaining([
        { everyone: false, listIds: [] },
        { everyone: true, listIds: [] },
      ]),
    )
    expect(counted).toHaveLength(2)

    await user.click(screen.getByRole('button', { name: 'Continue (40)' }))
    await screen.findByRole('heading', {
      level: 3,
      name: 'What do you want to say?',
    })
    expect(created).toEqual([{ name: 'All voters' }])

    await writeAndLook(user)
    await waitFor(() => expect(saves).toHaveLength(1))
    expect(saves[0]).toMatchObject({ voterFileFilterId: 2 })

    await screen.findByRole('heading', {
      level: 3,
      name: 'When should it go out?',
    })
    await user.click(screen.getByRole('button', { name: /^Continue/ }))
    await screen.findByRole('heading', { level: 3, name: 'Ready to send?' })
    expect(screen.getByText('Everyone with an email')).toBeInTheDocument()
    expect(screen.queryByText('All voters')).not.toBeInTheDocument()
  })

  it('counts every saved list in one request once the picker opens', async () => {
    mockApi()
    const counted = mockEveryone(40)
    const user = userEvent.setup()
    render(<EmailFlow open onClose={vi.fn()} />)

    await user.click(screen.getByText('Introduce myself to voters'))
    await user.click(await screen.findByText('Everyone with an email'))

    expect(
      await screen.findByText('3 people with an email address'),
    ).toBeVisible()
    expect(counted).toContainEqual({ everyone: false, listIds: [1] })

    await user.click(screen.getByText('Renters in 98103'))
    expect(
      await screen.findByText('4,800 people with an email address'),
    ).toBeVisible()
    expect(
      screen.getByRole('button', { name: 'Continue (4,800)' }),
    ).toBeEnabled()
  })

  it('says so when no one has an email address', async () => {
    mockApi()
    mockEveryone(0)
    const user = userEvent.setup()
    render(<EmailFlow open onClose={vi.fn()} />)

    await user.click(screen.getByText('Introduce myself to voters'))
    expect(
      await screen.findByText(
        'None of your contacts has an email address yet. Import some to send an email.',
      ),
    ).toBeVisible()
    expect(screen.getByRole('button', { name: /^Continue/ })).toBeDisabled()
  })
})

// Continue on the default audience waits on whether anyone has an email,
// never on the warehouse count.
describe('EmailFlow continuing with everyone with an email', () => {
  afterEach(() => vi.restoreAllMocks())

  const mockCounts = (
    anyoneWithEmail: Promise<boolean>,
    everyone: Promise<number | null | 'error'>,
  ) => {
    api.mock('GET /v1/elected-office/current', {
      status: 404,
      data: { message: 'No elected office' },
    })
    api.mock('POST /v1/outreach/email/audience-counts', async ({ body }) => {
      const input = body as { everyone: boolean; listIds: number[] }
      if (!input.everyone) {
        return {
          status: 200,
          data: {
            anyoneWithEmail: await anyoneWithEmail,
            everyone: null,
            lists: [],
            uploads: [],
          },
        }
      }
      const count = await everyone
      if (count === 'error') {
        return { status: 504, data: { message: 'Timed out' } }
      }
      return {
        status: 200,
        data: {
          anyoneWithEmail: true,
          everyone: count,
          lists: [],
          uploads: [],
        },
      }
    })
  }

  const openAudience = async () => {
    const user = userEvent.setup()
    render(<EmailFlow open onClose={vi.fn()} />)
    await user.click(screen.getByText('Introduce myself to voters'))
    await screen.findByText('Everyone with an email')
    return user
  }

  it('stays off while the quick check loads, and opens while the count loads', async () => {
    mockApi()
    let answer: (value: boolean) => void = () => undefined
    mockCounts(
      new Promise((resolve) => {
        answer = resolve
      }),
      new Promise(() => undefined),
    )
    await openAudience()

    expect(screen.getByRole('button', { name: /^Continue/ })).toBeDisabled()
    answer(true)
    await waitFor(() =>
      expect(screen.getByRole('button', { name: /^Continue/ })).toBeEnabled(),
    )
    expect(
      screen.queryByTestId('email-audience-count-unavailable'),
    ).not.toBeInTheDocument()
  })

  it('says the count is unavailable and keeps Continue on when it fails', async () => {
    const saves = mockApi()
    mockCounts(Promise.resolve(true), Promise.resolve('error'))
    const created: unknown[] = []
    api.mock('POST /v1/voters/voter-file/filter', ({ body }) => {
      created.push(body)
      return { status: 200, data: { id: 2, name: 'All voters' } }
    })
    const user = await openAudience()

    expect(
      await screen.findByText(
        "The count isn't available right now. You can still continue.",
      ),
    ).toBeVisible()
    const cta = screen.getByRole('button', { name: 'Continue' })
    expect(cta).toBeEnabled()
    await user.click(cta)
    await screen.findByRole('heading', {
      level: 3,
      name: 'What do you want to say?',
    })
    expect(created).toEqual([{ name: 'All voters' }])
    expect(saves).toHaveLength(0)
  })

  it('treats a null count as unavailable too', async () => {
    mockApi()
    mockCounts(Promise.resolve(true), Promise.resolve(null))
    await openAudience()

    expect(
      await screen.findByTestId('email-audience-count-unavailable'),
    ).toBeVisible()
    expect(screen.getByRole('button', { name: 'Continue' })).toBeEnabled()
  })

  it('stays off when no one has an email, without waiting on the count', async () => {
    mockApi()
    mockCounts(Promise.resolve(false), new Promise(() => undefined))
    await openAudience()

    expect(
      await screen.findByText(
        'None of your contacts has an email address yet. Import some to send an email.',
      ),
    ).toBeVisible()
    expect(screen.getByRole('button', { name: /^Continue/ })).toBeDisabled()
  })

  it('keeps Continue on when the quick check fails too', async () => {
    mockApi()
    api.mock('GET /v1/elected-office/current', {
      status: 404,
      data: { message: 'No elected office' },
    })
    api.mock('POST /v1/outreach/email/audience-counts', {
      status: 500,
      data: { message: 'Server error' },
    })
    await openAudience()

    expect(
      await screen.findByTestId('email-audience-count-unavailable'),
    ).toBeVisible()
    expect(screen.getByRole('button', { name: 'Continue' })).toBeEnabled()
  })

  it('shows the count on Continue once it arrives', async () => {
    mockApi()
    mockCounts(Promise.resolve(true), Promise.resolve(1250))
    await openAudience()

    expect(
      await screen.findByRole('button', { name: 'Continue (1,250)' }),
    ).toBeEnabled()
  })
})

describe('EmailFlow list counts in the picker', () => {
  afterEach(() => vi.restoreAllMocks())

  it('counts the lists in picker order, first ten on their own', async () => {
    mockApi()
    // Saved lists in the order the picker shows them, unsorted by id.
    const lists = Array.from({ length: 40 }, (_, i) => ({
      id: 100 - i,
      name: `List ${100 - i}`,
      contactUploadIds: [`upload-${i}`, 'upload-extra'],
    }))
    api.mock('GET /v1/voters/voter-file/filters', {
      status: 200,
      data: lists,
    })
    api.mock('GET /v1/elected-office/current', {
      status: 404,
      data: { message: 'No elected office' },
    })
    const asked: number[][] = []
    let releaseRest: () => void = () => undefined
    const rest = new Promise<void>((resolve) => {
      releaseRest = resolve
    })
    api.mock('POST /v1/outreach/email/audience-counts', async ({ body }) => {
      const input = body as { everyone: boolean; listIds: number[] }
      if (input.listIds.length > 0) {
        asked.push(input.listIds)
        if (asked.length > 1) await rest
      }
      return {
        status: 200,
        data: {
          anyoneWithEmail: true,
          everyone: input.everyone ? 500 : null,
          lists: input.listIds.map((id) => ({ id, count: id })),
          uploads: [],
        },
      }
    })
    const user = userEvent.setup()
    render(<EmailFlow open onClose={vi.fn()} />)

    await user.click(screen.getByText('Introduce myself to voters'))
    await user.click(await screen.findByText('Everyone with an email'))

    // The first ten rows count before the later requests answer.
    expect(
      await screen.findByText('100 people with an email address'),
    ).toBeVisible()
    expect(screen.getByText('91 people with an email address')).toBeVisible()
    expect(
      screen.queryByText('90 people with an email address'),
    ).not.toBeInTheDocument()

    await waitFor(() => expect(asked).toHaveLength(3))
    const ids = lists.map((list) => list.id)
    expect(asked[0]).toEqual(ids.slice(0, 10))
    expect(asked.slice(1)).toEqual([ids.slice(10, 35), ids.slice(35)])

    releaseRest()
    expect(
      await screen.findByText('61 people with an email address'),
    ).toBeVisible()
  })
})

const makeUpload = (overrides: Partial<ContactUpload> = {}): ContactUpload => ({
  id: 'upload-1',
  createdAt: '2026-11-10T12:00:00.000Z',
  name: 'Volunteer sign-up',
  fileName: 'volunteers.csv',
  uploadedBy: { id: 1, name: 'Renee Wells' },
  status: 'processing',
  columnMapping: {
    firstName: 'First name',
    lastName: 'Last name',
    email: 'Email',
    cellPhone: null,
    landline: null,
    addressLine: null,
    city: null,
    zip: null,
  },
  rowCount: null,
  matchedCount: 0,
  newCount: 0,
  needsInputCount: 0,
  skippedCount: 0,
  invalidCount: 0,
  updatedCount: 0,
  unchangedCount: 0,
  completedAt: null,
  failureReason: null,
  failureKind: null,
  progress: { added: 1240, needsInput: 0 },
  ...overrides,
})

const VOLUNTEERS = new File(
  [
    'First name,Last name,Email\nMaria,Lopez,maria@example.com\nDana,Whitfield,dana@example.com\n',
  ],
  'volunteers.csv',
  { type: 'text/csv' },
)

// The import's presign, the PUT straight to S3 and the confirm, then the
// uploads list as `listed` says.
const mockImport = (listed: () => ContactUpload[]) => {
  const S3_PUT_URL = 'https://s3.example/put?sig=abc'
  const calls: string[] = []
  api.mock('POST /v1/contact-uploads/presign', () => {
    calls.push('presign')
    return {
      status: 200,
      data: {
        uploadId: 'upload-1',
        uploadUrl: S3_PUT_URL,
        expiresAt: '2026-11-10T12:15:00.000Z',
      },
    }
  })
  mswServer.use(
    http.put(S3_PUT_URL, () => {
      calls.push('put')
      return new HttpResponse(null, { status: 200 })
    }),
  )
  api.mock('POST /v1/contact-uploads/:id/uploaded', () => {
    calls.push('confirm')
    return { status: 200, data: makeUpload() }
  })
  api.mock('GET /v1/contact-uploads', () => ({
    status: 200,
    data: { uploads: listed() },
  }))
  return calls
}

const uploadVolunteers = async (user: ReturnType<typeof userEvent.setup>) => {
  await user.click(
    await screen.findByRole('button', { name: 'Import contacts' }),
  )
  expect(
    await screen.findByRole('heading', { name: 'Which file has your people?' }),
  ).toBeInTheDocument()
  await user.upload(screen.getByLabelText('Choose a file'), VOLUNTEERS)
  await screen.findByText('2 people found')
  await user.click(screen.getByRole('button', { name: 'Continue' }))
  await user.click(screen.getByRole('button', { name: 'Continue' }))
  await user.type(screen.getByLabelText('Import name'), 'Volunteer sign-up')
  await user.click(
    screen.getByLabelText(
      'These people agreed to hear from me, including by email. I am responsible for that.',
    ),
  )
  await user.click(screen.getByRole('button', { name: 'Import 2 people' }))
}

describe('EmailFlow uploading contacts', () => {
  beforeEach(() => {
    mockImportOn.on = true
  })
  afterEach(() => {
    mockImportOn.on = false
    vi.useRealTimers()
    vi.restoreAllMocks()
  })

  // The uploads list is re-read on a 3s interval while an upload is still
  // matching; a test waiting for that read sits out the interval, three real
  // seconds a case. Stepping the clock past it runs the same poll. Only the
  // timer functions are faked, so anything reading the date keeps the real
  // clock, and `shouldAdvanceTime` keeps timers ticking in real time for the
  // queries that are not under the clock's control. Enabled before render, or
  // the interval is scheduled with the real timers and the clock never sees
  // it.
  const stepPastUploadsPoll = () => act(() => vi.advanceTimersByTimeAsync(3100))

  const fakeTimers = () => {
    vi.useFakeTimers({
      shouldAdvanceTime: true,
      toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'],
    })
    return userEvent.setup({ advanceTimers: vi.advanceTimersByTime })
  }

  it('imports on a step of the flow, then goes straight to writing to that import', async () => {
    const saves = mockApi()
    let lists: SegmentResponse[] = [RENTERS]
    api.mock('GET /v1/voters/voter-file/filters', () => ({
      status: 200,
      data: lists,
    }))
    const created: unknown[] = []
    api.mock('POST /v1/voters/voter-file/filter', ({ body }) => {
      created.push(body)
      const list = {
        id: 2,
        name: 'Volunteer sign-up',
        contactUploadIds: ['upload-1'],
      }
      lists = [...lists, list]
      return { status: 200, data: list }
    })
    let uploads: ContactUpload[] = []
    const calls = mockImport(() => uploads)
    const user = userEvent.setup()
    render(<EmailFlow open onClose={vi.fn()} />)

    await user.click(screen.getByText('Introduce myself to voters'))
    uploads = [makeUpload()]
    await uploadVolunteers(user)

    expect(
      await screen.findByRole('heading', {
        level: 3,
        name: 'What do you want to say?',
      }),
    ).toBeInTheDocument()
    expect(calls).toEqual(['presign', 'put', 'confirm'])
    expect(created).toEqual([
      { name: 'Volunteer sign-up', contactUploadIds: ['upload-1'] },
    ])
    expect(await screen.findByTestId('email-import-status')).toHaveTextContent(
      'Adding your contacts… 1,240 so far.',
    )

    // Saved as soon as the file is up, with nothing written yet.
    expect(saves).toEqual([
      {
        goal: 'Introduce myself to voters',
        content: {
          layout: 'personal_letter',
          theme: 'neutral',
          subject: '',
          blocks: [],
        },
        voterFileFilterId: 2,
      },
    ])

    await writeAndLook(user)
    await waitFor(() => expect(saves).toHaveLength(2))
    expect(saves[1]).toMatchObject({ id: 11, voterFileFilterId: 2 })
  })

  it("reuses the import's list and puts it in place of a list picked before", async () => {
    const saves = mockApi()
    api.mock('GET /v1/voters/voter-file/filters', {
      status: 200,
      data: [
        RENTERS,
        { id: 5, name: 'Volunteers', contactUploadIds: ['upload-1'] },
      ],
    })
    const created: unknown[] = []
    api.mock('POST /v1/voters/voter-file/filter', ({ body }) => {
      created.push(body)
      return { status: 200, data: { id: 9, name: 'Volunteer sign-up' } }
    })
    mockImport(() => [makeUpload()])
    const user = userEvent.setup()
    render(<EmailFlow open onClose={vi.fn()} />)

    await user.click(screen.getByText('Introduce myself to voters'))
    await pickList(user)
    await uploadVolunteers(user)
    await screen.findByRole('heading', {
      level: 3,
      name: 'What do you want to say?',
    })
    await waitFor(() => expect(saves).toHaveLength(1))
    expect(saves[0]).toMatchObject({ voterFileFilterId: 5 })
    expect(created).toEqual([])

    await writeAndLook(user)
    await waitFor(() => expect(saves).toHaveLength(2))
    expect(saves[1]).toMatchObject({ id: 11, voterFileFilterId: 5 })
  })

  it('leaves without asking once the upload saved the draft', async () => {
    mockApi()
    api.mock('POST /v1/voters/voter-file/filter', {
      status: 200,
      data: { id: 2, name: 'Volunteer sign-up' },
    })
    mockImport(() => [makeUpload()])
    const onClose = vi.fn()
    const user = userEvent.setup()
    render(
      <>
        <Toaster />
        <EmailFlow open onClose={onClose} />
      </>,
    )

    await user.click(screen.getByText('Introduce myself to voters'))
    await pickList(user)
    await uploadVolunteers(user)
    await screen.findByRole('heading', {
      level: 3,
      name: 'What do you want to say?',
    })
    await user.click(screen.getByRole('button', { name: /Exit/ }))

    expect(onClose).toHaveBeenCalled()
    expect(screen.queryByText('Discard changes?')).toBeNull()
    expect(await screen.findByText('Draft saved')).toBeInTheDocument()
  })

  it('keeps the send time and goes back to Review after an import started from a letter Review', async () => {
    mockLetterOn.on = true
    try {
      const saves = mockApi()
      api.mock('POST /v1/voters/voter-file/filter', {
        status: 200,
        data: {
          id: 2,
          name: 'Volunteer sign-up',
          contactUploadIds: ['upload-1'],
        },
      })
      mockImport(() => [makeUpload()])
      const date = new Date()
      date.setDate(date.getDate() + 1)
      date.setHours(15, 0, 0, 0)
      const content = toContent({
        ...initialCompose(),
        layout: 'photo_letter',
        theme: 'teal',
        subject: 'Meet me Saturday',
        message: 'Hi there',
      })
      const user = userEvent.setup()
      render(
        <EmailFlow
          open
          onClose={vi.fn()}
          draft={{
            ...draft,
            id: 42,
            date: date.toISOString(),
            voterFileFilterId: 1,
            content,
          }}
        />,
      )

      await screen.findByRole('heading', { level: 3, name: 'Ready to send?' })
      await user.click(
        await screen.findByRole('button', {
          name: 'Change audience: Renters in 98103',
        }),
      )
      await uploadVolunteers(user)

      expect(
        await screen.findByRole('heading', {
          level: 3,
          name: 'Ready to send?',
        }),
      ).toBeInTheDocument()
      await waitFor(() => expect(saves).toHaveLength(1))
      expect(saves[0]).toEqual({
        id: 42,
        goal: 'Introduce myself to voters',
        content,
        date: date.toISOString(),
        voterFileFilterId: 2,
      })
    } finally {
      mockLetterOn.on = false
    }
  })

  it('goes back to the audience from the file step', async () => {
    mockApi()
    mockImport(() => [])
    const user = userEvent.setup()
    render(<EmailFlow open onClose={vi.fn()} />)

    await user.click(screen.getByText('Introduce myself to voters'))
    await user.click(
      await screen.findByRole('button', { name: 'Import contacts' }),
    )
    await screen.findByRole('heading', { name: 'Which file has your people?' })
    await user.click(screen.getByRole('button', { name: 'Back' }))

    expect(
      await screen.findByRole('heading', {
        level: 3,
        name: 'Who do you want to reach?',
      }),
    ).toBeInTheDocument()
  })

  it('says how many need review, while matching and once it is done', async () => {
    mockApi()
    let uploads = [makeUpload({ progress: { added: 1210, needsInput: 30 } })]
    mockImport(() => uploads)
    const user = fakeTimers()
    render(<EmailFlow open onClose={vi.fn()} />)

    await user.click(screen.getByText('Introduce myself to voters'))
    await uploadVolunteers(user)
    expect(await screen.findByTestId('email-import-status')).toHaveTextContent(
      "Adding your contacts… 1,210 so far. 30 need your review and aren't in this email yet.",
    )
    expect(
      screen.getByRole('link', { name: '30 need your review' }),
    ).toHaveAttribute('href', '/dashboard/contacts/uploads/upload-1')

    uploads = [
      makeUpload({
        status: 'needs_input',
        matchedCount: 900,
        newCount: 310,
        needsInputCount: 30,
        progress: null,
      }),
    ]
    await stepPastUploadsPoll()
    expect(screen.getByTestId('email-import-status')).toHaveTextContent(
      "1,210 contacts added. 30 need your review and aren't in this email yet.",
    )
  })

  it('says the import did not finish, and links to it, once gp-api finds its job gone', async () => {
    mockApi()
    let uploads = [makeUpload()]
    mockImport(() => uploads)
    const user = fakeTimers()
    render(<EmailFlow open onClose={vi.fn()} />)

    await user.click(screen.getByText('Introduce myself to voters'))
    await pickList(user)
    await uploadVolunteers(user)
    expect(await screen.findByTestId('email-import-status')).toHaveTextContent(
      'Adding your contacts… 1,240 so far.',
    )

    // What GET /v1/contact-uploads answers once failStuck has run.
    uploads = [
      makeUpload({
        status: 'failed',
        failureKind: 'transient',
        failureReason: "This upload didn't finish. Try again.",
        progress: null,
      }),
    ]
    await stepPastUploadsPoll()
    expect(screen.getByTestId('email-import-status')).toHaveTextContent(
      "Your contacts didn't finish importing. Try again from your import history.",
    )
    const link = screen.getByRole('link', { name: 'import history' })
    expect(link).toHaveAttribute('href', '/dashboard/contacts/uploads/upload-1')
    expect(link).toHaveAttribute('target', '_blank')
  })

  it('keeps payment locked while contacts are being added, then counts again', async () => {
    mockApi()
    let estimateReads = 0
    api.mock('GET /v1/outreach/email/:id', () => {
      estimateReads += 1
      return {
        status: 200,
        data: {
          ...sendShape,
          estimate: {
            audienceCount: 4800,
            warmingCap: 1000,
            recipientCap: 1000,
            priceCents: 1000,
          },
        },
      }
    })
    // Started on the Contacts page, not here: it holds the send all the same.
    let uploads = [makeUpload({ id: 'upload-elsewhere' })]
    mockImport(() => uploads)
    const user = fakeTimers()
    render(<EmailFlow open onClose={vi.fn()} />)

    await toReview(user)
    expect(screen.getByTestId('email-import-status')).toHaveTextContent(
      "Adding your contacts… 1,240 so far. You can pay once they're added.",
    )
    expect(
      screen.getByRole('button', { name: 'Continue to payment' }),
    ).toBeDisabled()
    const readsWhileImporting = estimateReads

    uploads = [
      makeUpload({
        id: 'upload-elsewhere',
        status: 'complete',
        matchedCount: 1000,
        newCount: 240,
        progress: null,
      }),
    ]
    await stepPastUploadsPoll()
    expect(
      screen.getByRole('button', { name: 'Continue to payment' }),
    ).toBeEnabled()
    expect(screen.queryByTestId('email-import-status')).not.toBeInTheDocument()
    await waitFor(() =>
      expect(estimateReads).toBeGreaterThan(readsWhileImporting),
    )
  })
})

// Email's picker offers the organization's imports by name, each picked as
// the saved list of that import alone, and only lists narrowed by an import.
describe('EmailFlow imports in the picker', () => {
  beforeEach(() => {
    mockImportOn.on = true
  })
  afterEach(() => {
    mockImportOn.on = false
    vi.restoreAllMocks()
  })

  const LONG_NAME = 'Lincoln Park splash pad petition, spring and summer'
  const uploads = [
    makeUpload({ status: 'complete', progress: null }),
    makeUpload({
      id: 'upload-2',
      name: 'Town hall sign-in',
      status: 'complete',
      progress: null,
    }),
    makeUpload({
      id: 'upload-3',
      name: 'Broken file',
      status: 'failed',
      progress: null,
    }),
    makeUpload({
      id: 'upload-4',
      name: LONG_NAME,
      status: 'complete',
      progress: null,
    }),
  ]
  const ELM: SegmentResponse = { id: 3, name: 'Everyone on Elm' }
  const TOWN_HALL: SegmentResponse = {
    id: 4,
    name: 'Town hall sign-in',
    contactUploadIds: ['upload-2'],
  }
  const VOLUNTEERS_IN_12: SegmentResponse = {
    id: 6,
    name: 'Volunteers in precinct 12',
    contactUploadIds: ['upload-1'],
    precincts: ['12'],
  }

  const openPicker = async (saved: SegmentResponse[]) => {
    const saves = mockApi()
    const counted = mockEveryone()
    let lists = saved
    api.mock('GET /v1/voters/voter-file/filters', () => ({
      status: 200,
      data: lists,
    }))
    const created: Record<string, unknown>[] = []
    api.mock('POST /v1/voters/voter-file/filter', ({ body }) => {
      created.push(body as Record<string, unknown>)
      const list = { id: 8 + created.length, ...(body as object) }
      lists = [...lists, list]
      return { status: 200, data: list }
    })
    mockImport(() => uploads)
    const user = userEvent.setup()
    render(<EmailFlow open onClose={vi.fn()} />)
    await user.click(screen.getByText('Introduce myself to voters'))
    await user.click(await screen.findByText('Everyone with an email'))
    return { user, saves, counted, created }
  }

  it('shows each import with its count, then only the lists narrowed by an import', async () => {
    const { counted } = await openPicker([
      RENTERS,
      ELM,
      TOWN_HALL,
      VOLUNTEERS_IN_12,
    ])

    const importsGroup = await screen.findByRole('group', {
      name: 'Your imports',
    })
    const importRows = within(importsGroup).getAllByRole('button')
    expect(importRows.map((row) => row.textContent)).toEqual([
      expect.stringContaining('Volunteer sign-up'),
      expect.stringContaining('Town hall sign-in'),
      expect.stringContaining(LONG_NAME),
    ])
    await waitFor(() =>
      expect(
        within(importsGroup).getAllByText('7 people with an email address'),
      ).toHaveLength(3),
    )
    expect(screen.queryByText('Broken file')).not.toBeInTheDocument()

    const listsGroup = screen.getByRole('group', { name: 'Your lists' })
    expect(
      within(listsGroup)
        .getAllByRole('button')
        .map((row) => row.textContent),
    ).toEqual([
      expect.stringContaining('Renters in 98103'),
      expect.stringContaining('Volunteers in precinct 12'),
    ])
    expect(screen.queryByText('Everyone on Elm')).not.toBeInTheDocument()
    expect(screen.getAllByText('Town hall sign-in')).toHaveLength(1)
    expect(
      listsGroup.compareDocumentPosition(screen.getByText('Create a new list')),
    ).toBe(Node.DOCUMENT_POSITION_FOLLOWING)

    expect(counted).toContainEqual({
      everyone: false,
      listIds: [1, 6],
      uploadIds: ['upload-1', 'upload-2', 'upload-4'],
    })
  })

  it('reuses a list of that import alone, and picks it', async () => {
    const { user, saves, created } = await openPicker([RENTERS, TOWN_HALL])

    await user.click(
      within(
        await screen.findByRole('group', { name: 'Your imports' }),
      ).getByText('Town hall sign-in'),
    )
    expect(
      await screen.findByText('4,800 people with an email address'),
    ).toBeVisible()
    expect(created).toEqual([])

    await user.click(screen.getByText('Town hall sign-in'))
    const picked = within(
      await screen.findByRole('group', { name: 'Your imports' }),
    )
      .getByText('Town hall sign-in')
      .closest('button')
    expect(picked).toHaveClass('bg-muted')
    await user.click(picked!)

    await user.click(screen.getByRole('button', { name: 'Continue (4,800)' }))
    await writeAndLook(user)
    await waitFor(() => expect(saves).toHaveLength(1))
    expect(saves[0]).toMatchObject({ voterFileFilterId: 4 })
  })

  it('creates a list of the import under its name when no list is that import alone', async () => {
    const { user, saves, created } = await openPicker([
      RENTERS,
      VOLUNTEERS_IN_12,
    ])

    await user.click(
      within(
        await screen.findByRole('group', { name: 'Your imports' }),
      ).getByText('Volunteer sign-up'),
    )
    await waitFor(() => expect(created).toHaveLength(1))
    expect(created[0]).toEqual({
      name: 'Volunteer sign-up',
      contactUploadIds: ['upload-1'],
    })

    await user.click(await screen.findByText('Volunteer sign-up'))
    await user.click(
      within(
        await screen.findByRole('group', { name: 'Your imports' }),
      ).getByText(LONG_NAME),
    )
    await waitFor(() => expect(created).toHaveLength(2))
    expect(created[1]).toEqual({
      name: LONG_NAME.slice(0, 40),
      contactUploadIds: ['upload-4'],
    })

    await user.click(screen.getByRole('button', { name: /^Continue/ }))
    await writeAndLook(user)
    await waitFor(() => expect(saves).toHaveLength(1))
    expect(saves[0]).toMatchObject({ voterFileFilterId: 10 })
  })

  it("still shows a draft's list that is not narrowed by an import, picked", async () => {
    mockApi()
    mockEveryone()
    api.mock('GET /v1/voters/voter-file/filters', {
      status: 200,
      data: [RENTERS, ELM],
    })
    mockImport(() => uploads)
    const user = userEvent.setup()
    render(
      <EmailFlow
        open
        onClose={vi.fn()}
        draft={{
          ...sendShape,
          id: 42,
          goal: 'Introduce myself to voters',
          voterFileFilterId: 3,
          content: {
            layout: 'personal_letter',
            theme: 'neutral',
            subject: '',
            blocks: [],
          },
        }}
      />,
    )

    await screen.findByRole('heading', {
      level: 3,
      name: 'What do you want to say?',
    })
    await user.click(screen.getByRole('button', { name: 'Back' }))
    await user.click(await screen.findByText('Everyone on Elm'))

    const listsGroup = await screen.findByRole('group', {
      name: 'Your lists',
    })
    const row = within(listsGroup)
      .getByText('Everyone on Elm')
      .closest('button')
    expect(row).toHaveClass('bg-muted')
    expect(
      within(listsGroup)
        .getAllByRole('button')
        .map((button) => button.textContent),
    ).toEqual([
      expect.stringContaining('Renters in 98103'),
      expect.stringContaining('Everyone on Elm'),
    ])
  })
})

describe('EmailFlow analytics', () => {
  beforeEach(() => {
    vi.mocked(trackEvent).mockClear()
    confirmSetupMock
      .mockReset()
      .mockResolvedValue({ setupIntent: { payment_method: 'pm_new' } })
    api.mock('POST /v1/outreach/holds/card-intent', {
      status: 200,
      data: { clientSecret: 'seti_secret_1' },
    })
  })
  afterEach(() => vi.restoreAllMocks())

  const calls = (event: string) =>
    vi.mocked(trackEvent).mock.calls.filter(([name]) => name === event)

  const toPay = async (user: ReturnType<typeof userEvent.setup>) => {
    await toReview(user)
    await user.click(
      screen.getByRole('button', { name: 'Continue to payment' }),
    )
    await user.click(
      await screen.findByRole('button', { name: 'Pay and send' }),
    )
  }

  it('reports the campaign created once, on the first save', async () => {
    const saves = mockApi()
    const user = userEvent.setup()
    render(<EmailFlow open onClose={vi.fn()} />)

    await toReview(user)

    expect(saves).toHaveLength(2)
    expect(calls(EVENTS.Dashboard.VoterContact.CampaignCreated)).toEqual([
      [
        EVENTS.Dashboard.VoterContact.CampaignCreated,
        {
          medium: 'email',
          fanout: 'one-to-many',
          product: 'win',
          recipientCount: 4800,
          voterContacts: 4800,
          outreachCampaignId: 11,
          listId: 1,
          audienceSource: 'savedList',
          purpose: 'introduce_myself',
        },
      ],
    ])
    expect(calls(EVENTS.Dashboard.VoterContact.CampaignCompleted)).toEqual([])
  })

  it('reports the campaign completed when confirm takes the card', async () => {
    mockApi()
    api.mock('POST /v1/outreach/email/:id/confirm', {
      status: 200,
      data: {
        outcome: 'held',
        email: {
          ...sendShape,
          status: 'pending',
          date: '2026-11-20T15:00:00.000Z',
          voterFileFilterId: 1,
          recipientCap: 1000,
          priceCents: 1000,
        },
      },
    })
    const user = userEvent.setup()
    render(<EmailFlow open onClose={vi.fn()} />)

    await toPay(user)

    await waitFor(() =>
      expect(
        calls(EVENTS.Dashboard.VoterContact.CampaignCompleted),
      ).toHaveLength(1),
    )
    expect(
      calls(EVENTS.Dashboard.VoterContact.CampaignCompleted)[0]![1],
    ).toEqual({
      medium: 'email',
      fanout: 'one-to-many',
      product: 'win',
      recipientCount: 1000,
      voterContacts: 1000,
      sendDate: format(new Date('2026-11-20T15:00:00.000Z'), 'yyyy-MM-dd'),
      price: 10,
      outreachCampaignId: 11,
      listId: 1,
      audienceSource: 'savedList',
      purpose: 'introduce_myself',
    })
  })

  it('reports nothing completed when the card is declined', async () => {
    mockApi()
    // The endpoint map lists no 402; the pay step's tests cast it the same way.
    api.mock(
      'POST /v1/outreach/email/:id/confirm',
      () =>
        ({
          status: 402,
          data: {
            message: 'Your card was declined.',
            declineCode: 'expired_card',
          },
        }) as never,
    )
    const user = userEvent.setup()
    render(<EmailFlow open onClose={vi.fn()} />)

    await toPay(user)

    expect(
      await screen.findByText('That card has expired. Try another.'),
    ).toBeInTheDocument()
    expect(calls(EVENTS.Dashboard.VoterContact.CampaignCompleted)).toEqual([])
  })

  it('reports nothing for a draft that is left unpaid', async () => {
    mockApi()
    const onClose = vi.fn()
    const user = userEvent.setup()
    render(<EmailFlow open onClose={onClose} />)

    await toReview(user)
    await user.click(screen.getByRole('button', { name: /Exit/ }))
    expect(onClose).toHaveBeenCalled()

    expect(calls(EVENTS.Dashboard.VoterContact.CampaignCompleted)).toEqual([])
  })

  it('does not report a reopened draft created again', async () => {
    const saves = mockApi()
    const user = userEvent.setup()
    render(
      <EmailFlow
        open
        onClose={vi.fn()}
        draft={{ ...sendShape, id: 42, voterFileFilterId: 1 }}
      />,
    )

    await screen.findByRole('heading', {
      level: 3,
      name: 'What do you want to say?',
    })
    await writeAndLook(user)
    await waitFor(() => expect(saves).toHaveLength(1))

    expect(calls(EVENTS.Dashboard.VoterContact.CampaignCreated)).toEqual([])
  })

  it('reports a Serve email under the serve product', async () => {
    api.mock('GET /v1/outreach/serve/email/sender', {
      status: 200,
      data: sender,
    })
    api.mock('POST /v1/outreach/serve/email', { status: 200, data: draft })
    api.mock('POST /v1/outreach/serve/email/draft', {
      status: 502,
      data: { message: 'We could not draft that. Try again.' },
    })
    mockLists(40)
    api.mock('GET /v1/elected-office/current', {
      status: 200,
      data: {
        id: 'eo-1',
        swornInDate: null,
        electedDate: null,
        termStartDate: null,
        termEndDate: null,
        termLengthDays: null,
        isActive: true,
        party: null,
        pledgedAt: null,
        onboardingCompletedAt: null,
        selfReported: true,
        onboardingStep: null,
        campaignId: null,
      },
    })
    api.mock('POST /v1/outreach/serve/email/audience-counts', {
      status: 200,
      data: { anyoneWithEmail: true, everyone: 55, lists: [], uploads: [] },
    })
    const user = userEvent.setup()
    render(<EmailFlow open onClose={vi.fn()} surface={SERVE_EMAIL_SURFACE} />)

    await user.click(screen.getByText('Introduce myself to constituents'))
    await pickList(user)
    await screen.findByText('40 people with an email address')
    await user.click(screen.getByRole('button', { name: /^Continue/ }))
    await writeAndLook(user)

    await waitFor(() =>
      expect(calls(EVENTS.Dashboard.VoterContact.CampaignCreated)).toHaveLength(
        1,
      ),
    )
    expect(
      calls(EVENTS.Dashboard.VoterContact.CampaignCreated)[0]![1],
    ).toMatchObject({
      medium: 'email',
      product: 'serve',
      recipientCount: 40,
      purpose: SERVE_EMAIL_SURFACE.goals.find(
        (g) => g.label === 'Introduce myself to constituents',
      )!.id,
    })
  })
})
