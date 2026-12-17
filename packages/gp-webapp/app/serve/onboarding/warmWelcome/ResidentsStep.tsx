import { useEffect, useId, useRef, useState } from 'react'
import { startOfDay } from 'date-fns'
import { MANAGED_INVITE_LOCKED_LINES } from 'app/dashboard/outreach/v2/sms/smsCompose.util'
import { VoicesMap, type MapVoice } from './maps'
import { Ocean } from './Ocean'
import {
  anotherDayStart,
  canSendOn,
  sendDayLong,
  sendDayShort,
  sendHourLabel,
  sendOptions,
  stepWeekday,
  type SendChoice,
} from './panelDays'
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
import { Sky } from './Sky'
import { useDock, type DockAction } from './WarmWelcomeShell'
import {
  INVITE_GREETING_PARTS,
  SAMPLE_FIRST_NAMES,
  WARM_WELCOME_COPY,
} from './warmWelcomeConfig'

export type ResidentsView = 'tease' | 'see' | 'ask' | 'invite' | 'when' | 'done'

// What the Civic Panel offer needs: when texts go out, and how far ahead the
// first can be.
export interface PanelOffer {
  sendHour: number
  // How far ahead invites can be scheduled, and how far a saved plan for
  // "After I'm sworn in" can look.
  maxDaysOut: number
  planMaxDaysOut: number
}

export interface PanelSetup {
  // The part of the invite the official can change, as they left it.
  chunk: string
  firstSend: Date
  choice: SendChoice
  edited: boolean
}

const DOCK_DELAY_MS: Record<ResidentsView, number> = {
  tease: 0,
  see: 5700,
  ask: 5400,
  invite: 2000,
  when: 0,
  done: 1800,
}
// The ask's lede is a sentence longer when it names their focus, and the
// buttons still come last.
const ASK_WITH_FOCUS_DOCK_MS = 6000

// The tease holds the stage on its own before the step's first part.
const TEASE_MS = 2900
const DOT_FIRST_MS = 900

// The text position under a point, where the browser can say.
const caretRangeAt = (x: number, y: number): Range | null => {
  if (document.caretRangeFromPoint) return document.caretRangeFromPoint(x, y)
  const position = document.caretPositionFromPoint?.(x, y)
  if (!position) return null
  const range = document.createRange()
  range.setStart(position.offsetNode, position.offset)
  range.collapse(true)
  return range
}

// A sample name is on show this long before the next one takes its place.
const NAME_EVERY_MS = 2200
// The name under the contact's circle changes once the one before it has
// faded out.
const NAME_OUT_MS = 210
// One move of a slot machine takes this long; then the name that left goes
// back above, unseen, to wait its turn.
const ROLL_MS = 560

// Which sample name is on show, and the one still dropping away after it.
interface Roll {
  shown: number
  out: number | null
}

const rollClass = (roll: Roll, at: number): string | false =>
  (at === roll.shown && 'on') || (at === roll.out && 'out')

