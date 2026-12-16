'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import {
  type CandidateOutreachReview,
  MERGE_TAGS,
  type MergeTagChannel,
  mergeTagToken,
  SMS_RESTRICTED_WORDS,
  type SmsStandardsRule,
  type SmsUrlIssue,
  SOCIAL_TONE_VALUES,
  type SocialTone,
} from '@goodparty_org/contracts'
import {
  SMS_COMPOSED_MAX_LENGTH,
  SMS_LONG_MESSAGE_LENGTH,
} from '@goodparty_org/contracts'
import {
  Button,
  Card,
  cn,
  FilterPill,
  FilterPillGroup,
  IconButton,
  seamlessFieldHost,
  TokenField,
  type TokenFieldRef,
  type TokenSpec,
} from '@styleguide'
import {
  ClockIcon,
  ImageIcon,
  Loader2Icon,
  LockIcon,
  MicIcon,
  RefreshIcon,
  SmileIcon,
  SparklesIcon,
  SquareIcon,
  SunIcon,
  TargetIcon,
  XMarkIcon,
} from '@styleguide/components/ui/icons'
import {
  type DictationStatus,
  useDictation,
} from 'app/dashboard/shared/dictation/useDictation'
import { Intro } from '../social/Intro'
import { SmsComposeReviewNotice } from './SmsComposeReviewNotice'
import { SmsFormatBar } from './SmsFormatBar'
import {
  compressImageToSmsCap,
  IMAGE_ACCEPT,
  IMAGE_MAX_BYTES,
  inMemoryCopy,
  OPT_OUT_FOOTER,
} from './smsCompose.util'
import { HiddenFileUploadInput } from '@shared/inputs/HiddenFileUploadInput'

const FIRST_NAME_TAG = MERGE_TAGS[0]

const ACTIVE_DICTATION: ReadonlySet<DictationStatus> = new Set([
  'requesting_mic',
  'connecting',
  'recording',
  'stopping',
])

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

// The image dropzone is the one string in this shared step that names the
// product. "Campaign" is Win vocabulary (docs/product-vocabulary.md): an
// elected official has an office and a term, not a campaign. Keyed rather
// than renamed, because a candidate uploading a campaign headshot is the
// right words for them.
const IMAGE_DROPZONE_LABEL = {
  win: 'Add your campaign headshot or logo',
  serve: 'Add your header image',
} as const

const IMAGE_REQUIRED_ERROR = {
  win: 'Add your headshot or logo to continue.',
  serve: 'Add a header image to continue.',
} as const

// The drop zone takes a click and a drag alike, and says so: nothing else
// on the page promises the drag.
const IMAGE_DROPZONE_HINT =
  'Click or drag an image here. Recipients see it in the message preview.'

const IMAGE_READING_HINT = 'Getting your image ready…'

const IMAGE_TYPE_ERROR = 'Use a JPG, PNG, or GIF image.'
const IMAGE_UNREADABLE_ERROR =
  "We couldn't open that image. Choose it again or pick another."
const IMAGE_TOO_LARGE_ERROR =
  'That image is too large for a text. Choose a smaller one.'
// Redrawing an animated GIF would leave one frame, so a GIF over the cap is
// the one image we ask for differently rather than shrink.
const IMAGE_GIF_TOO_LARGE_ERROR = `That GIF is too large for a text. Choose one under ${IMAGE_MAX_BYTES / 1000} KB.`

const MESSAGE_REQUIRED_ERROR = 'Write your message to continue.'

