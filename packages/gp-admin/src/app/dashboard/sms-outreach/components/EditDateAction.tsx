'use client'

import { useState, useTransition } from 'react'
import { useRouter } from 'next/navigation'
import {
  Button,
  Callout,
  Dialog,
  Flex,
  Text,
  TextField,
} from '@radix-ui/themes'
import { useToast } from '@/components/Toast'
import { describeActionFailure } from '@/shared/util/actionFailure.util'
import { formatLocalTimeString } from '@/lib/utils/date'
import { editSmsDate } from '../actions'
import { etParts, etToInstant } from './etDateTime'

interface EditDateActionProps {
  id: number
  sendAt: string | null
  scheduledLocalDate: string | null
  scheduledLocalTime: string | null
}

// The window a candidate may pick in, and the reason for both ends: the
// chosen time OPENS Peerly's send window, which always closes at 9 PM, so the
// last usable start is 8 PM and a start before 9 AM would begin sending
// overnight. The product offers these as hourly choices; a native time input
// keeps a candidate's custom minute intact instead of snapping it.
const EARLIEST_SEND_TIME = '09:00'
const LATEST_SEND_TIME = '20:00'

const timeLabel = (time: string): string => {
  const [hour, minute] = time.split(':')
  const hour24 = Number(hour)
  const hour12 = hour24 % 12 === 0 ? 12 : hour24 % 12
  return `${hour12}:${minute} ${hour24 >= 12 ? 'PM' : 'AM'}`
}

export function EditDateAction({
  id,
  sendAt,
  scheduledLocalDate,
  scheduledLocalTime,
}: EditDateActionProps) {
  const router = useRouter()
  const { showToast } = useToast()
  const [open, setOpen] = useState(false)
  const [submitting, setSubmitting] = useState(false)
  // router.refresh() doesn't return a promise — a transition is the only way
  // to know the post-mutation re-render (fresh vendor/job data) has landed.
  const [isRefreshing, startTransition] = useTransition()
  const busy = submitting || isRefreshing

  const current = sendAt ? etParts(new Date(sendAt)) : null
  const initialDate = scheduledLocalDate ?? current?.date ?? ''
  // A legacy row never stored a wall clock, and gp-api opens its window at
  // the 09:00 floor (`resolveSendWindowStart(null)`), so that is what the
  // picker shows. Deliberately NOT the Eastern time of `sendAt`: `date` is the
  // ET reading of the send, which for a row stored at midnight UTC lands in
  // the evening, so showing it would name a window Peerly never used and can
  // fall outside the input's own range.
  const initialTime = scheduledLocalTime ?? EARLIEST_SEND_TIME
  const [dateDraft, setDateDraft] = useState(initialDate)
  const [timeDraft, setTimeDraft] = useState(initialTime)
  // Frozen at dialog open: the props can shift under an open dialog (a
  // background revalidation), and comparing the draft against live props
  // would then block a real edit or enable saving a stale draft.
  const [baseline, setBaseline] = useState({
    date: initialDate,
    time: initialTime,
  })
  const localStart = formatLocalTimeString(scheduledLocalTime) ?? '9am'
  const [failure, setFailure] = useState<string | null>(null)

  const unchanged = dateDraft === baseline.date && timeDraft === baseline.time
  const timeMoved = timeDraft !== baseline.time

  const resetDrafts = () => {
    setDateDraft(initialDate)
    setTimeDraft(initialTime)
    setBaseline({ date: initialDate, time: initialTime })
  }

  async function handleSave() {
    if (!dateDraft || unchanged) return
    const instant = etToInstant(dateDraft, timeDraft)
    if (instant.getTime() <= Date.now()) {
      showToast('The new send time must be in the future')
      return
    }
    setSubmitting(true)
    setFailure(null)
    try {
      const { error } = await editSmsDate(
        id,
        instant.toISOString(),
        dateDraft,
        // Only when staff actually moved the clock, so a day-only reschedule
        // leaves the candidate's stored choice alone.
        timeMoved ? timeDraft : undefined
      )
      if (error) {
        setFailure(error)
        return
      }
      showToast(
        timeMoved
          ? 'Send time updated — the vendor window moved with it'
          : 'Send date updated — the vendor window moved with it'
      )
      setOpen(false)
      startTransition(() => router.refresh())
    } catch (error) {
      setFailure(describeActionFailure(error, 'Failed to update the send date'))
    } finally {
      setSubmitting(false)
    }
  }

  return (
    <Dialog.Root
      open={open}
      onOpenChange={(next) => {
        if (busy) return
        setOpen(next)
        if (next) resetDrafts()
        setFailure(null)
      }}
    >
      <Dialog.Trigger>
        <Button variant="outline" disabled={busy} loading={busy}>
          Edit date
        </Button>
      </Dialog.Trigger>
      <Dialog.Content maxWidth="420px">
        <Dialog.Title>Move the send date and time</Dialog.Title>
        <Dialog.Description size="2" mb="3">
          Peerly&apos;s job window moves with it, and a booked send is rebooked
          with the canvassers. An existing approval is kept.
        </Dialog.Description>
        <Flex direction="column" gap="3">
          <label>
            <Text size="1" color="gray" as="p" mb="1">
              Send date
            </Text>
            <TextField.Root
              type="date"
              value={dateDraft}
              onChange={(event) => setDateDraft(event.target.value)}
              disabled={busy}
            />
          </label>
          <label>
            <Text size="1" color="gray" as="p" mb="1">
              Send time
            </Text>
            <TextField.Root
              type="time"
              value={timeDraft}
              min={EARLIEST_SEND_TIME}
              max={LATEST_SEND_TIME}
              onChange={(event) => setTimeDraft(event.target.value)}
              disabled={busy}
            />
          </label>
        </Flex>
        <Text size="1" color="gray" mt="2" as="p">
          Texts start at {timeLabel(timeDraft || initialTime)} in each
          contact&apos;s local time; the window always closes at 9pm. Must be
          between 9am and 8pm.
        </Text>
        {scheduledLocalTime && timeMoved && (
          <Text size="1" color="gray" mt="1" as="p">
            The candidate chose {localStart}.
          </Text>
        )}
        {failure && (
          <Callout.Root color="red" role="alert" mt="3">
            <Callout.Text>{failure}</Callout.Text>
          </Callout.Root>
        )}
        <Flex gap="3" mt="4" justify="end">
          <Dialog.Close>
            <Button variant="soft" color="gray" disabled={busy}>
              Cancel
            </Button>
          </Dialog.Close>
          <Button
            onClick={handleSave}
            disabled={busy || !dateDraft || !timeDraft || unchanged}
            loading={busy}
          >
            Save
          </Button>
        </Flex>
      </Dialog.Content>
    </Dialog.Root>
  )
}