// The resident's first name in the greeting: a merge field, shown as a pill
// whose sample names change in place, one slot machine move each. Every
// name sits in one grid cell, so the pill is as wide as the widest and the
// sentence never moves. A tap opens one line that says what it is and holds
// the name still.
const FirstName = ({
  roll,
  still,
  open,
  onOpen,
}: {
  roll: Roll
  // Reduced motion: the pill reads "First name" and nothing changes.
  still: boolean
  open: boolean
  onOpen: (open: boolean) => void
}): React.JSX.Element => {
  const copy = WARM_WELCOME_COPY.residents
  const tipId = useId()
  const ref = useRef<HTMLButtonElement>(null)
  // Where the explanation sits: its left edge on the bubble's, its tail
  // under the middle of the pill. Measured on each tap.
  const [place, setPlace] = useState<{ left: number; tail: number } | null>(
    null,
  )

  useEffect(() => {
    if (!open) return
    const close = (event: MouseEvent): void => {
      if (event.target instanceof Node && ref.current?.contains(event.target))
        return
      onOpen(false)
    }
    const escape = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') onOpen(false)
    }
    document.addEventListener('click', close)
    document.addEventListener('keydown', escape)
    return () => {
      document.removeEventListener('click', close)
      document.removeEventListener('keydown', escape)
    }
  }, [open, onOpen])

  return (
    <Tap
      ref={ref}
      className={cx('fn', still && 'still')}
      aria-expanded={open}
      aria-label={copy.firstName}
      aria-describedby={tipId}
      onClick={(event) => {
        // The bubble under it starts editing on a tap; the pill does not.
        event.stopPropagation()
        const pill = event.currentTarget
        setPlace({
          left: -pill.offsetLeft,
          tail: pill.offsetLeft + pill.offsetWidth / 2,
        })
        onOpen(!open)
      }}
    >
      {/* The names are clipped to the pill as they move; the explanation
          sits outside the clip. */}
      <span className="roll" aria-hidden>
        {SAMPLE_FIRST_NAMES.map((name, at) => (
          <span key={name} className={cx('n', rollClass(roll, at))}>
            {name}
          </span>
        ))}
        <span className="gen">{copy.firstName}</span>
      </span>
      <span
        className="fntip"
        id={tipId}
        role="tooltip"
        style={
          place
            ? vars({ '--tl': `${place.left}px`, '--ax': `${place.tail}px` })
            : undefined
        }
      >
        {copy.firstNameTip}
      </span>
    </Tap>
  )
}

// The invite as it looks in Messages: a blue bubble with a tail, a dateline
// and Delivered. The greeting and the closing lines are locked; the middle
// is theirs to change.
const Invite = ({
  chunk,
  editing,
  onEdit,
  onChange,
}: {
  chunk: string
  editing: boolean
  // Tapping the message starts editing, as the button does.
  onEdit: () => void
  onChange: (next: string) => void
}): React.JSX.Element => {
  const copy = WARM_WELCOME_COPY.residents
  const rise = useRise(1200)
  const bubbleRef = useRef<HTMLDivElement>(null)
  const chunkRef = useRef<HTMLSpanElement>(null)
  // Where they tapped to start editing, so the caret can go there.
  const tapRef = useRef<{ x: number; y: number } | null>(null)
  // The text the field was given, so typing never moves the caret.
  const [seed] = useState(chunk)
  const [still] = useState(prefersReducedMotion)
  // The sample name in the pill and its letter in the contact's circle,
  // and the name under the circle, which follows once the old one has faded.
  const [roll, setRoll] = useState<Roll>({ shown: 0, out: null })
  const [contact, setContact] = useState(0)
  const [tipOpen, setTipOpen] = useState(false)

  useEffect(() => {
    if (still || tipOpen) return
    const timer = setInterval(() => {
      if (!document.hidden)
        setRoll(({ shown }) => ({
          shown: (shown + 1) % SAMPLE_FIRST_NAMES.length,
          out: shown,
        }))
    }, NAME_EVERY_MS)
    return () => clearInterval(timer)
  }, [still, tipOpen])

  useEffect(() => {
    if (roll.out === null) return
    const timer = setTimeout(
      () => setRoll(({ shown }) => ({ shown, out: null })),
      ROLL_MS,
    )
    return () => clearTimeout(timer)
  }, [roll])

  useEffect(() => {
    if (contact === roll.shown) return
    const timer = setTimeout(() => setContact(roll.shown), NAME_OUT_MS)
    return () => clearTimeout(timer)
  }, [contact, roll.shown])

  useEffect(() => {
    const field = chunkRef.current
    if (!editing || !field) return
    // Where plain-text editing is not supported, the field is still editable.
    if (!field.isContentEditable) field.setAttribute('contenteditable', 'true')
    field.focus()
    const tap = tapRef.current
    tapRef.current = null
    const tapped = tap ? caretRangeAt(tap.x, tap.y) : null
    const range =
      tapped && field.contains(tapped.startContainer)
        ? tapped
        : document.createRange()
    if (range !== tapped) {
      range.selectNodeContents(field)
      range.collapse(false)
    }
    const selection = window.getSelection()
    selection?.removeAllRanges()
    selection?.addRange(range)
    const timer = setTimeout(
      () =>
        bubbleRef.current?.scrollIntoView?.({
          block: 'center',
          behavior: 'smooth',
        }),
      320,
    )
    return () => clearTimeout(timer)
  }, [editing])

  return (
    <div
      className="imsg ui"
      style={rise}
      role="group"
      aria-label={copy.inviteAlt}
    >
      <div className={cx('ihead', contact !== roll.shown && 'swap')}>
        {/* The gray circle stays; its letter makes the pill's move. */}
        <span className="av roll" aria-hidden>
          {SAMPLE_FIRST_NAMES.map((name, at) => (
            <span key={name} className={rollClass(roll, at) || undefined}>
              {name.charAt(0)}
            </span>
          ))}
        </span>
        <span className="who">{SAMPLE_FIRST_NAMES[contact]}</span>
      </div>
      <div className="itime">{copy.inviteTime}</div>
      <div className="brow">
        {/* The whole bubble starts editing, not only its letters: a tap on
            the blank line between its paragraphs, or beside a short line,
            lands on the bubble. Edit message is the keyboard's way in. */}
        <div
          className={cx('bubble', editing && 'editing')}
          ref={bubbleRef}
          onClick={
            editing
              ? undefined
              : (event) => {
                  tapRef.current = { x: event.clientX, y: event.clientY }
                  onEdit()
                }
          }
        >
          <span className="locked hi">
            {INVITE_GREETING_PARTS[0]}
            <FirstName
              roll={roll}
              still={still}
              open={tipOpen}
              onOpen={setTipOpen}
            />
            {INVITE_GREETING_PARTS[1]}
          </span>
          <span
            className="chunk"
            ref={chunkRef}
            role="textbox"
            aria-multiline="true"
            aria-label={copy.chunkLabel}
            aria-readonly={!editing}
            contentEditable={editing ? 'plaintext-only' : undefined}
            suppressContentEditableWarning
            onInput={(event) => onChange(event.currentTarget.textContent ?? '')}
          >
            {seed}
          </span>
          <span className="locked">{`\n\n${MANAGED_INVITE_LOCKED_LINES}`}</span>
        </div>
      </div>
      <span className="idel">{copy.delivered}</span>
    </div>
  )
}

