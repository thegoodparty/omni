import { useQueries } from '@tanstack/react-query'
import { format } from 'date-fns'
import {
  outreachHasGoneOut,
  type ChatCard,
  type OutreachDetail,
} from '@goodparty_org/contracts'
import { getChannelLabel } from 'app/dashboard/outreach/v2/channelMeta'
import { shortOutreachDate } from 'app/dashboard/outreach/v2/outreachDate.util'
import { useSmsResults } from 'app/dashboard/outreach/v2/useOutreachResults'
import { OUTREACH_TYPES } from 'app/dashboard/outreach/constants'
import { CardNote, CompactCardLink, CompactCardLoading } from './cardShell'
import { pastOutreachQueryOptions } from './cardQueries'
import {
  type CardMode,
  outreachDetailHref,
  peopleCount,
} from './proposalPresentation'
import { useProposalFlows } from './proposalFlows'

export const SERVE_PAST_OUTREACH_COPY = {
  untitled: 'Untitled send',
  responses: (n: number) => `${n.toLocaleString()} responses`,
  scheduledFor: (day: string) => `Scheduled for ${day}`,
}

// One chip per send, opening that send in the outreach history's own
// drawer: history already owns what a send looks like after the fact.
const PastOutreachChip = ({
  row,
  mode,
}: {
  row: OutreachDetail
  mode: CardMode
}) => {
  const isText =
    row.outreachType === OUTREACH_TYPES.text ||
    row.outreachType === OUTREACH_TYPES.p2p
  const { data: results } = useSmsResults(
    row.id,
    isText && row.status === 'completed',
    mode,
  )
  // A Serve text carries its day only in scheduledLocalDate, and is paid
  // for, and listed, days before that day comes. `sentOn` is the day it
  // really went out, once known.
  const scheduledFor = row.scheduledLocalDate ?? null
  const when = row.sentOn ?? scheduledFor ?? row.date ?? row.createdAt
  const notOutYet =
    mode === 'serve' &&
    scheduledFor !== null &&
    !outreachHasGoneOut(
      { status: row.status, scheduledFor, sentOn: row.sentOn },
      format(new Date(), 'yyyy-MM-dd'),
    )
  const count = row.textCount ?? row.billableTextCount
  return (
    <CompactCardLink
      title={row.name || row.title || SERVE_PAST_OUTREACH_COPY.untitled}
      subtitle={[
        getChannelLabel(row.outreachType),
        typeof count === 'number' ? peopleCount(count, mode) : '',
        results ? SERVE_PAST_OUTREACH_COPY.responses(results.responded) : '',
        notOutYet
          ? SERVE_PAST_OUTREACH_COPY.scheduledFor(shortOutreachDate(when))
          : when
            ? shortOutreachDate(when)
            : '',
      ]
        .filter(Boolean)
        .join(' · ')}
      href={outreachDetailHref(row.id, mode)}
    />
  )
}

export const PastOutreachCard = ({
  card,
}: {
  card: Extract<ChatCard, { kind: 'past_outreach' }>
}) => {
  const mode = useProposalFlows()?.mode ?? 'serve'
  const results = useQueries({
    queries: card.outreachIds.map((id) => pastOutreachQueryOptions(id, mode)),
  })

  if (results.some((result) => result.isPending)) {
    return <CompactCardLoading />
  }

  const rows = results
    .map((result) => result.data)
    .filter((row): row is OutreachDetail => Boolean(row))

  // Every id gone means there is nothing here worth a frame around it.
  if (rows.length === 0) return null

  return (
    <div className="flex w-full max-w-md flex-col gap-2">
      {rows.map((row) => (
        <PastOutreachChip key={row.id} row={row} mode={mode} />
      ))}
      <CardNote>{card.note}</CardNote>
    </div>
  )
}
