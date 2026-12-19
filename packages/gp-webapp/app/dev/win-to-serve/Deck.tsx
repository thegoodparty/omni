'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import { FoilLogo, vars } from '../../serve/onboarding/warmWelcome/parts'
import './deck.css'

// Local demo only: the slides around the Win to Serve demo. A click, tap,
// space or the right arrow advances one build, the left arrow goes back and
// the dots jump anywhere. "Demo time" opens the demo; Summing Up follows it.

type Slide =
  | { kind: 'title'; label: string; lines: string[]; sub: string }
  | { kind: 'statement'; title: string; lines?: string[]; plain?: boolean }
  | { kind: 'list'; title: string; items: string[] }
  | { kind: 'journey'; version: 'old' | 'new' }

const DECK_TITLE = 'Win to Serve Warm Welcome Experience'
const DECK_DATE = 'All Hands, December 17th 2026'

const ENTRY_POINTS = [
  'Automated congratulation email',
  'In-platform experience',
  'Candidate Success Team',
]

const SLIDES: Slide[] = [
  {
    kind: 'title',
    label: DECK_TITLE,
    lines: ['Win to Serve', 'Warm Welcome Experience'],
    sub: DECK_DATE,
  },
  {
    kind: 'list',
    title: 'Today',
    items: ['Setting the scene', 'Goals for Win to Serve', 'Demo Time'],
  },
  {
    kind: 'statement',
    title: 'Moving users from Win to Serve',
    lines: ['Moving users from', 'Win to Serve'],
  },
  { kind: 'list', title: 'Entry points', items: ENTRY_POINTS },
  { kind: 'journey', version: 'old' },
  { kind: 'journey', version: 'new' },
  { kind: 'statement', title: 'Goals for Win to Serve' },
  { kind: 'statement', title: 'A moment to celebrate the user’s win.' },
  { kind: 'statement', title: 'An opportunity to keep and build momentum.' },
  { kind: 'statement', title: 'A space to provide value to the user.' },
  { kind: 'statement', title: 'Demo time', plain: true },
  {
    kind: 'list',
    title: 'Summing Up',
    items: [
      'Show the user the value of Serve',
      'Build retention through engagement',
      'Create affinity with GoodParty',
    ],
  },
]

const DEMO_AT = SLIDES.findIndex(
  (slide) => slide.kind === 'statement' && slide.title === 'Demo time',
)
export const DECK_AFTER_DEMO = DEMO_AT + 1
const OLD_AT = SLIDES.findIndex((slide) => slide.kind === 'journey')
const LAST_AT = SLIDES.length - 1

const labelOf = (slide: Slide): string => {
  if (slide.kind === 'title') return slide.label
  if (slide.kind === 'journey') {
    return slide.version === 'old' ? 'Old User journey' : 'New User journey'
  }
  return slide.title.replace(/\.$/, '')
}

const buildsOf = (slide: Slide | undefined): number => {
  if (!slide) return 0
  if (slide.kind === 'list') return slide.items.length
  if (slide.kind === 'journey') return slide.version === 'old' ? 2 : 4
  return 0
}

const slideClass = (on: boolean, gone: boolean): string =>
  `slide${on ? ' on' : ''}${gone ? ' gone' : ''}`

const Chevron = ({ d }: { d: string }): React.JSX.Element => (
  <svg className="i" viewBox="0 0 24 24" aria-hidden>
    <path d={d} />
  </svg>
)

const LEFT = 'm15 18-6-6 6-6'
const RIGHT = 'm9 18 6-6-6-6'

interface DeckProps {
  open: boolean
  startAt: number
  onDemo: () => void
}