// Step 5: residents. A tease on its own, then what people nearby are
// saying, on a map of the official's own town, then the offer of a Civic
// Panel and its three short screens: the text, the day, and the
// confirmation.
export const ResidentsStep = ({
  voices,
  syntheticCount,
  place,
  offer,
  panelDay,
  startAt,
  focus,
  inviteChunk,
  swornIn,
  saving,
  onSetUp,
  onNext,
}: {
  voices: MapVoice[]
  syntheticCount: number
  place: string | null
  // Null when a Civic Panel cannot be offered to this office.
  offer: PanelOffer | null
  // The day the invites start, once a panel is set up.
  panelDay: Date | null
  // Where to open: on the tease and then the step's first part, on the map
  // with no tease (they came back to the step), or straight on the ask.
  startAt: 'open' | 'see' | 'ask'
  // The focus they picked on Priorities, as the ask names it, or null.
  focus: string | null
  // The invite's starting text; `elect` says who they are until sworn in.
  inviteChunk: (elect: boolean) => string
  swornIn: Date | null
  saving: boolean
  // Resolves false when the panel could not be set up.
  onSetUp: (setup: PanelSetup) => Promise<boolean>
  onNext: (outcome: {
    panel: 'set_up' | 'skipped' | 'unavailable'
    sawComments: boolean
    edited: boolean
    choice: SendChoice | null
  }) => void
}): React.JSX.Element => {
  const copy = WARM_WELCOME_COPY.residents
  const stepOffset = useEntranceOffset()
  const hasVoices = voices.length > 0
  const [first] = useState<'see' | 'ask' | 'done'>(() => {
    if (panelDay && (startAt === 'ask' || !hasVoices)) return 'done'
    return startAt !== 'ask' && hasVoices ? 'see' : 'ask'
  })
  const [view, setView] = useState<ResidentsView>(
    startAt === 'open' && first !== 'done' ? 'tease' : first,
  )
  const handoff = useHandoff(view)
  const { shown, leaving, entered } = handoff
  const offset = entered ? 0 : stepOffset
  const [today] = useState(() => startOfDay(new Date()))

  const [synthesizedNoted, setSynthesizedNoted] = useState(false)
  const [draft] = useState(() => inviteChunk(true))
  const [chunk, setChunk] = useState(draft)
  const [editing, setEditing] = useState(false)
  const [choice, setChoice] = useState<SendChoice | null>(null)
  const [day, setDay] = useState<Date | null>(null)
  const [options] = useState(() =>
    offer
      ? sendOptions({
          today,
          swornIn,
          sendHour: offer.sendHour,
          planMaxDaysOut: offer.planMaxDaysOut,
        })
      : [],
  )
  // The day "Another day" is showing. It keeps its place while another card
  // is picked, so coming back to it opens where they left it.
  const [otherDay, setOtherDay] = useState(() =>
    offer ? anotherDayStart(today, offer.maxDaysOut) : today,
  )
  const sentDay = panelDay ?? day

  const go = (next: ResidentsView): void => {
    if (!leaving) setView(next)
  }
  const outcome = (panel: 'set_up' | 'skipped' | 'unavailable') => ({
    panel,
    sawComments: hasVoices && first === 'see',
    edited: chunk !== draft,
    choice,
  })
  const afterMap = (): void => {
    if (!offer) {
      onNext(outcome('unavailable'))
      return
    }
    go(panelDay ? 'done' : 'ask')
  }

  const setUp = async (): Promise<void> => {
    if (!day || !choice || saving || leaving) return
    // An invite that still names them as elect is sent as they will be on
    // the day: once they are sworn in, the "-elect" goes.
    const sworn = swornIn !== null && day.getTime() >= swornIn.getTime()
    const text = sworn && chunk === draft ? inviteChunk(false) : chunk
    const ok = await onSetUp({
      chunk: text,
      firstSend: day,
      choice,
      edited: chunk !== draft,
    })
    if (ok) setView('done')
  }

  useEffect(() => {
    if (view !== 'tease') return
    const timer = setTimeout(
      () => setView(first),
      prefersReducedMotion() ? 0 : stepOffset + TEASE_MS,
    )
    return () => clearTimeout(timer)
  }, [view, first, stepOffset])

  // The ask keeps the focus it opened with: a pick or a phrase that is read
  // while they are on it must not add a sentence under their eyes.
  const [opened, setOpened] = useState<{ focus: string | null } | null>(null)
  if (shown === 'ask' && !opened) setOpened({ focus })
  const named = opened ? opened.focus : focus

  const actions: Record<ResidentsView, DockAction[]> = {
    tease: [],
    see: [
      { key: 'next', label: copy.next, kind: 'primary', onClick: afterMap },
    ],
    ask: [
      {
        key: 'skip',
        label: copy.skip,
        kind: 'outline',
        onClick: () => onNext(outcome('skipped')),
      },
      {
        key: 'yes',
        label: copy.yes,
        kind: 'primary',
        onClick: () => go('invite'),
      },
    ],
    invite: [
      {
        key: 'edit',
        label: editing ? copy.doneEditing : copy.edit,
        kind: editing ? 'primary' : 'outline',
        className: cx('iv-edit', editing && 'on'),
        content: (
          <>
            <span className="l1" aria-hidden={editing}>
              {copy.edit}
            </span>
            <span className="l2" aria-hidden={!editing}>
              {copy.doneEditing}
            </span>
          </>
        ),
        onClick: () => setEditing((on) => !on),
      },
      {
        key: 'day',
        label: copy.pickDay,
        kind: 'primary',
        className: cx('iv-send', editing && 'out'),
        disabled: chunk.trim().length === 0,
        onClick: () => {
          setEditing(false)
          go('when')
        },
      },
    ],
    when: day
      ? [
          {
            key: 'go',
            label: copy.setUp,
            kind: 'primary',
            disabled: saving,
            onClick: () => void setUp(),
          },
        ]
      : [],
    done: [
      {
        key: 'next',
        label: copy.doneNext,
        kind: 'primary',
        onClick: () => onNext(outcome('set_up')),
      },
    ],
  }
  useDock(
    shown === 'when'
      ? `residents-when-${day ? 'set' : 'open'}`
      : `residents-${shown}`,
    offset +
      (shown === 'ask' && named
        ? ASK_WITH_FOCUS_DOCK_MS
        : DOCK_DELAY_MS[shown]),
    actions[shown],
    // From choosing the day, the footer's Back returns to the text.
    shown === 'when' ? () => go('invite') : undefined,
  )

  const mapTitle = copy.mapTitle(place)
  const askLede = offer ? copy.askLede(place, named) : ''
  const doneTitle = sentDay ? copy.doneTitle(sendDayLong(sentDay)) : ''

  return (
    <div className="wrap center">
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
        {shown === 'see' && (
          <div className={cx('col center', handoffClass(handoff))}>
            <VoicesMap
              voices={voices}
              place={place}
              startDelayMs={entered ? 500 : 900}
              onSynthesized={setSynthesizedNoted}
            />
            {syntheticCount > 0 && <MapNote shown={synthesizedNoted} />}
            <h1 style={{ maxWidth: '24ch' }}>
              <Words delay={600}>{mapTitle}</Words>
            </h1>
          </div>
        )}
        {shown === 'ask' && offer && (
          <div className={cx('col center', handoffClass(handoff))}>
            <AskOcean />
            <h1 style={{ maxWidth: '18ch' }}>
              <Words delay={3900}>{copy.askTitle}</Words>
            </h1>
            <p className="lede" style={{ maxWidth: '56ch' }}>
              <Words delay={4500} index={countWords(copy.askTitle)}>
                {askLede}
              </Words>
            </p>
          </div>
        )}
        {shown === 'invite' && (
          <div
            className={cx('col center ls-invite', handoffClass(handoff))}
            style={{ gap: 16 }}
          >
            <h1>
              <Words delay={150}>{copy.inviteTitle}</Words>
            </h1>
            <p className="lede" style={{ maxWidth: '60ch' }}>
              <Words delay={600} index={countWords(copy.inviteTitle)}>
                {`${copy.inviteLede} `}
                <span>{copy.inviteLedeEnd}</span>
              </Words>
            </p>
            <Invite
              chunk={chunk}
              editing={editing}
              onEdit={() => setEditing(true)}
              onChange={setChunk}
            />
          </div>
        )}
        {shown === 'when' && offer && (
          <div
            className={cx('col center ls-when', handoffClass(handoff))}
            style={{ gap: 18 }}
          >
            <h1 style={{ maxWidth: '20ch' }}>
              <Words delay={150}>{copy.whenTitle}</Words>
            </h1>
            <p className="lede" style={{ maxWidth: '40ch' }}>
              <Words delay={600} index={countWords(copy.whenTitle)}>
                {copy.whenLede(sendHourLabel(offer.sendHour), place)}
              </Words>
            </p>
            <DayChips
              options={options}
              choice={choice}
              pickedSub={
                choice === 'pick'
                  ? sendDayShort(otherDay, offer.sendHour)
                  : null
              }
              onPick={(option) => {
                setChoice(option.key)
                setDay(option.date ?? otherDay)
              }}
            />
            <div
              className={cx('fold', choice !== 'pick' && 'off')}
              inert={choice !== 'pick'}
            >
              <div>
                <AnotherDay
                  day={otherDay}
                  hour={sendHourLabel(offer.sendHour)}
                  canSend={(next) => canSendOn(next, today, offer.maxDaysOut)}
                  onChange={(next) => {
                    setOtherDay(next)
                    setDay(next)
                  }}
                />
              </div>
            </div>
            <Tip />
          </div>
        )}
        {shown === 'done' && (
          <div className={cx('col center', handoffClass(handoff))}>
            <Sky />
            <h1 style={{ maxWidth: '22ch' }}>
              <Words delay={600}>{doneTitle}</Words>
            </h1>
            <p className="lede" style={{ maxWidth: '40ch' }}>
              <Words delay={1100} index={countWords(doneTitle)}>
                {copy.doneLede}
              </Words>
            </p>
          </div>
        )}
      </EntranceOffset>
    </div>
  )
}

