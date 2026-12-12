import type { FocusOption, OnboardingFocusKind } from '@goodparty_org/contracts'
import {
  FirstWinHorizon,
  FocusFactSource,
  PriorityFocusOptionKind,
  ResidentInterest,
} from '../../generated/prisma'

export const FOCUS_CARD_COUNT = 3

const RECAP_LINE_MAX_LENGTH = 80

// The visibility of each fact's basis is separate from its public citation links.
// Keep the basis with the pick for audit without exposing the internal enums.
export type FocusCard = FocusOption & {
  residentInterestSource: FocusFactSource | null
  firstWinSource: FocusFactSource | null
}

type Fact<T> =
  | { value: T; source: FocusFactSource }
  | { value: null; source: null }

// A fact exists only once a search has placed it and said where it came
// from. Until then it is null: nothing stands in for it.
export const ratedFact = <T>(
  value: T | null,
  source: FocusFactSource | null,
): Fact<T> =>
  value !== null && source !== null
    ? { value, source }
    : { value: null, source: null }

// The welcome shows a card's two facts together or not at all.
export const isRated = (
  card: Pick<FocusOption, 'residentInterest' | 'firstWin'>,
): boolean => card.residentInterest !== null && card.firstWin !== null

// A model's phrase for "We'll help you make progress on ___.", or null when
// it is unusable and the card falls back to its title.
export const cleanRecapLine = (
  value: string | null | undefined,
): string | null => {
  const line = (value ?? '').trim().replace(/[\s.]+$/, '')
  return line.length > 0 && line.length <= RECAP_LINE_MAX_LENGTH ? line : null
}

// Something many residents are asking for that could see a first win in
// weeks, or failing that months. A card with no first win yet never
// qualifies.
const isQuickWin = (card: FocusCard, horizons: FirstWinHorizon[]): boolean =>
  card.residentInterest === ResidentInterest.high &&
  card.firstWin !== null &&
  horizons.includes(card.firstWin)

const QUICK_HORIZONS = [FirstWinHorizon.weeks, FirstWinHorizon.months]

const firstQuickWin = (list: FocusCard[]): FocusCard | undefined =>
  list.find((card) => isQuickWin(card, [FirstWinHorizon.weeks])) ??
  list.find((card) => isQuickWin(card, [FirstWinHorizon.months]))

// The community issues offered keep their rank order. The quick win is the
// first one in weeks, else the first in months; when it sits below the ones
// that would show, it takes the last slot.
const pickCards = (
  list: FocusCard[],
  count: number,
  needQuick: boolean,
): FocusCard[] => {
  const top = list.slice(0, count)
  const quick = needQuick ? firstQuickWin(list) : undefined
  return !quick || top.includes(quick)
    ? top
    : [...top.slice(0, count - 1), quick]
}

// Every issue they ran on, never cut. With fewer than three, the top
// community issues fill up to three, and the quick-win rule applies to those
// only when no ran-on card is already a quick win.
export const focusCards = (
  ranOn: FocusCard[],
  community: FocusCard[],
): FocusCard[] =>
  ranOn.length >= FOCUS_CARD_COUNT
    ? ranOn
    : [
        ...ranOn,
        ...pickCards(
          community,
          FOCUS_CARD_COUNT - ranOn.length,
          !ranOn.some((card) => isQuickWin(card, QUICK_HORIZONS)),
        ),
      ]

export const focusKindOf = (cards: FocusCard[]): OnboardingFocusKind => {
  const ranOn = cards.filter(
    (card) => card.kind === PriorityFocusOptionKind.ran_on,
  ).length
  if (ranOn === 0) return 'community'
  return ranOn === cards.length ? 'ran_on' : 'mixed'
}