interface SmsComposeStepProps {
  // Copy only. The surface config carries this for exactly the strings the
  // per-surface records cannot reach, which is what the label above is.
  isServe: boolean
  tone: SocialTone
  onToneChange: (tone: SocialTone) => void
  standardsFailures: SmsRequiredPart[]
  // The restricted words the message actually contains, so the error names
  // only those.
  restrictedWords?: string[]
  // The links the message gets wrong, so the error names the first one.
  urlIssues?: SmsUrlIssue[]
  unfilledBrackets: string[]
  // Set when the message carries a civic panel JOIN line it may not send.
  joinLineError?: string
  identificationExample: string
  // The exact "Paid for by" line the message should carry, or null on a
  // surface or a campaign with no committee to name.
  paidForByText: string | null
  // Puts a deleted required line back where the flow writes it.
  onAddRequiredBack: (rule: SmsRequiredPart) => void
  // The whole message as sent: greeting, body, disclaimer and opt-out.
  message: string
  onMessageChange: (message: string) => void
  mergeTagChannel: MergeTagChannel
  // Whether the candidate has written anything between the required parts.
  hasWrittenBody: boolean
  composedLength: number
  // The one AI action: a fresh draft while the words are still the AI's,
  // a polish once they are the candidate's own.
  aiAction: 'regenerate' | 'improve'
  onAiAction: () => void
  isDrafting: boolean
  isDraftError: boolean
  canUndo: boolean
  onUndo: () => void
  imagePreviewUrl: string | null
  // Shown in place of the attached image, so the image is cropped where it
  // is attached rather than on a step of its own.
  imageEditor?: ReactNode
  onImageChange: (file: File | null) => void
  imageError: string | null
  onImageError: (message: string | null) => void
  // Presses of Continue while something was missing. Nothing shows as missing
  // before the first, and each one moves to the first field still missing.
  continueAttempts: number
  // What the compose-time review found in this exact text, if anything.
  review?: CandidateOutreachReview
  // Serve's civic panel invite that GoodParty sends in the official's name:
  // its own title, no tone, image or panel ask, the JOIN line and opt-out
  // locked under the editable body. What approving means sits in the shell
  // footer above the button (SmsFlow's banner), not here.
  // A dictated passage landed in the message.
  onDictated?: () => void
  managedInvite?: {
    title: string
    caption: string
    lockedLines: string
  }
  // Turns on the bold, italic and emoji bar (Win new texts). The ranges are
  // where styling is refused, as offsets into `message`.
  formatting?: { lockedRanges: { start: number; end: number }[] }
  // 'edit' is the candidate changing a text that is already scheduled: no
  // tone, no AI draft and an image that is shown but cannot be swapped,
  // because the Peerly job keeps the image it was built with.
  mode?: 'create' | 'edit'
}

export type SmsRequiredPart = SmsStandardsRule

// What is wrong and how to fix it, per missing required part: rule 8 of
// docs/product-copy.md. The greeting, name, disclaimer and opt-out are
// written by the flow and editable like any other text, so these
// fire when an edit deletes one, and each shows the exact line to restore
// plus a one-click way to restore it.
interface StandardsFailureCopy {
  problem: string
  fix: string
  // The exact words, shown as text to copy rather than in quotes to retype.
  line?: string
  // Names the Add it back button for a screen reader, which reads several.
  addBackLabel?: string
}

const PUNCTUATION_NAMES: Record<string, string> = {
  '.': 'period',
  ',': 'comma',
  '!': 'exclamation point',
  '?': 'question mark',
  ';': 'semicolon',
  ':': 'colon',
}

const invalidUrlCopy = (
  issue: SmsUrlIssue | undefined,
): StandardsFailureCopy => {
  if (issue?.issue === 'trailing_punctuation' && issue.fixed !== undefined) {
    const mark = issue.url.charAt(issue.fixed.length)
    return {
      problem: `Invalid URL, remove the trailing ${PUNCTUATION_NAMES[mark] ?? 'punctuation'}.`,
      fix: 'Change it to:',
      line: issue.fixed,
    }
  }
  return {
    problem: 'Invalid URL, the URL is malformed.',
    fix: issue
      ? 'Use the full web address, like https://example.com:'
      : 'Use the full web address, like https://example.com.',
    ...(issue && { line: issue.url }),
  }
}

// The greeting as the official reads it in the field, not the merge token.
const GREETING_EXAMPLE = 'Hello [First name],'

