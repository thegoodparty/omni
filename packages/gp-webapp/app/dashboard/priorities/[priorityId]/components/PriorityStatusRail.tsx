'use client'

import { useState, type ComponentType } from 'react'
import {
  Badge,
  Button,
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
  Separator,
  cn,
} from '@styleguide'
import {
  ChevronLeftIcon,
  CircleCheckIcon,
  CircleDotIcon,
  CircleIcon,
  TriangleAlertIcon,
} from '@styleguide/components/ui/icons'
import {
  PRIORITY_STEP_LABELS,
  PRIORITY_STEP_PURPOSE,
  type PriorityCheckState,
  type PriorityStatus,
  type PriorityStep,
  PRIORITY_GATE_STEPS,
  PRIORITY_LISTEN_GATES,
  isCheckAnswered,
  openListenBefore,
  type PriorityStepCheck,
  type PriorityStepId,
  type PriorityStepState,
} from '@goodparty_org/contracts'

interface StatePresentation {
  label: string
  icon: ComponentType<{ className?: string }>
  iconClassName: string
  chipClassName: string
}

// State has to read at a glance, so it is carried by an icon and a colour
// first and by the word second.
export const STEP_STATE_PRESENTATION: Record<
  PriorityStepState,
  StatePresentation
> = {
  open: {
    label: 'Not started',
    icon: CircleIcon,
    iconClassName: 'text-muted-foreground/60',
    chipClassName: 'bg-muted text-muted-foreground border-border',
  },
  active: {
    label: 'Working on it',
    icon: CircleDotIcon,
    iconClassName: 'text-primary',
    chipClassName: 'bg-primary/10 text-primary border-primary/30',
  },
  settled: {
    label: 'Done',
    icon: CircleCheckIcon,
    iconClassName: 'text-success',
    chipClassName: 'bg-success/10 text-success border-success/30',
  },
  stale: {
    label: 'Needs another look',
    icon: TriangleAlertIcon,
    iconClassName: 'text-warning',
    chipClassName: 'bg-warning/10 text-warning border-warning/40',
  },
}

export const StepStateIcon = ({
  state,
  className,
}: {
  state: PriorityStepState
  className?: string
}): React.JSX.Element => {
  const { icon: Icon, iconClassName } = STEP_STATE_PRESENTATION[state]
  return <Icon className={cn('size-4 shrink-0', iconClassName, className)} />
}

// Until a path is picked, answers that came back are the news on the step
// being worked, as on the list's badge: the agent moves its step only on its
// next turn. `answers` is the read status's count, so both say the same.
const BEFORE_THE_PATH: readonly PriorityStepId[] = [
  'define',
  'evidence',
  'listen_problem',
  'options',
  'listen_options',
]
export const RESULTS_IN = 'Results in'

const resultsIn = (step: PriorityStep, answers: number | undefined): boolean =>
  (answers ?? 0) > 0 &&
  step.state === 'active' &&
  BEFORE_THE_PATH.includes(step.id)

const StepStateChip = ({
  state,
  label,
}: {
  state: PriorityStepState
  label?: string
}): React.JSX.Element => {
  const presentation = STEP_STATE_PRESENTATION[state]
  return (
    <Badge
      variant="outline"
      className={cn('text-xs', presentation.chipClassName)}
    >
      {label ?? presentation.label}
    </Badge>
  )
}

// Whether the people a step lands on have been heard from. Shown because an
// unchecked conclusion should never read the same as a checked one.
export const STEP_CHECK_LABELS: Record<PriorityCheckState, string> = {
  asked: 'Waiting on you: check with constituents',
  out: 'Waiting to hear back',
  confirmed: 'Constituents agreed',
  revised: 'Changed after hearing from constituents',
  deferred: 'Checking with constituents later',
  declined: 'Not checked with constituents',
}