const Deck = ({ open, startAt, onDemo }: DeckProps): React.JSX.Element => {
  const [at, setAt] = useState(startAt)
  const [build, setBuild] = useState(0)
  const [tip, setTip] = useState(false)
  // A reveal runs from its hidden state, so the first slide waits one frame.
  const [ready, setReady] = useState(false)
  useEffect(() => {
    const id = requestAnimationFrame(() => setReady(true))
    return () => cancelAnimationFrame(id)
  }, [])

  const show = useCallback((next: number): void => {
    setAt(next)
    setBuild(0)
    setTip(false)
  }, [])

  const leave = useCallback((): void => {
    onDemo()
    window.setTimeout(() => show(DECK_AFTER_DEMO), 900)
  }, [onDemo, show])

  const next = useCallback((): void => {
    if (build < buildsOf(SLIDES[at])) {
      setBuild(build + 1)
      setTip(at === OLD_AT && build === 0)
      return
    }
    if (at === DEMO_AT) return leave()
    if (at < LAST_AT) show(at + 1)
  }, [at, build, leave, show])

  const back = useCallback((): void => {
    if (at > 0) show(at - 1)
  }, [at, show])

  useEffect(() => {
    if (!open) return
    const onKey = (event: KeyboardEvent): void => {
      if (['ArrowRight', ' ', 'Enter', 'PageDown'].includes(event.key)) {
        event.preventDefault()
        next()
      } else if (['ArrowLeft', 'PageUp', 'Backspace'].includes(event.key)) {
        event.preventDefault()
        back()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [open, next, back])

  useEffect(() => {
    if (!open) return
    const root = document.documentElement
    const before = root.style.overflow
    root.style.overflow = 'hidden'
    return () => {
      root.style.overflow = before
    }
  }, [open])

  // "Old" and "New" differ in width, so the word's slot is sized to the one
  // on show and the rest of the heading slides over as it changes.
  const oldWord = useRef<HTMLSpanElement>(null)
  const newWord = useRef<HTMLSpanElement>(null)
  const [wordWidths, setWordWidths] = useState<[number, number] | null>(null)
  useEffect(() => {
    const measure = (): void => {
      if (!oldWord.current || !newWord.current) return
      setWordWidths([oldWord.current.offsetWidth, newWord.current.offsetWidth])
    }
    measure()
    void document.fonts.ready.then(measure)
    window.addEventListener('resize', measure)
    return () => window.removeEventListener('resize', measure)
  }, [])

  const press =
    (action: () => void) =>
    (event: React.MouseEvent<HTMLElement>): void => {
      event.stopPropagation()
      event.currentTarget.blur()
      action()
    }

  const onJourney = at === OLD_AT || at === OLD_AT + 1
  const isNew = at > OLD_AT
  const lit = onJourney ? build : 0
  const glow = at === OLD_AT + 1 && build === 4
  const boxClass = (step: number, extra = ''): string =>
    `jbox${extra}${lit === step ? ' hi' : ''}`

  return (
    <section
      className={`wtsdeck${open ? '' : ' closed'}`}
      aria-label="Slides"
      aria-hidden={!open}
      onClick={next}
    >
      <FoilLogo label="GoodParty.org" />
      <div className={`chrome top${at === 0 ? ' hide' : ''}`}>{DECK_TITLE}</div>
      <div className={`chrome bottom${at === 0 ? ' hide' : ''}`}>
        {DECK_DATE}
      </div>
      <div className="dknav">
        <button
          type="button"
          aria-label="Previous slide"
          disabled={at === 0}
          onClick={press(back)}
        >
          <Chevron d={LEFT} />
        </button>
        <button
          type="button"
          aria-label="Next"
          disabled={at === LAST_AT && build === buildsOf(SLIDES[at])}
          onClick={press(next)}
        >
          <Chevron d={RIGHT} />
        </button>
      </div>
      <div className="dots" aria-label="Slides">
        {SLIDES.map((slide, index) => (
          <button
            key={labelOf(slide)}
            type="button"
            aria-label={`${index + 1}. ${labelOf(slide)}`}
            aria-current={index === at ? 'true' : undefined}
            data-t={`${index + 1}  ${labelOf(slide)}`}
            onClick={press(() => show(index))}
          />
        ))}
      </div>

      {SLIDES.map((slide, index) => {
        if (slide.kind === 'journey') return null
        const on = index === at
        const className = slideClass(on, index < at)
        const shown = on && ready && open ? ' in' : ''
        if (slide.kind === 'title') {
          return (
            <div key={slide.label} className={className} inert={!on}>
              <h1>
                {slide.lines.map((line, lineIndex) => (
                  <span
                    key={line}
                    className={`holo${shown}`}
                    style={vars({ '--hd': `${0.3 + lineIndex * 0.35}s` })}
                  >
                    {line}{' '}
                  </span>
                ))}
              </h1>
              <p className="sub">{slide.sub}</p>
              <button className="skip" type="button" onClick={press(leave)}>
                Skip to demo
                <Chevron d={RIGHT} />
              </button>
            </div>
          )
        }
        if (slide.kind === 'statement') {
          if (slide.plain) {
            return (
              <div key={slide.title} className={className} inert={!on}>
                <h1>{slide.title}</h1>
              </div>
            )
          }
          return (
            <div key={slide.title} className={className} inert={!on}>
              {slide.lines ? (
                <h1>
                  {slide.lines.map((line, lineIndex) => (
                    <span
                      key={line}
                      className={`holo${shown}`}
                      style={vars({ '--hd': `${0.3 + lineIndex * 0.35}s` })}
                    >
                      {line}{' '}
                    </span>
                  ))}
                </h1>
              ) : (
                <h1 className={`holo${shown}`} style={vars({ '--hd': '0.3s' })}>
                  {slide.title}
                </h1>
              )}
            </div>
          )
        }
        return (
          <div key={slide.title} className={className} inert={!on}>
            <h2>{slide.title}</h2>
            <ol className="list">
              {slide.items.map((item, itemIndex) => (
                <li
                  key={item}
                  className={`holo${on && build > itemIndex ? ' in' : ''}`}
                >
                  <span className="n">{itemIndex + 1}.</span>
                  {item}
                </li>
              ))}
            </ol>
          </div>
        )
      })}

      {/* One slide for both journeys, so the old one opens up into the new. */}
      <div
        className={slideClass(onJourney, at > OLD_AT + 1)}
        inert={!onJourney}
      >
        <h2>
          <span
            className="swap"
            style={
              wordWidths ? { width: wordWidths[isNew ? 1 : 0] } : undefined
            }
          >
            <span
              ref={oldWord}
              className={isNew ? 'below' : undefined}
              aria-hidden={isNew}
            >
              Old
            </span>
            <span
              ref={newWord}
              className={isNew ? undefined : 'above'}
              aria-hidden={!isNew}
            >
              New
            </span>
          </span>{' '}
          User journey
        </h2>
        <div className="jwrap">
          <div className={`journey${isNew ? '' : ' old'}`}>
            <div
              className={boxClass(1, ' entry')}
              onClick={(event) => {
                event.stopPropagation()
                setTip(!tip)
              }}
            >
              Entry point
              <div
                className={`tip${tip ? ' in' : ''}`}
                role="tooltip"
                onClick={(event) => event.stopPropagation()}
              >
                <ol>
                  {ENTRY_POINTS.map((point, pointIndex) => (
                    <li key={point}>
                      <span className="n">{pointIndex + 1}.</span>
                      {point}
                    </li>
                  ))}
                </ol>
              </div>
            </div>
            <span className="arrow first">→</span>
            <div
              className={`${boxClass(isNew ? 2 : -1, ' mid')}${glow ? ' glow' : ''}`}
            >
              Win to Serve
            </div>
            <span className="arrow second">→</span>
            <div className={boxClass(isNew ? 3 : 2, ' serve')}>
              Serve Platform
            </div>
          </div>
        </div>
      </div>
    </section>
  )
}

export default Deck
