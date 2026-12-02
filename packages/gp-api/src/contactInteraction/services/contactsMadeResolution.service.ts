import { BadRequestException, Injectable } from '@nestjs/common'
import { Prisma } from '@/generated/prisma'
import { createPrismaBase, MODELS } from '@/prisma/util/prisma.util'
import type { IdOverrides } from '@goodparty_org/contracts'
import { type IdFilterResolution } from './activityConditionResolution.service'
import { MAX_RESOLVED_ID_SET_SIZE } from '../resolvedIdSetCap.const'

// 5 means "5+" (>= 5 logged interactions). Mirrors
// CONTACTS_MADE_BUCKET_FIELDS in voterFileFilter.utils.ts.
export type ContactsMadeBucket = 0 | 1 | 2 | 3 | 4 | 5
export type NonZeroContactsMadeBucket = Exclude<ContactsMadeBucket, 0>

const NON_ZERO_BUCKETS: readonly NonZeroContactsMadeBucket[] = [1, 2, 3, 4, 5]

// A GROUP BY only produces rows for people with at least one interaction, so
// every count reaching this is >= 1; 5 is the terminal ">= 5" bucket.
const toBucket = (contacts: number): NonZeroContactsMadeBucket =>
  contacts <= 1
    ? 1
    : contacts === 2
      ? 2
      : contacts === 3
        ? 3
        : contacts === 4
          ? 4
          : 5

// The rest window counts asks, so a civic panel invite or the panel's
// thank-you text never makes someone "reached": both go to people nobody
// has asked anything yet.
const NOT_A_PANEL_TEXT = Prisma.sql`NOT EXISTS (
  SELECT 1 FROM outreach
  WHERE outreach.id = contact_interaction_text.outreach_id
    AND (
      outreach.asks_to_join_civic_panel
      OR outreach.managed_panel_confirmation_for_id IS NOT NULL
    )
)`

// A contacts-made selection either collapses onto the shared `id`
// in/notIn operator (buckets excluding 0, or {0} alone) or needs the
// OR-of-id-sets override composition (0 combined with a non-zero bucket) —
// see resolveContactsMade's doc comment for the full decision table.
export type ContactsMadeResolution =
  | IdFilterResolution
  | { kind: 'override'; idOverrides: IdOverrides }