export const standardsFailureCopy = (
  rule: SmsRequiredPart,
  {
    identificationExample,
    paidForByText,
    restrictedWords = [],
    urlIssues = [],
  }: {
    identificationExample: string
    paidForByText: string | null
    restrictedWords?: readonly string[]
    urlIssues?: readonly SmsUrlIssue[]
  },
): StandardsFailureCopy => {
  if (rule === 'candidate_name') {
    return {
      problem: 'Your text needs your name.',
      fix: 'Add it back at the start:',
      line: identificationExample,
      addBackLabel: 'Add your name back',
    }
  }
  if (rule === 'opt_out_line') {
    return {
      problem: 'Your text needs its opt-out line.',
      fix: 'Add it back as the last line:',
      line: OPT_OUT_FOOTER,
      addBackLabel: 'Add the opt-out line back',
    }
  }
  if (rule === 'first_name_token') {
    return {
      problem: 'Your text needs its greeting, so each person sees their name.',
      fix: 'Add it back at the start:',
      line: GREETING_EXAMPLE,
      addBackLabel: 'Add the greeting back',
    }
  }
  if (rule === 'paid_for_by') {
    return {
      problem: 'Your text needs its disclaimer.',
      fix: 'Add it back before the opt-out line:',
      ...(paidForByText && {
        line: paidForByText,
        addBackLabel: 'Add the disclaimer back',
      }),
    }
  }
  if (rule === 'link_shortener') {
    return {
      problem: 'Your text has a shortened link, like bit.ly.',
      fix: 'Paste the full web address instead.',
    }
  }
  if (rule === 'invalid_url') {
    return invalidUrlCopy(urlIssues[0])
  }
  if (rule === 'restricted_word') {
    const words =
      restrictedWords.length > 0 ? restrictedWords : SMS_RESTRICTED_WORDS
    return {
      problem: 'Your text has a word our texting provider won\u2019t send.',
      fix: `Reword it without ${words.map((word) => `\u201c${word}\u201d`).join(' or ')}.`,
    }
  }
  return {
    problem: 'Your text is over the length limit.',
    fix: 'Shorten it to continue.',
  }
}

