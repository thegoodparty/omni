'use client'

import { useState, useTransition } from 'react'
import { useRouter } from 'next/navigation'
import { format, parseISO } from 'date-fns'
import {
  Button,
  Callout,
  Card,
  Flex,
  Heading,
  Text,
  TextField,
} from '@radix-ui/themes'
import type { OutreachSendDate } from '@goodparty_org/contracts'
import { useToast } from '@/components/Toast'
import { describeActionFailure } from '@/shared/util/actionFailure.util'
import { formatDateTime } from '@/lib/utils/date'
import { correctSendDate } from '../actions'

interface SendDateCorrectionProps {
  id: string
  sendDate: OutreachSendDate
}

const longDay = (day: string): string =>
  format(parseISO(day), 'EEEE, MMMM d, yyyy')

// Days compare as yyyy-MM-dd strings. "Today" is the staff member's own day:
// it only decides a warning, never what is saved.
const warningFor = (
  picked: string,
  firstReplyOn: string | null
): string | null => {
  if (firstReplyOn === null) return null
  if (picked > format(new Date(), 'yyyy-MM-dd')) {
    return 'This day is still to come, but people have already replied.'
  }
  if (picked > firstReplyOn) {
    return `The first reply came in ${longDay(firstReplyOn)}, before this day.`
  }
  return null
}

export function SendDateCorrection({ id, sendDate }: SendDateCorrectionProps) {
  const router = useRouter()
  const { showToast } = useToast()
  const [picked, setPicked] = useState(
    sendDate.sentOn ?? sendDate.scheduledOn ?? ''
  )
  const [saving, setSaving] = useState(false)
  const [isRefreshing, startTransition] = useTransition()
  const [failure, setFailure] = useState<string | null>(null)
  const busy = saving || isRefreshing
  const changed = picked !== '' && picked !== sendDate.sentOn
  const warning = changed ? warningFor(picked, sendDate.firstReplyOn) : null

  async function handleSave() {
    if (!changed) return
    setSaving(true)
    setFailure(null)
    try {
      const { error } = await correctSendDate(id, picked)
      if (error) {
        setFailure(error)
        return
      }
      showToast('Send date saved')
      startTransition(() => router.refresh())
    } catch (error) {
      setFailure(describeActionFailure(error, 'Could not save the date'))
    } finally {
      setSaving(false)
    }
  }

  if (sendDate.senderRecorded && sendDate.sentOn) {
    return (
      <Card mt="4">
        <Heading size="3" mb="1">
          When did this text go out?
        </Heading>
        <Text size="2" as="p">
          Scale to Win recorded it going out {longDay(sendDate.sentOn)}.
        </Text>
      </Card>
    )
  }

  return (
    <Card mt="4">
      <Heading size="3" mb="1">
        When did this text go out?
      </Heading>
      <Text size="2" color="gray" as="p" mb="3">
        Set the day fulfilment really sent it, if the results file didn&apos;t.
      </Text>
      <Flex gap="3" align="end" wrap="wrap">
        <label>
          <Text size="1" color="gray" as="p" mb="1">
            Sent on
          </Text>
          <TextField.Root
            type="date"
            value={picked}
            onChange={(event) => setPicked(event.target.value)}
            disabled={busy}
          />
        </label>
        <Button onClick={handleSave} disabled={busy || !changed} loading={busy}>
          Save date
        </Button>
      </Flex>
      {changed && (
        <Text size="2" as="p" mt="3">
          The official&apos;s outreach, contacts, home and priorities will say
          it went out {longDay(picked)}
          {sendDate.followUpOn ? ', and its follow-up moves with it.' : '.'}
        </Text>
      )}
      {warning && (
        <Callout.Root color="amber" mt="3">
          <Callout.Text>{warning}</Callout.Text>
        </Callout.Root>
      )}
      {failure && (
        <Callout.Root color="red" role="alert" mt="3">
          <Callout.Text>{failure}</Callout.Text>
        </Callout.Root>
      )}
      {sendDate.correctedAt && sendDate.correctedBy && (
        <Text size="1" color="gray" as="p" mt="3">
          Last changed by {sendDate.correctedBy} on{' '}
          {formatDateTime(sendDate.correctedAt)}.
        </Text>
      )}
    </Card>
  )
}
