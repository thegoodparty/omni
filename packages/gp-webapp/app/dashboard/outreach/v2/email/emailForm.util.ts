import {
  EMAIL_BLOCK_BUTTON_LABEL_MAX_LENGTH,
  EMAIL_HEADING_MAX_LENGTH,
  EMAIL_LAYOUT_PRESETS,
  EMAIL_PARAGRAPH_MAX_LENGTH,
  EmailContentDraftSchema,
  EmailContentSchema,
  EMAIL_SIGNATURE_NAME_MAX_LENGTH,
  EMAIL_SIGNATURE_OFFICE_MAX_LENGTH,
  type EmailAiDraftFields,
  type EmailAiDraftResponse,
  type EmailBlockDraft,
  type EmailContentDraft,
  type EmailContentView,
  type EmailLayoutPresetKey,
  type EmailThemeKey,
} from '@goodparty_org/contracts'

export type PhotoPosition = 'top' | 'bottom'

// The compose form. It is saved, previewed and sent as blocks (`toContent`);
// a draft's blocks load back into it with `fromContent`.
export interface EmailComposeState {
  layout: EmailLayoutPresetKey
  theme: EmailThemeKey
  subject: string
  title: string
  message: string
  photoUrl: string
  // Where the photo sits in the email, in every layout.
  photoPosition: PhotoPosition
  buttonLabel: string
  buttonUrl: string
  // Add a button pressed on the look step, before anything is typed into it.
  buttonAdded?: boolean
  // The photo_letter's own parts. Left out of the original layouts' state.
  message2?: string
  photo2Url?: string
  signatureName?: string
  signatureOffice?: string
  signatureImageUrl?: string
  // The writing as the last AI draft left it, so Regenerate knows whether it
  // would throw away the user's own edits. Kept in state so it survives
  // leaving compose and coming back.
  pristine?: string
}

export type ComposeField =
  | 'subject'
  | 'title'
  | 'message'
  | 'photo'
  | 'button'
  | 'message2'
  | 'photo2'
  | 'signature'

export type ComposeIssues = Partial<Record<ComposeField, string>>

export interface ComposeFieldError {
  field: ComposeField
  message: string
}

export const DEFAULT_EMAIL_LAYOUT: EmailLayoutPresetKey = 'personal_letter'

export const initialCompose = (): EmailComposeState => ({
  layout: DEFAULT_EMAIL_LAYOUT,
  theme: EMAIL_LAYOUT_PRESETS[DEFAULT_EMAIL_LAYOUT].defaultTheme,
  subject: '',
  title: '',
  message: '',
  photoUrl: '',
  photoPosition: 'top',
  buttonLabel: '',
  buttonUrl: '',
})

export const LETTER_LAYOUT: EmailLayoutPresetKey = 'photo_letter'

export const isLetter = (state: Pick<EmailComposeState, 'layout'>): boolean =>
  state.layout === LETTER_LAYOUT

// A new email in the photo_letter editor, on its default color.
export const initialLetterCompose = (): EmailComposeState => ({
  ...initialCompose(),
  layout: LETTER_LAYOUT,
  theme: EMAIL_LAYOUT_PRESETS[LETTER_LAYOUT].defaultTheme,
  message2: '',
  photo2Url: '',
  signatureName: '',
  signatureOffice: '',
  signatureImageUrl: '',
})

// Spaces around the mark are optional: "##Why", " ## Why" and "## Why" all
// read as a subheading, since a missed space is not something people notice.
const SUBHEADING_MARK = /^\s*##\s*/

// A blank line starts a new paragraph and a line starting with `##` is a
// subheading.
export const messageToBlocks = (message: string): EmailBlockDraft[] => {
  const blocks: EmailBlockDraft[] = []
  const chunks = message.replace(/\r\n?/g, '\n').split(/\n[ \t]*\n/)
  for (const chunk of chunks) {
    let lines: string[] = []
    const flush = () => {
      const text = lines.join('\n').trim()
      if (text) blocks.push({ type: 'paragraph', text })
      lines = []
    }
    for (const line of chunk.split('\n')) {
      const mark = SUBHEADING_MARK.exec(line)
      if (mark) {
        flush()
        blocks.push({
          type: 'heading',
          text: line.slice(mark[0].length).trim(),
          level: 2,
        })
      } else {
        lines.push(line)
      }
    }
    flush()
  }
  return blocks
}

