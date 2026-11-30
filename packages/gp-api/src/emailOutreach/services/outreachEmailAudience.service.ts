import { BadRequestException, Injectable } from '@nestjs/common'
import { addMilliseconds, isAfter } from 'date-fns'
import {
  EmailAudienceCountsRequest,
  EmailAudienceCountsResponse,
  MAX_RESULTS_PER_PAGE,
} from '@goodparty_org/contracts'
import {
  ContactsFilterResolutionInput,
  ContactsService,
} from '@/contacts/services/contacts.service'
import { PeopleEmailFixtureService } from '@/peopleDb/services/peopleEmailFixture.service'
import { createPrismaBase, MODELS } from '@/prisma/util/prisma.util'
import { VoterFileFilterService } from '@/voters/services/voterFileFilter.service'
import { Organization, Prisma } from '../../generated/prisma'
import {
  EMAIL_AUDIENCE_COUNTS_CONCURRENCY,
  EMAIL_AUDIENCE_DELIVERY_BUDGET_MS,
  EMAIL_AUDIENCE_MAX_RESOLVED,
} from '../emailOutreach.const'
import { capName, emailDomain, normalizeEmail } from '../util/emailAddress.util'
import { EmailDomainCheckService } from './emailDomainCheck.service'

export type AudienceResolveRow = {
  id: number
  senderId: number
  recipientCap: number
  audienceCursor: string | null
  organizationSlug: string
  voterFileFilterId: number | null
}

// done: every recipient the send needs is written. more: this delivery's
// time is up, and the cursor is saved for the next one. moved: another
// delivery advanced the cursor first, so this one stops.
export type AudienceResolveOutcome = 'done' | 'more' | 'moved'

type AudiencePerson = {
  id: string
  email: string | null
  firstName: string | null
  lastName: string | null
}

type Recipient = {
  email: string
  firstName: string | null
  lastName: string | null
}

