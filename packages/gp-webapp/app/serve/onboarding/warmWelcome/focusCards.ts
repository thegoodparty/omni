import { useEffect, useState } from 'react'
import type { FocusOption } from '@goodparty_org/contracts'
import type { CitationLink } from '@shared/citations'
import { FOCUS_WAIT_LIMIT_MS } from './focusTiming'

// The Priorities step shows up to this many cards before anything else fills
// in, so fewer than this while the search runs means more may be coming.
const FOCUS_CARD_COUNT = 3

// A card as it is on screen. Its two facts are there together or not at all,
// and `lateFacts` says they arrived after the card did, so they fade in.
export interface ShownFocusCard extends FocusOption {
  citations?: CitationLink[] | null
  lateFacts: boolean
}
export const isRated = (
  card: Pick<FocusOption, 'residentInterest' | 'firstWin'>,
): boolean => card.residentInterest !== null && card.firstWin !== null

// A card with one fact shows neither: a rating is both or nothing, and a
// card that claims no rating claims no sources either.
const asShown = (option: FocusOption, lateFacts: boolean): ShownFocusCard =>
  isRated(option)
    ? { ...option, lateFacts }
    : {
        ...option,
        residentInterest: null,
        firstWin: null,
        citations: [],
        lateFacts: false,
      }

// Every card there will be is here and rated.
export const cardsReady = (
  options: FocusOption[],
  searchOver: boolean,
): boolean =>
  options.length > 0 &&
  options.every(isRated) &&
  (options.length >= FOCUS_CARD_COUNT || searchOver)

// A rating that lands for a card already on screen is added to it. A value
// on screen never changes, and the cards on screen stay the cards on screen.
export const withLateFacts = (
  shown: ShownFocusCard[],
  options: FocusOption[],
): ShownFocusCard[] => {
  let changed = false
  const next = shown.map((card) => {
    if (isRated(card)) return card
    const fresh = options.find((option) => option.key === card.key)
    if (!fresh || !isRated(fresh)) return card
    changed = true
    return asShown(fresh, true)
  })
  return changed ? next : shown
}

// Which cards the Priorities step shows, and when. It never shows a rating
// that does not exist: it waits for the search, and once the wait has run
// its limit it shows the cards without their facts.
//
// Null means nothing to show yet (the step says it is finding issues).
export const useShownFocus = ({
  options,
  active,
  current,
  searchOver,
  saved,
  waited,
}: {
  // The cards as gp-api has them now.
  options: FocusOption[]
  // The Priorities step is on show.
  active: boolean
  // `options` was read after the step came on show.
  current: boolean
  // That read says the search has finished, so nothing more is coming.
  searchOver: boolean
  // They picked on an earlier visit, so these are the cards they picked from.
  saved: boolean
  // The wait for a rating was spent on another step, so the cards show as
  // they are.
  waited: boolean
}): ShownFocusCard[] | null => {
  const [shown, setShown] = useState<ShownFocusCard[] | null>(null)
  const [waitedOut, setWaitedOut] = useState(false)
  const waiting = active && shown === null

  useEffect(() => {
    if (!waiting) return
    const timer = setTimeout(() => setWaitedOut(true), FOCUS_WAIT_LIMIT_MS)
    return () => clearTimeout(timer)
  }, [waiting])

  useEffect(() => {
    if (!active || options.length === 0) return
    if (shown) {
      const next = withLateFacts(shown, options)
      if (next !== shown) setShown(next)
      return
    }
    if (
      saved ||
      waited ||
      waitedOut ||
      cardsReady(options, current && searchOver) ||
      (current && searchOver)
    ) {
      setShown(options.map((option) => asShown(option, false)))
    }
  }, [active, options, shown, saved, waited, waitedOut, current, searchOver])

  return shown
}