// The form as blocks, in the order the layout usually has them: photo, title,
// message, button. A photo moved to the bottom goes last in every layout.
export const toContent = (state: EmailComposeState): EmailContentDraft => {
  const { layout } = state
  if (isLetter(state)) return toLetterContent(state)
  const photo: EmailBlockDraft[] = state.photoUrl
    ? [{ type: 'image', url: state.photoUrl, alt: '' }]
    : []
  const title: EmailBlockDraft[] = state.title.trim()
    ? [{ type: 'heading', text: state.title, level: 1 }]
    : []
  const body = messageToBlocks(state.message)
  const button: EmailBlockDraft[] =
    state.buttonLabel.trim() || state.buttonUrl.trim()
      ? [{ type: 'button', label: state.buttonLabel, url: state.buttonUrl }]
      : []
  const blocks =
    state.photoPosition === 'bottom'
      ? [...title, ...body, ...button, ...photo]
      : layout === 'long_update'
        ? [...title, ...photo, ...body, ...button]
        : [...photo, ...title, ...body, ...button]
  return { layout, theme: state.theme, subject: state.subject, blocks }
}

// The fixed photo_letter order: photo, headline, text, photo, text, button,
// signature. Each text is one paragraph block (a blank line inside it still
// splits paragraphs in the render), and the first text is always there, even
// empty, so the second photo and text keep their slots when it is not written
// yet. gp-api sets the profile link.
const toLetterContent = (state: EmailComposeState): EmailContentDraft => {
  const blocks: EmailBlockDraft[] = []
  if (state.photoUrl)
    blocks.push({ type: 'image', url: state.photoUrl, alt: '' })
  if (state.title.trim()) {
    blocks.push({ type: 'heading', text: state.title, level: 1 })
  }
  blocks.push({ type: 'paragraph', text: state.message.trim() })
  if (state.photo2Url) {
    blocks.push({ type: 'image', url: state.photo2Url, alt: '' })
  }
  const message2 = (state.message2 ?? '').trim()
  if (message2) blocks.push({ type: 'paragraph', text: message2 })
  if (state.buttonLabel.trim() || state.buttonUrl.trim()) {
    blocks.push({
      type: 'button',
      label: state.buttonLabel,
      url: state.buttonUrl,
    })
  }
  const name = (state.signatureName ?? '').trim()
  const office = (state.signatureOffice ?? '').trim()
  const imageUrl = state.signatureImageUrl ?? ''
  if (name || office || imageUrl) {
    blocks.push({ type: 'signature', name, office, imageUrl, profileUrl: '' })
  }
  return {
    layout: state.layout,
    theme: state.theme,
    subject: state.subject,
    blocks,
  }
}

// A photo_letter's blocks back into its form: a photo before the first text
// is the top photo, one after it the second; the first text is the message,
// the next one the second text.
const fromLetterContent = (
  content: EmailContentView | EmailContentDraft,
): Omit<EmailComposeState, 'pristine'> => {
  const state = initialLetterCompose()
  const { structure } = EMAIL_LAYOUT_PRESETS[LETTER_LAYOUT]
  // Walks the slots the way the schema's `followsStructure` does, so a saved
  // draft that skips a part (no first text, no top photo) keeps every block
  // in its own slot instead of shifting into the one before it.
  let slot = 0
  for (const block of content.blocks) {
    while (slot < structure.length && structure[slot] !== block.type) slot += 1
    if (slot === structure.length) break
    if (block.type === 'image') {
      if (slot === 0) state.photoUrl = block.url
      else state.photo2Url = block.url
    } else if (block.type === 'heading') {
      state.title = block.text
    } else if (block.type === 'paragraph') {
      if (slot === 2) state.message = block.text
      else state.message2 = block.text
    } else if (block.type === 'button') {
      state.buttonLabel = block.label
      state.buttonUrl = block.url
    } else if (block.type === 'signature') {
      state.signatureName = block.name
      state.signatureOffice = block.office
      state.signatureImageUrl = block.imageUrl
    }
    slot += 1
  }
  return { ...state, theme: content.theme, subject: content.subject }
}

