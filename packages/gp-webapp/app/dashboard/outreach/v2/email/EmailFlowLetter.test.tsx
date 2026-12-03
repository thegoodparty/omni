import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { api } from 'helpers/test-utils/api-mocking'
import { render } from 'helpers/test-utils/render'
import type { SegmentResponse } from 'app/dashboard/contacts/crm/shared/contacts-types'
import { EmailFlow } from './EmailFlow'
import { initialCompose, toContent } from './emailForm.util'
import { SERVE_EMAIL_SURFACE } from './emailSurface'

// The owner and the organization's position, empty unless a test sets them.
const owner = vi.hoisted(() => ({
  user: null as { firstName: string; lastName: string } | null,
  positionName: null as string | null,
}))
vi.mock('@shared/organization-picker', () => ({
  useOrganization: () => ({
    slug: 'test-org',
    positionName: owner.positionName,
  }),
}))
vi.mock('@shared/hooks/useUser', () => ({
  useUser: () => [owner.user, vi.fn(), true],
}))

vi.mock('app/shared/experiments/serveImportContactsFlag', () => ({
  useServeImportContactsFlag: () => ({ ready: true, enabled: false }),
}))

const letterFlag = vi.hoisted(() => ({
  on: false,
  calls: [] as boolean[],
}))
vi.mock('app/shared/experiments/emailPhotoLetterEditorFlag', () => ({
  useEmailPhotoLetterEditorFlag: (isServe: boolean) => {
    letterFlag.calls.push(isServe)
    return { ready: true, enabled: letterFlag.on }
  },
}))

vi.mock('helpers/analyticsHelper', async (importOriginal) => ({
  ...(await importOriginal<typeof import('helpers/analyticsHelper')>()),
  trackEvent: vi.fn(),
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
  theme: 'teal',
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
    layout: 'photo_letter' as const,
    theme: 'teal' as const,
    subject: 'Hello',
    blocks: [],
  },
}

const RENTERS: SegmentResponse = {
  id: 1,
  name: 'Renters in 98103',
  contactUploadIds: ['upload-7', 'upload-8'],
}

const mockApi = (prefix: '/v1/outreach/email' | '/v1/outreach/serve/email') => {
  const route = <T extends string>(r: T) => r
  api.mock(route(`GET ${prefix}/sender`) as 'GET /v1/outreach/email/sender', {
    status: 200,
    data: sender,
  })
  const saves: unknown[] = []
  api.mock(route(`POST ${prefix}`) as 'POST /v1/outreach/email', ({ body }) => {
    saves.push(body)
    return { status: 200, data: draft }
  })
  api.mock(route(`POST ${prefix}/draft`) as 'POST /v1/outreach/email/draft', {
    status: 502,
    data: { message: 'We could not draft that.' },
  })
  api.mock(
    route(
      `POST ${prefix}/audience-counts`,
    ) as 'POST /v1/outreach/email/audience-counts',
    {
      status: 200,
      data: { anyoneWithEmail: true, everyone: 55, lists: [], uploads: [] },
    },
  )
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
        email: 40,
        polls: 500,
      },
      newContactsReachable: {
        sms: 0,
        robocall: 0,
        phoneBanking: 0,
        doorKnocking: 0,
        email: 0,
        polls: 0,
      },
      outreachHistory: [],
    },
  })
  api.mock('GET /v1/elected-office/current', {
    status: 404,
    data: { message: 'No elected office' },
  })
  return saves
}

const toWrite = async (
  user: ReturnType<typeof userEvent.setup>,
  goal: string,
) => {
  await user.click(screen.getByText(goal))
  await user.click(
    await screen.findByText(
      /Everyone with an email|Choose a (voter|constituent) list/,
    ),
  )
  await user.click(await screen.findByText('Renters in 98103'))
  await screen.findByText('40 people with an email address')
  await user.click(screen.getByRole('button', { name: /^Continue/ }))
  await screen.findByRole('heading', {
    level: 3,
    name: 'What do you want to say?',
  })
}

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