// An email send's audience: a saved voter-file list with the email filter
// forced, so only people with an email address are counted or sent to.
@Injectable()
export class OutreachEmailAudienceService extends createPrismaBase(
  MODELS.OutreachEmailRecipient,
) {
  constructor(
    private readonly contacts: ContactsService,
    private readonly voterFileFilters: VoterFileFilterService,
    private readonly domainCheck: EmailDomainCheckService,
    private readonly emailFixture: PeopleEmailFixtureService,
  ) {
    super()
  }

  async assertListBelongs(
    organizationSlug: string,
    voterFileFilterId: number,
  ): Promise<void> {
    await this.emailFilterFor(organizationSlug, voterFileFilterId)
  }

  // One server-side count. A client count is never used to price a send.
  async countWithEmail(
    organizationSlug: string,
    voterFileFilterId: number,
  ): Promise<number> {
    const filter = await this.emailFilterFor(
      organizationSlug,
      voterFileFilterId,
    )
    const fixture = await this.emailFixture.emailAudienceFor(organizationSlug)
    if (fixture) return fixture.length
    const { pagination } = await this.contacts.findContactsForFilter(
      filter,
      { resultsPerPage: 1, page: 1 },
      await this.organizationFor(organizationSlug),
    )
    return pagination.totalResults
  }

  // The picker's counts: each asked-for list of the organization's, and
  // everyone when asked, each the count `countWithEmail` gives. Only
  // imported contacts have an email, so an organization that imported no one
  // reads 0 everywhere without a warehouse read. `anyoneWithEmail` is read
  // from Postgres alone, so a request that asks for no counts answers it
  // without touching the warehouse.
  async countsWithEmail(
    organizationSlug: string,
    { everyone, listIds, uploadIds = [] }: EmailAudienceCountsRequest,
  ): Promise<EmailAudienceCountsResponse> {
    const wanted = new Set(listIds)
    const lists =
      wanted.size === 0
        ? []
        : (
            await this.voterFileFilters.findByOrganizationSlug(organizationSlug)
          ).filter((list) => wanted.has(list.id))
    const uploads = [...new Set(uploadIds)]
    const filters: ContactsFilterResolutionInput[] = [
      ...(everyone ? [{}] : []),
      ...lists,
      ...uploads.map((id) => ({ contactUploadIds: [id] })),
    ].map((filter) => ({ ...filter, hasEmail: true }))
    const firstUpload = (everyone ? 1 : 0) + lists.length
    const answer = (anyoneWithEmail: boolean, counts: (number | null)[]) => ({
      anyoneWithEmail,
      everyone: everyone ? (counts[0] ?? null) : null,
      lists: lists.map((list, i) => ({
        id: list.id,
        count: counts[i + (everyone ? 1 : 0)] ?? null,
      })),
      uploads: uploads.map((id, i) => ({
        id,
        count: counts[firstUpload + i] ?? null,
      })),
    })

    const fixture = await this.emailFixture.emailAudienceFor(organizationSlug)
    if (fixture) {
      return answer(
        fixture.length > 0,
        filters.map(() => fixture.length),
      )
    }
    const organization = await this.organizationFor(organizationSlug)
    const dataset = await this.contacts.resolvePeopleDataset(organization)
    if (!dataset.overlayOrgSlug)
      return answer(
        false,
        filters.map(() => 0),
      )
    const anyoneWithEmail = await this.hasImportedEmail(organizationSlug)
    if (filters.length === 0) return answer(anyoneWithEmail, [])

    return answer(
      anyoneWithEmail,
      await this.contacts.countContactsForFilters(filters, organization, {
        sharedFilters: { hasEmail: true },
        concurrency: EMAIL_AUDIENCE_COUNTS_CONCURRENCY,
        dataset,
      }),
    )
  }

  // Someone the overlay folds in with an email address: a matched or new
  // import row that carries one. Answered by the (organizationSlug, email)
  // index.
  private async hasImportedEmail(organizationSlug: string): Promise<boolean> {
    return (
      (await this.client.contactUploadMatch.findFirst({
        where: {
          organizationSlug,
          email: { not: null },
          personId: { not: null },
        },
        select: { id: true },
      })) !== null
    )
  }

  // Writes the audience onto the send in pages, never holding more than one
  // page in memory. Recipients sort by never-emailed first, so once the send
  // has `recipientCap` people who are not unsubscribed, never hard bounced
  // or complained, and not emailed by this sender before, no later page can
  // reach the cap and the resolve stops. Each page is one keyset read (id order) and one insert that skips
  // anyone already on the send.
  async resolve(
    row: AudienceResolveRow,
    suppressionSlugs: string[],
    signal?: AbortSignal,
  ): Promise<AudienceResolveOutcome> {
    const filter =
      row.voterFileFilterId === null
        ? null
        : await this.voterFileFilters.findByIdAndOrganizationSlug(
            row.voterFileFilterId,
            row.organizationSlug,
          )
    if (!filter) {
      // The list was deleted after confirm. The send resolves to nobody,
      // and settle ends it canceled with nothing charged.
      this.logger.warn(
        { outreachEmailId: row.id },
        'Email send audience list is gone; sending to nobody',
      )
      return this.finish(row.id)
    }
    const emailFilter: ContactsFilterResolutionInput = {
      ...filter,
      hasEmail: true,
    }
    const organization = await this.organizationFor(row.organizationSlug)
    const dataset = await this.contacts.resolvePeopleDataset(organization)
    const fixture = await this.emailFixture.emailAudienceFor(
      row.organizationSlug,
    )
    const deadline = addMilliseconds(
      new Date(),
      EMAIL_AUDIENCE_DELIVERY_BUDGET_MS,
    )
    const checkedDomains = new Map<string, boolean>()
    let cursor = row.audienceCursor
    let written = await this.model.count({
      where: { outreachEmailId: row.id },
    })
    let fresh = await this.countFresh(row.id, suppressionSlugs)

    while (fresh < row.recipientCap) {
      if (written >= EMAIL_AUDIENCE_MAX_RESOLVED) {
        this.logger.warn(
          { outreachEmailId: row.id, written },
          'Email send audience hit the resolve limit; the rest is not sent',
        )
        break
      }
      if (isAfter(new Date(), deadline) || signal?.aborted) return 'more'

      const people: AudiencePerson[] = fixture
        ? fixture
            .filter((person) => cursor === null || person.id > cursor)
            .sort((a, b) => (a.id < b.id ? -1 : 1))
            .slice(0, MAX_RESULTS_PER_PAGE)
        : (
            await this.contacts.findContactsForFilter(
              emailFilter,
              {
                resultsPerPage: MAX_RESULTS_PER_PAGE,
                page: 1,
                skipCount: true,
                ...(cursor === null ? {} : { afterId: cursor }),
              },
              organization,
              undefined,
              dataset,
            )
          ).people
      const last = people.at(-1)
      if (!last) break

      const recipients = await this.deliverable(
        people.flatMap((person) => {
          const email = person.email ? normalizeEmail(person.email) : null
          return email
            ? [
                {
                  email,
                  firstName: capName(person.firstName ?? ''),
                  lastName: capName(person.lastName ?? ''),
                },
              ]
            : []
        }),
        checkedDomains,
      )
      const from = cursor
      const inserted = await this.client.$transaction(async (tx) => {
        // Two deliveries can overlap: a retry can start while a worker that
        // only looked dead is still writing.
        // The page writes only while this one still holds the cursor and
        // nothing has trimmed the send, so a stale delivery can't put back
        // people the trim removed.
        const [locked] = await tx.$queryRaw<
          {
            audience_cursor: string | null
            audience_resolved_at: Date | null
            prepared_at: Date | null
          }[]
        >`
          SELECT audience_cursor, audience_resolved_at, prepared_at
          FROM outreach_email WHERE id = ${row.id} FOR UPDATE
        `
        if (
          !locked ||
          locked.audience_cursor !== from ||
          locked.audience_resolved_at ||
          locked.prepared_at
        ) {
          return null
        }
        const counts = await this.insertPage(
          tx,
          row.id,
          row.senderId,
          recipients,
          suppressionSlugs,
        )
        await tx.outreachEmail.update({
          where: { id: row.id },
          data: { audienceCursor: last.id },
        })
        return counts
      })
      if (!inserted) return 'moved'
      written += inserted.written
      fresh += inserted.fresh
      cursor = last.id
      if (people.length < MAX_RESULTS_PER_PAGE) break
    }
    return this.finish(row.id)
  }

  private async finish(outreachEmailId: number): Promise<'done'> {
    await this.client.outreachEmail.updateMany({
      where: { id: outreachEmailId, audienceResolvedAt: null },
      data: { audienceResolvedAt: new Date() },
    })
    return 'done'
  }

  private async emailFilterFor(
    organizationSlug: string,
    voterFileFilterId: number,
  ): Promise<ContactsFilterResolutionInput> {
    const filter = await this.voterFileFilters.findByIdAndOrganizationSlug(
      voterFileFilterId,
      organizationSlug,
    )
    if (!filter) {
      throw new BadRequestException('That list was not found')
    }
    return { ...filter, hasEmail: true }
  }

  private async organizationFor(slug: string): Promise<Organization> {
    const organization = await this.client.organization.findUnique({
      where: { slug },
    })
    if (!organization) {
      throw new BadRequestException(`Organization ${slug} not found`)
    }
    return organization
  }

  // In-page duplicates and addresses whose domain takes no mail are dropped.
  // Domains are looked up once per delivery.
  private async deliverable(
    recipients: Recipient[],
    checkedDomains: Map<string, boolean>,
  ): Promise<Recipient[]> {
    const unique = [...new Map(recipients.map((r) => [r.email, r])).values()]
    const unchecked = [
      ...new Set(unique.map((r) => emailDomain(r.email))),
    ].filter((domain) => !checkedDomains.has(domain))
    const bad = await this.domainCheck.findUndeliverableDomains(unchecked)
    unchecked.forEach((domain) => checkedDomains.set(domain, !bad.has(domain)))
    return unique.filter((r) => checkedDomains.get(emailDomain(r.email)))
  }

  // One insert per page. Someone already on the send is skipped by the
  // (send, email) unique key, so a redelivered page adds nobody twice. It
  // returns how many it wrote, and how many of those could be sent to:
  // not unsubscribed, never emailed by this sender, and never hard bounced
  // or complained on any send.
  private async insertPage(
    tx: Prisma.TransactionClient,
    outreachEmailId: number,
    senderId: number,
    recipients: Recipient[],
    suppressionSlugs: string[],
  ): Promise<{ written: number; fresh: number }> {
    if (recipients.length === 0) return { written: 0, fresh: 0 }
    const [counts] = await tx.$queryRaw<{ written: number; fresh: number }[]>`
      WITH inserted AS (
        INSERT INTO outreach_email_recipient
          (outreach_email_id, sender_id, email, first_name, last_name)
        SELECT ${outreachEmailId}, ${senderId}, page.email,
          page.first_name, page.last_name
        FROM unnest(
          ${recipients.map((r) => r.email)}::text[],
          ${recipients.map((r) => r.firstName)}::text[],
          ${recipients.map((r) => r.lastName)}::text[]
        ) AS page(email, first_name, last_name)
        ON CONFLICT (outreach_email_id, email) DO NOTHING
        RETURNING email
      )
      SELECT COUNT(*)::int AS written,
        (COUNT(*) FILTER (
          WHERE NOT EXISTS (
            SELECT 1 FROM outreach_email_suppression s
            WHERE s.email = i.email
              AND s.organization_slug = ANY(${suppressionSlugs})
              AND s.revoked_at IS NULL
          )
          AND NOT EXISTS (
            SELECT 1 FROM outreach_email_recipient p
            WHERE p.sender_id = ${senderId}
              AND p.email = i.email
              AND p.sent_at IS NOT NULL
          )
          AND NOT EXISTS (
            SELECT 1 FROM outreach_email_recipient b
            WHERE b.email = i.email
              AND (
                b.complained_at IS NOT NULL
                OR b.status = 'complained'
                OR (
                  (b.bounced_at IS NOT NULL OR b.status = 'bounced')
                  AND b.bounce_type IS DISTINCT FROM 'Transient'
                )
              )
          )
        ))::int AS fresh
      FROM inserted i
    `
    return counts ?? { written: 0, fresh: 0 }
  }

  // The same count over everyone already written, for a delivery that
  // resumes after an earlier one wrote some pages. OFFSET 0 keeps each
  // recipient-table lookup one index probe per row. Without it the planner
  // may join instead, and when autovacuum analyzed the table while a page
  // was uncommitted it believes the table is empty and scans all of it for
  // every row.
  private async countFresh(
    outreachEmailId: number,
    suppressionSlugs: string[],
  ): Promise<number> {
    const [row] = await this.client.$queryRaw<{ fresh: number }[]>`
      SELECT COUNT(*)::int AS fresh
      FROM outreach_email_recipient r
      WHERE r.outreach_email_id = ${outreachEmailId}
        AND NOT EXISTS (
          SELECT 1 FROM outreach_email_suppression s
          WHERE s.email = r.email
            AND s.organization_slug = ANY(${suppressionSlugs})
            AND s.revoked_at IS NULL
        )
        AND NOT EXISTS (
          SELECT 1 FROM outreach_email_recipient p
          WHERE p.sender_id = r.sender_id
            AND p.email = r.email
            AND p.sent_at IS NOT NULL
          OFFSET 0
        )
        AND NOT EXISTS (
          SELECT 1 FROM outreach_email_recipient b
          WHERE b.email = r.email
            AND (
              b.complained_at IS NOT NULL
              OR b.status = 'complained'
              OR (
                (b.bounced_at IS NOT NULL OR b.status = 'bounced')
                AND b.bounce_type IS DISTINCT FROM 'Transient'
              )
            )
          OFFSET 0
        )
    `
    return row?.fresh ?? 0
  }
}