// Saved or AI-drafted blocks back into the form. The first headline is the
// title, paragraphs join with blank lines, a subheading becomes a `## ` line
// and dividers are dropped. Keeps only the first photo and button.
export const fromContent = (
  content: EmailContentView | EmailContentDraft,
): Omit<EmailComposeState, 'pristine'> => {
  const { layout } = content
  if (layout === LETTER_LAYOUT) return fromLetterContent(content)
  const parts: string[] = []
  let title: string | null = null
  let photo: { url: string; position: PhotoPosition } | null = null
  let button: { label: string; url: string } | null = null
  for (const block of content.blocks) {
    if (block.type === 'heading') {
      if (block.level === 1 && title === null) {
        title = block.text
      } else if (block.text.trim()) {
        parts.push(`## ${block.text.trim()}`)
      }
    } else if (block.type === 'paragraph') {
      if (block.text.trim()) parts.push(block.text.trim())
    } else if (block.type === 'image') {
      photo ??= {
        url: block.url,
        position: parts.length > 0 || button !== null ? 'bottom' : 'top',
      }
    } else if (block.type === 'button') {
      button ??= { label: block.label, url: block.url }
    }
  }
  return {
    layout,
    theme: content.theme,
    subject: content.subject,
    title: title ?? '',
    message: parts.join('\n\n'),
    photoUrl: photo?.url ?? '',
    photoPosition: photo?.position ?? 'top',
    buttonLabel: button?.label ?? '',
    buttonUrl: button?.url ?? '',
  }
}

// Nothing written yet. An uploaded photo or a typed link doesn't count, since
// the AI draft keeps both.
export const hasNoWriting = (state: EmailComposeState): boolean =>
  !state.subject.trim() &&
  !state.title.trim() &&
  !state.message.trim() &&
  !(state.message2 ?? '').trim() &&
  !state.buttonLabel.trim()

export const isUntouched = (state: EmailComposeState): boolean =>
  hasNoWriting(state) &&
  !state.photoUrl &&
  !state.buttonUrl.trim() &&
  !state.photo2Url &&
  !(state.signatureName ?? '').trim() &&
  !(state.signatureOffice ?? '').trim() &&
  !state.signatureImageUrl

export const snapshot = (state: EmailComposeState): string =>
  JSON.stringify(
    isLetter(state)
      ? [state.subject, state.title, state.message, state.message2 ?? '']
      : [state.subject, state.title, state.message, state.buttonLabel],
  )

// A layout pick keeps every field. The theme follows the layout unless the
// user picked one.
export const switchLayout = (
  state: EmailComposeState,
  layout: EmailLayoutPresetKey,
): EmailComposeState => ({
  ...state,
  layout,
  theme:
    state.theme === EMAIL_LAYOUT_PRESETS[state.layout].defaultTheme
      ? EMAIL_LAYOUT_PRESETS[layout].defaultTheme
      : state.theme,
})

// The AI draft fills the form, keeping the user's layout, a photo they
// uploaded and a link they typed. A field the draft leaves out keeps its
// value.
export const fillFromAiDraft = (
  state: EmailComposeState,
  content: EmailContentView,
): EmailComposeState => {
  const drafted = fromContent(content)
  const next: EmailComposeState = {
    ...state,
    subject: drafted.subject,
    title: drafted.title || state.title,
    message: drafted.message,
    buttonLabel: drafted.buttonLabel || state.buttonLabel,
    buttonUrl: state.buttonUrl.trim() ? state.buttonUrl : drafted.buttonUrl,
  }
  return { ...next, pristine: snapshot(next) }
}

const signatureOf = (content: EmailContentView) => {
  for (const block of content.blocks) {
    if (block.type === 'signature') return block
  }
  return null
}

// The live public profile gp-api put on a saved signature, or empty.
export const signatureProfileUrl = (content: EmailContentView): string =>
  signatureOf(content)?.profileUrl ?? ''

// Fills only an empty name or office, so nothing typed is replaced.
export const withSignatureDefaults = (
  state: EmailComposeState,
  defaults: { name: string; office: string },
): EmailComposeState => ({
  ...state,
  signatureName: (state.signatureName ?? '').trim()
    ? state.signatureName
    : defaults.name || state.signatureName,
  signatureOffice: (state.signatureOffice ?? '').trim()
    ? state.signatureOffice
    : defaults.office || state.signatureOffice,
})

// A photo_letter's AI draft fills the subject, the headline and both texts.
// It never writes the button (it needs the sender's own link) and leaves the
// photos as they are; a signature it returns fills only an empty name or
// office.
export const fillLetterFromAiDraft = (
  state: EmailComposeState,
  draft: EmailAiDraftResponse,
): EmailComposeState => {
  const next: EmailComposeState = withSignatureDefaults(
    {
      ...state,
      subject: draft.subject,
      title: draft.headline ?? state.title,
      message: draft.body,
      message2: draft.body2 ?? '',
    },
    signatureOf(draft.content) ?? { name: '', office: '' },
  )
  return { ...next, pristine: snapshot(next) }
}