describe('EmailFlow and the photo_letter editor flag', () => {
  afterEach(() => {
    letterFlag.on = false
    letterFlag.calls = []
    owner.user = null
    owner.positionName = null
  })

  it("starts a Win letter's signature from the candidate and the race", async () => {
    letterFlag.on = true
    owner.user = { firstName: 'Renee', lastName: 'Wells' }
    owner.positionName = 'City Council'
    mockApi('/v1/outreach/email')
    const user = userEvent.setup()
    render(<EmailFlow open onClose={vi.fn()} />)

    await toWrite(user, 'Introduce myself to voters')

    expect(
      await screen.findByRole('textbox', {
        name: 'Your name in the signature',
      }),
    ).toHaveValue('Renee Wells')
    expect(
      screen.getByRole('textbox', { name: 'Your office in the signature' }),
    ).toHaveValue('Candidate for City Council')
  })

  it("starts a Serve letter's signature from the official and the office", async () => {
    letterFlag.on = true
    owner.user = { firstName: 'Renee', lastName: 'Wells' }
    owner.positionName = 'Mayor'
    mockApi('/v1/outreach/serve/email')
    const user = userEvent.setup()
    render(<EmailFlow open onClose={vi.fn()} surface={SERVE_EMAIL_SURFACE} />)

    await toWrite(user, 'Introduce myself to constituents')

    expect(
      await screen.findByRole('textbox', {
        name: 'Your name in the signature',
      }),
    ).toHaveValue('Renee Wells')
    expect(
      screen.getByRole('textbox', { name: 'Your office in the signature' }),
    ).toHaveValue('Mayor')
  })

  it('keeps the original editor and look step with the flag off', async () => {
    mockApi('/v1/outreach/email')
    const user = userEvent.setup()
    render(<EmailFlow open onClose={vi.fn()} />)

    await toWrite(user, 'Introduce myself to voters')
    expect(screen.queryByTestId('email-letter-sheet')).toBeNull()
    expect(screen.getByTestId('email-photo')).toBeInTheDocument()
    expect(letterFlag.calls.every((isServe) => !isServe)).toBe(true)
  })

  it('opens a new email in the photo_letter editor and saves it from the write step', async () => {
    letterFlag.on = true
    const saves = mockApi('/v1/outreach/email')
    const user = userEvent.setup()
    render(<EmailFlow open onClose={vi.fn()} />)

    await toWrite(user, 'Introduce myself to voters')
    expect(screen.getByTestId('email-letter-sheet')).toBeInTheDocument()
    expect(screen.queryByTestId('email-photo')).toBeNull()

    await user.click(screen.getByRole('button', { name: /^Continue/ }))
    expect(await screen.findByText('Add a subject line.')).toBeInTheDocument()
    expect(saves).toHaveLength(0)

    await user.type(screen.getByLabelText('Subject'), 'Hello')
    await user.click(screen.getByRole('textbox', { name: 'Message' }))
    await user.keyboard('Hi there')
    await user.click(screen.getByRole('button', { name: /^Continue/ }))

    await waitFor(() => expect(saves).toHaveLength(1))
    expect(saves[0]).toMatchObject({
      content: {
        layout: 'photo_letter',
        theme: 'cyan',
        subject: 'Hello',
        blocks: [{ type: 'paragraph', text: 'Hi there' }],
      },
    })
    expect(
      await screen.findByRole('heading', {
        level: 3,
        name: 'When should it go out?',
      }),
    ).toBeInTheDocument()
    expect(
      screen.queryByRole('heading', { level: 3, name: 'How should it look?' }),
    ).toBeNull()
  })

  it('links Review back to the steps, whose Continue then returns to Review', async () => {
    letterFlag.on = true
    const saves = mockApi('/v1/outreach/email')
    let testCalls = 0
    api.mock('POST /v1/outreach/email/:id/test', () => {
      testCalls += 1
      return testCalls === 1
        ? { status: 200, data: { sentTo: 'renee@example.com' } }
        : { status: 502, data: { message: 'Mail is down.' } }
    })
    const user = userEvent.setup()
    render(<EmailFlow open onClose={vi.fn()} />)

    await toWrite(user, 'Introduce myself to voters')
    await user.type(screen.getByLabelText('Subject'), 'Hello')
    await user.click(screen.getByRole('textbox', { name: 'Message' }))
    await user.keyboard('Hi there')
    await user.click(screen.getByRole('button', { name: /^Continue/ }))
    await screen.findByRole('heading', {
      level: 3,
      name: 'When should it go out?',
    })
    await user.click(screen.getByRole('button', { name: /^Continue/ }))
    await screen.findByRole('heading', { level: 3, name: 'Ready to send?' })

    expect(
      screen.getByRole('button', {
        name: "Change when: As soon as it's paid",
      }),
    ).toBeInTheDocument()
    expect(
      screen.getByRole('button', {
        name: 'Change audience: Renters in 98103',
      }),
    ).toBeInTheDocument()
    expect(
      await screen.findByRole('button', {
        name: 'Change reply address: renee@example.com',
      }),
    ).toBeInTheDocument()

    await user.click(
      screen.getByRole('button', { name: 'Send a test to myself' }),
    )
    expect(
      await screen.findByText('Sent to renee@example.com'),
    ).toBeInTheDocument()
    await user.click(
      screen.getByRole('button', { name: 'Send a test to myself' }),
    )
    expect(
      await screen.findByText("Couldn't send the test. Try again."),
    ).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: 'Edit email' }))
    await screen.findByRole('heading', {
      level: 3,
      name: 'What do you want to say?',
    })
    const saved = saves.length
    await user.click(screen.getByRole('button', { name: 'Back to review' }))
    await screen.findByRole('heading', { level: 3, name: 'Ready to send?' })
    expect(saves).toHaveLength(saved + 1)

    await user.click(
      screen.getByRole('button', {
        name: "Change when: As soon as it's paid",
      }),
    )
    await screen.findByRole('heading', {
      level: 3,
      name: 'When should it go out?',
    })
    await user.click(screen.getByRole('button', { name: 'Back to review' }))
    expect(
      await screen.findByRole('heading', { level: 3, name: 'Ready to send?' }),
    ).toBeInTheDocument()
  })

  it('reads the Serve flag on Serve', async () => {
    letterFlag.on = true
    mockApi('/v1/outreach/serve/email')
    const user = userEvent.setup()
    render(<EmailFlow open onClose={vi.fn()} surface={SERVE_EMAIL_SURFACE} />)

    await toWrite(user, 'Introduce myself to constituents')
    expect(screen.getByTestId('email-letter-sheet')).toBeInTheDocument()
    expect(screen.getByPlaceholderText('Your office')).toBeVisible()
    expect(letterFlag.calls.every((isServe) => isServe)).toBe(true)
  })
})

