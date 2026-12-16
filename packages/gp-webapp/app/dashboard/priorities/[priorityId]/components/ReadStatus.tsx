import Link from 'next/link'
import { format, parseISO } from 'date-fns'
import type { PriorityReadStatus } from '@goodparty_org/contracts'
import { Button } from '@styleguide'
import {
  READ_STATUS_COPY,
  READ_STATUS_DOT,
  resultsHref,
} from '../readStatusCopy'
import { ReadSignal } from './ReadSignal'

type ReadStatusProps = {
  priorityId: string
  readStatus: PriorityReadStatus
  onGetAnswers: () => void
  getAnswersDisabled?: boolean
}

const FollowUpLine = ({ readStatus }: { readStatus: PriorityReadStatus }) =>
  readStatus.followUp ? (
    <span className="text-sm text-muted-foreground">
      {READ_STATUS_COPY.followUp(
        readStatus.followUp.texts,
        format(parseISO(readStatus.followUp.scheduledLocalDate), 'MMM d'),
      )}
    </span>
  ) : null

const StatusDot = ({ readStatus }: { readStatus: PriorityReadStatus }) => (
  <span
    aria-hidden
    className={`size-2 shrink-0 rounded-full ${READ_STATUS_DOT[readStatus.status]}`}
  />
)

const GetAnswers = ({
  onGetAnswers,
  disabled,
  className,
}: {
  onGetAnswers: () => void
  disabled: boolean
  className: string
}) => (
  <Button
    type="button"
    variant="outline"
    size="small"
    className={className}
    onClick={onGetAnswers}
    disabled={disabled}
  >
    {READ_STATUS_COPY.getAnswers}
  </Button>
)

// What was heard is there to read as soon as anyone was asked, so See what
// we heard leads; Get answers is the way to a better read, beside it.
const SeeWhatWeHeard = ({
  priorityId,
  className,
}: {
  priorityId: string
  className: string
}) => (
  <Button asChild size="small" className={className}>
    <Link href={resultsHref(priorityId)}>
      {READ_STATUS_COPY.seeWhatWeHeard}
    </Link>
  </Button>
)

const ReadMark = ({ readStatus }: { readStatus: PriorityReadStatus }) => (
  <span className="flex size-5 shrink-0 items-center justify-center">
    <StatusDot readStatus={readStatus} />
  </span>
)

// Phone: one compact block under the top bar: the signal and what the read
// is short of, then See what we heard and Get answers.
export const ReadStatusStrip = ({
  priorityId,
  readStatus,
  onGetAnswers,
  getAnswersDisabled = false,
}: ReadStatusProps): React.JSX.Element => {
  const asked = readStatus.good || readStatus.checkOut === true
  // Answers can come in before a check is out (a social post), and the
  // signal waits for the check like the rest of the read.
  const signal = asked ? readStatus.signal : null
  const showGetAnswers = READ_STATUS_COPY.canGetAnswers(readStatus)
  return (
    <>
      <div className="flex flex-col gap-2 px-4 pb-2.5 pt-0.5">
        {signal ? <ReadSignal signal={signal} /> : null}
        <div className="flex min-w-0 items-start gap-2 text-foreground">
          {signal ? null : <ReadMark readStatus={readStatus} />}
          <span
            data-testid="read-status-line"
            className="line-clamp-2 text-sm font-semibold"
          >
            {READ_STATUS_COPY.statusLine(readStatus)}
          </span>
        </div>
        {asked || showGetAnswers ? (
          <div className="flex items-center gap-2">
            {asked ? (
              <SeeWhatWeHeard priorityId={priorityId} className="shrink-0" />
            ) : null}
            {showGetAnswers ? (
              <GetAnswers
                onGetAnswers={onGetAnswers}
                disabled={getAnswersDisabled}
                className="shrink-0 rounded-full"
              />
            ) : null}
          </div>
        ) : null}
      </div>
      {readStatus.followUp ? (
        <div className="px-4 pb-2.5">
          <FollowUpLine readStatus={readStatus} />
        </div>
      ) : null}
    </>
  )
}

// Desktop: the top of the right rail, above "Where this stands".
export const ReadStatusRailBlock = ({
  priorityId,
  readStatus,
  onGetAnswers,
  getAnswersDisabled = false,
}: ReadStatusProps): React.JSX.Element => {
  const asked = readStatus.good || readStatus.checkOut === true
  // Answers can come in before a check is out (a social post), and the
  // signal waits for the check like the rest of the read.
  const signal = asked ? readStatus.signal : null
  // With too few answers for a signal the status leads, and its line shows
  // only when it says more than the status does.
  const heading = READ_STATUS_COPY.label(readStatus)
  const line = READ_STATUS_COPY.statusLine(readStatus)
  return (
    <div className="flex flex-col gap-2.5 border-b border-border pb-4">
      {signal ? (
        <ReadSignal signal={signal} />
      ) : (
        <div className="flex items-center gap-2">
          <ReadMark readStatus={readStatus} />
          <span className="text-base font-semibold text-foreground">
            {heading}
          </span>
        </div>
      )}
      {asked && (signal || line !== heading) ? (
        <span className="text-sm text-muted-foreground">{line}</span>
      ) : null}
      {asked ? (
        <SeeWhatWeHeard priorityId={priorityId} className="mt-1 self-start" />
      ) : null}
      {READ_STATUS_COPY.canGetAnswers(readStatus) ? (
        <GetAnswers
          onGetAnswers={onGetAnswers}
          disabled={getAnswersDisabled}
          className="self-start rounded-full"
        />
      ) : null}
      <FollowUpLine readStatus={readStatus} />
    </div>
  )
}
