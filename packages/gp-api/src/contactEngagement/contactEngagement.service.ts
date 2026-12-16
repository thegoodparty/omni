import { ContactInteractionDoorKnockService } from '@/contactInteraction/services/contactInteractionDoorKnock.service'
import { ContactInteractionPhoneBankingService } from '@/contactInteraction/services/contactInteractionPhoneBanking.service'
import { ContactInteractionRobocallService } from '@/contactInteraction/services/contactInteractionRobocall.service'
import { ContactInteractionTextService } from '@/contactInteraction/services/contactInteractionText.service'
import { ContactStatusService } from '@/contactInteraction/services/contactStatus.service'
import { ContactUploadMatchService } from '@/contactUploads/services/contactUploadMatch.service'
import { ContactPriorityAnswersService } from './services/contactPriorityAnswers.service'
import { PollIndividualMessageService } from '@/polls/services/pollIndividualMessage.service'
import { VoterOutreachActivityService } from '@/voterOutreachActivity/services/voterOutreachActivity.service'
import { Injectable } from '@nestjs/common'
import {
  ContactStatusField,
  ContactUploadMatchMethod,
  Poll,
  PollIndividualMessage,
  PollIndividualMessageSender,
  Prisma,
} from '../generated/prisma'
import { compareDesc, isValid, parseISO } from 'date-fns'
import {
  CONTACT_UPLOAD_FIELDS,
  resolveContactStatusLabel,
} from '@goodparty_org/contracts'
import { IndividualActivityInput } from './contactEngagement.schema'
import {
  ConstituentActivity,
  ConstituentActivityEventType,
  ConstituentActivityType,
  ConstituentIssue,
  ContactImportConstituentActivity,
  DoorKnockConstituentActivity,
  GetConstituentIssuesResponse,
  GetIndividualActivitiesResponse,
  GetPersonPriorityAnswersResponse,
  OutreachConstituentActivity,
  PhoneBankingConstituentActivity,
  PollConstituentActivity,
  RobocallConstituentActivity,
  StatusChangeConstituentActivity,
  TextConstituentActivity,
} from './contactEngagement.types'

type PollIndividualMessageWithPoll = PollIndividualMessage & { poll: Poll }

// The activity feed always needs the writer's name alongside a phone-banking
// row (ENG-10946) — mirrors ContactStatusService.ContactStatusEventWithActor.
const PHONE_BANKING_ACTOR_INCLUDE = {
  actor: { select: { firstName: true, lastName: true } },
} satisfies Prisma.ContactInteractionPhoneBankingInclude

// Same actor include, door-knock side (ENG-10824).
const DOOR_KNOCK_ACTOR_INCLUDE = {
  actor: { select: { firstName: true, lastName: true } },
} satisfies Prisma.ContactInteractionDoorKnockInclude

// Every union variant carries a per-type id under a different field name.
// This is the tiebreak for same-timestamp rows (e.g. two Win outreach
// attributions from a date-only picker land on the exact same midnight
// occurredAt) — without it, sorting/cursoring on date alone treats same-day
// rows as interchangeable and the cursor can resume on the wrong one.
const activityId = (activity: ConstituentActivity): string => {
  switch (activity.type) {
    case ConstituentActivityType.POLL_INTERACTIONS:
      return activity.data.pollId
    case ConstituentActivityType.OUTREACH:
      return String(activity.data.activityId)
    case ConstituentActivityType.DOOR_KNOCK:
    case ConstituentActivityType.TEXT:
    case ConstituentActivityType.ROBOCALL:
    case ConstituentActivityType.PHONE_BANKING:
    case ConstituentActivityType.STATUS_CHANGE:
    case ConstituentActivityType.CONTACT_IMPORT:
      return activity.data.activityId
  }
}

// Opaque to the client — round-tripped verbatim as the `after` param. Encodes
// enough of the sort key to resume exactly where the previous page ended,
// even when multiple rows share the same date.
const cursorKey = (activity: ConstituentActivity): string =>
  `${activity.date}|${activity.type}|${activityId(activity)}`

