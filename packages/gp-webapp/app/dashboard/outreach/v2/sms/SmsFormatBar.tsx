import { useState, type RefObject } from 'react'
import {
  Drawer,
  DrawerBody,
  DrawerContent,
  DrawerHeader,
  DrawerTitle,
  IconButton,
  Popover,
  PopoverContent,
  PopoverTrigger,
  type TokenFieldRef,
} from '@styleguide'
import {
  BoldIcon,
  ItalicIcon,
  SmileIcon,
} from '@styleguide/components/ui/icons'
import { useIsMobile } from '@styleguide/hooks/use-mobile'
import {
  SMS_EMOJIS,
  smsStyleTransform,
  type SmsTextStyle,
} from './smsTextStyle.util'

export const SELECT_WORDS_ERROR = 'Select the words to style first.'
export const PLACE_CURSOR_ERROR =
  'Click in your message where the emoji should go, then pick it.'
export const STYLE_LOCKED_ERROR =
  "Bold and italic can't go on your name, a link, or the Paid for by and opt-out lines. Select other words."

interface SmsFormatBarProps {
  fieldRef: RefObject<TokenFieldRef | null>
  message: string
  // Where styling is refused: the name, the disclaimer, the opt-out line and
  // every link, as offsets into `message`.
  lockedRanges: { start: number; end: number }[]
  disabled: boolean
  onError: (message: string | null) => void
}

export const SmsFormatBar = ({
  fieldRef,
  message,
  lockedRanges,
  disabled,
  onError,
}: SmsFormatBarProps) => {
  const isMobile = useIsMobile()
  const [pickerOpen, setPickerOpen] = useState(false)

  const applyStyle = (style: SmsTextStyle) => {
    const field = fieldRef.current
    if (!field) return
    const selection = field.getSelection()
    if (!selection) {
      onError(SELECT_WORDS_ERROR)
      field.focus()
      return
    }
    const locked = lockedRanges.some(
      ({ start, end }) => start < selection.end && selection.start < end,
    )
    if (locked) {
      onError(STYLE_LOCKED_ERROR)
      return
    }
    onError(null)
    field.transformSelection(
      smsStyleTransform(message.slice(selection.start, selection.end), style),
    )
  }

  const insertEmoji = (emoji: string) => {
    setPickerOpen(false)
    const field = fieldRef.current
    if (!field) return
    // With no cursor placed yet it would land before the greeting.
    if (!field.hasCursor()) {
      onError(PLACE_CURSOR_ERROR)
      return
    }
    onError(null)
    field.insertText(emoji)
  }

  const trigger = (
    <IconButton
      type="button"
      variant="ghost"
      size="small"
      aria-label="Add emoji"
      disabled={disabled}
      {...(isMobile && { onClick: () => setPickerOpen(true) })}
    >
      <SmileIcon className="size-4" aria-hidden />
    </IconButton>
  )

  const grid = (
    <div className="grid grid-cols-8 gap-1">
      {SMS_EMOJIS.map((emoji) => (
        <IconButton
          key={emoji}
          type="button"
          variant="ghost"
          size="small"
          aria-label={`Add ${emoji}`}
          onClick={() => insertEmoji(emoji)}
        >
          <span className="text-base leading-none" aria-hidden>
            {emoji}
          </span>
        </IconButton>
      ))}
    </div>
  )

  return (
    <div className="flex items-center gap-1">
      {(['bold', 'italic'] as const).map((style) => (
        <IconButton
          key={style}
          type="button"
          variant="ghost"
          size="small"
          aria-label={style === 'bold' ? 'Bold' : 'Italic'}
          disabled={disabled}
          // Keeps the selection in the message: a click would move focus to
          // the button first.
          onMouseDown={(event) => event.preventDefault()}
          onClick={() => applyStyle(style)}
        >
          {style === 'bold' ? (
            <BoldIcon className="size-4" aria-hidden />
          ) : (
            <ItalicIcon className="size-4" aria-hidden />
          )}
        </IconButton>
      ))}
      {isMobile ? (
        <>
          {trigger}
          <Drawer open={pickerOpen} onOpenChange={setPickerOpen}>
            <DrawerContent>
              <DrawerHeader>
                <DrawerTitle>Add an emoji</DrawerTitle>
              </DrawerHeader>
              <DrawerBody>{grid}</DrawerBody>
            </DrawerContent>
          </Drawer>
        </>
      ) : (
        <Popover open={pickerOpen} onOpenChange={setPickerOpen}>
          <PopoverTrigger asChild>{trigger}</PopoverTrigger>
          <PopoverContent align="start" className="w-auto p-2">
            {grid}
          </PopoverContent>
        </Popover>
      )}
    </div>
  )
}
