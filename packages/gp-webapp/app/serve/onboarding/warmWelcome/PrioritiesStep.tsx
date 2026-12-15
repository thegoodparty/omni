import { useEffect, useRef, useState, type RefObject } from 'react'
import type { WebCitation } from '@goodparty_org/contracts'
import { SourceInfo } from '@shared/citations'
import { SparklesIcon } from '@styleguide/components/ui/icons'
import { useConfetti } from './ConfettiLayer'
import { cx, Tap, vars } from './parts'
import {
  countWords,
  EntranceOffset,
  handoffClass,
  prefersReducedMotion,
  useEntranceOffset,
  useHandoff,
  useRise,
  Words,
} from './Reveal'
import { useDock } from './WarmWelcomeShell'
import {
  FOCUS_VERDICTS,
  focusVerdict,
  WARM_WELCOME_COPY,
  type FirstWin,
  type FocusKind,
  type OfficeWords,
  type ResidentInterest,
} from './warmWelcomeConfig'

// A card's two facts are both there or both null: a card no search has
// rated yet shows its title alone.
export interface FocusCard {
  key: string
  title: string
  residentInterest: ResidentInterest | null
  firstWin: FirstWin | null
  citations?: WebCitation[]
  // The facts arrived after the card was on screen, so they fade in.
  lateFacts?: boolean
}

// Cards that come in after the page has settled rise in at once.
const LATE_CARD_GAP_MS = 120
// A card grows as late facts fold in; the confetti is checked after.
const FACTS_FOLD_MS = 650

// The tease holds the stage on its own before the real page.
const TEASE_MS = 2900
const DOT_FIRST_MS = 900
// When the line under the lede arrives. Cards still not there by then come
// in late.
const CAPTION_AT_MS = 1050
// "win" swells this long after it lands, and the words after it wait.
const PULSE_AFTER_MS = 400
const AFTER_WIN_WAIT_MS = 200
const WORD_STAGGER_MS = 55

const WIN_CLASS: Record<FirstWin, string> = {
  weeks: 'weeks',
  months: 'months',
  year_or_more: 'year',
}

// How many of a meter's three marks are filled: more bars for more
// resident interest, more dots for a longer wait.
const INTEREST_MARKS: Record<ResidentInterest, number> = {
  low: 1,
  medium: 2,
  high: 3,
}
const WIN_MARKS: Record<FirstWin, number> = {
  weeks: 1,
  months: 2,
  year_or_more: 3,
}

// Decoration beside the word, which is what gets read out.
const Meter = ({
  kind,
  filled,
}: {
  kind: 'm-interest' | 'm-time'
  filled: number
}): React.JSX.Element => (
  <span className={kind} aria-hidden>
    {[1, 2, 3].map((mark) => (
      <i key={mark} className={mark <= filled ? 'f' : undefined} />
    ))}
  </span>
)

// "Let's get another win under your belt." The word win swells once as it
// lands, a blue to red sweep runs through it, and confetti pops out of it.
// Where the cards end too close to the footer for a pile to fit, as on a
// phone, the pieces fall away behind the footer.
const Title = ({
  cardsRef,
}: {
  cardsRef: RefObject<HTMLDivElement | null>
}): React.JSX.Element => {
  const copy = WARM_WELCOME_COPY.priorities
  const offset = useEntranceOffset()
  const confetti = useConfetti()
  const winRef = useRef<HTMLSpanElement>(null)
  const [pulse, setPulse] = useState(false)
  const winAt = countWords(copy.titleLead)

  useEffect(() => {
    if (prefersReducedMotion()) return
    const timer = setTimeout(
      () => {
        setPulse(true)
        if (winRef.current) {
          confetti.burst(winRef.current, 44, cardsRef.current)
        }
      },
      offset + winAt * WORD_STAGGER_MS + PULSE_AFTER_MS,
    )
    return () => clearTimeout(timer)
  }, [offset, winAt, confetti, cardsRef])

  return (
    <h1 style={{ maxWidth: '20ch' }}>
      <Words wordDelay={(at) => (at > winAt ? AFTER_WIN_WAIT_MS : 0)}>
        {`${copy.titleLead} `}
        <span ref={winRef} className={cx('wi', pulse && 'pulse')}>
          {copy.titleAccent}
        </span>
        {` ${copy.titleTail}`}
      </Words>
    </h1>
  )
}