@Injectable()
export class ContactEngagementService {
  constructor(
    private readonly pollIndividualMessage: PollIndividualMessageService,
    private readonly voterOutreachActivity: VoterOutreachActivityService,
    private readonly contactInteractionDoorKnock: ContactInteractionDoorKnockService,
    private readonly contactInteractionText: ContactInteractionTextService,
    private readonly contactInteractionRobocall: ContactInteractionRobocallService,
    private readonly contactInteractionPhoneBanking: ContactInteractionPhoneBankingService,
    private readonly contactStatus: ContactStatusService,
    private readonly priorityAnswers: ContactPriorityAnswersService,
    private readonly contactUploadMatches: ContactUploadMatchService,
  ) {}

  async getIndividualActivities(
    input: IndividualActivityInput,
  ): Promise<GetIndividualActivitiesResponse> {
    const {
      personId,
      organizationSlug,
      electedOfficeId,
      campaignId,
      lalVoterId,
      take,
      after,
    } = input
    const limit = take ?? 20

    // Cursor is `${date}|${type}|${id}`; only the date component bounds the
    // per-source fetches below. A garbage/foreign cursor whose date half
    // doesn't parse falls back to the page-1 window (cursorDate: null) —
    // the composite `findIndex` below then correctly finds no match and
    // returns an empty page, rather than handing an Invalid Date to Prisma.
    const cursorDatePart = after?.split('|')[0]
    const parsedCursorDate = cursorDatePart ? parseISO(cursorDatePart) : null
    const cursorDate =
      parsedCursorDate && isValid(parsedCursorDate) ? parsedCursorDate : null

    const orderBy = [
      { occurredAt: Prisma.SortOrder.desc },
      { id: Prisma.SortOrder.desc },
    ]
    // ContactStatusEvent has no occurredAt (the event time is its own
    // createdAt, the append-only write time) — its own order/window key.
    const statusOrderBy = [
      { createdAt: Prisma.SortOrder.desc },
      { id: Prisma.SortOrder.desc },
    ]

    // Bounds a union source to the window this page can actually need: with
    // no cursor (page 1), a source's own top `limit + 1` rows — in a merge
    // of sorted sources, a row ranked inside the global top N can't be
    // ranked past N within its own source. Resuming past a cursor, the same
    // argument applies to each source's remaining (not-yet-shown) rows, so
    // `fetchBefore` asks for `occurredAt < cursorDate` bounded the same way.
    // The cursor can sit inside a same-instant tie group though, so
    // `fetchAtCursor` (occurredAt = cursorDate) is unbounded — a person's
    // same-instant row count is naturally small, and the full group has to
    // be present for the merge sort/cursor to place rows on the correct
    // side of it.
    const fetchWindow = async <Row>(
      fetchBefore: (take: number) => Promise<Row[]>,
      fetchAtCursor: (() => Promise<Row[]>) | null,
    ): Promise<Row[]> => {
      if (!fetchAtCursor) {
        return fetchBefore(limit + 1)
      }
      const [before, atCursor] = await Promise.all([
        fetchBefore(limit + 1),
        fetchAtCursor(),
      ])
      return [...before, ...atCursor]
    }

    const [doorKnocks, texts, robocalls, phoneBankings] = await Promise.all([
      fetchWindow(
        (windowTake) =>
          this.contactInteractionDoorKnock.findMany({
            where: {
              organizationSlug,
              personId,
              ...(cursorDate ? { occurredAt: { lt: cursorDate } } : {}),
            },
            orderBy,
            take: windowTake,
            include: DOOR_KNOCK_ACTOR_INCLUDE,
          }),
        cursorDate
          ? () =>
              this.contactInteractionDoorKnock.findMany({
                where: { organizationSlug, personId, occurredAt: cursorDate },
                orderBy,
                include: DOOR_KNOCK_ACTOR_INCLUDE,
              })
          : null,
      ),
      fetchWindow(
        (windowTake) =>
          this.contactInteractionText.findMany({
            where: {
              organizationSlug,
              personId,
              ...(cursorDate ? { occurredAt: { lt: cursorDate } } : {}),
            },
            orderBy,
            take: windowTake,
          }),
        cursorDate
          ? () =>
              this.contactInteractionText.findMany({
                where: { organizationSlug, personId, occurredAt: cursorDate },
                orderBy,
              })
          : null,
      ),
      fetchWindow(
        (windowTake) =>
          this.contactInteractionRobocall.findMany({
            where: {
              organizationSlug,
              personId,
              ...(cursorDate ? { occurredAt: { lt: cursorDate } } : {}),
            },
            orderBy,
            take: windowTake,
          }),
        cursorDate
          ? () =>
              this.contactInteractionRobocall.findMany({
                where: { organizationSlug, personId, occurredAt: cursorDate },
                orderBy,
              })
          : null,
      ),
      fetchWindow(
        (windowTake) =>
          this.contactInteractionPhoneBanking.findMany({
            where: {
              organizationSlug,
              personId,
              ...(cursorDate ? { occurredAt: { lt: cursorDate } } : {}),
            },
            orderBy,
            take: windowTake,
            include: PHONE_BANKING_ACTOR_INCLUDE,
          }),
        cursorDate
          ? () =>
              this.contactInteractionPhoneBanking.findMany({
                where: { organizationSlug, personId, occurredAt: cursorDate },
                orderBy,
                include: PHONE_BANKING_ACTOR_INCLUDE,
              })
          : null,
      ),
    ])

    // Poll interactions only exist in the Serve (elected office) context.
    // Legacy outreach rows only join the union for Win, and only when the
    // client passes the durable lalVoterId (the sunset-compatibility path —
    // omitting it is not an error, it just means no legacy rows). Poll
    // grouping fetches every message unbounded, but its output is one row
    // per distinct poll — bounded by how many polls this person has ever
    // been sent, not by message volume, so it doesn't need this windowing.
    const pollActivities = electedOfficeId
      ? await this.getPollActivities(electedOfficeId, personId)
      : []
    const outreachActivities =
      lalVoterId && campaignId !== undefined
        ? await fetchWindow(
            (windowTake) =>
              this.voterOutreachActivity.findMany({
                where: {
                  campaignId,
                  lalVoterId,
                  ...(cursorDate ? { occurredAt: { lt: cursorDate } } : {}),
                },
                orderBy,
                take: windowTake,
              }),
            cursorDate
              ? () =>
                  this.voterOutreachActivity.findMany({
                    where: { campaignId, lalVoterId, occurredAt: cursorDate },
                    orderBy,
                  })
              : null,
          )
        : []

    // One vocabulary per row, decided here rather than per reader — this feed
    // has two (the walk's person sheet and the Constituents overlay), and
    // the `eo-` prefix is the whole rule, the same way `politicalParty` is
    // stripped in `ContactsService`. A support answer and a turnout intention
    // are Win facts about a person; a follow-up is Serve's. Each surface reads
    // back only its own, so neither can show a reader the answer to a question
    // their canvasser never asked.
    const isServe = organizationSlug.startsWith('eo-')
    const serveStatusFields = [
      ContactStatusField.follow_up,
      ContactStatusField.civic_panel,
    ]
    const statusFieldFilter = {
      field: isServe ? { in: serveStatusFields } : { notIn: serveStatusFields },
    }

    // Status-change history is filtered by field rather than by surface:
    // Win's three editable statuses are Win facts (ContactsService rejects
    // those writes for an `eo-` org), and `follow_up` is the only one Serve
    // can produce. Filtering here rather than skipping the read keeps the
    // same guarantee the vocabulary split below keeps — neither surface can
    // show a reader the answer to a question their canvasser never asked.
    const statusChangeEvents = await fetchWindow(
      (windowTake) =>
        this.contactStatus.findEventsForFeed({
          where: {
            organizationSlug,
            personId,
            ...statusFieldFilter,
            ...(cursorDate ? { createdAt: { lt: cursorDate } } : {}),
          },
          orderBy: statusOrderBy,
          take: windowTake,
        }),
      cursorDate
        ? () =>
            this.contactStatus.findEventsForFeed({
              where: {
                organizationSlug,
                personId,
                ...statusFieldFilter,
                createdAt: cursorDate,
              },
              orderBy: statusOrderBy,
            })
        : null,
    )

    // Only a Serve office's priority sends are ever coded, so a Win feed has
    // nothing to read.
    const answers = isServe
      ? await this.priorityAnswers.forFeed(organizationSlug, personId)
      : null

    const doorKnockActivities: DoorKnockConstituentActivity[] = doorKnocks.map(
      (activity) => ({
        type: ConstituentActivityType.DOOR_KNOCK,
        date: activity.occurredAt.toISOString(),
        data: {
          activityId: activity.id,
          outcome: activity.outcome,
          supportAnswer: isServe ? null : activity.supportAnswer,
          followUp: isServe ? activity.followUp : null,
          note: activity.note,
          manual: activity.manual,
          actorName: activity.actor
            ? [activity.actor.firstName, activity.actor.lastName]
                .filter(Boolean)
                .join(' ') || null
            : null,
          actorUserId: activity.actorUserId,
          ...(answers && {
            priorityAnswer: answers.byInteractionId.get(activity.id) ?? null,
          }),
        },
      }),
    )

    const repliesByOutreach = await this.textRepliesByOutreach(
      personId,
      texts
        .filter((text) => text.respondedAt !== null)
        .map((text) => text.outreachId)
        .filter((id): id is number => id !== null),
    )
    // Serve only: a Serve text has a day and no time, so its hand-off time
    // was all the row could show. A Win text keeps its own timestamp.
    const sendDays = isServe
      ? await this.contactInteractionText.sendDaysFor(
          texts
            .map((text) => text.outreachId)
            .filter((id): id is number => id !== null),
        )
      : new Map<number, { sentOn: string; firstReplyAt: Date | null }>()
    const textActivities: TextConstituentActivity[] = texts.map((activity) => ({
      type: ConstituentActivityType.TEXT,
      date: activity.occurredAt.toISOString(),
      data: {
        activityId: activity.id,
        sentOn:
          activity.outreachId === null
            ? null
            : (sendDays.get(activity.outreachId)?.sentOn ?? null),
        firstReplyAt:
          activity.outreachId === null
            ? null
            : (sendDays.get(activity.outreachId)?.firstReplyAt?.toISOString() ??
              null),
        respondedAt: activity.respondedAt?.toISOString() ?? null,
        optedOutAt: activity.optedOutAt?.toISOString() ?? null,
        note: activity.note,
        manual: activity.manual,
        outreachId: activity.outreachId,
        replies:
          activity.outreachId === null
            ? []
            : (repliesByOutreach.get(activity.outreachId) ?? []),
        ...(answers && {
          priorityAnswer:
            activity.outreachId === null
              ? null
              : (answers.byTextOutreachId.get(activity.outreachId) ?? null),
        }),
      },
    }))

    const robocallActivities: RobocallConstituentActivity[] = robocalls.map(
      (activity) => ({
        type: ConstituentActivityType.ROBOCALL,
        date: activity.occurredAt.toISOString(),
        data: {
          activityId: activity.id,
          answeredAt: activity.answeredAt?.toISOString() ?? null,
          voicemailLeftAt: activity.voicemailLeftAt?.toISOString() ?? null,
          note: activity.note,
          manual: activity.manual,
          outreachId: activity.outreachId,
        },
      }),
    )

    const phoneBankingActivities: PhoneBankingConstituentActivity[] =
      phoneBankings.map((activity) => ({
        type: ConstituentActivityType.PHONE_BANKING,
        date: activity.occurredAt.toISOString(),
        data: {
          activityId: activity.id,
          outcome: activity.outcome,
          supportAnswer: isServe ? null : activity.supportAnswer,
          willVote: isServe ? null : activity.willVote,
          followUp: isServe ? activity.followUp : null,
          note: activity.note,
          manual: activity.manual,
          actorName: activity.actor
            ? [activity.actor.firstName, activity.actor.lastName]
                .filter(Boolean)
                .join(' ') || null
            : null,
          actorUserId: activity.actorUserId,
          ...(answers && {
            priorityAnswer: answers.byInteractionId.get(activity.id) ?? null,
          }),
        },
      }))

    const outreachConstituentActivities: OutreachConstituentActivity[] =
      outreachActivities.map((activity) => ({
        type: ConstituentActivityType.OUTREACH,
        date: activity.occurredAt.toISOString(),
        data: {
          activityId: activity.id,
          outreachType: activity.outreachType,
          attributionSource: activity.attributionSource,
        },
      }))

    const statusChangeActivities: StatusChangeConstituentActivity[] =
      statusChangeEvents.map((event) => ({
        type: ConstituentActivityType.STATUS_CHANGE,
        date: event.createdAt.toISOString(),
        data: {
          activityId: event.id,
          field: event.field,
          fromLabel:
            event.fromValue === null
              ? null
              : resolveContactStatusLabel(event.field, event.fromValue),
          toLabel: resolveContactStatusLabel(event.field, event.toValue),
          actorName: event.actor
            ? [event.actor.firstName, event.actor.lastName]
                .filter(Boolean)
                .join(' ') || null
            : null,
          actorUserId: event.actorUserId,
          source: event.source,
        },
      }))

    // Read whole rather than windowed (see findForActivityFeed); the merge
    // below places the cursor.
    const importRows = await this.contactUploadMatches.findForActivityFeed(
      organizationSlug,
      personId,
    )
    const importDate = (row: (typeof importRows)[number]): Date =>
      row.method === ContactUploadMatchMethod.manual && row.resolvedAt
        ? row.resolvedAt
        : row.upload.createdAt
    const [firstImport] = [...importRows].sort(
      (a, b) =>
        importDate(a).getTime() - importDate(b).getTime() ||
        a.id.localeCompare(b.id),
    )
    const importActivities: ContactImportConstituentActivity[] = importRows.map(
      (row) => {
        const manual = row.method === ContactUploadMatchMethod.manual
        return {
          type: ConstituentActivityType.CONTACT_IMPORT,
          date: importDate(row).toISOString(),
          data: {
            activityId: row.id,
            uploadId: row.upload.id,
            uploadName: row.upload.name,
            isNewPerson: row.isNewPerson,
            isFirstImport: row.id === firstImport?.id,
            suppliedFields: CONTACT_UPLOAD_FIELDS.filter(
              (field) => row[field] !== null,
            ),
            changedFields: row.changedFields,
            manual,
            actorName: row.resolvedBy
              ? [row.resolvedBy.firstName, row.resolvedBy.lastName]
                  .filter(Boolean)
                  .join(' ') || null
              : null,
            actorUserId: row.resolvedByUserId,
          },
        }
      },
    )

    const allActivities: ConstituentActivity[] = [
      ...pollActivities,
      ...outreachConstituentActivities,
      ...doorKnockActivities,
      ...textActivities,
      ...robocallActivities,
      ...phoneBankingActivities,
      ...statusChangeActivities,
      ...importActivities,
    ]
    // date desc, then type/id as an explicit tiebreak — same-day Win outreach
    // attributions (occurredAt from a date-only picker) can be byte-identical,
    // and sorting on date alone leaves their relative order undefined, which
    // breaks the cursor below.
    allActivities.sort((a, b) => {
      const dateOrder = compareDesc(parseISO(a.date), parseISO(b.date))
      if (dateOrder !== 0) return dateOrder
      if (a.type !== b.type) return a.type.localeCompare(b.type)
      // OUTREACH ids are VoterOutreachActivity's numeric autoincrement id;
      // string-comparing them ('10' < '9') disagrees with the DB's numeric
      // id-desc order and desyncs the cursor from a tie group that straddles
      // a page boundary.
      if (a.type === ConstituentActivityType.OUTREACH) {
        return Number(activityId(b)) - Number(activityId(a))
      }
      return activityId(a).localeCompare(activityId(b))
    })

    // The cursor is a composite of the full sort key (date, type, id) rather
    // than just the date, so resuming lands on the exact row the previous
    // page ended on instead of the first row of a same-date tie group. It's
    // opaque to the client — round-tripped verbatim as `after`.
    const afterIndex = after
      ? allActivities.findIndex((activity) => cursorKey(activity) === after)
      : null
    // A cursor matching no row (its activity was deleted between requests,
    // or it's a stale/foreign cursor) must not restart from page 1 — that
    // would re-serve already-seen rows forever in infinite scroll. Treat a
    // miss as "nothing more" rather than "start over".
    const startIndex =
      afterIndex === null
        ? 0
        : afterIndex === -1
          ? allActivities.length
          : afterIndex + 1
    const page = allActivities.slice(startIndex, startIndex + limit + 1)
    const results = page.slice(0, limit)
    const lastResult = results[results.length - 1]
    const nextCursor =
      page.length > limit && lastResult ? cursorKey(lastResult) : null

    return { nextCursor, results }
  }

