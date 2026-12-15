import { Injectable } from '@nestjs/common'
import { formatInTimeZone } from 'date-fns-tz'
import { outreachHasGoneOut, type ChatCardKind } from '@goodparty_org/contracts'
import {
  Outreach,
  OutreachStatus,
  OutreachType,
  PollIndividualMessageSender,
  Prisma,
  SynthesisRunStatus,
  SynthesisScope,
} from '../../../../generated/prisma'
import { hasWords } from '@/constituentFeedback/services/feedbackReport.service'
import { createPrismaBase, MODELS } from '@/prisma/util/prisma.util'

const MAX_ROWS = 10
// Enough of what people said for the model to quote and weigh it without
// one big send crowding the rest of the turn out of its context.
const MAX_VERBATIMS_PER_SEND = 60
const MAX_VERBATIM_CHARS = 500
const RECENT_SENDS_WITHOUT_SCOPE = 5
const UNSENT_STATUSES: OutreachStatus[] = [
  OutreachStatus.pending_payment,
  OutreachStatus.draft,
  OutreachStatus.canceled,
]
// A send in one of these never went and is not going: a text card opened
// and closed again leaves an unpaid draft with a day on it, which the
// thread line called scheduled, and the agent read as out with residents.
const NEVER_SENT: (string | null)[] = [
  ...UNSENT_STATUSES,
  OutreachStatus.denied,
  OutreachStatus.failed,
]
// The sends a note can be taken on. A campaign's feedback read covers door
// and call notes only: a Win text's replies are not read here, so including
// text would read as nobody answering.
const NOTE_CHANNELS: OutreachType[] = [
  OutreachType.nativeDoorKnocking,
  OutreachType.nativePhoneBanking,
]
// The model names a channel by whichever value reads right to it, usually
// the legacy one, while walks and call lists are stored under the native
// one. Filtering on the exact value dropped every native walk.
const CHANNEL_FAMILIES: OutreachType[][] = [
  [OutreachType.doorKnocking, OutreachType.nativeDoorKnocking],
  [OutreachType.phoneBanking, OutreachType.nativePhoneBanking],
]
// A walk, call list or send is named on the row; who it went to is the list
// it was cut from. The model matches an effort the person names on the first.
const WITH_AUDIENCE = {
  voterFileFilter: { select: { name: true } },
} satisfies Prisma.OutreachInclude
type OutreachRow = Prisma.OutreachGetPayload<{
  include: typeof WITH_AUDIENCE
}>

export interface PastOutreachRow {
  outreachId: number
  scope: 'priority' | 'office'
  name: string | null
  audience: string
  channel: OutreachType
  status: string | null
  // yyyy-MM-dd. scheduledFor is the day it is set to go out; sentOn is the
  // day it went, and null until then.
  scheduledFor: string | null
  sentOn: string | null
  recipients: number | null
  replies: number
  // Replies over recipients, so a sample is sized on what this office's
  // texts actually bring back. Null until something has gone out.
  replyRate: number | null
}

// A text the official saved from a chat card and has not sent. Read by the
// card's key, which the draft holds until its send is paid for.
export interface CardDraftRow {
  draftId: number
  name: string | null
  message: string | null
  audience: string
  // How many people the list reached when the draft was last saved.
  recipients: number | null
  // yyyy-MM-dd: the day they plan to send it, and the day it was last saved.
  plannedSendOn: string | null
  lastSavedOn: string
}

export interface OutreachVerbatim {
  said: string
  // A door or call note is a volunteer's account the official may not have
  // reviewed yet; a text reply is the constituent's own words.
  source: 'text_reply' | 'door_note' | 'call_note'
  confirmed: boolean
  issues: { issue: string; stance: string | null }[]
}

export interface OutreachFeedback {
  outreachId: number
  name: string | null
  audience: string
  channel: OutreachType
  scheduledFor: string | null
  sentOn: string | null
  heardFrom: number
  verbatims: OutreachVerbatim[]
  verbatimsLeftOut: number
  themes: { title: string; summary: string; people: number }[]
}

export interface PooledTheme {
  title: string
  summary: string
  people: number
}

// One resolved line per card this thread has already left. Built fresh on
// every context assembly so a card written weeks ago reads as it stands
// today, not as it stood when the model wrote it. `kind` is the card kind so
// the block widens to past_outreach and contacts cards without reshaping.
export interface PriorityAnchorSummary {
  kind: ChatCardKind
  ref: string
  line: string
}

