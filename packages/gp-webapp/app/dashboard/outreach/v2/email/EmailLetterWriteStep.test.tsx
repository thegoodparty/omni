import { useState } from 'react'
import { beforeAll, describe, expect, it, vi } from 'vitest'
import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { api } from 'helpers/test-utils/api-mocking'
import { render } from 'helpers/test-utils/render'
import { EmailLetterWriteStep } from './EmailLetterWriteStep'
import {
  initialLetterCompose,
  toContent,
  type EmailComposeState,
} from './emailForm.util'
import { SERVE_EMAIL_SURFACE, WIN_EMAIL_SURFACE } from './emailSurface'
import { fitEmailImage, loadImage } from './emailLetterImage.util'
import { uploadEmailImage } from './emailApi'

vi.mock('app/dashboard/shared/dictation/useDictation', () => ({
  useDictation: () => ({
    status: 'idle',
    error: null,
    partialTranscript: '',
    start: vi.fn(),
    stop: vi.fn(),
  }),
}))

// The cropper answers the box the user framed, in natural-image pixels.
const FRAMED = { left: 10, top: 20, width: 300, height: 200 }

vi.mock('react-advanced-cropper', async () => {
  const React = await import('react')
  return {
    Cropper: React.forwardRef(function Cropper(_props, ref) {
      React.useImperativeHandle(ref, () => ({
        getCoordinates: () => FRAMED,
      }))
      return <div data-testid="cropper" />
    }),
    SimpleLine: () => null,
  }
})

vi.mock('./emailLetterImage.util', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./emailLetterImage.util')>()),
  loadImage: vi.fn(),
  fitEmailImage: vi.fn(),
}))

vi.mock(
  'app/dashboard/profile/texting-compliance/util/tcrCompliance.util',
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import('app/dashboard/profile/texting-compliance/util/tcrCompliance.util')
    >()),
    getTcrCompliance: vi.fn(async () => ({
      committeeName: 'Friends of Renee Wells',
    })),
  }),
)

vi.mock('./emailApi', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./emailApi')>()),
  uploadEmailImage: vi.fn(),
}))

const AI_DRAFT = {
  subject: 'Meet your neighbor',
  headline: 'Hello, Maplewood',
  body: 'I am running for council.',
  body2: 'Come say hello on Saturday.',
  buttonLabel: null,
  content: {
    layout: 'photo_letter' as const,
    theme: 'cyan' as const,
    subject: 'Meet your neighbor',
    blocks: [],
  },
}

const SENDER = {
  localPart: 'renee.wells',
  address: 'renee.wells@outreachmail.goodparty.org',
  displayName: 'Renee Wells',
  forwardToEmail: 'renee@example.com',
  pendingForwardToEmail: null,
  warmingStep: 0,
  availableCap: 1000,
}

let latest: EmailComposeState = initialLetterCompose()
const drafting: boolean[] = []