  async getPriorityAnswers(
    organizationSlug: string,
    personId: string,
  ): Promise<GetPersonPriorityAnswersResponse> {
    return {
      results: await this.priorityAnswers.list(organizationSlug, personId),
    }
  }

  // The outreach ids come off this org's own text rows, so they are already
  // scoped; the reply bodies live on poll_individual_message.
  private async textRepliesByOutreach(
    personId: string,
    outreachIds: number[],
  ): Promise<Map<number, string[]>> {
    if (outreachIds.length === 0) return new Map()
    const rows = await this.pollIndividualMessage.findMany({
      where: {
        personId,
        outreachId: { in: outreachIds },
        sender: PollIndividualMessageSender.CONSTITUENT,
      },
      orderBy: { sentAt: Prisma.SortOrder.asc },
      select: { outreachId: true, content: true },
    })
    const replies = new Map<number, string[]>()
    for (const row of rows) {
      if (row.outreachId === null || !row.content) continue
      replies.set(row.outreachId, [
        ...(replies.get(row.outreachId) ?? []),
        row.content,
      ])
    }
    return replies
  }

  private async getPollActivities(
    electedOfficeId: string,
    personId: string,
  ): Promise<PollConstituentActivity[]> {
    // poll_individual_message now also holds text-outreach messages (exactly
    // one of pollId / outreachId is set), so this reader has to say which it
    // wants. An SMS reply is not a poll interaction.
    const rows = await this.pollIndividualMessage.findMany({
      where: {
        electedOfficeId,
        personId,
        pollId: { not: null },
      },
      include: {
        poll: true,
      },
      orderBy: { sentAt: Prisma.SortOrder.desc },
    })
    // The where clause guarantees this, but Prisma types the optional
    // relation as nullable regardless; narrow rather than cast.
    const messages: PollIndividualMessageWithPoll[] = rows.filter(
      (row): row is PollIndividualMessageWithPoll => row.poll !== null,
    )

    const messagesByPollId = new Map<string, PollIndividualMessageWithPoll[]>()
    for (const message of messages) {
      const key = message.poll.id
      const list = messagesByPollId.get(key) ?? []
      list.push(message)
      messagesByPollId.set(key, list)
    }

    const pollActivities: PollConstituentActivity[] = []
    for (const [, pollMessages] of messagesByPollId) {
      const sortedBySentAt = [...pollMessages].sort((a, b) =>
        compareDesc(a.sentAt, b.sentAt),
      )
      const mostRecent = sortedBySentAt[0]
      if (!mostRecent) continue
      const events = sortedBySentAt.map((msg) => {
        const eventType =
          msg.sender === PollIndividualMessageSender.ELECTED_OFFICIAL
            ? ConstituentActivityEventType.SENT
            : msg.isOptOut
              ? ConstituentActivityEventType.OPTED_OUT
              : ConstituentActivityEventType.RESPONDED
        return {
          type: eventType,
          date: msg.sentAt.toISOString(),
        }
      })
      pollActivities.push({
        type: ConstituentActivityType.POLL_INTERACTIONS,
        date: mostRecent.sentAt.toISOString(),
        data: {
          pollId: mostRecent.poll.id,
          pollTitle: mostRecent.poll.name,
          events: events.reverse(),
        },
      })
    }
    return pollActivities
  }