@Injectable()
export class PriorityFlowOutreachService extends createPrismaBase(
  MODELS.Outreach,
) {
  // Archived sends stay in: every send on a priority is evidence for its
  // check, and the people it asked must not be asked again. `timeZone` is
  // the reader's zone, the one their date line is in, so a send is never
  // read as out before that line's day reaches it.
  async forPriority(
    priorityId: string,
    timeZone: string,
    channel?: OutreachType,
  ): Promise<PastOutreachRow[]> {
    const rows = await this.findMany({
      where: {
        priorityId,
        ...channelWhere(channel),
      },
      include: WITH_AUDIENCE,
      orderBy: { createdAt: Prisma.SortOrder.desc },
      take: MAX_ROWS,
    })
    return this.withReplyCounts(rows, 'priority', timeZone)
  }

  async forOffice(
    organizationSlug: string,
    priorityId: string | null,
    timeZone: string,
    channel?: OutreachType,
  ): Promise<PastOutreachRow[]> {
    const rows = await this.findMany({
      where: {
        organizationSlug,
        // An org can hold a Campaign and an ElectedOffice at once, and a
        // Win row carries the slug too; only campaignId null is the office's.
        campaignId: null,
        // `not` alone compiles to SQL `<>`, which drops every NULL row. Nearly
        // all outreach has no priority, so that silently emptied the list.
        ...(priorityId === null
          ? {}
          : {
              OR: [{ priorityId: { not: priorityId } }, { priorityId: null }],
            }),
        // Archiving takes a send off the history drawer. Left in, older
        // walks and lists fill the window and get read as current.
        archivedAt: null,
        ...channelWhere(channel),
      },
      include: WITH_AUDIENCE,
      orderBy: { createdAt: Prisma.SortOrder.desc },
      take: MAX_ROWS,
    })
    return this.withReplyCounts(rows, 'office', timeZone)
  }

  // A campaign's sends, by campaignId: an org can hold a Campaign and an
  // ElectedOffice at once, so its slug alone would mix in the office's sends.
  async forCampaign(
    campaignId: number,
    timeZone: string,
    channel?: OutreachType,
  ): Promise<PastOutreachRow[]> {
    const rows = await this.findMany({
      where: {
        campaignId,
        archivedAt: null,
        ...channelWhere(channel),
      },
      include: WITH_AUDIENCE,
      orderBy: { createdAt: Prisma.SortOrder.desc },
      take: MAX_ROWS,
    })
    return this.withReplyCounts(rows, 'office', timeZone)
  }

  // Whether every one of these sends put out this side of this priority's
  // check. Only then is a proposal for that side a wider sample of the same
  // ask rather than the same people asked twice.
  async allPutOutCheck(
    priorityId: string,
    stepId: string,
    // Null takes a send that put out either side of the step's check.
    side: string | null,
    outreachIds: number[],
  ): Promise<boolean> {
    const ids = [...new Set(outreachIds)]
    if (ids.length === 0) return false
    const matching = await this.count({
      where: {
        id: { in: ids },
        priorityId,
        priorityStepId: stepId,
        ...(side === null
          ? { priorityCheckSide: { not: null } }
          : { priorityCheckSide: side }),
      },
    })
    return matching === ids.length
  }

  // Newest first. An office's drafts are scoped by campaignId null, a
  // campaign's by its id, and a priority's by the card context the draft
  // keeps (never the priority column, which only a send carries).
  async cardDrafts(
    scope:
      | { organizationSlug: string; priorityId: string | null }
      | { campaignId: number },
    timeZone: string,
  ): Promise<CardDraftRow[]> {
    const rows = await this.findMany({
      where: {
        status: OutreachStatus.draft,
        proposalKey: { not: null },
        ...('campaignId' in scope
          ? { campaignId: scope.campaignId }
          : {
              organizationSlug: scope.organizationSlug,
              campaignId: null,
              ...(scope.priorityId !== null && {
                draftState: {
                  path: ['priorityId'],
                  equals: scope.priorityId,
                },
              }),
            }),
      },
      include: WITH_AUDIENCE,
      orderBy: { updatedAt: Prisma.SortOrder.desc },
      take: MAX_ROWS,
    })
    return rows.map((row) => ({
      draftId: row.id,
      name: row.name,
      message: row.message ?? row.script,
      audience: audienceOf(row),
      recipients: row.plannedRecipientCount,
      plannedSendOn:
        row.plannedSendAt === null
          ? null
          : formatInTimeZone(row.plannedSendAt, timeZone, 'yyyy-MM-dd'),
      lastSavedOn: formatInTimeZone(row.updatedAt, timeZone, 'yyyy-MM-dd'),
    }))
  }

  async summarizeAnchors(
    priorityId: string,
    timeZone: string,
  ): Promise<PriorityAnchorSummary[]> {
    const rows = await this.forPriority(priorityId, timeZone)
    return rows.map((row) => ({
      kind: 'outreach_proposal' as const,
      ref: `outreach:${row.outreachId}`,
      line: [
        row.name ?? row.audience,
        row.recipients === null ? null : `${row.recipients} recipients`,
        row.sentOn !== null
          ? `sent ${row.sentOn}`
          : NEVER_SENT.includes(row.status)
            ? 'never sent'
            : row.scheduledFor === null
              ? 'not sent yet'
              : `scheduled for ${row.scheduledFor}, not sent yet`,
        `${row.replies} replies`,
      ]
        .filter((part): part is string => part !== null)
        .join(', '),
    }))
  }

  // What a send brought back in people's own words, plus the themes the
  // latest finished synthesis found in it. Scoped to the office's own sends
  // (campaignId null) so a Win row on the same org never leaks in.
  async feedbackFor(
    organizationSlug: string,
    scope: {
      priorityId?: string | null
      outreachId?: number
      channel?: OutreachType
    },
    timeZone: string,
  ): Promise<OutreachFeedback[]> {
    const unscoped = scope.outreachId === undefined && !scope.priorityId
    const rows = await this.findMany({
      where: {
        organizationSlug,
        campaignId: null,
        status: { notIn: UNSENT_STATUSES },
        // Archived sends drop out of the recent read only, as in forOffice:
        // one asked for by id is read whatever its state, and a priority's
        // are all evidence for it, as in forPriority.
        ...(unscoped ? { archivedAt: null } : {}),
        ...(scope.outreachId === undefined ? {} : { id: scope.outreachId }),
        ...(scope.priorityId ? { priorityId: scope.priorityId } : {}),
        ...channelWhere(scope.channel),
      },
      include: WITH_AUDIENCE,
      orderBy: { createdAt: Prisma.SortOrder.desc },
      take: unscoped ? RECENT_SENDS_WITHOUT_SCOPE : MAX_ROWS,
    })
    return Promise.all(rows.map((row) => this.feedbackForSend(row, timeZone)))
  }

  // A campaign's door and call notes, by campaignId like forCampaign.
  async feedbackForCampaign(
    campaignId: number,
    timeZone: string,
    outreachId?: number,
    channel?: OutreachType,
  ): Promise<OutreachFeedback[]> {
    const rows = await this.findMany({
      where: {
        campaignId,
        AND: [{ outreachType: { in: NOTE_CHANNELS } }, channelWhere(channel)],
        status: { notIn: UNSENT_STATUSES },
        ...(outreachId === undefined
          ? { archivedAt: null }
          : { id: outreachId }),
      },
      include: WITH_AUDIENCE,
      orderBy: { createdAt: Prisma.SortOrder.desc },
      take: RECENT_SENDS_WITHOUT_SCOPE,
    })
    return Promise.all(rows.map((row) => this.feedbackForSend(row, timeZone)))
  }

  private async feedbackForSend(
    row: OutreachRow,
    timeZone: string,
  ): Promise<OutreachFeedback> {
    const verbatims =
      row.outreachType === OutreachType.text
        ? await this.textReplies(row.id)
        : await this.capturedNotes(row.id)
    const run = await this.client.feedbackSynthesisRun.findFirst({
      where: {
        outreachId: row.id,
        scope: SynthesisScope.effort,
        status: SynthesisRunStatus.completed,
      },
      orderBy: { completedAt: Prisma.SortOrder.desc },
      select: {
        themes: {
          orderBy: { rank: Prisma.SortOrder.asc },
          select: {
            title: true,
            summary: true,
            members: {
              where: {
                OR: [
                  { feedback: { confirmedAt: { not: null } } },
                  { textReplyId: { not: null } },
                ],
              },
              select: {
                feedback: { select: { personId: true } },
                textReply: { select: { personId: true } },
              },
            },
          },
        },
      },
    })
    return {
      outreachId: row.id,
      name: row.name,
      audience: audienceOf(row),
      channel: row.outreachType,
      ...sendDays(
        row,
        timeZone,
        (await this.firstReplyAt([row.id])).get(row.id),
      ),
      heardFrom: verbatims.length,
      verbatims: verbatims.slice(0, MAX_VERBATIMS_PER_SEND),
      verbatimsLeftOut: Math.max(0, verbatims.length - MAX_VERBATIMS_PER_SEND),
      themes: themesWithPeople(run?.themes ?? []),
    }
  }

  // The themes across every send for the priority, from its latest finished
  // pooled run. Empty until one has run.
  async pooledThemes(
    organizationSlug: string,
    priorityId: string,
  ): Promise<PooledTheme[]> {
    const run = await this.client.feedbackSynthesisRun.findFirst({
      where: {
        organizationSlug,
        priorityId,
        scope: SynthesisScope.priority,
        status: SynthesisRunStatus.completed,
      },
      orderBy: { completedAt: Prisma.SortOrder.desc },
      select: {
        themes: {
          orderBy: { rank: Prisma.SortOrder.asc },
          select: {
            title: true,
            summary: true,
            members: {
              where: {
                OR: [
                  { feedback: { confirmedAt: { not: null } } },
                  { textReplyId: { not: null } },
                ],
              },
              select: {
                feedback: { select: { personId: true } },
                textReply: { select: { personId: true } },
              },
            },
          },
        },
      },
    })
    return themesWithPeople(run?.themes ?? [])
  }

  // One entry per person, their messages joined in order. A reply that was
  // only an opt-out is not an answer, so it is left out.
  private async textReplies(outreachId: number): Promise<OutreachVerbatim[]> {
    const messages = await this.client.pollIndividualMessage.findMany({
      where: {
        outreachId,
        sender: PollIndividualMessageSender.CONSTITUENT,
        NOT: { isOptOut: true },
      },
      orderBy: { sentAt: Prisma.SortOrder.asc },
      select: { personId: true, content: true },
    })
    const byPerson = new Map<string, string[]>()
    for (const { personId, content } of messages) {
      const text = content?.trim() ?? ''
      if (text === '') continue
      byPerson.set(personId, [...(byPerson.get(personId) ?? []), text])
    }
    return [...byPerson.values()].map((said) => ({
      said: clip(said.join(' / ')),
      source: 'text_reply' as const,
      confirmed: true,
      issues: [],
    }))
  }

  private async capturedNotes(outreachId: number): Promise<OutreachVerbatim[]> {
    const notes = await this.client.constituentFeedback.findMany({
      where: { outreachId, transcript: { not: null } },
      orderBy: { occurredAt: Prisma.SortOrder.asc },
      select: {
        transcript: true,
        channel: true,
        confirmedAt: true,
        issues: {
          orderBy: { position: Prisma.SortOrder.asc },
          select: { issueLabel: true, stance: true },
        },
      },
    })
    return notes.flatMap((note) => {
      const text = note.transcript?.trim() ?? ''
      if (text === '') return []
      return [
        {
          said: clip(text),
          source:
            note.channel === 'door_knock'
              ? ('door_note' as const)
              : ('call_note' as const),
          confirmed: note.confirmedAt !== null,
          issues: note.issues.map((issue) => ({
            issue: issue.issueLabel,
            stance: issue.stance,
          })),
        },
      ]
    })
  }

  // When each text's first reply arrived, opt-outs and blanks included: any
  // reply shows the text was delivered.
  private async firstReplyAt(
    outreachIds: number[],
  ): Promise<Map<number, Date>> {
    const grouped = await this.client.pollIndividualMessage.groupBy({
      by: ['outreachId'],
      where: {
        outreachId: { in: outreachIds },
        sender: PollIndividualMessageSender.CONSTITUENT,
      },
      _min: { sentAt: true },
    })
    return new Map(
      grouped.flatMap((group) =>
        group.outreachId !== null && group._min.sentAt
          ? [[group.outreachId, group._min.sentAt]]
          : [],
      ),
    )
  }

  private async withReplyCounts(
    rows: OutreachRow[],
    scope: 'priority' | 'office',
    timeZone: string,
  ): Promise<PastOutreachRow[]> {
    if (rows.length === 0) return []
    // People who replied with words, the same rule the results page and the
    // send's report count by: opt-outs and blank replies are not answers.
    const replyRows = await this.client.pollIndividualMessage.findMany({
      where: {
        outreachId: { in: rows.map((row) => row.id) },
        sender: PollIndividualMessageSender.CONSTITUENT,
        OR: [{ isOptOut: false }, { isOptOut: null }],
        content: { not: null },
      },
      select: { outreachId: true, personId: true, content: true },
    })
    const peopleById = new Map<number, Set<string>>()
    for (const reply of replyRows.filter(hasWords)) {
      if (reply.outreachId === null) continue
      const people = peopleById.get(reply.outreachId) ?? new Set<string>()
      people.add(reply.personId)
      peopleById.set(reply.outreachId, people)
    }
    const repliesById = new Map(
      [...peopleById].map(([id, people]) => [id, people.size]),
    )
    const firstReply = await this.firstReplyAt(rows.map((row) => row.id))
    return rows.map((row) => {
      const recipients = row.textCount ?? row.billableTextCount
      const replies = repliesById.get(row.id) ?? 0
      return {
        outreachId: row.id,
        scope,
        name: row.name,
        audience: audienceOf(row),
        channel: row.outreachType,
        status: row.status,
        ...sendDays(row, timeZone, firstReply.get(row.id)),
        recipients,
        replies,
        replyRate:
          recipients === null || recipients === 0
            ? null
            : Math.round((replies / recipients) * 1000) / 1000,
      }
    })
  }
}

