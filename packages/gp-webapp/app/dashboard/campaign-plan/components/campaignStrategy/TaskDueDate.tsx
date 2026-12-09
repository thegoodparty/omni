import { useState } from 'react'
import { addHours, format, isSameDay, startOfDay } from 'date-fns'
import { canPutOffTask, timelineElectionDate } from '@goodparty_org/contracts'
import { useCampaign } from '@shared/hooks/useCampaign'
import {
  Button,
  Calendar,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  Drawer,
  DrawerContent,
  DrawerDescription,
  DrawerFooter,
  DrawerHeader,
  DrawerTitle,
  cn,
} from '@styleguide'
import { CalendarIcon } from '@styleguide/components/ui/icons'
import { useIsMobile } from '@styleguide/hooks/use-mobile'
import {
  SMS_CUTOFF_COPY,
  formatSmsCutoffDate,
} from 'app/dashboard/campaign-verification/verificationCopy'
import { useSmsCompliance } from 'app/dashboard/shared/smsCutoff/useSmsCompliance'
import { smsLeadTimeHours } from 'app/dashboard/outreach/v2/sms/smsSendDate.util'
import { useWinSmsAutoApproveFlag } from 'app/shared/experiments/winSmsAutoApproveFlag'
import { useWinSmsAutoReviewFlag } from 'app/shared/experiments/winSmsAutoReviewFlag'
import type { CampaignStrategyTask } from './campaignStrategy.types'
import { taskDueLabel } from './taskDueLabel'
import { useRescheduleTrackerTask } from './useTrackerTasks'

type RescheduleSource = 'campaign_plan' | 'campaign_manager'

// Task dates arrive as UTC-midnight ISO or date-only strings; read the day
// part as local midnight, as the plan does everywhere.
const localDay = (date: string): Date =>
  new Date(date.slice(0, 10).replace(/-/g, '/'))

const dayLabel = (day: Date): string => format(day, 'EEE, MMM d')

// A text or robocall needs notice to go out (the send flow's floor), so its
// plan date can't be any sooner: 48 hours, or 24 for a text once automated
// review approves it. Anything else can be today.
const earliestDay = (
  channel: CampaignStrategyTask['channel'],
  textAutoApproved: boolean,
): Date =>
  channel === 'text' || channel === 'robocall'
    ? startOfDay(
        addHours(
          new Date(),
          channel === 'text' ? smsLeadTimeHours(textAutoApproved) : 48,
        ),
      )
    : startOfDay(new Date())

interface TaskDueDateProps {
  task: Pick<CampaignStrategyTask, 'id' | 'title' | 'channel' | 'date'>
  // Where the change was made, sent to gp-api for its rescheduled event.
  source: RescheduleSource
  // Told the new day once the save lands (Home toasts it).
  onMoved?: (day: Date) => void
  className?: string
}

// An open task's due line. Tapping it opens a calendar to pick the task's new
// day. It stays link blue at every urgency so it reads as tappable; the words
// say how close or late it is (learned.md rule 30). A task dated by the
// election can't move, so it keeps the plain line.
const TaskDueDate = ({
  task,
  source,
  onMoved,
  className,
}: TaskDueDateProps): React.JSX.Element | null => {
  const [open, setOpen] = useState(false)
  const due = taskDueLabel(task.date, new Date())
  if (!due || !task.date) return null

  if (!canPutOffTask(task.title)) {
    return (
      <p
        className={cn(
          'flex items-center gap-1.5 text-sm',
          due.urgent ? 'text-warning-dark' : 'text-muted-foreground',
          className,
        )}
      >
        <CalendarIcon className="size-4 shrink-0" aria-hidden />
        {due.label}
      </p>
    )
  }

  return (
    <div className={cn('flex', className)}>
      {/* The inline link on PollQuestionStep's regenerate action, copied. */}
      <Button
        type="button"
        variant="link"
        size="small"
        className="h-auto shrink-0 gap-1.5 px-0 py-0 no-underline has-[>svg]:px-0"
        aria-label={`${due.label}, change date`}
        onClick={() => setOpen(true)}
      >
        <CalendarIcon className="size-4 shrink-0" aria-hidden />
        {due.label}
      </Button>
      {open && (
        <ReschedulePicker
          task={task}
          current={localDay(task.date)}
          source={source}
          onClose={() => setOpen(false)}
          onMoved={onMoved}
        />
      )}
    </div>
  )
}