// Faded out, the note keeps its line, so nothing under it moves.
const MapNote = ({ shown }: { shown: boolean }): React.JSX.Element => (
  <p className={cx('mapnote ui', !shown && 'off')} style={useRise(1500)}>
    <span aria-hidden={!shown}>
      {WARM_WELCOME_COPY.residents.synthesizedNote}
    </span>
  </p>
)

const AskOcean = (): React.JSX.Element => <Ocean style={useRise(150)} />

const Tip = (): React.JSX.Element => {
  const copy = WARM_WELCOME_COPY.residents
  return (
    <div className="tip ui" style={useRise(1600)}>
      <b>{copy.tipLabel}</b>
      <span>{copy.tip}</span>
    </div>
  )
}

// One date with an earlier and a later arrow (Olly Farshi, Dec 9: the
// browser's date field was "needlessly complex. And sort of ugly."). It
// moves a weekday at a time and each arrow stops at the last day the
// invites can start on, so a weekend or a past day cannot be chosen.
const AnotherDay = ({
  day,
  hour,
  canSend,
  onChange,
}: {
  day: Date
  hour: string
  canSend: (day: Date) => boolean
  onChange: (day: Date) => void
}): React.JSX.Element => {
  const copy = WARM_WELCOME_COPY.residents
  const earlier = stepWeekday(day, -1)
  const later = stepWeekday(day, 1)
  return (
    <div className="stepr">
      <Tap
        aria-label={copy.earlierDay}
        disabled={!canSend(earlier)}
        onClick={() => onChange(earlier)}
      >
        <svg viewBox="0 0 16 16" aria-hidden="true">
          <path d="M10 3 5 8l5 5" />
        </svg>
      </Tap>
      <div className="sd" aria-live="polite" aria-atomic="true">
        <div className="sdin" key={day.getTime()}>
          <b>{sendDayLong(day)}</b>
          <span>{copy.atHour(hour)}</span>
        </div>
      </div>
      <Tap
        aria-label={copy.laterDay}
        disabled={!canSend(later)}
        onClick={() => onChange(later)}
      >
        <svg viewBox="0 0 16 16" aria-hidden="true">
          <path d="m6 3 5 5-5 5" />
        </svg>
      </Tap>
    </div>
  )
}

// The start day as a row of chips, a few sensible days and then another
// day of their own. Nothing is preselected. While "Another day" is picked
// its second line is the day it is showing (`pickedSub`).
const DayChips = ({
  options,
  choice,
  pickedSub,
  onPick,
}: {
  options: ReturnType<typeof sendOptions>
  choice: SendChoice | null
  pickedSub: string | null
  onPick: (option: ReturnType<typeof sendOptions>[number]) => void
}): React.JSX.Element => {
  const offset = useEntranceOffset()
  return (
    <div
      className="days ui"
      role="radiogroup"
      aria-label={WARM_WELCOME_COPY.residents.startDay}
      style={useRise(1100)}
    >
      {options.map((option, index) => (
        <Tap
          key={option.key}
          className={cx('day ui', choice === option.key && 'on')}
          role="radio"
          aria-checked={choice === option.key}
          style={vars({ '--d': `${offset + 1100 + 90 * index}ms` })}
          onClick={() => onPick(option)}
        >
          <span className="d1">{option.label}</span>
          <span className="d2">
            {option.key === 'pick' && pickedSub ? pickedSub : option.sub}
          </span>
        </Tap>
      ))}
    </div>
  )
}