// One line per step, whichever side it is about. The main side leads: the
// other side only shows through when it is out with people and the main side
// is not, so a yes still owed there never hides what the official decided.
const checkLineState = (check: PriorityStepCheck): PriorityCheckState => {
  if (check.state === 'asked') return 'asked'
  if (check.state === 'out' || check.contrast?.state === 'out') return 'out'
  return check.state
}

// A gate with a check offered is not done until it has gone out with people,
// come back, or been turned down. Until then the conclusion is the official's
// own, so the rail keeps it in progress, whatever the agent recorded. A gate
// that never needed a check is done when it settles.
const SENT_OR_DECIDED: readonly PriorityCheckState[] = [
  'out',
  'confirmed',
  'revised',
  'declined',
]

const shownState = (
  step: PriorityStep,
  steps: PriorityStep[],
): PriorityStepState => {
  if (step.state !== 'settled') return step.state
  if (openListenBefore(steps, step.id) !== undefined) return 'active'
  return PRIORITY_GATE_STEPS.includes(step.id) &&
    step.check !== undefined &&
    !SENT_OR_DECIDED.includes(step.check.state)
    ? 'active'
    : step.state
}

const RowStateChip = ({
  step,
  steps,
  answers,
}: {
  step: PriorityStep
  steps: PriorityStep[]
  answers: number | undefined
}): React.JSX.Element => (
  <StepStateChip
    state={shownState(step, steps)}
    {...(resultsIn(step, answers) && { label: RESULTS_IN })}
  />
)

// A listening step shows the check it is waiting on, so "Who to hear from"
// reads "Waiting to hear back" while the problem's check is out.
// An open listening step says what it is waiting on: the replies, once the
// check is out, or the check itself going out.
const LISTEN_WAITING = {
  out: 'Waiting to hear back',
  notSent: 'Waiting on the check to go out',
} as const

const listenLine = (
  step: PriorityStep,
  steps: PriorityStep[],
  answers: number | undefined,
): string | null => {
  const gate = PRIORITY_LISTEN_GATES[step.id]
  if (gate === undefined || step.state === 'settled') return null
  if (resultsIn(step, answers)) return null
  const check = steps.find((other) => other.id === gate)?.check
  if (isCheckAnswered(check)) return null
  return check && checkLineState(check) === 'out'
    ? LISTEN_WAITING.out
    : LISTEN_WAITING.notSent
}

const checkLineFor = (
  step: PriorityStep,
  steps: PriorityStep[],
  answers: number | undefined,
): string | null => {
  if (PRIORITY_LISTEN_GATES[step.id] !== undefined) {
    return listenLine(step, steps, answers)
  }
  return step.check ? STEP_CHECK_LABELS[checkLineState(step.check)] : null
}

const StepCheckLine = ({
  step,
  steps,
  answers,
}: {
  step: PriorityStep
  steps: PriorityStep[]
  answers: number | undefined
}): React.JSX.Element | null => {
  const line = checkLineFor(step, steps, answers)
  return line ? (
    <span className="block text-xs text-muted-foreground">{line}</span>
  ) : null
}

const changedOn = (step: PriorityStep): string | null => {
  if (!step.updatedAt) return null
  const parsed = new Date(step.updatedAt)
  if (Number.isNaN(parsed.getTime())) return null
  return parsed.toLocaleDateString(undefined, {
    month: 'short',
    day: 'numeric',
  })
}