// One thing to start with. Each issue with how much residents care and how
// soon a first win could come, lined up so the cards can be compared at a
// glance. Picking one folds the intro away and brings up a short verdict and
// the button. Where the visit put Residents first this is the last step
// before the Recap, and it opens on the tease.
//
// The two facts are a search's rating. Until the cards are rated the step
// says it is finding issues; nothing stands in for a rating.
export const PrioritiesStep = ({
  cards: shownCards,
  tease,
  kind,
  place,
  words,
  saving,
  picked,
  onPick,
  onNext,
}: {
  // Null while the cards are not ready to show.
  cards: FocusCard[] | null
  // Open on "One last thing" before the step itself.
  tease: boolean
  kind: FocusKind
  place: string | null
  words: OfficeWords
  saving: boolean
  picked: string | null
  onPick: (key: string) => void
  onNext: () => void
}): React.JSX.Element => {
  const copy = WARM_WELCOME_COPY.priorities
  const stepOffset = useEntranceOffset()
  const [view, setView] = useState<'tease' | 'main'>(tease ? 'tease' : 'main')
  const handoff = useHandoff(view)
  const { shown, entered } = handoff
  const offset = entered ? 0 : stepOffset
  const [verdictRun, setVerdictRun] = useState(0)
  const cardsRef = useRef<HTMLDivElement>(null)
  const confetti = useConfetti()
  const waiting = shownCards === null
  const cards = shownCards ?? []
  const chosen = cards.find((card) => card.key === picked)

  // The verdict is what they read when they picked. Facts that land on the
  // card afterwards do not rewrite it.
  const chosenRef = useRef(chosen)
  chosenRef.current = chosen
  const [verdict, setVerdict] = useState<{
    key: string
    title: string
    text: string
  } | null>(null)
  const chosenKey = chosen?.key ?? null
  useEffect(() => {
    const card = chosenRef.current
    if (!card) return
    setVerdict({
      key: card.key,
      ...focusVerdict(card.residentInterest, card.firstWin),
    })
  }, [chosenKey])

  // Cards that were not ready when the page came in arrive late, and facts
  // can arrive later still. Either can leave the confetti's pile no room.
  const [captionDue, setCaptionDue] = useState(false)
  useEffect(() => {
    if (shown !== 'main') return
    const timer = setTimeout(() => setCaptionDue(true), offset + CAPTION_AT_MS)
    return () => clearTimeout(timer)
  }, [shown, offset])
  const [cameLate, setCameLate] = useState(false)
  useEffect(() => {
    if (captionDue && waiting) setCameLate(true)
  }, [captionDue, waiting])
  const layout = cards
    .map((card) => `${card.key}:${card.residentInterest === null ? 0 : 1}`)
    .join('|')
  const lateLayout = cameLate || cards.some((card) => card.lateFacts)
  useEffect(() => {
    if (!lateLayout || !layout) return
    const timer = setTimeout(() => {
      if (cardsRef.current) confetti.makeRoom(cardsRef.current)
    }, FACTS_FOLD_MS)
    return () => clearTimeout(timer)
  }, [lateLayout, layout, confetti])

  useEffect(() => {
    if (view !== 'tease') return
    const timer = setTimeout(
      () => setView('main'),
      prefersReducedMotion() ? 0 : stepOffset + TEASE_MS,
    )
    return () => clearTimeout(timer)
  }, [view, stepOffset])

  useDock(
    `priorities-${shown === 'main' && chosen ? 'picked' : shown}`,
    0,
    shown === 'main' && chosen
      ? [
          {
            key: 'start',
            label: copy.start,
            kind: 'primary',
            disabled: saving,
            onClick: onNext,
          },
        ]
      : [],
  )

  const lede = copy.lede(words)

  return (
    <div className="wrap center" style={{ gap: 22 }}>
      <EntranceOffset value={offset}>
        {shown === 'tease' && (
          <div className={cx('col center', handoffClass(handoff))}>
            <h1 className="tease" aria-label={WARM_WELCOME_COPY.tease}>
              <Words>
                {WARM_WELCOME_COPY.tease}
                <span className="dots" aria-hidden>
                  {[0, 1, 2].map((dot) => (
                    <i
                      key={dot}
                      style={vars({
                        '--k': dot,
                        '--dd': `${stepOffset + DOT_FIRST_MS}ms`,
                      })}
                    >
                      .
                    </i>
                  ))}
                </span>
              </Words>
            </h1>
          </div>
        )}
        {shown === 'main' && (
          <div
            className={cx('col center', handoffClass(handoff))}
            style={{ gap: 22, width: '100%' }}
          >
            <Title cardsRef={cardsRef} />
            <div className={cx('fold', chosen && 'off')}>
              <div>
                <p className="lede" style={{ maxWidth: '52ch' }}>
                  <Words
                    delay={600}
                    index={
                      countWords(copy.titleLead) +
                      1 +
                      countWords(copy.titleTail)
                    }
                  >
                    {lede}
                  </Words>
                </p>
                <Caption
                  key={waiting ? 'waiting' : 'cards'}
                  delay={cameLate && !waiting ? 0 : CAPTION_AT_MS}
                >
                  {waiting
                    ? copy.searching
                    : cards.length > 0
                      ? copy.caption(kind, place)
                      : ''}
                </Caption>
              </div>
            </div>
            <div
              ref={cardsRef}
              className="picks"
              role="radiogroup"
              aria-label={copy.group(kind)}
            >
              {cards.map((card, index) => {
                const citations = card.citations ?? []
                const sourced = citations.length > 0
                return (
                  <div
                    key={card.key}
                    className="pkslot ui"
                    style={vars({
                      '--d': `${cameLate ? LATE_CARD_GAP_MS * index : offset + 1200 + 120 * index}ms`,
                    })}
                  >
                    <Tap
                      className={cx(
                        'pk',
                        picked === card.key && 'on',
                        sourced && 'sourced',
                      )}
                      role="radio"
                      aria-checked={picked === card.key}
                      onClick={() => {
                        if (picked && picked !== card.key) {
                          setVerdictRun((run) => run + 1)
                        }
                        onPick(card.key)
                      }}
                    >
                      <span className="head">
                        <span className="t">{card.title}</span>
                      </span>
                      {!sourced && <CardFacts card={card} />}
                    </Tap>
                    {sourced ? (
                      <SourceInfo
                        className="pksrc"
                        citations={citations}
                        label={copy.sources}
                      />
                    ) : null}
                  </div>
                )
              })}
            </div>
            <div className={cx('fold', !chosen && 'off')}>
              <div>
                <div
                  key={verdictRun}
                  className={cx('verdict', verdictRun > 0 && 'swap')}
                  role="status"
                >
                  <span className="ic">
                    <SparklesIcon className="i" aria-hidden />
                  </span>
                  <div className="vtext">
                    <p>
                      <b>{verdict?.title}</b> <span>{verdict?.text}</span>
                    </p>
                    {chosen?.citations?.length ? (
                      <CardFacts card={chosen} />
                    ) : null}
                    {FOCUS_VERDICTS.map((each) => (
                      <p
                        key={each.title + each.text}
                        className="vsize"
                        aria-hidden
                        data-title={each.title}
                        data-text={each.text}
                      />
                    ))}
                  </div>
                </div>
              </div>
            </div>
          </div>
        )}
      </EntranceOffset>
    </div>
  )
}

// A card's two facts, or nothing. The wrapper is always there so that facts
// landing on a card already on screen can fold open instead of snapping in.
const CardFacts = ({ card }: { card: FocusCard }): React.JSX.Element => {
  const copy = WARM_WELCOME_COPY.priorities
  const { residentInterest, firstWin } = card
  const rated = residentInterest !== null && firstWin !== null
  return (
    <span className={cx('factsfold', !rated && 'off')}>
      {rated && (
        <span className="facts">
          <span className="row">
            <span className="k">{copy.interest}</span>
            <b>
              <Meter
                kind="m-interest"
                filled={INTEREST_MARKS[residentInterest]}
              />
              {copy.interestWord[residentInterest]}
            </b>
          </span>
          <span className="row">
            <span className="k">{copy.firstWin}</span>
            <b className={WIN_CLASS[firstWin]}>
              <Meter kind="m-time" filled={WIN_MARKS[firstWin]} />
              {copy.firstWinWord[firstWin]}
            </b>
          </span>
        </span>
      )}
    </span>
  )
}

const Caption = ({
  delay,
  children,
}: {
  delay: number
  children: React.ReactNode
}): React.JSX.Element => (
  <p className="cap ui" style={useRise(delay)}>
    {children}
  </p>
)