const channelWhere = (channel?: OutreachType): Prisma.OutreachWhereInput =>
  channel === undefined
    ? {}
    : {
        outreachType: {
          in: CHANNEL_FAMILIES.find((family) => family.includes(channel)) ?? [
            channel,
          ],
        },
      }

const audienceOf = (row: OutreachRow): string =>
  row.voterFileFilter?.name ?? row.audienceRequest ?? 'Unnamed audience'

// A Serve text has no `date`: it goes out at a fixed local hour on
// scheduledLocalDate, so that day is when it went once it has gone. Full
// yyyy-MM-dd, never a bare "27 Oct", so the model cannot misplace the year.
const sendDays = (
  row: Outreach,
  timeZone: string,
  firstReplyAt?: Date,
): { scheduledFor: string | null; sentOn: string | null } => {
  // Both days in the office's zone: the server runs on UTC, which is already
  // tomorrow for part of every US evening.
  const scheduledFor =
    row.scheduledLocalDate ??
    (row.date === null
      ? null
      : formatInTimeZone(row.date, timeZone, 'yyyy-MM-dd'))
  const today = formatInTimeZone(new Date(), timeZone, 'yyyy-MM-dd')
  // The day staff or the results upload recorded beats every guess below.
  if (row.sentOn !== null) {
    return { scheduledFor, sentOn: row.sentOn <= today ? row.sentOn : null }
  }
  // A reply proves the text reached people, even when fulfilment sent it
  // before the day it was scheduled for. Handoff proves nothing: it is
  // days before the send.
  const repliedOn =
    firstReplyAt === undefined
      ? null
      : formatInTimeZone(firstReplyAt, timeZone, 'yyyy-MM-dd')
  const gone =
    repliedOn !== null ||
    outreachHasGoneOut({ status: row.status, scheduledFor }, today)
  // A send that is out with no day of its own (a walk) went out the day it
  // was created, so sentOn is never null for a send that has gone.
  const planned =
    scheduledFor ?? formatInTimeZone(row.createdAt, timeZone, 'yyyy-MM-dd')
  return {
    scheduledFor,
    sentOn: !gone
      ? null
      : repliedOn !== null && repliedOn < planned
        ? repliedOn
        : planned,
  }
}

// The one rule for how many people a theme covers, shared by a send's
// themes, the priority's pooled themes and the results page
// (PriorityResultsService): confirmed notes and text replies, someone heard
// twice counted once. A theme nobody counts toward is left out.
type ThemeRow = {
  title: string
  summary: string
  members: {
    feedback: { personId: string } | null
    textReply: { personId: string } | null
  }[]
}

const themesWithPeople = (themes: ThemeRow[]): PooledTheme[] =>
  themes.flatMap((theme) => {
    const people = new Set(
      theme.members.flatMap((member) => {
        const personId = member.feedback?.personId ?? member.textReply?.personId
        return personId === undefined ? [] : [personId]
      }),
    ).size
    return people === 0
      ? []
      : [{ title: theme.title, summary: theme.summary, people }]
  })

const clip = (text: string): string =>
  text.length <= MAX_VERBATIM_CHARS
    ? text
    : `${text.slice(0, MAX_VERBATIM_CHARS - 1)}…`