// What "Improve with AI" sends: the form as the draft endpoint's fields.
export const toAiFields = (state: EmailComposeState): EmailAiDraftFields =>
  isLetter(state)
    ? {
        subject: state.subject.trim(),
        headline: state.title.trim() || null,
        body: state.message.trim(),
        body2: (state.message2 ?? '').trim() || null,
        buttonLabel: null,
      }
    : {
        subject: state.subject.trim(),
        headline: state.title.trim() || null,
        body: state.message.trim(),
        buttonLabel: state.buttonLabel.trim() || null,
      }

// The improved text goes back into its fields. A suggested button label is
// taken only where there is a button to label.
export const applyImprovedDraft = (
  state: EmailComposeState,
  draft: EmailAiDraftFields,
): EmailComposeState => ({
  ...state,
  subject: draft.subject,
  title: draft.headline || state.title,
  message: draft.body,
  ...(isLetter(state) ? { message2: draft.body2 ?? state.message2 ?? '' } : {}),
  // The photo_letter's button is the sender's own, so Improve leaves it.
  buttonLabel:
    !isLetter(state) && draft.buttonLabel && state.buttonLabel.trim()
      ? draft.buttonLabel
      : state.buttonLabel,
})

const EMPTY_MESSAGE = 'This can’t be empty'

// In a photo_letter the same block type fills two fields: a photo or text
// after the first text is the second one.
const letterFieldAt = (
  blocks: readonly EmailBlockDraft[],
  index: number,
): ComposeField => {
  const block = blocks[index]
  if (!block) return 'message'
  const textsBefore = blocks
    .slice(0, index)
    .filter((b) => b.type === 'paragraph').length
  switch (block.type) {
    case 'image':
      return textsBefore === 0 ? 'photo' : 'photo2'
    case 'paragraph':
      return textsBefore === 0 ? 'message' : 'message2'
    case 'signature':
      return 'signature'
    default:
      return fieldOf(block)
  }
}

const fieldAt = (content: EmailContentDraft, index: number): ComposeField => {
  if (content.layout === LETTER_LAYOUT) {
    return letterFieldAt(content.blocks, index)
  }
  const block = content.blocks[index]
  return block ? fieldOf(block) : 'message'
}

const fieldOf = (block: EmailBlockDraft): ComposeField => {
  switch (block.type) {
    case 'heading':
      return block.level === 1 ? 'title' : 'message'
    case 'image':
      return 'photo'
    case 'button':
      return 'button'
    case 'paragraph':
    case 'divider':
    case 'signature':
      return 'message'
  }
}

const withPeriod = (text: string): string =>
  /[.!?]$/.test(text) ? text : `${text}.`

const tooLong = (block: EmailBlockDraft, key: unknown): string => {
  switch (block.type) {
    case 'heading':
      return block.level === 1
        ? `Keep the title under ${EMAIL_HEADING_MAX_LENGTH} characters.`
        : `Keep each subheading under ${EMAIL_HEADING_MAX_LENGTH} characters.`
    case 'paragraph':
      return `Keep each paragraph under ${EMAIL_PARAGRAPH_MAX_LENGTH.toLocaleString('en-US')} characters.`
    case 'image':
      return 'Upload the photo again.'
    case 'button':
      return key === 'label'
        ? `Keep the button text under ${EMAIL_BLOCK_BUTTON_LABEL_MAX_LENGTH} characters.`
        : 'Use a shorter link.'
    case 'divider':
      return 'Shorten your message.'
    case 'signature':
      return key === 'office'
        ? `Keep your office under ${EMAIL_SIGNATURE_OFFICE_MAX_LENGTH} characters.`
        : `Keep your name under ${EMAIL_SIGNATURE_NAME_MAX_LENGTH} characters.`
  }
}

const missing = (block: EmailBlockDraft, key: unknown): string => {
  switch (block.type) {
    case 'heading':
      return 'Write the subheading after ##, or remove that line.'
    case 'paragraph':
    case 'divider':
      return 'Write your message.'
    case 'signature':
      return key === 'imageUrl'
        ? 'Upload your signature again.'
        : 'Add your name to the signature.'
    case 'image':
      return 'Upload the photo again.'
    case 'button':
      return key === 'url'
        ? 'Add the link this button opens.'
        : 'Add the button text.'
  }
}