const StepDetail = ({
  step,
  steps,
  answers,
  onBack,
}: {
  step: PriorityStep
  steps: PriorityStep[]
  answers: number | undefined
  onBack: () => void
}): React.JSX.Element => {
  const changed = changedOn(step)
  return (
    <div className="flex flex-col gap-3 p-4">
      <Button
        variant="ghostPrimary"
        size="small"
        icon={<ChevronLeftIcon aria-hidden />}
        onClick={onBack}
        className="-ml-2 w-fit"
      >
        All steps
      </Button>
      <div className="flex flex-col gap-1">
        <div className="flex items-start justify-between gap-2">
          <p className="text-sm font-medium text-foreground">
            {PRIORITY_STEP_LABELS[step.id]}
          </p>
          <RowStateChip step={step} steps={steps} answers={answers} />
        </div>
        <p className="text-xs text-muted-foreground">
          {PRIORITY_STEP_PURPOSE[step.id]}
        </p>
      </div>
      <p className="text-sm text-muted-foreground">
        {step.summary || 'Nothing here yet.'}
      </p>
      <StepCheckLine step={step} steps={steps} answers={answers} />
      {step.caveat ? (
        <div className="rounded-lg border border-warning/40 bg-warning/5 p-3">
          <p className="text-sm text-foreground">{step.caveat}</p>
        </div>
      ) : null}
      {changed ? (
        <p className="text-xs text-muted-foreground">Last changed {changed}</p>
      ) : null}
    </div>
  )
}

const StepList = ({
  steps,
  answers,
  onSelect,
}: {
  steps: PriorityStep[]
  answers: number | undefined
  onSelect: (id: PriorityStepId) => void
}): React.JSX.Element => (
  <ul className="divide-y divide-border">
    {steps.map((step) => (
      <li key={step.id}>
        {/* The check line sits under the label visually, but it describes the
            step rather than naming it, so it is announced after the name. */}
        <button
          type="button"
          onClick={() => onSelect(step.id)}
          aria-labelledby={`step-${step.id}-label step-${step.id}-state`}
          {...(checkLineFor(step, steps, answers) !== null && {
            'aria-describedby': `step-${step.id}-check`,
          })}
          className="flex w-full items-center gap-2 px-4 py-2.5 text-left hover:bg-muted/40"
        >
          <StepStateIcon state={shownState(step, steps)} />
          <span
            className={cn(
              'flex-1 text-sm',
              step.state === 'open' && 'text-muted-foreground',
            )}
          >
            <span id={`step-${step.id}-label`}>
              {PRIORITY_STEP_LABELS[step.id]}
            </span>
            <span id={`step-${step.id}-check`} className="block">
              <StepCheckLine step={step} steps={steps} answers={answers} />
            </span>
          </span>
          <span id={`step-${step.id}-state`}>
            <RowStateChip step={step} steps={steps} answers={answers} />
          </span>
        </button>
      </li>
    ))}
  </ul>
)

/**
 * The whole path, always visible. Every step is listed whatever its state, so
 * the official can see where the work has been as well as where it is; a row
 * opens what that step settled and what is still in doubt.
 */
export const PriorityStatusRail = ({
  status,
  nextAction,
  answers,
  className,
}: {
  status: PriorityStatus
  nextAction: string | null
  answers?: number
  className?: string
}): React.JSX.Element => {
  const [selectedId, setSelectedId] = useState<PriorityStepId | null>(null)
  const selected = status.steps.find((step) => step.id === selectedId) ?? null
  const settled = status.steps.filter(
    (step) => shownState(step, status.steps) === 'settled',
  ).length

  return (
    <Card className={cn('gap-0 py-0', className)}>
      <CardHeader className="gap-1 px-4 pt-4 pb-3">
        <CardTitle className="text-sm">Where this stands</CardTitle>
        <CardDescription className="text-xs">
          {`${settled} of ${status.steps.length} done`}
        </CardDescription>
      </CardHeader>
      <Separator />
      <CardContent className="px-0">
        {selected ? (
          <StepDetail
            step={selected}
            steps={status.steps}
            answers={answers}
            onBack={() => setSelectedId(null)}
          />
        ) : (
          <StepList
            steps={status.steps}
            answers={answers}
            onSelect={setSelectedId}
          />
        )}
      </CardContent>
      {nextAction ? (
        <>
          <Separator />
          <div className="px-4 py-3">
            <p className="text-xs text-muted-foreground">Next</p>
            <p className="text-sm text-foreground">{nextAction}</p>
          </div>
        </>
      ) : null}
    </Card>
  )
}
