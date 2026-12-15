import { Injectable } from '@nestjs/common'
import { formatInTimeZone } from 'date-fns-tz'
import { outreachHasGoneOut } from '@goodparty_org/contracts'
import { PollIndividualMessageSender, Prisma } from '@/generated/prisma'
import { MAX_RESOLVED_ID_SET_SIZE } from '@/contactInteraction/resolvedIdSetCap.const'
import { createPrismaBase, MODELS } from '@/prisma/util/prisma.util'
import { isUniqueConstraintError } from '@/prisma/util/prismaErrors.util'
import { DEFAULT_SEND_WINDOW_TIMEZONE } from '@/shared/util/sendWindowTimeZone.util'

export type InboundTextEventType = 'reply' | 'optout'

export type InboundTextEventOutcome = 'applied' | 'alreadyApplied' | 'noRow'

@Injectable()
export class ContactInteractionTextService extends createPrismaBase(
  MODELS.ContactInteractionText,
) {
  create(data: Prisma.ContactInteractionTextUncheckedCreateInput) {
    return this.model.create({ data })
  }

  // Batch insert for materializing a segment-level text send into
  // per-recipient rows (feature 5). Idempotent via the (outreachId, personId)
  // unique constraint: skipDuplicates lets a retry re-emit the whole batch
  // without duplicating recipients already recorded. Returns the count
  // actually inserted.
  createManyIdempotent(
    data: Prisma.ContactInteractionTextUncheckedCreateInput[],
  ) {
    return this.model.createMany({ data, skipDuplicates: true })
  }

  // The day each send was set to go out, as its outreach row holds it, and
  // when its first reply came in, for the person feed. A text interaction's
  // own time is the hand-off, days before. Fulfilment can send before the
  // scheduled day, so the feed shows the earlier of the two: a reply is
  // proof the text was out. A send with a recorded `sentOn` (set by staff
  // or the results upload) shows that day alone. A send that has not gone
  // out has no entry.
  async sendDaysFor(
    outreachIds: number[],
  ): Promise<Map<number, { sentOn: string; firstReplyAt: Date | null }>> {
    if (outreachIds.length === 0) return new Map()
    const ids = [...new Set(outreachIds)]
    const [rows, firstReplies] = await Promise.all([
      this.client.outreach.findMany({
        where: { id: { in: ids } },
        select: {
          id: true,
          scheduledLocalDate: true,
          sentOn: true,
          status: true,
        },
      }),
      this.client.pollIndividualMessage.groupBy({
        by: ['outreachId'],
        where: {
          outreachId: { in: ids },
          sender: PollIndividualMessageSender.CONSTITUENT,
        },
        _min: { sentAt: true },
      }),
    ])
    const firstReplyAt = new Map(
      firstReplies.flatMap((group) =>
        group.outreachId !== null && group._min.sentAt
          ? [[group.outreachId, group._min.sentAt]]
          : [],
      ),
    )
    const today = formatInTimeZone(
      new Date(),
      DEFAULT_SEND_WINDOW_TIMEZONE,
      'yyyy-MM-dd',
    )
    return new Map(
      rows.flatMap((row) => {
        if (row.sentOn !== null) {
          return row.sentOn <= today
            ? [[row.id, { sentOn: row.sentOn, firstReplyAt: null }]]
            : []
        }
        const replied = firstReplyAt.get(row.id) ?? null
        return row.scheduledLocalDate &&
          (replied !== null ||
            outreachHasGoneOut(
              { status: row.status, scheduledFor: row.scheduledLocalDate },
              today,
            ))
          ? [
              [
                row.id,
                { sentOn: row.scheduledLocalDate, firstReplyAt: replied },
              ],
            ]
          : []
      }),
    )
  }

  // Opted-in/out chip on the person record (ENG-10732): the org-scoped max
  // optedOutAt across every text interaction for this person, or null if
  // they've never opted out. Filtered on (organizationSlug, personId), the
  // prefix of the existing @@index([organizationSlug, personId, occurredAt])
  // — per-person cardinality is low enough that a narrower index isn't
  // warranted.
  async latestOptOutAt(
    organizationSlug: string,
    personId: string,
  ): Promise<Date | null> {
    const result = await this.model.aggregate({
      where: { organizationSlug, personId },
      _max: { optedOutAt: true },
    })
    return result._max.optedOutAt
  }

  // Org-wide opt-out scrub set (ENG-10800): every person who has ever opted
  // out of a text/p2p send in this org, regardless of which outreach or
  // channel recorded it — a scrub that only looked at one outreach would let
  // the same person land on the very next send. Capped at one past
  // resolveOptOutScrub's own cap check: an org with far more opt-outs than
  // the cap must not have all of them materialized into Node heap just to
  // be discarded — the +1 is enough for the caller to detect "over cap" and
  // skip the scrub without ever fetching the full set.
  async findOptedOutPersonIds(organizationSlug: string): Promise<string[]> {
    const rows = await this.client.$queryRaw<{ personId: string }[]>(Prisma.sql`
      SELECT DISTINCT person_id AS "personId"
      FROM contact_interaction_text
      WHERE organization_slug = ${organizationSlug}
      AND opted_out_at IS NOT NULL
      LIMIT ${MAX_RESOLVED_ID_SET_SIZE + 1}
    `)
    return rows.map((row) => row.personId)
  }

  // The opt-out list a campaign reads: the same people findOptedOutPersonIds
  // scrubs, a page at a time, newest opt-out first.
  async findOptedOutPage(
    organizationSlug: string,
    page: { skip: number; take: number; personIds?: string[] },
  ): Promise<{
    rows: { personId: string; optedOutAt: Date }[]
    total: number
  }> {
    const personFilter = page.personIds
      ? page.personIds.length === 0
        ? Prisma.sql`AND FALSE`
        : Prisma.sql`AND person_id IN (${Prisma.join(page.personIds)})`
      : Prisma.empty
    const [rows, counts] = await Promise.all([
      this.client.$queryRaw<{ personId: string; optedOutAt: Date }[]>(
        Prisma.sql`
          SELECT person_id AS "personId", MAX(opted_out_at) AS "optedOutAt"
          FROM contact_interaction_text
          WHERE organization_slug = ${organizationSlug}
          AND opted_out_at IS NOT NULL
          ${personFilter}
          GROUP BY person_id
          ORDER BY "optedOutAt" DESC, person_id ASC
          LIMIT ${page.take} OFFSET ${page.skip}
        `,
      ),
      this.client.$queryRaw<{ total: bigint }[]>(Prisma.sql`
        SELECT COUNT(DISTINCT person_id) AS total
        FROM contact_interaction_text
        WHERE organization_slug = ${organizationSlug}
        AND opted_out_at IS NOT NULL
        ${personFilter}
      `),
    ])
    return { rows, total: Number(counts[0]?.total ?? 0) }
  }

  // A STOP revokes texts to a number, not to a voter record: anyone else
  // the voter file puts on that number is opted out too. A send's opt-out
  // reads its number off the recipient row; a hand-added one carries it.
  async findOptedOutPhones(organizationSlug: string): Promise<string[]> {
    const rows = await this.client.$queryRaw<{ phone: string }[]>(Prisma.sql`
      SELECT recipient.phone
      FROM outreach_text_recipient recipient
      JOIN contact_interaction_text text
        ON text.outreach_id = recipient.outreach_id
        AND text.person_id = recipient.person_id
      WHERE recipient.organization_slug = ${organizationSlug}
      AND text.opted_out_at IS NOT NULL
      UNION
      SELECT phone
      FROM contact_interaction_text
      WHERE organization_slug = ${organizationSlug}
      AND opted_out_at IS NOT NULL
      AND phone IS NOT NULL
    `)
    return rows.map((row) => row.phone)
  }

  // Scoped to the outreach, not the org: two outreaches sharing a Peerly
  // job produce identical synthetic event ids, and an org-wide screen
  // would let the first outreach swept suppress the second's write-back.
  async findExistingSourceEventIds(
    outreachId: number,
    sourceEventIds: string[],
  ): Promise<Set<string>> {
    if (sourceEventIds.length === 0) return new Set()
    const rows = await this.findMany({
      where: { outreachId, sourceEventId: { in: sourceEventIds } },
      select: { sourceEventId: true },
    })
    return new Set(rows.flatMap((row) => row.sourceEventId ?? []))
  }

  // Write-back for one Peerly inbound event (feature 5 sweep). Idempotency
  // lives in the UPDATE's WHERE clause, never in a prior read: a reply only
  // fills a null respondedAt (first reply wins) and an opt-out only fills a
  // null optedOutAt, so re-applying an event is a DB-level no-op. Never
  // creates rows — an event with no materialized row reports `noRow` so the
  // caller can log it. `personIds` is plural because one phone can map to
  // several captured recipients; every matching row takes the timestamp,
  // while the sourceEventId lands on a single row to respect the
  // (organizationSlug, sourceEventId) unique index.
  async applyInboundEvent(params: {
    outreachId: number
    personIds: string[]
    eventType: InboundTextEventType
    sourceEventId: string
    observedAt: Date
  }): Promise<InboundTextEventOutcome> {
    const { outreachId, personIds, eventType, sourceEventId, observedAt } =
      params
    const timestampGuard =
      eventType === 'reply' ? { respondedAt: null } : { optedOutAt: null }
    const timestampWrite =
      eventType === 'reply'
        ? { respondedAt: observedAt }
        : { optedOutAt: observedAt }

    const updated = await this.model.updateMany({
      where: {
        outreachId,
        personId: { in: personIds },
        ...timestampGuard,
      },
      data: timestampWrite,
    })
    if (updated.count === 0) {
      const rowCount = await this.count({
        where: { outreachId, personId: { in: personIds } },
      })
      return rowCount === 0 ? 'noRow' : 'alreadyApplied'
    }

    // A row has a single sourceEventId slot; when a reply and an opt-out
    // both land on the same row, the second event can't stamp and is
    // re-screened by the timestamp guards on later sweeps instead.
    const stampTarget = await this.findFirst({
      where: { outreachId, personId: { in: personIds }, sourceEventId: null },
      select: { id: true },
      // Deterministic pick: concurrent sweep replicas processing the same
      // event must claim the same row, not race onto different ones.
      orderBy: { id: Prisma.SortOrder.asc },
    })
    if (stampTarget) {
      try {
        await this.model.updateMany({
          where: { id: stampTarget.id, sourceEventId: null },
          data: { sourceEventId },
        })
      } catch (error) {
        // gp-api runs multiple replicas and every one fires the sweep cron:
        // a sibling can stamp this sourceEventId onto another row between
        // our read and this write. The event's timestamps are already
        // applied, so losing the stamp race is benign — anything else
        // propagates.
        if (!isUniqueConstraintError(error)) throw error
      }
    }
    return 'applied'
  }
}