const blockMessage = (
  block: EmailBlockDraft,
  key: unknown,
  code: string,
  message: string,
): string => {
  if (code === 'too_big') return tooLong(block, key)
  if (message === EMPTY_MESSAGE) return missing(block, key)
  if (key === 'url') {
    // An empty link fails as "must start with https://", which isn't what's
    // wrong with it. A photo's link is ours, so the fix is a new upload.
    if (block.type === 'image') return 'Upload the photo again.'
    if (block.type === 'button' && !block.url.trim()) return missing(block, key)
  }
  if (block.type === 'signature' && key === 'imageUrl') {
    return 'Upload your signature again.'
  }
  return withPeriod(message)
}

// The whole-email rules, said about the field that fixes them.
const ruleIssue = (code: string, message: string): ComposeFieldError => {
  if (code === 'too_small' || message === 'Add a paragraph') {
    return { field: 'message', message: 'Write your message.' }
  }
  if (code === 'too_big') {
    return {
      field: 'message',
      message: 'Use fewer paragraphs and subheadings.',
    }
  }
  return { field: 'message', message: withPeriod(message) }
}

const findIssues = (
  state: EmailComposeState,
  final: boolean,
): ComposeFieldError[] => {
  const content = toContent(state)
  const result = (
    final ? EmailContentSchema : EmailContentDraftSchema
  ).safeParse(content)
  if (result.success) return []
  return result.error.issues.map((issue): ComposeFieldError => {
    const [root, index, key] = issue.path
    if (root === 'subject') {
      return {
        field: 'subject',
        message:
          issue.message === EMPTY_MESSAGE
            ? 'Add a subject line.'
            : issue.code === 'too_big'
              ? 'Shorten the subject line.'
              : withPeriod(issue.message),
      }
    }
    const block =
      root === 'blocks' && typeof index === 'number'
        ? content.blocks[index]
        : undefined
    if (block && key !== undefined && typeof index === 'number') {
      return {
        field: fieldAt(content, index),
        message: blockMessage(block, key, issue.code, issue.message),
      }
    }
    return ruleIssue(issue.code, issue.message)
  })
}

const byField = (found: ComposeFieldError[]): ComposeIssues => {
  const issues: ComposeIssues = {}
  for (const { field, message } of found) issues[field] ??= message
  return issues
}

// Plain errors keyed by the field that fixes them. `final` checks what can be
// sent (after Next); otherwise only what's wrong even while typing.
export const composeIssues = (
  state: EmailComposeState,
  final: boolean,
): ComposeIssues => byField(findIssues(state, final))

export const hasIssues = (issues: ComposeIssues): boolean =>
  Object.keys(issues).length > 0

// The fields on the write step. The button is set on the look step.
const WRITE_FIELDS = ['subject', 'title', 'message', 'photo'] as const

// What the write step shows and holds Next on. The photo_letter editor holds
// every field, the button too.
export const writeStepIssues = (
  state: EmailComposeState,
  final: boolean,
): ComposeIssues => {
  const issues = composeIssues(state, final)
  if (isLetter(state)) return issues
  const picked: ComposeIssues = {}
  for (const field of WRITE_FIELDS) {
    if (issues[field]) picked[field] = issues[field]
  }
  return picked
}

// A button with text or a link shows even if it was never added on the look
// step, so a saved or AI-drafted button is never hidden.
export const hasButton = (state: EmailComposeState): boolean =>
  Boolean(state.buttonAdded) ||
  state.buttonLabel.trim() !== '' ||
  state.buttonUrl.trim() !== ''

// What holds the look step's Next: an added button needs its text and an
// https link. With no button, nothing on the step is required.
export const lookStepIssue = (state: EmailComposeState): string | undefined => {
  if (isLetter(state) || !hasButton(state)) return undefined
  const issue = composeIssues(state, true).button
  if (issue) return issue
  if (!state.buttonLabel.trim()) return 'Add the button text.'
  if (!state.buttonUrl.trim()) return 'Add the link this button opens.'
  return undefined
}

const BLOCK_ERROR = /Block (\d+): (.+)$/

// Confirm and the test send name the block they refuse, such as
// "Finish the email before sending it. Block 4: Links must start with https://".
export const isBlockError = (message: string): boolean =>
  BLOCK_ERROR.test(message)

// The refused block, said about the form field it came from. The local check
// words it in the form's terms when it finds the same problem.
export const serverFieldError = (
  state: EmailComposeState,
  message: string,
): ComposeFieldError | null => {
  const match = BLOCK_ERROR.exec(message)
  if (!match) return null
  const field = fieldAt(toContent(state), Number(match[1]) - 1)
  return {
    field,
    message:
      composeIssues(state, true)[field] ??
      (field === 'photo' || field === 'photo2'
        ? 'Upload the photo again.'
        : withPeriod(match[2]!.trim())),
  }
}