// ENG-10839/ENG-10944: "a contact" is every logged interaction ROW across
// the four contact_interaction_* tables, regardless of outcome — a
// 3-attempt door-knock sync that logs 3 rows counts as 3, not 1. One
// grouped query over a UNION ALL of all four tables' person_id column,
// bucketed by HAVING — never per-bucket queries (a person's count is
// query-time, computed once here and reused for every requested bucket).
@Injectable()
export class ContactsMadeResolutionService extends createPrismaBase(
  MODELS.ContactInteractionText,
) {
  // buckets: the non-zero buckets to match (5 = >= 5). Returns the set of
  // person ids whose total interaction-row count across all four channels
  // falls in ANY of the requested buckets (buckets OR together).
  async personIdsByContactCount(
    organizationSlug: string,
    buckets: readonly NonZeroContactsMadeBucket[],
  ): Promise<Set<string>> {
    if (buckets.length === 0) return new Set()

    const havingClauses = buckets.map((bucket) =>
      bucket === 5
        ? Prisma.sql`COUNT(*) >= 5`
        : Prisma.sql`COUNT(*) = ${bucket}`,
    )
    const rows = await this.client.$queryRaw<{ personId: string }[]>(Prisma.sql`
      SELECT person_id AS "personId"
      FROM (
        SELECT person_id FROM contact_interaction_text
        WHERE organization_slug = ${organizationSlug}
        UNION ALL
        SELECT person_id FROM contact_interaction_robocall
        WHERE organization_slug = ${organizationSlug}
        UNION ALL
        SELECT person_id FROM contact_interaction_door_knock
        WHERE organization_slug = ${organizationSlug}
        UNION ALL
        SELECT person_id FROM contact_interaction_phone_banking
        WHERE organization_slug = ${organizationSlug}
      ) all_interactions
      GROUP BY person_id
      HAVING ${Prisma.join(havingClauses, ' OR ')}
    `)
    return new Set(rows.map((row) => row.personId))
  }

  // Every interaction row the org has across the four channels: the total of
  // what personIdsByContactCount buckets per person.
  async countContactsMade(organizationSlug: string): Promise<number> {
    const [row] = await this.client.$queryRaw<{ count: number }[]>(Prisma.sql`
      SELECT (
        (SELECT COUNT(*) FROM contact_interaction_text
          WHERE organization_slug = ${organizationSlug})
        + (SELECT COUNT(*) FROM contact_interaction_robocall
          WHERE organization_slug = ${organizationSlug})
        + (SELECT COUNT(*) FROM contact_interaction_door_knock
          WHERE organization_slug = ${organizationSlug})
        + (SELECT COUNT(*) FROM contact_interaction_phone_banking
          WHERE organization_slug = ${organizationSlug})
      )::int AS count
    `)
    return row?.count ?? 0
  }

  // Everyone the org reached on any channel since `since`: the rest window
  // a "not contacted recently" filter leaves out. Same four tables as the
  // count above, each on its (organization_slug, person_id, occurred_at)
  // index.
  async personIdsContactedSince(
    organizationSlug: string,
    since: Date,
  ): Promise<string[]> {
    const rows = await this.client.$queryRaw<{ personId: string }[]>(Prisma.sql`
      SELECT DISTINCT person_id AS "personId"
      FROM (
        SELECT person_id FROM contact_interaction_text
        WHERE organization_slug = ${organizationSlug} AND occurred_at >= ${since}
          AND ${NOT_A_PANEL_TEXT}
        UNION ALL
        SELECT person_id FROM contact_interaction_robocall
        WHERE organization_slug = ${organizationSlug} AND occurred_at >= ${since}
        UNION ALL
        SELECT person_id FROM contact_interaction_door_knock
        WHERE organization_slug = ${organizationSlug} AND occurred_at >= ${since}
        UNION ALL
        SELECT person_id FROM contact_interaction_phone_banking
        WHERE organization_slug = ${organizationSlug} AND occurred_at >= ${since}
      ) recent
    `)
    this.assertUnderCap(organizationSlug, rows.length, 'exclude')
    return rows.map((row) => row.personId)
  }

  // Everyone whose LAST contact on any channel falls in [from, toExclusive):
  // the rest window's rule read the other way, for "last asked" on a list.
  // Someone reached inside the range and again after it is not in it.
  async personIdsLastReachedBetween(
    organizationSlug: string,
    from: Date | null,
    toExclusive: Date | null,
  ): Promise<string[]> {
    const having: Prisma.Sql[] = []
    if (from) having.push(Prisma.sql`MAX(occurred_at) >= ${from}`)
    if (toExclusive) having.push(Prisma.sql`MAX(occurred_at) < ${toExclusive}`)
    const rows = await this.client.$queryRaw<{ personId: string }[]>(Prisma.sql`
      SELECT person_id AS "personId"
      FROM (
        SELECT person_id, occurred_at FROM contact_interaction_text
        WHERE organization_slug = ${organizationSlug}
          AND ${NOT_A_PANEL_TEXT}
        UNION ALL
        SELECT person_id, occurred_at FROM contact_interaction_robocall
        WHERE organization_slug = ${organizationSlug}
        UNION ALL
        SELECT person_id, occurred_at FROM contact_interaction_door_knock
        WHERE organization_slug = ${organizationSlug}
        UNION ALL
        SELECT person_id, occurred_at FROM contact_interaction_phone_banking
        WHERE organization_slug = ${organizationSlug}
      ) reached
      GROUP BY person_id
      ${having.length > 0 ? Prisma.sql`HAVING ${Prisma.join(having, ' AND ')}` : Prisma.empty}
    `)
    this.assertUnderCap(organizationSlug, rows.length, 'include')
    return rows.map((row) => row.personId)
  }

  // When the org last reached one person on any channel, or null if never.
  async lastReachedAt(
    organizationSlug: string,
    personId: string,
  ): Promise<Date | null> {
    const [row] = await this.client.$queryRaw<{ at: Date | null }[]>(Prisma.sql`
      SELECT MAX(occurred_at) AS at
      FROM (
        SELECT occurred_at FROM contact_interaction_text
        WHERE organization_slug = ${organizationSlug} AND person_id = ${personId}
          AND ${NOT_A_PANEL_TEXT}
        UNION ALL
        SELECT occurred_at FROM contact_interaction_robocall
        WHERE organization_slug = ${organizationSlug} AND person_id = ${personId}
        UNION ALL
        SELECT occurred_at FROM contact_interaction_door_knock
        WHERE organization_slug = ${organizationSlug} AND person_id = ${personId}
        UNION ALL
        SELECT occurred_at FROM contact_interaction_phone_banking
        WHERE organization_slug = ${organizationSlug} AND person_id = ${personId}
      ) reached
    `)
    return row?.at ?? null
  }

  // How many of `personIds` the org reached since `since`, by the same rule
  // as personIdsContactedSince. Counted in SQL so a busy office's contacted
  // set never has to come back whole, and so never trips its cap.
  async countContactedSinceAmong(
    organizationSlug: string,
    since: Date,
    personIds: string[],
  ): Promise<number> {
    if (personIds.length === 0) return 0
    const [row] = await this.client.$queryRaw<{ count: number }[]>(Prisma.sql`
      SELECT COUNT(DISTINCT person_id)::int AS count
      FROM (
        SELECT person_id FROM contact_interaction_text
        WHERE organization_slug = ${organizationSlug} AND occurred_at >= ${since}
          AND person_id = ANY(${personIds})
          AND ${NOT_A_PANEL_TEXT}
        UNION ALL
        SELECT person_id FROM contact_interaction_robocall
        WHERE organization_slug = ${organizationSlug} AND occurred_at >= ${since}
          AND person_id = ANY(${personIds})
        UNION ALL
        SELECT person_id FROM contact_interaction_door_knock
        WHERE organization_slug = ${organizationSlug} AND occurred_at >= ${since}
          AND person_id = ANY(${personIds})
        UNION ALL
        SELECT person_id FROM contact_interaction_phone_banking
        WHERE organization_slug = ${organizationSlug} AND occurred_at >= ${since}
          AND person_id = ANY(${personIds})
      ) recent
    `)
    return row?.count ?? 0
  }

  // The org's sends that reached any of `personIds`, read off the same four
  // interaction tables as the counts above, so a send is in here exactly
  // when it is what made someone "reached". A text, robocall or knock names
  // its send; a call names its list, whose envelope is the send. Manual logs
  // name none and so are never a send.
  async outreachIdsReachingAmong(
    organizationSlug: string,
    personIds: string[],
  ): Promise<number[]> {
    if (personIds.length === 0) return []
    const rows = await this.client.$queryRaw<{ outreachId: number }[]>(
      Prisma.sql`
      SELECT DISTINCT outreach_id AS "outreachId"
      FROM (
        SELECT outreach_id FROM contact_interaction_text
        WHERE organization_slug = ${organizationSlug}
          AND person_id = ANY(${personIds})
        UNION ALL
        SELECT outreach_id FROM contact_interaction_robocall
        WHERE organization_slug = ${organizationSlug}
          AND person_id = ANY(${personIds})
        UNION ALL
        SELECT outreach_id FROM contact_interaction_door_knock
        WHERE organization_slug = ${organizationSlug}
          AND person_id = ANY(${personIds})
        UNION ALL
        SELECT outreach.id FROM contact_interaction_phone_banking dial
        JOIN outreach ON outreach.phone_banking_list_id = dial.phone_banking_list_id
        WHERE dial.organization_slug = ${organizationSlug}
          AND dial.person_id = ANY(${personIds})
      ) reached
      WHERE outreach_id IS NOT NULL
    `,
    )
    return rows.map((row) => row.outreachId)
  }

  // Every contacted person's bucket, for the door-knocking pack's
  // contacts-made plane. Same UNION ALL and same GROUP BY as the resolution
  // path above — one grouped scan, bucketed in SQL — so a person's bucket on
  // the map and their bucket at knock time come from one statement rather
  // than two that can drift. People with no interactions are absent by
  // construction (nothing groups for them), which is also the plane's
  // default byte.
  //
  // Returns `null` past `limit` instead of a truncated list. A short list
  // reads the dropped people as bucket 0, and "0 prior contacts" is the
  // bucket a candidate is most likely to be selecting — a preview that
  // silently added never-contacted-looking doors to that list would be
  // exactly the superset this plane exists to remove.
  //
  // Callers pass MAX_RESOLVED_ID_SET_SIZE, which buys an invariant rather
  // than just a size bound: this list is exactly the `notIn` set that
  // `{0}`-alone resolves to, and every other selection resolves to a SUBSET
  // of it. So **a pack that carries the plane is a pack whose every
  // contacts-made selection also survives `assertUnderCap` below** — the map
  // can never shade a cohort that then 400s at knock time. The converse is
  // allowed and honest: past the limit some individual buckets still resolve
  // while the plane is gone, and those previews fall back to the webapp's
  // unpreviewable-filter disclosure.
  async contactsMadeBuckets(
    organizationSlug: string,
    limit: number,
  ): Promise<Array<{
    personId: string
    bucket: NonZeroContactsMadeBucket
  }> | null> {
    const rows = await this.client.$queryRaw<
      { personId: string; contacts: bigint }[]
    >(Prisma.sql`
      SELECT person_id AS "personId", COUNT(*) AS "contacts"
      FROM (
        SELECT person_id FROM contact_interaction_text
        WHERE organization_slug = ${organizationSlug}
        UNION ALL
        SELECT person_id FROM contact_interaction_robocall
        WHERE organization_slug = ${organizationSlug}
        UNION ALL
        SELECT person_id FROM contact_interaction_door_knock
        WHERE organization_slug = ${organizationSlug}
        UNION ALL
        SELECT person_id FROM contact_interaction_phone_banking
        WHERE organization_slug = ${organizationSlug}
      ) all_interactions
      GROUP BY person_id
      LIMIT ${limit + 1}
    `)
    if (rows.length > limit) {
      this.logger.warn(
        { organizationSlug, cap: limit },
        'contacts-made plane skipped: too many contacted people for one pack',
      )
      return null
    }
    return rows.map((row) => ({
      personId: row.personId,
      bucket: toBucket(Number(row.contacts)),
    }))
  }

  // Decision table (selection S subseteq {0,1,2,3,4,5}):
  //  - S excludes 0            -> in = union of the selected buckets' ids
  //    (the existing buildIdFilter path, AND-ed with everything else).
  //  - S = {0}                 -> notIn = everyone ever contacted (any
  //    bucket 1-5+). Enumerating "everyone NOT contacted" directly isn't
  //    tractable (could be the whole district); notIn expresses it without
  //    enumeration.
  //  - S = {0, ...non-zero}    -> the OR-of-id-sets override: contacted
  //    people are excluded UNLESS they're in one of the selected non-zero
  //    buckets. This can't collapse to a single in/notIn operator (bucket
  //    ids are a subset of contacted ids), so it reuses the people-api
  //    idOverrides composition with an absent base clause (people-api
  //    ENG-10839: buildVoterFiltersSql's contactsMadeIdOverrides step).
  async resolveContactsMade(
    organizationSlug: string,
    selected: Set<ContactsMadeBucket>,
  ): Promise<ContactsMadeResolution> {
    if (selected.size === 0) return { kind: 'none' }

    const nonZeroBuckets = NON_ZERO_BUCKETS.filter((bucket) =>
      selected.has(bucket),
    )
    const includesZero = selected.has(0)

    if (!includesZero) {
      const ids = await this.personIdsByContactCount(
        organizationSlug,
        nonZeroBuckets,
      )
      return this.finalizeInSet(organizationSlug, ids)
    }

    if (nonZeroBuckets.length === 0) {
      const contactedIds = await this.personIdsByContactCount(
        organizationSlug,
        NON_ZERO_BUCKETS,
      )
      return this.finalizeNotInSet(organizationSlug, contactedIds)
    }

    const [contactedIds, bucketIds] = await Promise.all([
      this.personIdsByContactCount(organizationSlug, NON_ZERO_BUCKETS),
      this.personIdsByContactCount(organizationSlug, nonZeroBuckets),
    ])
    this.assertUnderCap(organizationSlug, contactedIds.size, 'exclude')
    this.assertUnderCap(organizationSlug, bucketIds.size, 'include')
    return {
      kind: 'override',
      idOverrides: {
        ...(bucketIds.size ? { include: [...bucketIds] } : {}),
        ...(contactedIds.size ? { exclude: [...contactedIds] } : {}),
      },
    }
  }

  private finalizeInSet(
    organizationSlug: string,
    idSet: Set<string>,
  ): IdFilterResolution {
    if (idSet.size === 0) return { kind: 'empty' }
    this.assertUnderCap(organizationSlug, idSet.size, 'include')
    return { kind: 'filter', idFilter: { in: [...idSet] } }
  }

  private finalizeNotInSet(
    organizationSlug: string,
    idSet: Set<string>,
  ): IdFilterResolution {
    if (idSet.size === 0) return { kind: 'none' }
    this.assertUnderCap(organizationSlug, idSet.size, 'exclude')
    return { kind: 'filter', idFilter: { notIn: [...idSet] } }
  }

  private assertUnderCap(
    organizationSlug: string,
    size: number,
    side: 'include' | 'exclude',
  ): void {
    if (size <= MAX_RESOLVED_ID_SET_SIZE) return
    this.logger.warn(
      { organizationSlug, size, side, cap: MAX_RESOLVED_ID_SET_SIZE },
      'contacts-made filter resolved too many people',
    )
    throw new BadRequestException(
      'This filter resolves too many people to apply directly — narrow ' +
        'the contacts-made selection.',
    )
  }
}
