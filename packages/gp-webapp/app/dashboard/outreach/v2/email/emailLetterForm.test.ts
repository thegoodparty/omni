import { describe, expect, it } from 'vitest'
import {
  EMAIL_LAYOUT_PRESETS,
  EmailContentDraftSchema,
  EmailContentSchema,
} from '@goodparty_org/contracts'
import {
  applyImprovedDraft,
  composeIssues,
  fromContent,
  initialCompose,
  initialLetterCompose,
  lookStepIssue,
  serverFieldError,
  toAiFields,
  toContent,
  writeStepIssues,
  type EmailComposeState,
} from './emailForm.util'
import {
  EMAIL_STEP_ORDER,
  emailStepOrder,
  LETTER_STEP_ORDER,
} from './emailFlow.util'

const PHOTO = 'https://assets.example.com/email-images/org/a.png'
const PHOTO2 = 'https://assets.example.com/email-images/org/b.png'
const SIGNATURE = 'https://assets.example.com/email-images/org/sig.png'

const full = (
  overrides: Partial<EmailComposeState> = {},
): EmailComposeState => ({
  ...initialLetterCompose(),
  subject: 'October',
  title: 'Ward 2 update',
  message: 'Hi {{first_name}},\n\nThe park reopens Saturday.',
  photoUrl: PHOTO,
  photo2Url: PHOTO2,
  message2: 'Come say hello.',
  buttonLabel: 'RSVP',
  buttonUrl: 'https://example.com/rsvp',
  signatureName: 'Dana Ortiz',
  signatureOffice: 'Candidate for City Council',
  signatureImageUrl: SIGNATURE,
  ...overrides,
})

describe('photo_letter form', () => {
  it('starts a new letter on the preset default color, cyan', () => {
    const state = initialLetterCompose()
    expect(state.layout).toBe('photo_letter')
    expect(state.theme).toBe('cyan')
    expect(EMAIL_LAYOUT_PRESETS.photo_letter.defaultTheme).toBe('cyan')
  })

  it('builds the blocks in the fixed order, each text one paragraph', () => {
    const content = toContent(full())
    expect(content.layout).toBe('photo_letter')
    expect(content.blocks).toEqual([
      { type: 'image', url: PHOTO, alt: '' },
      { type: 'heading', text: 'Ward 2 update', level: 1 },
      {
        type: 'paragraph',
        text: 'Hi {{first_name}},\n\nThe park reopens Saturday.',
      },
      { type: 'image', url: PHOTO2, alt: '' },
      { type: 'paragraph', text: 'Come say hello.' },
      { type: 'button', label: 'RSVP', url: 'https://example.com/rsvp' },
      {
        type: 'signature',
        name: 'Dana Ortiz',
        office: 'Candidate for City Council',
        imageUrl: SIGNATURE,
        profileUrl: '',
      },
    ])
    expect(EmailContentSchema.safeParse(content).success).toBe(true)
  })

  it('leaves every optional part out while empty', () => {
    const content = toContent({ ...initialLetterCompose(), message: 'Hi' })
    expect(content.blocks).toEqual([{ type: 'paragraph', text: 'Hi' }])
  })

  it('keeps the first text in place so a second photo or text keeps its slot', () => {
    const content = toContent({
      ...initialLetterCompose(),
      photo2Url: PHOTO2,
      message2: 'Later',
    })
    expect(content.blocks.map((b) => b.type)).toEqual([
      'paragraph',
      'image',
      'paragraph',
    ])
    expect(EmailContentDraftSchema.safeParse(content).success).toBe(true)
    const back = fromContent(content)
    expect(back.photoUrl).toBe('')
    expect(back.photo2Url).toBe(PHOTO2)
    expect(back.message).toBe('')
    expect(back.message2).toBe('Later')
  })

  it('reads a draft without its first text into the right slots', () => {
    const twoPhotos = fromContent({
      ...toContent(initialLetterCompose()),
      blocks: [
        { type: 'image', url: PHOTO, alt: '' },
        { type: 'image', url: PHOTO2, alt: '' },
        { type: 'paragraph', text: 'Later' },
      ],
    })
    expect(twoPhotos.photoUrl).toBe(PHOTO)
    expect(twoPhotos.photo2Url).toBe(PHOTO2)
    expect(twoPhotos.message).toBe('')
    expect(twoPhotos.message2).toBe('Later')

    const afterHeading = fromContent({
      ...toContent(initialLetterCompose()),
      blocks: [
        { type: 'heading', text: 'Ward 2 update', level: 1 },
        { type: 'image', url: PHOTO2, alt: '' },
        { type: 'paragraph', text: 'Later' },
      ],
    })
    expect(afterHeading.photoUrl).toBe('')
    expect(afterHeading.photo2Url).toBe(PHOTO2)
    expect(afterHeading.message2).toBe('Later')
    expect(
      toContent({ ...initialLetterCompose(), ...afterHeading }).blocks.map(
        (b) => b.type,
      ),
    ).toEqual(['heading', 'paragraph', 'image', 'paragraph'])
  })

  it('reads its own blocks back into the same form', () => {
    const state = full()
    const { pristine: _pristine, ...expected } = state
    expect(fromContent(toContent(state))).toEqual(expected)
  })

  it('leaves the original layouts as they were', () => {
    const classic = { ...initialCompose(), subject: 'Hi', message: 'Hello' }
    expect(classic.layout).toBe('personal_letter')
    expect(classic.message2).toBeUndefined()
    expect(toContent(classic).blocks).toEqual([
      { type: 'paragraph', text: 'Hello' },
    ])
  })

  it('says what each field needs, on that field', () => {
    const state = full({
      subject: '',
      message: '',
      signatureName: '',
      buttonUrl: '',
    })
    const issues = writeStepIssues(state, true)
    expect(issues.subject).toBe('Add a subject line.')
    expect(issues.message).toBe('Write your message.')
    expect(issues.signature).toBe('Add your name to the signature.')
    expect(issues.button).toBe('Add the link this button opens.')
    expect(lookStepIssue(state)).toBeUndefined()
    expect(composeIssues(full(), true)).toEqual({})
  })

  it('maps a refused block to the second photo or text', () => {
    const state = full()
    expect(
      serverFieldError(state, 'Finish the email. Block 4: Bad image')?.field,
    ).toBe('photo2')
    expect(
      serverFieldError(state, 'Finish the email. Block 5: Too long')?.field,
    ).toBe('message2')
    expect(
      serverFieldError(state, 'Finish the email. Block 7: Bad name')?.field,
    ).toBe('signature')
  })

  it('sends both texts to Improve and takes both back, never the button', () => {
    const state = full()
    expect(toAiFields(state)).toEqual({
      subject: 'October',
      headline: 'Ward 2 update',
      body: 'Hi {{first_name}},\n\nThe park reopens Saturday.',
      body2: 'Come say hello.',
      buttonLabel: null,
    })
    const improved = applyImprovedDraft(state, {
      subject: 'Better',
      headline: null,
      body: 'Body one',
      body2: 'Body two',
      buttonLabel: 'Go now',
    })
    expect(improved.message).toBe('Body one')
    expect(improved.message2).toBe('Body two')
    expect(improved.title).toBe('Ward 2 update')
    expect(improved.buttonLabel).toBe('RSVP')
  })

  it('has no look step', () => {
    expect(emailStepOrder(initialLetterCompose())).toBe(LETTER_STEP_ORDER)
    expect(LETTER_STEP_ORDER).not.toContain('look')
    expect(emailStepOrder(initialCompose())).toBe(EMAIL_STEP_ORDER)
  })
})