export const SmsComposeStep = ({
  isServe,
  tone,
  onToneChange,
  standardsFailures,
  restrictedWords,
  urlIssues,
  unfilledBrackets,
  joinLineError,
  identificationExample,
  paidForByText,
  onAddRequiredBack,
  message,
  onMessageChange,
  mergeTagChannel,
  hasWrittenBody,
  composedLength,
  aiAction,
  onAiAction,
  isDrafting,
  isDraftError,
  canUndo,
  onUndo,
  imagePreviewUrl,
  imageEditor,
  onImageChange,
  imageError,
  onImageError,
  continueAttempts,
  review,
  onDictated,
  managedInvite,
  formatting,
  mode = 'create',
}: SmsComposeStepProps) => {
  const isEdit = mode === 'edit'
  const [formatError, setFormatError] = useState<string | null>(null)
  // An edit makes the last refusal stale.
  useEffect(() => {
    setFormatError(null)
  }, [message])
  const fileInputRef = useRef<HTMLInputElement>(null)
  const dropzoneRef = useRef<HTMLButtonElement>(null)
  const fieldRef = useRef<TokenFieldRef>(null)
  const [isDragActive, setIsDragActive] = useState(false)
  const [isReadingImage, setIsReadingImage] = useState(false)
  // The state only paints: two drops can land in the same tick, so the guard
  // against reading one file twice is a ref.
  const readingImageRef = useRef(false)
  const attempted = continueAttempts > 0
  const imageMissing = attempted && !imagePreviewUrl && !managedInvite
  const messageMissing = attempted && !hasWrittenBody
  // Dictation lands at the cursor, not at the end: the end of the message is
  // the opt-out line, and nothing may follow it.
  const dictation = useDictation({
    analyticsLabel: 'outreach-sms-compose',
    onFinalTranscript: (text) => {
      if (!text) return
      fieldRef.current?.insertText(` ${text}`)
      onDictated?.()
    },
  })
  const isRecording = dictation.status === 'recording'
  const dictationBusy = ACTIVE_DICTATION.has(dictation.status) && !isRecording
  const toggleDictation = useCallback(async () => {
    if (ACTIVE_DICTATION.has(dictation.status)) await dictation.stop()
    else await dictation.start()
  }, [dictation])

  const firstNameText = mergeTagToken(FIRST_NAME_TAG.id, mergeTagChannel)
  const tokens: TokenSpec[] = [
    {
      id: FIRST_NAME_TAG.id,
      label: FIRST_NAME_TAG.label,
      text: firstNameText,
    },
  ]
  const isImprove = aiAction === 'improve'
  const overLimit = composedLength > SMS_COMPOSED_MAX_LENGTH
  const longMessage = !overLimit && composedLength > SMS_LONG_MESSAGE_LENGTH

  // Moves to the first field still missing, top to bottom: the image, then
  // the message. Keyed on the press count alone so typing never steals focus.
  useEffect(() => {
    if (continueAttempts === 0) return
    if (!imagePreviewUrl && !managedInvite && !isEdit) {
      dropzoneRef.current?.scrollIntoView?.({
        behavior: 'smooth',
        block: 'center',
      })
      dropzoneRef.current?.focus({ preventScroll: true })
      return
    }
    fieldRef.current?.focus()
    // eslint-disable-next-line react-hooks/exhaustive-deps -- runs per press, not per edit
  }, [continueAttempts])

  // One path for the picker and the drop zone: the same accept, the same
  // shrink, the same error at the zone.
  const handleFile = async (file: File | null) => {
    if (!file || readingImageRef.current) return
    if (!IMAGE_ACCEPT.split(',').includes(file.type)) {
      onImageError(IMAGE_TYPE_ERROR)
      return
    }
    const oversized = file.size > IMAGE_MAX_BYTES
    if (oversized && file.type === 'image/gif') {
      onImageError(IMAGE_GIF_TOO_LARGE_ERROR)
      return
    }
    onImageError(null)
    readingImageRef.current = true
    setIsReadingImage(true)
    try {
      // An image that already fits is attached as the bytes picked, so the
      // crop step cuts from them; one that does not is redrawn to fit.
      const snapshot = oversized
        ? await compressImageToSmsCap(file)
        : await inMemoryCopy(file)
      if (!snapshot) {
        onImageError(IMAGE_TOO_LARGE_ERROR)
        return
      }
      onImageChange(snapshot)
    } catch {
      onImageError(IMAGE_UNREADABLE_ERROR)
    } finally {
      readingImageRef.current = false
      setIsReadingImage(false)
    }
  }

  const imageDescribedBy =
    [
      imageMissing ? 'sms-image-required' : null,
      imageError ? 'sms-image-error' : null,
    ]
      .filter(Boolean)
      .join(' ') || undefined

  return (
    <div className="space-y-6">
      <Intro
        channel="text"
        title={
          managedInvite?.title ??
          (isEdit ? 'What do you want to change?' : 'What do you want to say?')
        }
        body={
          managedInvite?.caption ??
          (isEdit
            ? 'Your changes go to everyone on your list.'
            : 'Start from a draft, dictate your own, or improve with AI.')
        }
      />

      {managedInvite || isEdit ? null : (
        <FilterPillGroup
          type="single"
          value={tone}
          onValueChange={(value) => value && onToneChange(value as SocialTone)}
        >
          {SOCIAL_TONE_VALUES.map((t) => (
            <FilterPill key={t} value={t} className="gap-1.5">
              {TONE_ICONS[t]}
              {TONE_LABELS[t]}
            </FilterPill>
          ))}
        </FilterPillGroup>
      )}

      <div className="space-y-3">
        {isDraftError && (
          <Card className="items-start gap-3 border-destructive p-4">
            <p className="text-sm text-foreground">
              We couldn&apos;t draft your message just now. Try again, or write
              your own below.
            </p>
            <Button type="button" size="small" onClick={onAiAction}>
              Try again
            </Button>
          </Card>
        )}

        <Card className={cn('gap-0 p-4', seamlessFieldHost)}>
          {managedInvite ? null : imagePreviewUrl ? (
            <div className="relative mb-4">
              {imageEditor ?? (
                // eslint-disable-next-line @next/next/no-img-element -- local object URL preview of an unuploaded file
                <img
                  src={imagePreviewUrl}
                  alt="Attachment preview"
                  className="max-h-56 w-full rounded-xl border border-border object-cover"
                />
              )}
              {/* The editor carries its own Remove image beside Crop. */}
              {isEdit || imageEditor ? null : (
                <button
                  type="button"
                  aria-label="Remove image"
                  onClick={() => onImageChange(null)}
                  className="absolute right-2 top-2 flex size-7 items-center justify-center rounded-full bg-foreground/80 text-background hover:bg-foreground"
                >
                  <XMarkIcon className="size-3.5" />
                </button>
              )}
            </div>
          ) : isEdit ? null : (
            // globals.css forces flex-row on data-slot-less flex buttons
            // (legacy link/button normalization); the slot opts out so
            // the dropzone stacks like the design.
            <div className="mb-4 space-y-2">
              <button
                ref={dropzoneRef}
                type="button"
                data-slot="sms-image-dropzone"
                onClick={() => fileInputRef.current?.click()}
                // Without preventDefault the browser navigates to the file.
                onDragOver={(e) => {
                  e.preventDefault()
                  setIsDragActive(true)
                }}
                onDragLeave={(e) => {
                  // Moving over the icon and the copy fires a leave too.
                  if (e.currentTarget.contains(e.relatedTarget as Node | null))
                    return
                  setIsDragActive(false)
                }}
                onDrop={(e) => {
                  e.preventDefault()
                  setIsDragActive(false)
                  void handleFile(e.dataTransfer.files?.[0] ?? null)
                }}
                aria-invalid={imageMissing || imageError !== null || undefined}
                aria-describedby={imageDescribedBy}
                aria-busy={isReadingImage || undefined}
                className={cn(
                  'flex w-full flex-col items-center justify-center gap-2 rounded-lg border-2 border-dashed border-border py-10 transition-colors hover:border-primary/50 hover:bg-muted',
                  imageMissing && 'border-destructive',
                  imageError && 'border-destructive',
                  isDragActive && 'border-primary bg-muted',
                )}
              >
                {isReadingImage ? (
                  <>
                    <Loader2Icon className="size-6 animate-spin text-muted-foreground" />
                    <span className="text-sm font-medium text-foreground">
                      {IMAGE_READING_HINT}
                    </span>
                  </>
                ) : (
                  <>
                    <ImageIcon className="size-6 text-muted-foreground" />
                    <span className="text-sm font-medium text-foreground">
                      {isServe
                        ? IMAGE_DROPZONE_LABEL.serve
                        : IMAGE_DROPZONE_LABEL.win}
                    </span>
                    <span className="text-xs text-muted-foreground">
                      {IMAGE_DROPZONE_HINT}
                    </span>
                  </>
                )}
              </button>
              {imageMissing && (
                <p id="sms-image-required" className="text-xs text-destructive">
                  {isServe
                    ? IMAGE_REQUIRED_ERROR.serve
                    : IMAGE_REQUIRED_ERROR.win}
                </p>
              )}
              {/* At the zone, not at the bottom of the step: a rejected
                  pick has to answer where the pick happened. */}
              {imageError && (
                <p
                  id="sms-image-error"
                  role="alert"
                  className="text-xs text-destructive"
                >
                  {imageError}
                </p>
              )}
            </div>
          )}
          <HiddenFileUploadInput
            ref={fileInputRef}
            accept={IMAGE_ACCEPT}
            onChange={(file) => {
              void handleFile(file)
              if (fileInputRef.current) fileInputRef.current.value = ''
            }}
          />

          <div className="mb-2 flex items-center justify-between">
            <span className="text-xs font-medium text-muted-foreground">
              Your message
            </span>
            <span
              className={cn(
                'text-xs tabular-nums text-muted-foreground',
                longMessage && 'text-warning-dark',
                overLimit && 'text-destructive',
              )}
            >
              {`${composedLength} chars`}
            </span>
          </div>
          <TokenField
            ref={fieldRef}
            value={message}
            onChange={onMessageChange}
            tokens={tokens}
            // Read-only until the first draft lands, so nothing typed is
            // overwritten by it.
            readOnly={isDrafting && !message.trim()}
            placeholder={
              isDrafting && !message.trim()
                ? 'Drafting your message…'
                : 'Write your message…'
            }
            aria-label="Message body"
            aria-invalid={overLimit}
            variant="seamless"
            className="min-h-[140px]"
          />
          {messageMissing && (
            <p className="text-xs text-destructive">{MESSAGE_REQUIRED_ERROR}</p>
          )}
          {managedInvite ? (
            <div
              className="mt-2 flex items-start gap-2 rounded-lg bg-muted px-3 py-2 text-sm text-muted-foreground"
              data-testid="managed-invite-locked-lines"
            >
              <LockIcon className="mt-0.5 size-4 shrink-0" aria-hidden />
              <span className="whitespace-pre-line">
                {managedInvite.lockedLines}
              </span>
            </div>
          ) : null}

          <div
            className={cn(
              '-mx-4 -mb-4 mt-4 flex items-center gap-1 border-t border-border p-2',
              formatting ? 'justify-between' : 'justify-end',
            )}
          >
            {formatting && (
              <SmsFormatBar
                fieldRef={fieldRef}
                message={message}
                lockedRanges={formatting.lockedRanges}
                disabled={isDrafting}
                onError={setFormatError}
              />
            )}
            <div className="flex items-center gap-1">
              {canUndo && !isEdit && (
                <Button
                  type="button"
                  variant="link"
                  size="small"
                  className="h-auto px-2"
                  onClick={onUndo}
                >
                  Undo
                </Button>
              )}
              {!isEdit && (!isImprove || hasWrittenBody) && (
                <Button
                  type="button"
                  variant="ghost"
                  size="small"
                  className="text-muted-foreground"
                  // The polish endpoint takes a message within the limit; over
                  // it, the note below says to shorten it first.
                  disabled={isDrafting || (isImprove && overLimit)}
                  onClick={onAiAction}
                >
                  {isDrafting ? (
                    <Loader2Icon className="size-4 animate-spin" />
                  ) : isImprove ? (
                    <SparklesIcon className="size-4" />
                  ) : (
                    <RefreshIcon className="size-4" />
                  )}
                  {isImprove ? 'Improve with AI' : 'Regenerate'}
                </Button>
              )}
              <IconButton
                type="button"
                variant={isRecording ? 'destructive' : 'ghost'}
                size="small"
                aria-label={isRecording ? 'Stop dictation' : 'Dictate message'}
                disabled={isDrafting || dictation.status === 'stopping'}
                onClick={() => {
                  void toggleDictation()
                }}
                className={cn(!isRecording && 'text-muted-foreground')}
              >
                {dictationBusy ? (
                  <Loader2Icon className="size-4 animate-spin" aria-hidden />
                ) : isRecording ? (
                  <SquareIcon className="size-4 fill-current" aria-hidden />
                ) : (
                  <MicIcon className="size-5" aria-hidden />
                )}
              </IconButton>
            </div>
          </div>
        </Card>
        {formatError && (
          <p role="status" className="text-xs text-destructive">
            {formatError}
          </p>
        )}
        {dictation.status === 'error' && dictation.error !== null && (
          <p className="text-xs text-destructive">
            Dictation didn&apos;t start: {dictation.error}. Check your
            microphone permission and try again.
          </p>
        )}
        {hasWrittenBody &&
          standardsFailures
            .filter((rule) => rule !== 'length')
            .map((rule) => {
              const copy = standardsFailureCopy(rule, {
                identificationExample,
                paidForByText,
                restrictedWords,
                urlIssues,
              })
              return (
                <div
                  key={rule}
                  className="flex flex-wrap items-center gap-x-2 text-xs text-destructive"
                >
                  <p>
                    {copy.problem} {copy.fix}
                    {copy.line && (
                      <>
                        {' '}
                        <span className="select-all rounded bg-muted px-1 font-mono text-foreground">
                          {copy.line}
                        </span>
                      </>
                    )}
                  </p>
                  {copy.addBackLabel && (
                    <Button
                      type="button"
                      variant="link"
                      size="small"
                      className="h-auto px-0 text-xs"
                      aria-label={copy.addBackLabel}
                      onClick={() => onAddRequiredBack(rule)}
                    >
                      Add it back
                    </Button>
                  )}
                </div>
              )
            })}
        {joinLineError && (
          <p className="text-xs text-destructive">{joinLineError}</p>
        )}
        {unfilledBrackets.length > 0 && (
          <p className="text-xs text-destructive">
            Your message still has {unfilledBrackets.join(', ')}. Replace{' '}
            {unfilledBrackets.length === 1 ? 'it' : 'them'} with the real
            details before you send.
          </p>
        )}
        {longMessage && (
          <p className="text-xs text-warning-dark">
            Shorter texts work better. Try to keep it under{' '}
            {SMS_LONG_MESSAGE_LENGTH.toLocaleString('en-US')} characters.
          </p>
        )}
        {overLimit && (
          <p className="text-xs text-destructive">
            Keep the whole message (including the identification and opt-out
            lines) under {SMS_COMPOSED_MAX_LENGTH} characters.
          </p>
        )}
        {review && <SmsComposeReviewNotice review={review} />}
      </div>
    </div>
  )
}