const Harness = ({
  start = initialLetterCompose(),
  ownWords = true,
  surface = WIN_EMAIL_SURFACE,
  signatureDefaults = { name: '', office: '' },
  profileUrl = '',
}) => {
  const [value, setValue] = useState(start)
  latest = value
  return (
    <EmailLetterWriteStep
      surface={surface}
      value={value}
      onChange={setValue}
      showIssues={false}
      goal="Introduce myself"
      ownWords={ownWords}
      onDraftingChange={(next) => drafting.push(next)}
      signatureDefaults={signatureDefaults}
      profileUrl={profileUrl}
    />
  )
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

describe('EmailLetterWriteStep', () => {
  it('lays the email out in its fixed order, optional parts as Add buttons', () => {
    render(<Harness profileUrl="https://goodparty.org/people/dana-ortiz" />)
    const sheet = screen.getByTestId('email-letter-sheet')
    const text = sheet.textContent ?? ''
    const order = [
      'Add photo',
      'Add headline',
      'Add paragraph',
      'Add button',
      'Add signature image',
      'My public profile',
    ].map((part) => text.indexOf(part))
    expect(order.every((at) => at >= 0)).toBe(true)
    expect([...order].sort((a, b) => a - b)).toEqual(order)
    expect(
      within(sheet).getByRole('button', { name: 'Add photo, at the top' }),
    ).toBeInTheDocument()
    expect(
      within(sheet).getByRole('button', {
        name: 'Add photo, after the message',
      }),
    ).toBeInTheDocument()
    expect(
      within(sheet).getByRole('textbox', { name: 'Message' }),
    ).toBeInTheDocument()
    expect(
      within(sheet).queryByRole('textbox', { name: 'Second paragraph' }),
    ).toBeNull()
    expect(within(sheet).getByPlaceholderText('Your name')).toBeInTheDocument()
    expect(
      within(sheet).getByPlaceholderText("What you're running for"),
    ).toBeInTheDocument()
    expect(screen.getByText('Click any part to edit.')).toBeInTheDocument()
  })

  it('opens the headline and second paragraph from their Add buttons and folds them back when left empty', async () => {
    const user = userEvent.setup()
    render(<Harness />)

    await user.click(screen.getByRole('button', { name: 'Add headline' }))
    const headline = screen.getByRole('textbox', { name: 'Headline' })
    expect(headline).toHaveFocus()
    expect(headline).toHaveAttribute('placeholder', 'Headline')
    await user.click(document.body)
    expect(
      await screen.findByRole('button', { name: 'Add headline' }),
    ).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: 'Add headline' }))
    await user.type(screen.getByRole('textbox', { name: 'Headline' }), 'Hi')
    await user.click(document.body)
    await waitFor(() => expect(latest.title).toBe('Hi'))
    expect(screen.queryByRole('button', { name: 'Add headline' })).toBeNull()

    await user.click(screen.getByRole('button', { name: 'Add paragraph' }))
    await user.click(screen.getByRole('textbox', { name: 'Second paragraph' }))
    await user.click(document.body)
    expect(
      await screen.findByRole('button', { name: 'Add paragraph' }),
    ).toBeInTheDocument()
  })

  it('keeps the message tools open while a press below is held, so it lands where it was aimed', async () => {
    const user = userEvent.setup()
    render(<Harness />)
    const tags = within(
      screen.getByTestId('email-letter-message-1'),
    ).getByTestId('email-letter-tags')
    expect(tags).toHaveClass('hidden')

    await user.click(screen.getByRole('textbox', { name: 'Message' }))
    expect(tags).toHaveClass('flex')
    expect(
      screen.getByRole('button', { name: 'Add first name' }),
    ).toHaveTextContent('First name')

    // Pressing Add button blurs the message. Folding then would move Add
    // button up under the finger before the click.
    const addButton = screen.getByTestId('email-letter-add-button')
    await user.pointer({ keys: '[MouseLeft>]', target: addButton })
    expect(screen.getByRole('textbox', { name: 'Message' })).not.toHaveFocus()
    await new Promise((done) => setTimeout(done, 400))
    expect(tags).toHaveClass('flex')

    await user.pointer({ keys: '[/MouseLeft]', target: addButton })
    expect(await screen.findByRole('dialog')).toBeInTheDocument()
    await waitFor(() => expect(tags).toHaveClass('hidden'))
  })

  it('shows the Win footer under the sheet with who paid for it', async () => {
    api.mock('GET /v1/outreach/email/sender', { status: 200, data: SENDER })
    render(<Harness />)
    const footer = screen.getByTestId('email-letter-footer')
    expect(
      await within(footer).findByText('Paid for by Friends of Renee Wells'),
    ).toBeInTheDocument()
    expect(
      await within(footer).findByText(
        'You’re getting this email because you asked to hear from Renee Wells.',
      ),
    ).toBeInTheDocument()
    expect(within(footer).getByText('Unsubscribe')).toBeInTheDocument()
  })

  it('shows the Serve footer with no Paid for by line', async () => {
    api.mock('GET /v1/outreach/serve/email/sender', {
      status: 200,
      data: SENDER,
    })
    render(<Harness surface={SERVE_EMAIL_SURFACE} />)
    const footer = screen.getByTestId('email-letter-footer')
    expect(
      await within(footer).findByText(
        'You’re getting this email because you asked to hear from Renee Wells.',
      ),
    ).toBeInTheDocument()
    expect(within(footer).queryByText(/Paid for by/)).toBeNull()
    expect(screen.getByPlaceholderText('Your office')).toBeInTheDocument()
  })

  it('keeps the email shape with drafting lines while the first draft writes, then says it is ready', async () => {
    let answer: () => void = () => undefined
    api.mock('POST /v1/outreach/email/draft', async () => {
      await new Promise<void>((resolve) => {
        answer = resolve
      })
      return { status: 200, data: AI_DRAFT }
    })
    drafting.length = 0
    render(<Harness ownWords={false} />)

    expect(await screen.findByText('Drafting your email…')).toBeInTheDocument()
    expect(screen.queryByText('Click any part to edit.')).toBeNull()
    expect(screen.queryByRole('textbox', { name: 'Message' })).toBeNull()
    expect(
      screen.getByRole('button', { name: 'Add photo, at the top' }),
    ).toBeInTheDocument()
    expect(screen.getByTestId('email-letter-footer')).toBeInTheDocument()
    expect(drafting).toContain(true)

    answer()
    expect(await screen.findByText('Your draft is ready.')).toBeInTheDocument()
    expect(screen.getByRole('textbox', { name: 'Message' })).toBeInTheDocument()
    expect(drafting.at(-1)).toBe(false)
  })

  it('shows a failed draft as SMS does, in a card with Try again', async () => {
    api.mock('POST /v1/outreach/email/draft', {
      status: 502,
      data: { message: 'nope' },
    })
    render(<Harness ownWords={false} />)

    expect(
      await screen.findByText(
        "We couldn't draft your email. Try again, or write your own below.",
      ),
    ).toBeInTheDocument()
    expect(
      screen.getByRole('button', { name: 'Try again' }),
    ).toBeInTheDocument()
  })

  it('retries a failed first draft over what was typed since', async () => {
    const user = userEvent.setup()
    api.mock('POST /v1/outreach/email/draft', {
      status: 502,
      data: { message: 'nope' },
    })
    render(<Harness ownWords={false} />)
    await screen.findByText(
      "We couldn't draft your email. Try again, or write your own below.",
    )
    await user.type(screen.getByRole('textbox', { name: 'Subject' }), 'Hi')

    api.mock('POST /v1/outreach/email/draft', { status: 200, data: AI_DRAFT })
    await user.click(screen.getByRole('button', { name: 'Try again' }))

    await waitFor(() => expect(latest.subject).toBe('Meet your neighbor'))
  })

  it('saves a button from its dialog, needing both its words and a link, then removes it', async () => {
    const user = userEvent.setup()
    render(<Harness />)

    await user.click(screen.getByTestId('email-letter-add-button'))
    const dialog = await screen.findByRole('dialog', { name: 'Button' })
    await user.click(
      within(dialog).getByRole('button', { name: 'Save button' }),
    )
    expect(
      within(dialog).getByText('Add the words on your button.'),
    ).toBeInTheDocument()
    expect(
      within(dialog).getByText('Add the link this button opens.'),
    ).toBeInTheDocument()
    expect(
      within(dialog).queryByRole('button', { name: /Remove button/ }),
    ).toBeNull()

    await user.type(within(dialog).getByLabelText('Button text'), 'Volunteer')
    await user.type(within(dialog).getByLabelText('Link'), 'https://ex.org')
    await user.click(
      within(dialog).getByRole('button', { name: 'Save button' }),
    )

    await waitFor(() =>
      expect(screen.queryByRole('dialog', { name: 'Button' })).toBeNull(),
    )
    expect(latest.buttonLabel).toBe('Volunteer')
    expect(latest.buttonUrl).toBe('https://ex.org')
    expect(screen.getByTestId('email-letter-button')).toHaveTextContent(
      'Volunteer',
    )

    await user.click(screen.getByTestId('email-letter-button'))
    const again = await screen.findByRole('dialog', { name: 'Button' })
    await user.click(
      within(again).getByRole('button', { name: /Remove button/ }),
    )
    expect(latest.buttonLabel).toBe('')
    expect(latest.buttonUrl).toBe('')
    expect(
      await screen.findByRole('button', { name: 'Add button' }),
    ).toBeInTheDocument()
  })

  it('opens a picked photo on the 3:2 crop and saves the uploaded cut', async () => {
    const user = userEvent.setup()
    const cut = new File(['cut'], 'street.jpeg', { type: 'image/jpeg' })
    vi.mocked(loadImage).mockResolvedValue(new Image())
    vi.mocked(fitEmailImage).mockResolvedValue(cut)
    vi.mocked(uploadEmailImage).mockResolvedValue('https://cdn.ex/photo.jpeg')
    render(<Harness />)

    const file = new File(['img'], 'street.png', { type: 'image/png' })
    await user.upload(screen.getByLabelText('Photo (optional)'), file)

    const dialog = await screen.findByRole('dialog', { name: 'Crop photo' })
    expect(
      within(dialog).getByRole('tab', { name: 'Crop to 3:2' }),
    ).toHaveAttribute('aria-selected', 'true')
    expect(within(dialog).getByTestId('cropper')).toBeInTheDocument()
    expect(
      within(dialog).getByText(
        'Photos are cropped to 3:2 so they fit your email.',
      ),
    ).toBeInTheDocument()
    await user.click(within(dialog).getByRole('button', { name: 'Save' }))

    await waitFor(() =>
      expect(latest.photoUrl).toBe('https://cdn.ex/photo.jpeg'),
    )
    expect(fitEmailImage).toHaveBeenCalledWith(file, expect.any(Image), {
      x: 10,
      y: 20,
      width: 300,
      height: 200,
    })
    expect(uploadEmailImage).toHaveBeenCalledWith(false, cut, 'image/jpeg')
    expect(
      screen.getByRole('button', { name: 'Edit photo' }),
    ).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: 'Edit photo' }))
    const edit = await screen.findByRole('dialog', { name: 'Crop photo' })
    await user.click(within(edit).getByRole('button', { name: /Remove photo/ }))
    expect(latest.photoUrl).toBe('')
  })

  it('saves the whole image, uncropped, after Show whole image', async () => {
    const user = userEvent.setup()
    const cut = new File(['cut'], 'flyer.jpeg', { type: 'image/jpeg' })
    vi.mocked(loadImage).mockResolvedValue(new Image())
    vi.mocked(fitEmailImage).mockResolvedValue(cut)
    vi.mocked(uploadEmailImage).mockResolvedValue('https://cdn.ex/flyer.jpeg')
    render(<Harness />)

    const file = new File(['img'], 'flyer.png', { type: 'image/png' })
    await user.upload(screen.getByLabelText('Photo (optional)'), file)
    const dialog = await screen.findByRole('dialog', { name: 'Crop photo' })
    await user.click(
      within(dialog).getByRole('tab', { name: 'Show whole image' }),
    )
    await user.click(within(dialog).getByRole('button', { name: 'Save' }))

    await waitFor(() =>
      expect(latest.photoUrl).toBe('https://cdn.ex/flyer.jpeg'),
    )
    expect(fitEmailImage).toHaveBeenCalledWith(file, expect.any(Image), null)
  })

  it('swaps Save for Choose another photo when the image cannot be cut', async () => {
    const user = userEvent.setup()
    vi.mocked(loadImage).mockResolvedValue(new Image())
    vi.mocked(fitEmailImage).mockResolvedValue(null)
    render(<Harness />)

    await user.upload(
      screen.getByLabelText('Photo (optional)'),
      new File(['img'], 'huge.png', { type: 'image/png' }),
    )
    const dialog = await screen.findByRole('dialog', { name: 'Crop photo' })
    await user.click(within(dialog).getByRole('button', { name: 'Save' }))

    expect(
      await within(dialog).findByText(
        "We couldn't crop that image. Choose another.",
      ),
    ).toBeInTheDocument()
    expect(
      within(dialog).getByRole('button', { name: 'Choose another photo' }),
    ).toBeInTheDocument()
    expect(within(dialog).queryByRole('button', { name: 'Save' })).toBeNull()
    expect(uploadEmailImage).not.toHaveBeenCalled()
    expect(latest.photoUrl ?? '').toBe('')
  })

  it('uploads a signature image whole, with no crop dialog', async () => {
    const user = userEvent.setup()
    const fitted = new File(['sig'], 'sig.jpeg', { type: 'image/jpeg' })
    vi.mocked(loadImage).mockResolvedValue(new Image())
    vi.mocked(fitEmailImage).mockResolvedValue(fitted)
    vi.mocked(uploadEmailImage).mockResolvedValue('https://cdn.ex/sig.jpeg')
    render(<Harness />)

    const file = new File(['img'], 'sig.png', { type: 'image/png' })
    await user.click(
      screen.getByRole('button', { name: 'Add signature image' }),
    )
    await user.upload(screen.getByLabelText('Photo (optional)'), file)

    await waitFor(() =>
      expect(latest.signatureImageUrl).toBe('https://cdn.ex/sig.jpeg'),
    )
    expect(fitEmailImage).toHaveBeenCalledWith(file, expect.any(Image), null)
    expect(screen.queryByRole('dialog', { name: 'Crop photo' })).toBeNull()
  })

  it("says a signature image that won't decode can't be used", async () => {
    const user = userEvent.setup()
    vi.mocked(loadImage).mockResolvedValue(null)
    render(<Harness />)

    await user.click(
      screen.getByRole('button', { name: 'Add signature image' }),
    )
    await user.upload(
      screen.getByLabelText('Photo (optional)'),
      new File(['bad'], 'broken.png', { type: 'image/png' }),
    )

    expect(
      await screen.findByText("We couldn't use that image. Choose another."),
    ).toBeInTheDocument()
    expect(fitEmailImage).not.toHaveBeenCalled()
    expect(uploadEmailImage).not.toHaveBeenCalled()
  })

  it('starts on cyan and changes color from the Color popover', async () => {
    const user = userEvent.setup()
    render(<Harness />)
    expect(latest.theme).toBe('cyan')

    await user.click(screen.getByRole('button', { name: 'Color: Cyan' }))
    await user.click(await screen.findByRole('radio', { name: 'Lavender' }))

    expect(latest.theme).toBe('lavender')
    expect(
      screen.getByRole('button', { name: 'Color: Lavender' }),
    ).toBeInTheDocument()
  })

  it('fills the subject, headline and both texts from the AI draft, never the button', async () => {
    api.mock('POST /v1/outreach/email/draft', { status: 200, data: AI_DRAFT })
    render(<Harness ownWords={false} />)

    await waitFor(() => expect(latest.subject).toBe('Meet your neighbor'))
    expect(latest.title).toBe('Hello, Maplewood')
    expect(latest.message).toBe('I am running for council.')
    expect(latest.message2).toBe('Come say hello on Saturday.')
    expect(latest.buttonLabel).toBe('')
    expect(toContent(latest).blocks.map((b) => b.type)).toEqual([
      'heading',
      'paragraph',
      'paragraph',
    ])
  })

  it('starts the signature from the owner on Write my own message', async () => {
    render(
      <Harness
        signatureDefaults={{
          name: 'Dana Ortiz',
          office: 'Candidate for City Council',
        }}
      />,
    )

    expect(await screen.findByDisplayValue('Dana Ortiz')).toHaveAccessibleName(
      'Your name in the signature',
    )
    expect(
      screen.getByDisplayValue('Candidate for City Council'),
    ).toBeInTheDocument()
  })

  it("starts a Serve signature from the official's name and office", async () => {
    render(
      <Harness
        surface={SERVE_EMAIL_SURFACE}
        signatureDefaults={{ name: 'Dana Ortiz', office: 'Mayor' }}
      />,
    )

    await waitFor(() => expect(latest.signatureName).toBe('Dana Ortiz'))
    expect(latest.signatureOffice).toBe('Mayor')
  })

  it('never replaces a signature already written', async () => {
    render(
      <Harness
        start={{
          ...initialLetterCompose(),
          signatureName: 'Dana R. Ortiz',
          signatureOffice: '',
        }}
        signatureDefaults={{
          name: 'Dana Ortiz',
          office: 'Candidate for City Council',
        }}
      />,
    )

    await waitFor(() =>
      expect(latest.signatureOffice).toBe('Candidate for City Council'),
    )
    expect(latest.signatureName).toBe('Dana R. Ortiz')
  })

  it('fills the signature once, so a cleared one stays clear', async () => {
    const user = userEvent.setup()
    render(<Harness signatureDefaults={{ name: 'Dana Ortiz', office: '' }} />)

    const name = await screen.findByDisplayValue('Dana Ortiz')
    await user.clear(name)
    await user.tab()

    expect(latest.signatureName).toBe('')
  })

  it("takes the AI draft's signature over the owner's, after the draft lands", async () => {
    api.mock('POST /v1/outreach/email/draft', {
      status: 200,
      data: {
        ...AI_DRAFT,
        content: {
          ...AI_DRAFT.content,
          blocks: [
            {
              type: 'signature' as const,
              name: 'Dana M. Ortiz',
              office: '',
              imageUrl: '',
              profileUrl: '',
            },
          ],
        },
      },
    })
    render(
      <Harness
        ownWords={false}
        signatureDefaults={{
          name: 'Dana Ortiz',
          office: 'Candidate for City Council',
        }}
      />,
    )

    await waitFor(() => expect(latest.subject).toBe('Meet your neighbor'))
    await waitFor(() =>
      expect(latest.signatureOffice).toBe('Candidate for City Council'),
    )
    expect(latest.signatureName).toBe('Dana M. Ortiz')
  })

  it('links My public profile to the live profile in a new tab', () => {
    render(<Harness profileUrl="https://goodparty.org/people/dana-ortiz" />)

    const link = screen.getByRole('link', { name: 'My public profile' })
    expect(link).toHaveAttribute(
      'href',
      'https://goodparty.org/people/dana-ortiz',
    )
    expect(link).toHaveAttribute('target', '_blank')
    expect(link).toHaveAttribute('rel', 'noopener noreferrer')
  })

  it('leaves My public profile out without a live profile', () => {
    render(<Harness />)

    expect(screen.queryByText('My public profile')).toBeNull()
  })

  it("starts the profile row on the signature fields' text edge", () => {
    render(<Harness profileUrl="https://goodparty.org/people/dana-ortiz" />)

    // The fields sit in a 1px border with 8px padding at every width, so the
    // row takes the same pair.
    const row = screen.getByTestId('email-letter-profile-link').parentElement
    const field = screen.getByRole('textbox', {
      name: 'Your name in the signature',
    }).parentElement
    for (const cls of ['px-2', 'border']) {
      expect(field?.className.split(' ')).toContain(cls)
    }
    expect(row?.className.split(' ')).toEqual(
      expect.arrayContaining(['px-2', 'border-x', 'border-transparent']),
    )
  })
})