// Every save replaces the whole draft, so a reopened letter must save back
// every part it loaded: the second photo and paragraph and the signature too.
describe('EmailFlow reopening a photo_letter draft', () => {
  afterEach(() => {
    letterFlag.on = false
    letterFlag.calls = []
  })

  const tomorrowAt3 = () => {
    const d = new Date()
    d.setDate(d.getDate() + 1)
    d.setHours(15, 0, 0, 0)
    return d.toISOString()
  }

  it('opens on review and saves back exactly what it loaded', async () => {
    letterFlag.on = true
    const saves = mockApi('/v1/outreach/email')
    const content = toContent({
      ...initialCompose(),
      layout: 'photo_letter',
      theme: 'teal',
      subject: 'Meet me Saturday',
      title: 'Town hall',
      message: 'Hi {{first_name}}, come to the library.',
      photoUrl: 'https://cdn.example.com/a.jpg',
      photo2Url: 'https://cdn.example.com/b.jpg',
      message2: 'Bring a friend.',
      buttonLabel: 'RSVP',
      buttonUrl: 'https://example.com/rsvp',
      signatureName: 'Renee Wells',
      signatureOffice: 'City Council',
      signatureImageUrl: 'https://cdn.example.com/sig.png',
    })
    const date = tomorrowAt3()
    const user = userEvent.setup()
    render(
      <EmailFlow
        open
        onClose={vi.fn()}
        draft={{
          ...draft,
          id: 42,
          date,
          voterFileFilterId: 1,
          content,
        }}
      />,
    )

    await screen.findByRole('heading', { level: 3, name: 'Ready to send?' })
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
    expect(screen.getByTestId('email-review-subject')).toHaveTextContent(
      'SubjectMeet me Saturday',
    )
  })

  const letterDraft = (listId: number) => ({
    ...draft,
    id: 42,
    date: tomorrowAt3(),
    voterFileFilterId: listId,
    content: toContent({
      ...initialCompose(),
      layout: 'photo_letter',
      theme: 'teal',
      subject: 'Meet me Saturday',
      message: 'Hi there',
    }),
  })

  it('links the signature to the profile gp-api put on the saved draft', async () => {
    letterFlag.on = true
    mockApi('/v1/outreach/email')
    const content = toContent({
      ...initialCompose(),
      layout: 'photo_letter',
      theme: 'teal',
      subject: 'Meet me Saturday',
      message: 'Hi there',
      signatureName: 'Renee Wells',
    })
    const user = userEvent.setup()
    render(
      <EmailFlow
        open
        onClose={vi.fn()}
        draft={{
          ...letterDraft(1),
          content: {
            ...content,
            blocks: content.blocks.map((block) =>
              block.type === 'signature'
                ? {
                    ...block,
                    profileUrl: 'https://goodparty.org/people/renee-wells',
                  }
                : block,
            ),
          },
        }}
      />,
    )

    await screen.findByRole('heading', { level: 3, name: 'Ready to send?' })
    await user.click(screen.getByRole('button', { name: 'Edit email' }))

    expect(
      await screen.findByRole('link', { name: 'My public profile' }),
    ).toHaveAttribute('href', 'https://goodparty.org/people/renee-wells')
  })

  it('names no audience on Review until the saved lists load', async () => {
    letterFlag.on = true
    mockApi('/v1/outreach/email')
    let loadLists: () => void = () => undefined
    api.mock(
      'GET /v1/voters/voter-file/filters',
      () =>
        new Promise((resolve) => {
          loadLists = () => resolve({ status: 200, data: [RENTERS] })
        }),
    )
    render(<EmailFlow open onClose={vi.fn()} draft={letterDraft(1)} />)

    await screen.findByRole('heading', { level: 3, name: 'Ready to send?' })
    expect(screen.queryByText('Everyone with an email')).toBeNull()
    expect(
      screen.queryByRole('button', { name: /^Change audience/ }),
    ).toBeNull()

    loadLists()
    expect(
      await screen.findByRole('button', {
        name: 'Change audience: Renters in 98103',
      }),
    ).toBeInTheDocument()
    expect(screen.queryByText('Everyone with an email')).toBeNull()
  })

  it('names the whole list Everyone with an email on Review', async () => {
    letterFlag.on = true
    mockApi('/v1/outreach/email')
    api.mock('GET /v1/voters/voter-file/filters', {
      status: 200,
      data: [RENTERS, { id: 2, name: 'All voters' }],
    })
    render(<EmailFlow open onClose={vi.fn()} draft={letterDraft(2)} />)

    expect(
      await screen.findByRole('button', {
        name: 'Change audience: Everyone with an email',
      }),
    ).toBeInTheDocument()
  })
})