interface ReschedulePickerProps {
  task: TaskDueDateProps['task']
  current: Date
  source: RescheduleSource
  onClose: () => void
  onMoved?: (day: Date) => void
}

// SharePlanModal's container: a Drawer on a phone, a Dialog on desktop.
const ReschedulePicker = ({
  task,
  current,
  source,
  onClose,
  onMoved,
}: ReschedulePickerProps): React.JSX.Element => {
  const isMobile = useIsMobile()
  const { smsCompliance, smsCutoffDate } = useSmsCompliance()
  const [campaign] = useCampaign()
  const reschedule = useRescheduleTrackerTask()
  const { enabled: autoApproveOn } = useWinSmsAutoApproveFlag(false)
  const { enabled: autoReviewOn } = useWinSmsAutoReviewFlag(false)
  const [picked, setPicked] = useState(current)
  const [failed, setFailed] = useState(false)

  const earliest = earliestDay(task.channel, autoApproveOn && autoReviewOn)
  // The same election date the plan dates from and gp-api checks against:
  // the general, or the primary once the general is past or unset.
  const electionDate = timelineElectionDate(
    {
      general: campaign?.details?.electionDate,
      primary: campaign?.details?.primaryElectionDate,
    },
    new Date(),
  )
  const latest = electionDate ? localDay(electionDate) : null
  const changed = !isSameDay(picked, current)
  // A text moved past the texting cutoff becomes a robocall unless she gets
  // verified first, so say so while the window is closing.
  const cutoffLine =
    task.channel === 'text' && smsCompliance === 'closing' && smsCutoffDate
      ? SMS_CUTOFF_COPY.countdownBanner(formatSmsCutoffDate(smsCutoffDate))
      : null

  const save = async () => {
    if (!changed) {
      onClose()
      return
    }
    setFailed(false)
    try {
      await reschedule.mutateAsync({
        id: task.id,
        date: format(picked, 'yyyy-MM-dd'),
        source,
      })
      onClose()
      onMoved?.(picked)
    } catch {
      setFailed(true)
    }
  }

  const title = 'When do you want to schedule it?'
  const body = (
    <div className="flex flex-col items-center gap-4">
      <Calendar
        mode="single"
        selected={picked}
        defaultMonth={current}
        startMonth={earliest}
        endMonth={latest ?? undefined}
        disabled={[
          { before: earliest },
          ...(latest ? [{ after: latest }] : []),
        ]}
        onSelect={(day) => day && setPicked(day)}
      />
      {cutoffLine && <p className="w-full text-sm">{cutoffLine}</p>}
    </div>
  )
  const error = failed && (
    <p className="text-destructive text-sm" role="alert">
      Couldn&rsquo;t change the date. Try again.
    </p>
  )
  const button = (
    <Button
      type="button"
      size="large"
      className="w-full lg:w-auto"
      loading={reschedule.isPending}
      onClick={() => void save()}
    >
      {changed ? `Move to ${dayLabel(picked)}` : `Keep ${dayLabel(current)}`}
    </Button>
  )
  const onOpenChange = (next: boolean) => {
    if (!next) onClose()
  }

  if (isMobile) {
    return (
      <Drawer open onOpenChange={onOpenChange}>
        <DrawerContent>
          <DrawerHeader>
            <DrawerTitle>{title}</DrawerTitle>
            <DrawerDescription>{task.title}</DrawerDescription>
          </DrawerHeader>
          <div className="px-4">{body}</div>
          <DrawerFooter>
            {error}
            {button}
          </DrawerFooter>
        </DrawerContent>
      </Drawer>
    )
  }
  return (
    <Dialog open onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>{task.title}</DialogDescription>
        </DialogHeader>
        {body}
        <DialogFooter>
          {error}
          {button}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

export default TaskDueDate
