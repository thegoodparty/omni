import { toPlainSmsText } from '@goodparty_org/contracts'

export type SmsTextStyle = 'bold' | 'italic'

// A text has no formatting, so bold and italic are the Unicode sans-serif
// lookalike letters, which phones render in the message font. Italic has no
// digits of its own, so they stay plain.
const STYLE_STARTS: Record<
  SmsTextStyle,
  { upper: number; lower: number; digit: number | null }
> = {
  bold: { upper: 0x1d5d4, lower: 0x1d5ee, digit: 0x1d7ec },
  italic: { upper: 0x1d608, lower: 0x1d622, digit: null },
}

const styleChar = (char: string, style: SmsTextStyle): string => {
  const code = char.codePointAt(0) ?? 0
  const { upper, lower, digit } = STYLE_STARTS[style]
  if (code >= 65 && code <= 90) return String.fromCodePoint(upper + code - 65)
  if (code >= 97 && code <= 122) return String.fromCodePoint(lower + code - 97)
  if (digit !== null && code >= 48 && code <= 57) {
    return String.fromCodePoint(digit + code - 48)
  }
  return char
}

export const applySmsStyle = (text: string, style: SmsTextStyle): string =>
  [...toPlainSmsText(text)].map((char) => styleChar(char, style)).join('')

// Pressing Bold on words that are already bold takes it off, as in any
// editor.
export const smsStyleTransform = (
  selected: string,
  style: SmsTextStyle,
): ((text: string) => string) => {
  const isStyled =
    /[A-Za-z0-9]/.test(toPlainSmsText(selected)) &&
    applySmsStyle(selected, style) === selected
  return isStyled ? toPlainSmsText : (text) => applySmsStyle(text, style)
}

export const SMS_EMOJIS = [
  '🗳️',
  '🇺🇸',
  '📅',
  '📍',
  '⏰',
  '✅',
  '👉',
  '👋',
  '🙏',
  '🎉',
  '❤️',
  '💪',
  '🏡',
  '🏫',
  '🌳',
  '📣',
] as const
