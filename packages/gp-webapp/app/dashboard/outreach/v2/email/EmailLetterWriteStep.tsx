import { useCallback, useEffect, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import { useQuery } from '@tanstack/react-query'
import {
  EMAIL_BODY_MAX_LENGTH,
  EMAIL_HEADING_MAX_LENGTH,
  EMAIL_IMAGE_ALLOWED_MIME_TYPES,
  EMAIL_LETTER_THEMES,
  EMAIL_MERGE_TAGS,
  EMAIL_PARAGRAPH_MAX_LENGTH,
  EMAIL_POSTAL_ADDRESS,
  EMAIL_SIGNATURE_NAME_MAX_LENGTH,
  EMAIL_SIGNATURE_OFFICE_MAX_LENGTH,
  EMAIL_SUBJECT_MAX_LENGTH,
  EMAIL_THEMES,
  EmailThemeKeySchema,
  MERGE_TAGS,
  mergeTagToken,
  SOCIAL_TONE_VALUES,
  type SocialTone,
} from '@goodparty_org/contracts'
import {
  Alert,
  AlertAction,
  AlertDescription,
  AlertTitle,
  Button,
  cn,
  FilterPill,
  FilterPillGroup,
  GoodPartyOrgLogo,
  HeightTransition,
  IconButton,
  Label,
  PhoneFrame,
  Popover,
  PopoverContent,
  PopoverTrigger,
  RadioGroup,
  RadioGroupItem,
  seamlessFieldHost,
  Separator,
  Skeleton,
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
  Textarea,
  TokenField,
  Tooltip,
  TooltipContent,
  TooltipTrigger,
  type TokenFieldRef,
  type TokenSpec,
} from '@styleguide'
import {
  ClockIcon,
  InfoIcon,
  MicIcon,
  MonitorIcon,
  PencilIcon,
  PlusIcon,
  RefreshIcon,
  SmartphoneIcon,
  SmileIcon,
  SparklesIcon,
  SquareIcon,
  SunIcon,
  TargetIcon,
} from '@styleguide/components/ui/icons'
import { useIsMobile } from '@styleguide/hooks/use-mobile'
import {
  type DictationStatus,
  useDictation,
} from 'app/dashboard/shared/dictation/useDictation'
import {
  TCR_COMPLIANCE_QUERY_KEY,
  getTcrCompliance,
} from 'app/dashboard/profile/texting-compliance/util/tcrCompliance.util'
import { HiddenFileUploadInput } from '@shared/inputs/HiddenFileUploadInput'
import { Intro } from '../social/Intro'
import {
  apiErrorMessage,
  draftEmailWithAi,
  uploadEmailImage,
  useEmailSender,
} from './emailApi'
import {
  applyImprovedDraft,
  fillLetterFromAiDraft,
  hasNoWriting,
  isUntouched,
  snapshot,
  toAiFields,
  withSignatureDefaults,
  writeStepIssues,
  type ComposeField,
  type ComposeFieldError,
  type EmailComposeState,
} from './emailForm.util'
import {
  LetterButtonDialog,
  LetterEmojiDialog,
  LetterPhotoDialog,
  LetterSignatureDialog,
} from './EmailLetterDialogs'
import {
  emailImageType,
  fitEmailImage,
  loadImage,
} from './emailLetterImage.util'
import type { EmailSurface } from './emailSurface'

const FIRST_NAME_TAG = MERGE_TAGS[0]

const TOKENS: TokenSpec[] = [
  {
    id: FIRST_NAME_TAG.id,
    label: FIRST_NAME_TAG.label,
    text: mergeTagToken(FIRST_NAME_TAG.id, 'email'),
  },
  { id: 'last_name', label: 'Last name', text: EMAIL_MERGE_TAGS[1] },
]

// An empty name drops cleanly ("Hello," with no name), so the hints promise
// no fallback word.
const TOKEN_HINTS: Record<string, string> = {
  [FIRST_NAME_TAG.id]: 'Adds each person\'s first name, like "Hi Maria".',
  last_name: 'Adds each person\'s last name, like "Dear Ms. Lopez".',
}

const TONE_LABELS: Record<SocialTone, string> = {
  warm: 'Warm',
  direct: 'Direct',
  urgent: 'Urgent',
  friendly: 'Friendly',
}

const TONE_ICONS: Record<SocialTone, ReactNode> = {
  warm: <SunIcon className="size-4" />,
  direct: <TargetIcon className="size-4" />,
  urgent: <ClockIcon className="size-4" />,
  friendly: <SmileIcon className="size-4" />,
}

const ACTIVE_DICTATION: ReadonlySet<DictationStatus> = new Set([
  'requesting_mic',
  'recording',
  'stopping',
])

// Over this many words in the first message the email reads as long.
const LONG_EMAIL_WORDS = 120

// Content that mounts with the editor appears at once; anything added later
// (a photo saved, a field opened) fades in.
const SETTLE_MS = 500

type AiMode = 'auto' | 'regenerate' | 'improve'
type PhotoSlot = 1 | 2
type ImageTarget = PhotoSlot | 'signature'
type MessageSlot = 1 | 2
type Device = 'desktop' | 'phone'

// The template's own color, read from the renderer's theme so the editor
// and the sent email agree. Inline styles, since the eight colors are email
// colors, not design tokens.
const themeColors = (theme: EmailComposeState['theme']) =>
  EMAIL_THEMES[theme].colors

const wordCount = (text: string): number => {
  const words = text.trim().split(/\s+/)
  return words[0] === '' ? 0 : words.length
}

const FieldError = ({ message }: { message: string | undefined }) =>
  message ? <p className="text-xs text-destructive">{message}</p> : null

// Fades a part in when it arrives after the editor settled.
const FadeIn = ({
  since,
  className,
  children,
}: {
  since: number
  className?: string
  children: ReactNode
}) => {
  const [arrived] = useState(() => performance.now() - since > SETTLE_MS)
  return (
    <div
      className={cn(
        arrived && 'animate-in duration-150 fade-in motion-reduce:animate-none',
        className,
      )}
    >
      {children}
    </div>
  )
}

// Whether the email is drawn at desktop width. The Phone tab draws it at 375px
// on a desktop screen, and there it keeps a phone's field borders.
// A part of the email typed in place: a light field border at rest on a phone,
// empty or filled, so it reads as something to type in; on a desktop screen no
// border at rest in either tab, a darker border and a pencil on hover, and the
// field's focus ring while typing.
const InlineEdit = ({
  className,
  children,
}: {
  className?: string
  children: ReactNode
}) => {
  return (
    <div className="group/edit relative">
      <div
        className={cn(
          seamlessFieldHost,
          'relative rounded-md border border-border bg-background px-2 py-1 focus-within:bg-transparent has-[[aria-invalid=true]]:border-destructive lg:border-transparent lg:hover:border-components-input-border lg:has-[[aria-invalid=true]]:border-destructive',
          className,
        )}
      >
        {children}
      </div>
      <PencilIcon
        aria-hidden
        className="pointer-events-none absolute top-2 -right-6 hidden size-4 text-muted-foreground opacity-0 group-focus-within/edit:invisible group-hover/edit:opacity-100 lg:block"
      />
    </div>
  )
}

// An insert point for an optional part: a small muted Add button.
const InsertButton = ({
  label,
  onClick,
  loading = false,
  loadingText,
  ariaLabel,
  align = 'center',
  testId,
}: {
  label: string
  onClick: () => void
  loading?: boolean
  loadingText?: string
  ariaLabel?: string
  align?: 'center' | 'start'
  testId?: string
}) => (
  <div
    className={cn(
      'flex',
      align === 'center' ? '-my-2 justify-center' : '-mt-2 -ml-1',
    )}
  >
    <Button
      type="button"
      size="small"
      variant="ghostMuted"
      icon={<PlusIcon aria-hidden />}
      loading={loading}
      loadingText={loadingText}
      aria-label={loading ? undefined : ariaLabel}
      data-testid={testId}
      onClick={onClick}
    >
      {label}
    </Button>
  </div>
)

const PartButton = ({
  label,
  className,
  onOpen,
  children,
  testId,
}: {
  label: string
  className?: string
  onOpen: () => void
  children: ReactNode
  testId?: string
}) => (
  <div
    role="button"
    tabIndex={0}
    aria-label={label}
    className={cn(
      'cursor-pointer outline-none focus-visible:ring-[3px] focus-visible:ring-primary-focus',
      className,
    )}
    data-testid={testId}
    onClick={onOpen}
    onKeyDown={(ev) => {
      if (ev.key !== 'Enter' && ev.key !== ' ') return
      ev.preventDefault()
      onOpen()
    }}
  >
    {children}
  </div>
)

interface EmailLetterWriteStepProps {
  surface: EmailSurface
  value: EmailComposeState
  onChange: (
    next: EmailComposeState | ((prev: EmailComposeState) => EmailComposeState),
  ) => void
  showIssues: boolean
  goal: string
  // Write my own message: no AI draft and no Regenerate, as in the other
  // channels; tone and Improve still polish what the author wrote.
  ownWords?: boolean
  serverError?: ComposeFieldError | null
  // Whether a draft or Regenerate is writing the email, so the flow can hold
  // Continue until it lands.
  onDraftingChange?: (drafting: boolean) => void
  // The name and office the signature starts with: the owner's name and the
  // organization's position, in the surface's words.
  signatureDefaults?: { name: string; office: string }
  // The owner's live public profile, once a save has told us; empty until
  // then and when there is none.
  profileUrl?: string
}

const NO_SIGNATURE_DEFAULTS = { name: '', office: '' }

// The photo_letter editor: the email itself is the form, in its fixed order
// (photo, headline, text, photo, text, button, signature). Text is typed in
// place; the photos, the button and the signature image open a dialog.
export const EmailLetterWriteStep = ({
  surface,
  value,
  onChange,
  showIssues,
  goal,
  ownWords = false,
  serverError = null,
  onDraftingChange,
  signatureDefaults = NO_SIGNATURE_DEFAULTS,
  profileUrl = '',
}: EmailLetterWriteStepProps) => {
  const isMobile = useIsMobile()
  const [device, setDevice] = useState<Device>('desktop')
  const [tone, setTone] = useState<SocialTone>('warm')
  const [aiMode, setAiMode] = useState<AiMode | null>(null)
  const [aiError, setAiError] = useState<{
    mode: AiMode
    message: string
  } | null>(null)
  // Whether a draft has landed since this step opened, for the screen
  // reader's "ready" line and the blocks' fade.
  const [landed, setLanded] = useState(false)
  const [undoTo, setUndoTo] = useState<EmailComposeState | null>(null)
  const [colorOpen, setColorOpen] = useState(false)
  const [buttonOpen, setButtonOpen] = useState(false)
  const [signatureOpen, setSignatureOpen] = useState(false)
  const [emojiOpen, setEmojiOpen] = useState(false)
  const [headlineOpen, setHeadlineOpen] = useState(false)
  const [paragraph2Open, setParagraph2Open] = useState(false)
  // Which message shows its tools: they open with focus and fold only once
  // the pointer is up, so a press below never lands on a moved target.
  const [toolsFor, setToolsFor] = useState<MessageSlot | null>(null)
  // The photo dialog: which slot, and the file picked (or the one this
  // photo was cut from this session, so a re-crop starts from the original).
  const [photoDialog, setPhotoDialog] = useState<{
    slot: PhotoSlot
    file: File | null
  } | null>(null)
  const [originals, setOriginals] = useState<Record<PhotoSlot, File | null>>({
    1: null,
    2: null,
  })
  const [imageBusy, setImageBusy] = useState<ImageTarget | null>(null)
  const [imageError, setImageError] = useState<{
    target: ImageTarget
    message: string
  } | null>(null)
  const fileInputRef = useRef<HTMLInputElement>(null)
  const headlineRef = useRef<HTMLTextAreaElement>(null)
  const subjectRef = useRef<HTMLTextAreaElement>(null)
  const subjectCaret = useRef<number | null>(null)
  const pickTarget = useRef<ImageTarget>(1)
  const lastPhotoSlot = useRef<PhotoSlot>(1)
  const [mountedAt] = useState(() => performance.now())
  const latest = useRef(value)
  latest.current = value
  // A draft or upload that lands after the user left this step was asked for
  // in a state that may be gone, so it is dropped.
  const mounted = useRef(true)
  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
    }
  }, [])

  // A press that blurs a field must land where it was aimed: a part that
  // folds on blur waits for the pointer to come up, so what's under the
  // finger doesn't move.
  const pointerHeld = useRef(false)
  useEffect(() => {
    const down = () => {
      pointerHeld.current = true
    }
    const up = () => {
      setTimeout(() => {
        pointerHeld.current = false
      }, 0)
    }
    window.addEventListener('pointerdown', down, true)
    window.addEventListener('pointerup', up, true)
    window.addEventListener('pointercancel', up, true)
    return () => {
      window.removeEventListener('pointerdown', down, true)
      window.removeEventListener('pointerup', up, true)
      window.removeEventListener('pointercancel', up, true)
    }
  }, [])
  // On touch the blur comes after the finger lifts, just before the click,
  // so the fold also waits for that click (or a beat with no press, for a
  // Tab away).
  const afterPointer = (fn: () => void) => {
    let done = false
    const run = () => {
      if (done || !mounted.current) return
      if (pointerHeld.current) {
        setTimeout(run, 50)
        return
      }
      done = true
      window.removeEventListener('click', onClick, true)
      fn()
    }
    const onClick = () => setTimeout(run, 0)
    window.addEventListener('click', onClick, { once: true, capture: true })
    setTimeout(run, 350)
  }

  const { data: sender } = useEmailSender(surface.isServe)
  // Win's "Paid for by" is the committee gp-api reads from the compliance
  // record; with none recorded the email has no such line.
  const { data: tcrCompliance } = useQuery({
    queryKey: TCR_COMPLIANCE_QUERY_KEY,
    queryFn: getTcrCompliance,
    enabled: !surface.isServe,
  })
  const paidForBy = surface.isServe
    ? null
    : (tcrCompliance?.committeeName ?? null)

  const set = <K extends keyof EmailComposeState>(
    key: K,
    next: EmailComposeState[K],
  ) => {
    setUndoTo(null)
    onChange({ ...value, [key]: next })
  }

  const messageRefs = {
    1: useRef<TokenFieldRef>(null),
    2: useRef<TokenFieldRef>(null),
  }
  // Dictation lands in the text whose mic was pressed.
  const dictationSlot = useRef<MessageSlot>(1)
  const dictation = useDictation({
    analyticsLabel: 'outreach-email-compose',
    onFinalTranscript: (text) => {
      if (text)
        messageRefs[dictationSlot.current].current?.insertText(` ${text}`)
    },
  })
  const isRecording = dictation.status === 'recording'
  const dictationBusy = ACTIVE_DICTATION.has(dictation.status) && !isRecording
  const toggleDictation = useCallback(async () => {
    if (ACTIVE_DICTATION.has(dictation.status)) await dictation.stop()
    else await dictation.start()
  }, [dictation])

  const runDraft = async (mode: AiMode, withTone: SocialTone = tone) => {
    setAiMode(mode)
    setAiError(null)
    if (mode !== 'improve') setLanded(false)
    const before = latest.current
    try {
      const draft = await draftEmailWithAi(surface.isServe, {
        goal,
        tone: withTone,
        layout: before.layout,
        theme: before.theme,
        ...(mode === 'improve' ? { currentDraft: toAiFields(before) } : {}),
      })
      if (!mounted.current) return
      const current = latest.current
      if (mode === 'auto') {
        if (hasNoWriting(current)) {
          onChange(fillLetterFromAiDraft(current, draft))
          setLanded(true)
        }
        return
      }
      if (mode === 'improve' && snapshot(current) !== snapshot(before)) {
        setAiError({
          mode,
          message:
            'You changed the email while it was being improved, so yours is unchanged.',
        })
        return
      }
      onChange(
        mode === 'improve'
          ? applyImprovedDraft(current, draft)
          : fillLetterFromAiDraft(current, draft),
      )
      if (mode !== 'improve') setLanded(true)
      setUndoTo(current)
    } catch {
      setAiError({
        mode,
        message:
          mode === 'improve'
            ? "We couldn't improve your email just now. Try again, or keep editing it yourself."
            : "We couldn't draft your email. Try again, or write your own below.",
      })
    } finally {
      if (mounted.current) {
        setAiMode(null)
        if (mode === 'auto') setSignatureReady(true)
      }
    }
  }

  // The signature's name and office start from the owner's, once the first
  // AI draft has had its turn (a signature it returns comes first), and
  // only into an empty field: each is filled at most once, so one the
  // author cleared stays clear.
  const [signatureReady, setSignatureReady] = useState(false)
  const autoDraftedRef = useRef(false)
  useEffect(() => {
    if (autoDraftedRef.current) return
    autoDraftedRef.current = true
    if (!goal || ownWords || !isUntouched(value)) {
      setSignatureReady(true)
      return
    }
    void runDraft('auto')
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])
  const signatureFilled = useRef({ name: false, office: false })
  useEffect(() => {
    if (!signatureReady) return
    const filled = signatureFilled.current
    const name = filled.name ? '' : signatureDefaults.name
    const office = filled.office ? '' : signatureDefaults.office
    if (!name && !office) return
    if (name) filled.name = true
    if (office) filled.office = true
    onChange((prev) => withSignatureDefaults(prev, { name, office }))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [signatureReady, signatureDefaults.name, signatureDefaults.office])

  const issues = writeStepIssues(value, showIssues)
  const errorFor = (field: ComposeField): string | undefined =>
    serverError?.field === field ? serverError.message : issues[field]
  const hasText = !hasNoWriting(value)
  const aiBusy = aiMode !== null
  const drafting = aiMode === 'auto' || aiMode === 'regenerate'
  useEffect(() => {
    onDraftingChange?.(drafting)
  }, [drafting, onDraftingChange])
  useEffect(
    () => () => {
      onDraftingChange?.(false)
    },
    [onDraftingChange],
  )
  const aiFields = toAiFields(value)
  const canImprove =
    aiFields.body !== '' &&
    aiFields.body.length + (aiFields.body2?.length ?? 0) <=
      EMAIL_BODY_MAX_LENGTH
  const edited = snapshot(value) !== value.pristine
  // The selected tone always matches the text, so a pick that can't rewrite
  // it is off (AGENTS.md, AI draft).
  const toneLocked =
    !goal || aiBusy || (hasText && (edited || ownWords) && !canImprove)

  const pickTone = (next: SocialTone) => {
    if (toneLocked) return
    setTone(next)
    if (hasNoWriting(value)) return
    void runDraft(edited || ownWords ? 'improve' : 'regenerate', next)
  }

  // Puts focus back on a part of the email once its dialog closes, on
  // whatever now stands there (Add photo becomes the photo, and back).
  const focusPart = (part: string) => {
    setTimeout(() => {
      document
        .querySelector<HTMLElement>(
          `[data-part="${part}"] :is(button, [role="button"], textarea)`,
        )
        ?.focus()
    }, 0)
  }

  const openPicker = (target: ImageTarget) => {
    pickTarget.current = target
    setImageError(null)
    fileInputRef.current?.click()
  }

  const uploadFile = (file: File) => {
    const type = emailImageType(file)
    if (!type) throw new Error('Use a JPG, PNG or GIF.')
    return uploadEmailImage(surface.isServe, file, type)
  }

  // A photo goes to its crop dialog first; the signature image goes up as
  // it is, downsized when it is large.
  const onFilePicked = async (file: File) => {
    const target = pickTarget.current
    if (!emailImageType(file)) {
      setImageError({ target, message: 'Use a JPG, PNG or GIF.' })
      return
    }
    if (target !== 'signature') {
      setPhotoDialog({ slot: target, file })
      return
    }
    setImageBusy('signature')
    try {
      const image = await loadImage(file)
      const fitted = image ? await fitEmailImage(file, image, null) : null
      if (!fitted) {
        setImageError({
          target: 'signature',
          message: "We couldn't use that image. Choose another.",
        })
        return
      }
      const url = await uploadFile(fitted)
      if (!mounted.current) return
      setUndoTo(null)
      onChange((prev) => ({ ...prev, signatureImageUrl: url }))
    } catch (e) {
      setImageError({ target: 'signature', message: apiErrorMessage(e) })
    } finally {
      setImageBusy(null)
    }
  }

  const photoKey = (slot: PhotoSlot) =>
    slot === 1 ? ('photoUrl' as const) : ('photo2Url' as const)
  if (photoDialog) lastPhotoSlot.current = photoDialog.slot

  // Folds an optional field back to its Add button when it is left empty.
  useEffect(() => {
    if (headlineOpen) headlineRef.current?.focus()
  }, [headlineOpen])
  useEffect(() => {
    if (paragraph2Open) messageRefs[2].current?.focus()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [paragraph2Open])

  const insertEmoji = (emoji: string) => {
    const subject = latest.current.subject
    const at = Math.min(subjectCaret.current ?? subject.length, subject.length)
    set('subject', subject.slice(0, at) + emoji + subject.slice(at))
    subjectCaret.current = at + emoji.length
    setEmojiOpen(false)
  }

  const theme = themeColors(value.theme)
  const hasSavedButton = value.buttonLabel.trim() !== ''
  const longEmail = wordCount(value.message) > LONG_EMAIL_WORDS

  const photoPart = (slot: PhotoSlot, wide: boolean) => {
    const url = value[photoKey(slot)] ?? ''
    const error =
      (imageError?.target === slot ? imageError.message : undefined) ??
      errorFor(slot === 1 ? 'photo' : 'photo2')
    return (
      <div
        className="space-y-2"
        data-testid={`email-letter-photo-${slot}`}
        data-part={`photo-${slot}`}
      >
        {url ? (
          <FadeIn since={mountedAt}>
            <PartButton
              label="Edit photo"
              className="overflow-hidden rounded-lg"
              onOpen={() => setPhotoDialog({ slot, file: originals[slot] })}
            >
              {/* eslint-disable-next-line @next/next/no-img-element -- the upload's S3 host is not in next.config's image domains */}
              <img
                src={url}
                alt={slot === 1 ? 'Your photo' : 'Your second photo'}
                className={cn(
                  'block h-auto w-full object-contain',
                  wide ? 'max-h-200' : 'max-h-150',
                )}
              />
            </PartButton>
          </FadeIn>
        ) : (
          <InsertButton
            label="Add photo"
            ariaLabel={
              slot === 1
                ? 'Add photo, at the top'
                : 'Add photo, after the message'
            }
            loading={imageBusy === slot}
            loadingText="Importing your photo"
            onClick={() => openPicker(slot)}
          />
        )}
        <FieldError message={error} />
      </div>
    )
  }

  const headlinePart = (wide: boolean) => {
    const error = errorFor('title')
    if (drafting)
      return (
        <InlineEdit>
          <div aria-hidden className="flex items-center py-0.5">
            <Skeleton
              variant="shimmer"
              className={cn('w-3/4', wide ? 'h-7' : 'h-6')}
            />
          </div>
        </InlineEdit>
      )
    if (!value.title && !headlineOpen)
      return (
        <div data-part="headline">
          <InsertButton
            label="Add headline"
            onClick={() => setHeadlineOpen(true)}
          />
        </div>
      )
    return (
      <FadeIn since={mountedAt} className="space-y-2">
        <InlineEdit>
          <Textarea
            ref={headlineRef}
            variant="seamless"
            textStyle={wide ? 'headingLarge' : 'heading'}
            autoGrow
            rows={1}
            value={value.title}
            maxLength={EMAIL_HEADING_MAX_LENGTH}
            placeholder="Headline"
            aria-label="Headline"
            aria-invalid={Boolean(error)}
            onBlur={() =>
              afterPointer(() => {
                if (!latest.current.title.trim()) setHeadlineOpen(false)
              })
            }
            onChange={(e) => set('title', e.target.value.replace(/\n/g, ' '))}
          />
        </InlineEdit>
        <FieldError message={error} />
      </FadeIn>
    )
  }

  const messagePart = (slot: MessageSlot) => {
    const key = slot === 1 ? ('message' as const) : ('message2' as const)
    const text = value[key] ?? ''
    const error = errorFor(slot === 1 ? 'message' : 'message2')
    if (slot === 2 && !text && !paragraph2Open && !drafting)
      return (
        <div data-part="message-2">
          <InsertButton
            label="Add paragraph"
            onClick={() => setParagraph2Open(true)}
          />
        </div>
      )
    const recordingHere = isRecording && dictationSlot.current === slot
    // The tools show while the text has focus, as in the prototype, and stay
    // while the mic is on.
    const toolsOpen = !drafting && (recordingHere || toolsFor === slot)
    const tools = cn(
      'flex-wrap items-center gap-1',
      toolsOpen ? 'flex' : 'hidden',
    )
    return (
      <div
        className="space-y-2"
        data-part={`message-${slot}`}
        data-testid={`email-letter-message-${slot}`}
        onFocus={() => {
          setToolsFor(slot)
          if (!ACTIVE_DICTATION.has(dictation.status)) {
            dictationSlot.current = slot
          }
        }}
        onBlur={(ev) => {
          const host = ev.currentTarget
          if (host.contains(ev.relatedTarget as Node | null)) return
          afterPointer(() => {
            // Focus came back (a rewrite refocuses the text): keep them open.
            if (!host.contains(document.activeElement))
              setToolsFor((open) => (open === slot ? null : open))
            if (slot === 2 && !(latest.current.message2 ?? '').trim())
              setParagraph2Open(false)
          })
        }}
      >
        <InlineEdit>
          {/* Pulled into the field's padding so both tags fit on one line at a
              phone's width. */}
          <div
            className={cn(tools, '-mx-2 flex-nowrap pb-2')}
            data-testid="email-letter-tags"
          >
            {TOKENS.map((token) => (
              <Tooltip key={token.id}>
                <TooltipTrigger asChild>
                  <Button
                    type="button"
                    size="small"
                    variant="ghostMuted"
                    aria-label={`Add ${token.label.toLowerCase()}`}
                    icon={<PlusIcon aria-hidden />}
                    disabled={drafting}
                    onMouseDown={(ev) => ev.preventDefault()}
                    onClick={() =>
                      messageRefs[slot].current?.insertToken(token.id)
                    }
                  >
                    {token.label}
                  </Button>
                </TooltipTrigger>
                <TooltipContent>{TOKEN_HINTS[token.id]}</TooltipContent>
              </Tooltip>
            ))}
          </div>
          {drafting ? (
            <div aria-hidden className="space-y-2 py-1">
              {(slot === 2
                ? ['w-full', 'w-1/2']
                : ['w-full', 'w-full', 'w-2/3']
              ).map((width, i) => (
                <Skeleton
                  key={i}
                  variant="shimmer"
                  className={cn('h-5', width)}
                />
              ))}
            </div>
          ) : (
            <TokenField
              ref={messageRefs[slot]}
              value={text}
              onChange={(next) => set(key, next)}
              tokens={TOKENS}
              maxLength={EMAIL_PARAGRAPH_MAX_LENGTH}
              placeholder={
                slot === 1
                  ? 'Write your message'
                  : 'Add another paragraph (optional)'
              }
              aria-label={slot === 1 ? 'Message' : 'Second paragraph'}
              aria-invalid={Boolean(error)}
              variant="seamless"
              textStyle="body"
              className="min-h-7"
            />
          )}
          <div className={cn(tools, 'justify-between pt-2')}>
            <div className="flex flex-wrap items-center gap-1">
              {undoTo && (
                <Button
                  type="button"
                  size="small"
                  variant="ghostPrimary"
                  onMouseDown={(ev) => ev.preventDefault()}
                  onClick={() => {
                    onChange(undoTo)
                    setUndoTo(null)
                  }}
                >
                  Undo
                </Button>
              )}
              <Button
                type="button"
                size="small"
                variant="ghostMuted"
                disabled={!goal || !canImprove || aiBusy || !text.trim()}
                icon={<SparklesIcon aria-hidden />}
                loading={aiMode === 'improve'}
                loadingText="Improving…"
                onMouseDown={(ev) => ev.preventDefault()}
                onClick={() => {
                  void runDraft('improve')
                }}
              >
                Improve with AI
              </Button>
            </div>
            <Tooltip>
              <TooltipTrigger asChild>
                <IconButton
                  type="button"
                  variant={recordingHere ? 'destructive' : 'ghostMuted'}
                  size="small"
                  aria-label={
                    recordingHere ? 'Stop dictation' : 'Dictate message'
                  }
                  disabled={dictation.status === 'stopping' || drafting}
                  loading={dictationBusy && dictationSlot.current === slot}
                  onMouseDown={(ev) => ev.preventDefault()}
                  onClick={() => {
                    if (!ACTIVE_DICTATION.has(dictation.status)) {
                      dictationSlot.current = slot
                    }
                    void toggleDictation()
                  }}
                >
                  {recordingHere ? (
                    <SquareIcon className="size-4 fill-current" aria-hidden />
                  ) : (
                    <MicIcon className="size-5" aria-hidden />
                  )}
                </IconButton>
              </TooltipTrigger>
              <TooltipContent>
                {recordingHere ? 'Stop dictation' : 'Dictate message'}
              </TooltipContent>
            </Tooltip>
          </div>
        </InlineEdit>
        <FieldError message={error} />
        {slot === dictationSlot.current &&
          dictation.status === 'error' &&
          dictation.error !== null && (
            <p className="text-xs text-destructive">
              Dictation didn&apos;t start: {dictation.error}. Check your
              microphone permission and try again.
            </p>
          )}
        {slot === 1 && longEmail && !drafting && (
          <Alert variant="info" icon={<InfoIcon />}>
            <AlertTitle>Your email is running long.</AlertTitle>
            {/* The letter's order is fixed (the button always follows the
                second paragraph), so the prototype's Move the button up has
                no place to move it to. */}
            <AlertDescription>
              <div className="flex flex-wrap gap-2 pt-2">
                <Button
                  type="button"
                  size="small"
                  variant="outline"
                  icon={<SparklesIcon aria-hidden />}
                  loading={aiMode === 'improve'}
                  loadingText="Improving…"
                  disabled={!goal || !canImprove || aiBusy}
                  onClick={() => {
                    void runDraft('improve')
                  }}
                >
                  Make it shorter
                </Button>
              </div>
            </AlertDescription>
          </Alert>
        )}
      </div>
    )
  }

  const buttonPart = (
    <div className="space-y-2" data-part="button">
      {hasSavedButton ? (
        <FadeIn since={mountedAt} className="flex justify-center">
          <PartButton
            label={`Edit button: ${value.buttonLabel}`}
            className="rounded-md"
            testId="email-letter-button"
            onOpen={() => setButtonOpen(true)}
          >
            <span
              className="block rounded-md px-6 py-3 text-base font-semibold"
              style={{ backgroundColor: theme.cta, color: theme.ctaText }}
            >
              {value.buttonLabel}
            </span>
          </PartButton>
        </FadeIn>
      ) : (
        <InsertButton
          label="Add button"
          testId="email-letter-add-button"
          onClick={() => setButtonOpen(true)}
        />
      )}
      <FieldError message={errorFor('button')} />
    </div>
  )

  const signatureImageUrl = value.signatureImageUrl ?? ''
  const signaturePart = (
    <div className="space-y-1" data-testid="email-letter-signature">
      {/* The fields' border and padding, as the profile row below takes
          them, so the image starts on the name's text edge. */}
      <div
        className="border-x border-transparent px-2 pb-1"
        data-part="signature-image"
      >
        {signatureImageUrl ? (
          <FadeIn since={mountedAt}>
            <PartButton
              label="Edit signature image"
              className="w-fit rounded-md"
              onOpen={() => setSignatureOpen(true)}
            >
              {/* eslint-disable-next-line @next/next/no-img-element -- the upload's S3 host is not in next.config's image domains */}
              <img
                src={signatureImageUrl}
                alt="Your signature"
                className="block h-16 w-auto max-w-56 object-contain object-left"
              />
            </PartButton>
          </FadeIn>
        ) : (
          <InsertButton
            label="Add signature image"
            align="start"
            loading={imageBusy === 'signature'}
            loadingText="Adding your signature"
            onClick={() => openPicker('signature')}
          />
        )}
        {imageError?.target === 'signature' && (
          <FieldError message={imageError.message} />
        )}
      </div>
      <InlineEdit>
        <Textarea
          variant="seamless"
          textStyle="bodyStrong"
          autoGrow
          rows={1}
          value={value.signatureName ?? ''}
          maxLength={EMAIL_SIGNATURE_NAME_MAX_LENGTH}
          placeholder="Your name"
          aria-label="Your name in the signature"
          aria-invalid={Boolean(errorFor('signature'))}
          onChange={(e) => set('signatureName', e.target.value)}
        />
        <Textarea
          variant="seamless"
          textStyle="small"
          autoGrow
          rows={1}
          value={value.signatureOffice ?? ''}
          maxLength={EMAIL_SIGNATURE_OFFICE_MAX_LENGTH}
          placeholder={surface.letter.rolePlaceholder}
          aria-label="Your office in the signature"
          onChange={(e) => set('signatureOffice', e.target.value)}
        />
      </InlineEdit>
      <FieldError message={errorFor('signature')} />
      {/* gp-api sets the profile link; it is shown, never edited, and only
          when the owner has a live public profile, since gp-api leaves the
          row out of the email otherwise. The row takes the fields' border
          and padding so the heart starts on the name's text edge at every
          width. Drawn in the email's own type and color, as the button is,
          so it is a plain link, not a styleguide one. */}
      {profileUrl && (
        <div className="flex items-center gap-1 border-x border-transparent px-2 pt-1">
          <GoodPartyOrgLogo size="small" className="h-3 w-auto shrink-0" />
          <a
            href={profileUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="text-xs underline"
            style={{ color: theme.accent }}
            data-testid="email-letter-profile-link"
          >
            My public profile
          </a>
        </div>
      )}
    </div>
  )

  const subjectError = errorFor('subject')
  const subjectPart = (
    <div className="space-y-1">
      <div className="flex items-start gap-2">
        {/* The email's own Subject line, as a mail client shows it. */}
        <label
          htmlFor="email-letter-subject"
          className="shrink-0 py-1 text-sm leading-6 text-muted-foreground"
        >
          Subject
        </label>
        <div className="min-w-0 flex-1">
          <InlineEdit className="group/subj flex items-start gap-1">
            {drafting ? (
              <div aria-hidden className="flex min-h-6 flex-1 items-start pt-1">
                <Skeleton variant="shimmer" className="h-4 w-2/3" />
              </div>
            ) : (
              <div className="min-w-0 flex-1">
                <Textarea
                  ref={subjectRef}
                  id="email-letter-subject"
                  variant="seamless"
                  textStyle="smallStrong"
                  autoGrow
                  rows={1}
                  value={value.subject}
                  maxLength={EMAIL_SUBJECT_MAX_LENGTH}
                  placeholder="Add a subject"
                  aria-invalid={Boolean(subjectError)}
                  onSelect={(e) => {
                    subjectCaret.current = e.currentTarget.selectionStart
                  }}
                  onChange={(e) =>
                    set('subject', e.target.value.replace(/\n/g, ' '))
                  }
                />
              </div>
            )}
            <div className="-my-1 hidden shrink-0 group-focus-within/subj:block">
              <Tooltip>
                <TooltipTrigger asChild>
                  <IconButton
                    type="button"
                    variant="ghost"
                    size="small"
                    aria-label="Add an emoji"
                    onClick={() => setEmojiOpen(true)}
                  >
                    <SmileIcon className="size-4" aria-hidden />
                  </IconButton>
                </TooltipTrigger>
                <TooltipContent>Add an emoji</TooltipContent>
              </Tooltip>
            </div>
          </InlineEdit>
        </div>
      </div>
      <FieldError message={subjectError} />
    </div>
  )

  // The email's system footer, as gp-api renders it: off the sheet, small
  // and muted. Win names who paid for it; Serve has no such line.
  const footer = (wide: boolean) => (
    <div
      className={cn('space-y-1', wide ? 'px-12 pt-12 pb-8' : 'px-6 pt-6')}
      data-testid="email-letter-footer"
    >
      {paidForBy && (
        <p className="text-xs text-foreground/70">Paid for by {paidForBy}</p>
      )}
      {sender?.displayName && (
        <p className="text-xs text-foreground/70">
          {`You’re getting this email because you asked to hear from ${sender.displayName}.`}
        </p>
      )}
      <p className="text-xs text-foreground/70">{EMAIL_POSTAL_ADDRESS}</p>
      <p className="text-xs text-foreground/70 underline">Unsubscribe</p>
    </div>
  )

  const email = (wide: boolean) => {
    const pad = wide ? 'px-12' : 'px-6'
    const gap = wide ? 'gap-8' : 'gap-6'
    return (
      <>
        <div className="wrap-anywhere">
          <div
            className="w-full overflow-hidden rounded-2xl bg-background"
            data-testid="email-letter-sheet"
          >
            <HeightTransition>
              <div className={cn(pad, 'py-4')} data-part="subject">
                {subjectPart}
              </div>
            </HeightTransition>
            <Separator />
            <div className={cn(pad, wide ? 'pt-11 pb-12' : 'pt-5 pb-6')}>
              <div
                className={cn(
                  'flex flex-col',
                  gap,
                  landed &&
                    !drafting &&
                    'animate-in duration-150 fade-in motion-reduce:animate-none',
                )}
              >
                <HeightTransition>{photoPart(1, wide)}</HeightTransition>
                <HeightTransition>{headlinePart(wide)}</HeightTransition>
                <HeightTransition>{messagePart(1)}</HeightTransition>
                <HeightTransition>{photoPart(2, wide)}</HeightTransition>
                <HeightTransition>{messagePart(2)}</HeightTransition>
                <HeightTransition>{buttonPart}</HeightTransition>
              </div>
              <div aria-hidden className={wide ? 'h-8' : 'h-6'} />
              <HeightTransition>{signaturePart}</HeightTransition>
            </div>
          </div>
          {footer(wide)}
        </div>
      </>
    )
  }

  const colorPicker = (
    <Popover open={colorOpen} onOpenChange={setColorOpen}>
      <PopoverTrigger asChild>
        <Button
          type="button"
          variant="outline"
          size="small"
          aria-label={`Color: ${EMAIL_THEMES[value.theme].label}`}
        >
          <span
            aria-hidden
            className="size-4 rounded-full border border-border"
            style={{ backgroundColor: theme.accent }}
          />
          Color
        </Button>
      </PopoverTrigger>
      <PopoverContent align="end">
        <RadioGroup
          value={value.theme}
          aria-label="Template color"
          orientation="horizontal"
          className="grid grid-cols-4 gap-2"
          onValueChange={(next) => {
            const parsed = EmailThemeKeySchema.safeParse(next)
            if (!parsed.success) return
            set('theme', parsed.data)
            setColorOpen(false)
          }}
        >
          {EMAIL_LETTER_THEMES.map((key) => (
            <RadioGroupItem
              key={key}
              variant="swatch"
              swatch={EMAIL_THEMES[key].colors.accent}
              value={key}
              aria-label={EMAIL_THEMES[key].label}
            />
          ))}
        </RadioGroup>
      </PopoverContent>
    </Popover>
  )

  const draftButton = !ownWords && (
    <Button
      type="button"
      variant="ghostPrimary"
      size="small"
      disabled={!goal || aiBusy}
      icon={<RefreshIcon aria-hidden />}
      loading={drafting}
      onClick={() => {
        void runDraft('regenerate')
      }}
    >
      {hasText ? 'Regenerate' : 'Draft it with AI'}
    </Button>
  )

  // Heard when a draft starts and when it lands; shown only while it runs.
  const status = (
    <p
      role="status"
      aria-live="polite"
      className={drafting ? 'text-sm text-shimmer' : 'sr-only'}
    >
      {drafting ? 'Drafting your email…' : landed ? 'Your draft is ready.' : ''}
    </p>
  )

  return (
    <div className="space-y-6">
      <Intro title={surface.compose.title} body={surface.letter.caption} />

      <div className="space-y-2 pb-2" data-testid="email-ai-draft">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
          {/* On a phone the draft button rides in the pills' own wrapping
              row, right after the last pill. */}
          <FilterPillGroup
            type="single"
            value={tone}
            aria-label="Tone"
            disabled={toneLocked}
            onValueChange={(next) => {
              if (!next || next === tone) return
              pickTone(next as SocialTone)
            }}
          >
            {SOCIAL_TONE_VALUES.map((t) => (
              <FilterPill key={t} value={t} className="gap-1.5">
                {TONE_ICONS[t]}
                {TONE_LABELS[t]}
              </FilterPill>
            ))}
            {isMobile && draftButton}
          </FilterPillGroup>
          {!isMobile && draftButton}
        </div>
        {/* A failed draft reads as SmsComposeStep's does. */}
        {aiError && (
          <Alert variant="destructive">
            <AlertDescription>{aiError.message}</AlertDescription>
            <AlertAction>
              <Button
                type="button"
                variant="alertOutline"
                size="small"
                disabled={aiBusy}
                onClick={() => {
                  void runDraft(
                    aiError.mode === 'auto' ? 'regenerate' : aiError.mode,
                  )
                }}
              >
                Try again
              </Button>
            </AlertAction>
          </Alert>
        )}
      </div>

      {isMobile ? (
        // A phone: the tint runs edge to edge, the sheet keeps the page's
        // content edges.
        <div
          className="-mx-6 p-6"
          style={{ backgroundColor: theme.bg }}
          data-testid="email-letter-tint"
        >
          <div className="flex flex-col gap-4">
            <div className="flex items-center justify-between gap-2">
              {status}
              <span className="ml-auto">{colorPicker}</span>
            </div>
            {email(false)}
          </div>
        </div>
      ) : (
        <div
          className="-mx-8 rounded-2xl px-8 pt-8 pb-4"
          style={{ backgroundColor: theme.bg }}
          data-testid="email-letter-tint"
        >
          <Tabs
            value={device}
            onValueChange={(next) =>
              setDevice(next === 'phone' ? 'phone' : 'desktop')
            }
            className="gap-4"
          >
            <div className="flex items-center justify-between gap-2">
              <TabsList aria-label="Preview size">
                <TabsTrigger value="desktop">
                  <MonitorIcon aria-hidden />
                  Desktop
                </TabsTrigger>
                <TabsTrigger value="phone">
                  <SmartphoneIcon aria-hidden />
                  Phone
                </TabsTrigger>
              </TabsList>
              {colorPicker}
            </div>
            {status}
            {!drafting && (
              <p className="text-sm text-muted-foreground">
                Click any part to edit.
              </p>
            )}
            <TabsContent value="desktop">{email(true)}</TabsContent>
            <TabsContent value="phone">
              {/* The tint runs from the status bar down; 12px of it at the
                  sides and top, 24px under the footer. */}
              <PhoneFrame style={{ backgroundColor: theme.bg }}>
                <div className="px-3 pt-3 pb-6">{email(false)}</div>
              </PhoneFrame>
            </TabsContent>
          </Tabs>
        </div>
      )}

      <Label htmlFor="email-letter-file" className="sr-only">
        Photo (optional)
      </Label>
      <HiddenFileUploadInput
        ref={fileInputRef}
        id="email-letter-file"
        accept={EMAIL_IMAGE_ALLOWED_MIME_TYPES.join(',')}
        onChange={(file) => {
          if (fileInputRef.current) fileInputRef.current.value = ''
          void onFilePicked(file)
        }}
      />

      <LetterEmojiDialog
        open={emojiOpen}
        onOpenChange={setEmojiOpen}
        onPick={insertEmoji}
        returnFocus={() => {
          setTimeout(() => {
            const el = subjectRef.current
            if (!el) return
            el.focus()
            const at = subjectCaret.current ?? el.value.length
            el.setSelectionRange(at, at)
          }, 0)
        }}
      />

      <LetterButtonDialog
        open={buttonOpen}
        onOpenChange={setButtonOpen}
        label={value.buttonLabel}
        url={value.buttonUrl}
        returnFocus={() => focusPart('button')}
        onSave={(buttonLabel, buttonUrl) => {
          setUndoTo(null)
          onChange({ ...value, buttonLabel, buttonUrl })
          setButtonOpen(false)
        }}
        onRemove={() => {
          setUndoTo(null)
          onChange({ ...value, buttonLabel: '', buttonUrl: '' })
          setButtonOpen(false)
        }}
      />

      <LetterPhotoDialog
        open={photoDialog !== null}
        onOpenChange={(open) => {
          if (!open) setPhotoDialog(null)
        }}
        file={photoDialog?.file ?? null}
        url={photoDialog ? (value[photoKey(photoDialog.slot)] ?? '') : ''}
        upload={async (file) => {
          const slot = photoDialog?.slot ?? null
          if (slot) setImageBusy(slot)
          try {
            return await uploadFile(file)
          } finally {
            setImageBusy(null)
          }
        }}
        uploadError={apiErrorMessage}
        returnFocus={() => focusPart(`photo-${lastPhotoSlot.current}`)}
        onSaved={(url) => {
          if (!photoDialog || !mounted.current) return
          const { slot, file } = photoDialog
          setUndoTo(null)
          onChange((prev) => ({ ...prev, [photoKey(slot)]: url }))
          setOriginals((prev) => ({ ...prev, [slot]: file }))
          setPhotoDialog(null)
        }}
        onReplace={() => {
          if (!photoDialog) return
          const { slot } = photoDialog
          setPhotoDialog(null)
          openPicker(slot)
        }}
        onRemove={() => {
          if (!photoDialog) return
          const { slot } = photoDialog
          set(photoKey(slot), '')
          setOriginals((prev) => ({ ...prev, [slot]: null }))
          setPhotoDialog(null)
        }}
      />

      <LetterSignatureDialog
        open={signatureOpen}
        onOpenChange={setSignatureOpen}
        url={signatureImageUrl}
        returnFocus={() => focusPart('signature-image')}
        onReplace={() => {
          setSignatureOpen(false)
          openPicker('signature')
        }}
        onRemove={() => {
          set('signatureImageUrl', '')
          setSignatureOpen(false)
        }}
      />
    </div>
  )
}
