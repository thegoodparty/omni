'use client'

import { useCallback, useRef } from 'react'
import {
  DOOR_KNOCKING_INSTRUCTIONS_MAX_LENGTH,
  DOOR_KNOCKING_TALKING_POINTS_MAX_LENGTH,
} from '@goodparty_org/contracts'
import {
  Alert,
  AlertAction,
  AlertDescription,
  Button,
  Card,
  cn,
  IconButton,
  Input,
  seamlessFieldHost,
  TokenField,
  type TokenFieldRef,
} from '@styleguide'
import {
  Loader2Icon,
  MicIcon,
  RefreshIcon,
  SparklesIcon,
  SquareIcon,
} from '@styleguide/components/ui/icons'
import { LengthCounter } from 'app/dashboard/shared/compose/LengthCounter'
import {
  type DictationStatus,
  useDictation,
} from 'app/dashboard/shared/dictation/useDictation'

const INSTRUCTIONS_PLACEHOLDER =
  'Optional: tell the AI what to change (e.g. lead with the library, ' +
  'mention the school levy)'

// An unfilled logistics bracket. The prompt allows these for event
// date/time/location, the things this product does not model, so the step
// surfaces them rather than letting a canvasser find "[date]" at a door.
// Deliberately not blocking: a walk with no event has no bracket, and a
// candidate who wants to fill it in on paper is entitled to.
// No `g` flag: a global regex carries `lastIndex` between `.test()` calls, and
// this one is called on every render.
const BRACKET_PATTERN = /\[[^\]]+\]/

export const hasUnfilledBracket = (text: string): boolean =>
  BRACKET_PATTERN.test(text)

const ACTIVE_DICTATION: ReadonlySet<DictationStatus> = new Set([
  'requesting_mic',
  'connecting',
  'recording',
  'stopping',
])

interface TalkingPointsStepProps {
  audienceLabel: string
  text: string
  onTextChange: (text: string) => void
  instructions: string
  onInstructionsChange: (instructions: string) => void
  onRegenerate: () => void
  onImprove: () => void
  // Repeats the call that failed, Regenerate or Improve.
  onRetry: () => void
  canImprove: boolean
  isDrafting: boolean
  isDraftError: boolean
  isCustomPurpose: boolean
}

export const TalkingPointsStep = ({
  audienceLabel,
  text,
  onTextChange,
  instructions,
  onInstructionsChange,
  onRegenerate,
  onImprove,
  onRetry,
  canImprove,
  isDrafting,
  isDraftError,
  isCustomPurpose,
}: TalkingPointsStepProps) => {
  const fieldRef = useRef<TokenFieldRef>(null)
  // At the cursor rather than appended, so a spoken line lands in the bullet
  // the candidate is on.
  const dictation = useDictation({
    analyticsLabel: 'door-knocking-talking-points',
    onFinalTranscript: (transcript) => {
      if (transcript) fieldRef.current?.insertText(` ${transcript}`)
    },
  })
  const isRecording = dictation.status === 'recording'
  const dictationBusy = ACTIVE_DICTATION.has(dictation.status) && !isRecording
  const toggleDictation = useCallback(async () => {
    if (ACTIVE_DICTATION.has(dictation.status)) await dictation.stop()
    else await dictation.start()
  }, [dictation])
  // Read-only until the first draft lands, so nothing typed is overwritten
  // by it.
  const awaitingFirstDraft = isDrafting && text.trim().length === 0

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="text-sm text-muted-foreground">
          {isCustomPurpose
            ? 'Your talking points'
            : `Written for ${audienceLabel}`}
        </p>
        {!isCustomPurpose && (
          <Button
            type="button"
            variant="ghostPrimary"
            size="small"
            disabled={isDrafting}
            onClick={onRegenerate}
          >
            {isDrafting ? (
              <Loader2Icon className="size-4 animate-spin" />
            ) : (
              <RefreshIcon className="size-4" />
            )}
            Regenerate
          </Button>
        )}
      </div>

      <Input
        value={instructions}
        onChange={(e) => onInstructionsChange(e.target.value)}
        maxLength={DOOR_KNOCKING_INSTRUCTIONS_MAX_LENGTH}
        placeholder={INSTRUCTIONS_PLACEHOLDER}
        aria-label="Instructions for the AI"
      />

      {isDraftError && (
        <Alert variant="destructive">
          <AlertDescription>
            We couldn&apos;t write your talking points just now. Try again, or
            write your own below.
          </AlertDescription>
          <AlertAction>
            <Button
              type="button"
              variant="alertOutline"
              size="small"
              onClick={onRetry}
            >
              Try again
            </Button>
          </AlertAction>
        </Alert>
      )}

      <Card className={cn('gap-5 p-4', seamlessFieldHost)}>
        <div className="space-y-1">
          <TokenField
            ref={fieldRef}
            aria-label="Talking points"
            value={text}
            onChange={onTextChange}
            readOnly={awaitingFirstDraft}
            placeholder={
              awaitingFirstDraft ? 'Drafting…' : 'Write your talking points…'
            }
            maxLength={DOOR_KNOCKING_TALKING_POINTS_MAX_LENGTH}
            variant="seamless"
            className="min-h-[140px]"
          />
          <LengthCounter
            length={text.length}
            max={DOOR_KNOCKING_TALKING_POINTS_MAX_LENGTH}
          />
        </div>

        <div className="border-border -mx-4 -mb-4 mt-1 flex items-center justify-end gap-1 border-t p-2">
          {canImprove && (
            <Button
              type="button"
              variant="ghostMuted"
              size="small"
              disabled={isDrafting}
              onClick={onImprove}
            >
              {isDrafting ? (
                <>
                  <Loader2Icon className="size-4 animate-spin" />
                  Improving…
                </>
              ) : (
                <>
                  <SparklesIcon className="size-4" />
                  Improve with AI
                </>
              )}
            </Button>
          )}
          <IconButton
            type="button"
            variant={isRecording ? 'destructive' : 'ghostMuted'}
            size="small"
            aria-label={
              isRecording ? 'Stop dictation' : 'Dictate talking points'
            }
            disabled={isDrafting || dictation.status === 'stopping'}
            onClick={() => {
              void toggleDictation()
            }}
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
      </Card>

      {dictation.status === 'error' && dictation.error !== null && (
        <p className="text-xs text-destructive">
          Dictation didn&apos;t start: {dictation.error}. Check your microphone
          permission and try again.
        </p>
      )}

      {hasUnfilledBracket(text) && (
        <p className="text-sm text-foreground">
          Fill in the square brackets before you walk, so nobody reads
          &ldquo;[date]&rdquo; at a door.
        </p>
      )}
    </div>
  )
}