  async getConstituentIssues(
    personId: string,
    electedOfficeId: string,
    take: number,
    after: string | undefined,
  ): Promise<GetConstituentIssuesResponse> {
    const skip = after ? Math.max(0, parseInt(after, 10) || 0) : 0
    // oversample by 1 to check if there are more messages
    const messageLimit = Math.max(1, take) + 1
    const messages = await this.pollIndividualMessage.findMany({
      where: {
        personId,
        electedOfficeId,
        sender: 'CONSTITUENT',
        pollIssues: { some: {} },
        // Poll-scoped rows only, same reason as getPollActivities above.
        pollId: { not: null },
      },
      include: {
        pollIssues: true,
        poll: { select: { id: true, name: true } },
      },
      orderBy: { sentAt: 'desc' },
      skip,
      take: messageLimit,
    })
    const hasMore = messages.length > take
    const nextCursor = hasMore ? String(skip + take) : null
    //split off the oversampled message
    const pageMessages = hasMore ? messages.slice(0, take) : messages
    const results: ConstituentIssue[] = []
    for (const msg of pageMessages) {
      // Guaranteed by the pollId filter above; the relation is still typed
      // nullable.
      if (!msg.poll) continue
      const date = msg.sentAt.toISOString()
      for (const issue of msg.pollIssues) {
        results.push({
          issueTitle: issue.title,
          issueSummary: issue.summary ?? '',
          pollTitle: msg.poll.name,
          pollId: msg.poll.id,
          date,
        })
      }
    }
    return {
      nextCursor,
      results,
    }
  }
}
