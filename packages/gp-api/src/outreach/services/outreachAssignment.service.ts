import {
  BadRequestException,
  Injectable,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common'
import type { OutreachAssignee, MyAssignment } from '@goodparty_org/contracts'
import { createPrismaBase, MODELS } from 'src/prisma/util/prisma.util'
import { OrganizationMembershipService } from '@/organizations/services/organizationMembership.service'
import { getUserFullName } from '../../users/util/users.util'
import {
  Outreach,
  OutreachAssignment,
  OrganizationRole,
  OutreachType,
  Prisma,
  User,
} from '../../generated/prisma'
import { OutreachSocialService } from './outreachSocial.service'

type OutreachAssignmentWithUsers = OutreachAssignment & {
  assignee: User
  assignedBy: User | null
}

// The two channels with a per-assignee interaction table to count against
// (ENG-11078/79) — every other outreachType has no such table, so its
// assignees carry a null loggedCount rather than a real 0.
const isNativeOutreachType = (outreachType: OutreachType): boolean =>
  outreachType === OutreachType.nativePhoneBanking ||
  outreachType === OutreachType.nativeDoorKnocking

@Injectable()
export class OutreachAssignmentService extends createPrismaBase(
  MODELS.OutreachAssignment,
) {
  constructor(
    private readonly outreachSocial: OutreachSocialService,
    private readonly membership: OrganizationMembershipService,
  ) {
    super()
  }

  // Refuses to attach an assignment to an outreach owned by a different
  // organization. Pre-org-scope Win rows have organizationSlug null on
  // Outreach, so the effective org resolves through the campaign join.
  // Takes the same optional `tx` as `assign` — reading through `this.client`
  // instead of a caller's open transaction would demand a second pool
  // connection per in-flight call, which can deadlock the pool under a
  // burst of concurrent accepts.
  private async resolveOutreachOrgSlug(
    outreachId: number,
    tx?: Prisma.TransactionClient,
  ): Promise<string | null> {
    const client = tx ?? this.client
    const outreach = await client.outreach.findUnique({
      where: { id: outreachId },
      include: { campaign: true },
    })
    if (!outreach) {
      throw new NotFoundException(`Outreach ${outreachId} not found`)
    }
    return (
      outreach.organizationSlug ?? outreach.campaign?.organizationSlug ?? null
    )
  }

  // Shared by the routes that only ever address an outreach through an org
  // header (list/unassign) — a mismatch reads as "not found" rather than
  // assign's "bad request", since these routes never accept an org slug in
  // the body to be wrong about.
  async assertOutreachInOrg(
    organizationSlug: string,
    outreachId: number,
  ): Promise<void> {
    const effectiveOrgSlug = await this.resolveOutreachOrgSlug(outreachId)
    if (effectiveOrgSlug !== organizationSlug) {
      throw new NotFoundException(`Outreach ${outreachId} not found`)
    }
  }

  async findOutreachTypeOrThrow(outreachId: number): Promise<OutreachType> {
    const outreach = await this.client.outreach.findUniqueOrThrow({
      where: { id: outreachId },
      select: { outreachType: true },
    })
    return outreach.outreachType
  }

  // `tx` (ENG-11049) lets a team-invite accept create the membership and
  // this assignment atomically — never nest a $transaction, so this thread's
  // caller owns the outer one, matching deleteAllForMember's convention.
  async assign(
    organizationSlug: string,
    outreachId: number,
    assigneeUserId: number,
    assignedByUserId: number,
    tx?: Prisma.TransactionClient,
  ): Promise<OutreachAssignment> {
    const effectiveOrgSlug = await this.resolveOutreachOrgSlug(outreachId, tx)
    if (effectiveOrgSlug !== organizationSlug) {
      throw new BadRequestException(
        `Outreach ${outreachId} does not belong to organization ${organizationSlug}`,
      )
    }
    // Upsert, not create: the same (outreachId, assigneeUserId) pair may be
    // assigned more than once and must collapse to one row. `update: {}`
    // deliberately leaves an existing row's assignedByUserId untouched.
    const client = tx ?? this.client
    return client.outreachAssignment.upsert({
      where: { outreachId_assigneeUserId: { outreachId, assigneeUserId } },
      create: {
        organizationSlug,
        outreachId,
        assigneeUserId,
        assignedByUserId,
      },
      update: {},
    })
  }

  // The controller-facing entry point for POST /outreach/:id/assignments.
  // Checks org membership FIRST via assertOutreachInOrg (404) rather than
  // leaning on assign()'s own guard — that one throws a BadRequestException
  // carrying the outreach id and org slug in its message, which would leak
  // that a cross-org id exists at all. assign()'s guard stays as its own
  // backstop for other callers (e.g. the accept-invite path, ENG-11049).
  // Then enforces the "assignee must already be an org member" business
  // rule (422, not a 400 — a non-member is a valid request pointed at the
  // wrong person, not a malformed one), and finally reads back the
  // persisted row for the response.
  async assignValidated(
    organizationSlug: string,
    outreachId: number,
    assigneeUserId: number,
    assignedByUserId: number,
  ): Promise<OutreachAssignee> {
    await this.assertOutreachInOrg(organizationSlug, outreachId)

    const resolved = await this.membership.resolveRole(
      organizationSlug,
      assigneeUserId,
    )
    // A resident is a membership row on somebody else's office, not a team
    // seat, so it is not an eligible assignee — the same 422 a non-member gets,
    // so a manager cannot use this route to learn who joined a panel. Residents
    // hold no seat and no assignment by design (organizations/AGENTS.md).
    if (!resolved || resolved.role === OrganizationRole.resident) {
      throw new UnprocessableEntityException(
        'Assignee is not a member of this organization',
      )
    }
    await this.assign(
      organizationSlug,
      outreachId,
      assigneeUserId,
      assignedByUserId,
    )
    const assignment = await this.model.findUniqueOrThrow({
      where: { outreachId_assigneeUserId: { outreachId, assigneeUserId } },
      include: { assignee: true, assignedBy: true },
    })
    // A fresh (or re-upserted) assignment never has a real count to run —
    // the ONLY caller-visible fact here is "native or not", so this never
    // queries an interaction table. 0, not null, for a native channel: the
    // detail routes treat 0 and "no such channel" differently.
    const outreachType = await this.findOutreachTypeOrThrow(outreachId)
    const loggedCount = isNativeOutreachType(outreachType) ? 0 : null
    return this.toAssigneeResponse(assignment, resolved.role, loggedCount)
  }

  async unassign(
    organizationSlug: string,
    outreachId: number,
    assigneeUserId: number,
  ): Promise<void> {
    await this.assertOutreachInOrg(organizationSlug, outreachId)
    await this.model.deleteMany({ where: { outreachId, assigneeUserId } })
  }

  async listForOutreach(
    organizationSlug: string,
    outreachId: number,
  ): Promise<OutreachAssignment[]> {
    await this.assertOutreachInOrg(organizationSlug, outreachId)
    return this.findMany({ where: { outreachId } })
  }

  private toAssigneeResponse(
    assignment: OutreachAssignmentWithUsers,
    role: OrganizationRole,
    loggedCount: number | null,
  ): OutreachAssignee {
    return {
      userId: assignment.assigneeUserId,
      name: getUserFullName(assignment.assignee) || null,
      role,
      createdAt: assignment.createdAt,
      assignedByUserId: assignment.assignedByUserId,
      assignedByName: assignment.assignedBy
        ? getUserFullName(assignment.assignedBy) || null
        : null,
      loggedCount,
    }
  }

  async listAssigneeDetails(
    organizationSlug: string,
    outreachId: number,
  ): Promise<OutreachAssignee[]> {
    await this.assertOutreachInOrg(organizationSlug, outreachId)
    const assignments = await this.model.findMany({
      where: { outreachId },
      include: { assignee: true, assignedBy: true },
    })
    if (!assignments.length) return []

    const [memberships, outreach] = await Promise.all([
      this.membership.model.findMany({
        where: {
          organizationSlug,
          userId: { in: assignments.map((a) => a.assigneeUserId) },
        },
      }),
      // assertOutreachInOrg already confirmed this row exists in this org —
      // re-fetched here (rather than threaded through) because it's the one
      // caller that needs the full row, not just the org slug.
      this.client.outreach.findUniqueOrThrow({ where: { id: outreachId } }),
    ])
    // Matches `assignValidated`: a resident row is not an assignable member, so
    // an assignment left behind by a role change must not list them either.
    // Filtering here rather than after the map matters: the fallback below
    // reads a userId missing from the map as the OWNER, so dropping a resident
    // from the map alone would relabel them as one.
    const residentUserIds = new Set(
      memberships
        .filter((m) => m.role === OrganizationRole.resident)
        .map((m) => m.userId),
    )
    const roleByUserId = new Map(
      memberships
        .filter((m) => m.role !== OrganizationRole.resident)
        .map((m) => [m.userId, m.role]),
    )
    const native = isNativeOutreachType(outreach.outreachType)
    const loggedCountByUserId = native
      ? await this.loggedCountsByAssignee(
          outreach,
          assignments.map((a) => a.assigneeUserId),
        )
      : new Map<number, number>()

    return assignments
      .filter((assignment) => !residentUserIds.has(assignment.assigneeUserId))
      .map((assignment) => {
        // A userId absent from memberships is the owner: the owner never gets
        // an OrganizationMembership row, and any non-owner member missing one
        // would already have had this row cascade-deleted on removal.
        const role =
          roleByUserId.get(assignment.assigneeUserId) ?? OrganizationRole.owner
        const loggedCount = native
          ? (loggedCountByUserId.get(assignment.assigneeUserId) ?? 0)
          : null
        return this.toAssigneeResponse(assignment, role, loggedCount)
      })
  }

  // Per-assignee logged-interaction count on one outreach envelope (ENG-11078).
  // Non-native types return an empty map WITHOUT touching an interaction
  // table — there is nothing to count for them (contracts null out the field).
  async loggedCountsByAssignee(
    outreach: Outreach,
    assigneeUserIds: number[],
  ): Promise<Map<number, number>> {
    if (
      outreach.outreachType === OutreachType.nativePhoneBanking &&
      outreach.phoneBankingListId !== null
    ) {
      return this.phoneBankingLoggedCounts(
        outreach.phoneBankingListId,
        assigneeUserIds,
      )
    }
    if (
      outreach.outreachType === OutreachType.nativeDoorKnocking &&
      outreach.doorKnockingTurfId !== null &&
      outreach.organizationSlug !== null
    ) {
      return this.doorKnockingLoggedCounts(
        outreach.doorKnockingTurfId,
        outreach.organizationSlug,
        assigneeUserIds,
      )
    }
    return new Map()
  }

  private async phoneBankingLoggedCounts(
    phoneBankingListId: number,
    assigneeUserIds: number[],
  ): Promise<Map<number, number>> {
    const groups = await this.client.contactInteractionPhoneBanking.groupBy({
      by: ['actorUserId'],
      where: {
        phoneBankingListId,
        actorUserId: { in: assigneeUserIds },
      },
      _count: { _all: true },
    })
    const counts = new Map<number, number>()
    for (const group of groups) {
      // `in: assigneeUserIds` already excludes a null actorUserId at the SQL
      // level (`IN (...)` never matches NULL) — this only narrows the type.
      if (group.actorUserId === null) continue
      counts.set(group.actorUserId, group._count._all)
    }
    return counts
  }

  private async doorKnockingLoggedCounts(
    doorKnockingTurfId: number,
    organizationSlug: string,
    assigneeUserIds: number[],
  ): Promise<Map<number, number>> {
    // Door-knock interactions carry no turf id — only personId + sourceId
    // (the phone's replay guid, never parsed). Reach the turf's audience
    // through its stops' targets instead.
    const targets = await this.client.doorKnockingStopTarget.findMany({
      where: { stop: { doorKnockingTurfId } },
      select: { personId: true },
    })
    if (!targets.length) return new Map()

    // groupBy(['actorUserId', 'personId']), not ['actorUserId'] with
    // `_count`: two interaction rows for the same person on this route (a
    // corrected outcome) must count once, not twice. Grouping on the pair
    // collapses to one row per distinct person an actor reached, so folding
    // the group ROWS per actor (not any row's _count) IS the distinct-person
    // count.
    const pairs = await this.client.contactInteractionDoorKnock.groupBy({
      by: ['actorUserId', 'personId'],
      where: {
        organizationSlug,
        personId: { in: targets.map((target) => target.personId) },
        actorUserId: { in: assigneeUserIds },
      },
    })
    const counts = new Map<number, number>()
    for (const pair of pairs) {
      if (pair.actorUserId === null) continue
      counts.set(pair.actorUserId, (counts.get(pair.actorUserId) ?? 0) + 1)
    }
    return counts
  }

  listMine(
    organizationSlug: string,
    userId: number,
  ): Promise<OutreachAssignment[]> {
    return this.findMany({
      where: { organizationSlug, assigneeUserId: userId },
    })
  }

  // GET /outreach/assignments/mine: joins each assignment back to its
  // envelope and, for the two native channels, hydrates the same
  // phoneBanking/doorKnocking progress block OutreachSocialService.findDetail
  // computes for the history drawer — reused rather than re-derived: one
  // aggregate, not two that can disagree.
  async listMineDetailed(
    organizationSlug: string,
    userId: number,
  ): Promise<MyAssignment[]> {
    const assignments = await this.listMine(organizationSlug, userId)
    if (!assignments.length) return []

    const outreachRows = await this.client.outreach.findMany({
      where: { id: { in: assignments.map((a) => a.outreachId) } },
    })
    const outreachById = new Map(outreachRows.map((o) => [o.id, o]))

    const rows = assignments
      .map((assignment) => ({
        assignment,
        // The FK is Cascade, so an assignment never outlives its outreach —
        // this only guards the Map's generic `| undefined`, not a real gap.
        outreach: outreachById.get(assignment.outreachId),
      }))
      .filter(
        (row): row is { assignment: OutreachAssignment; outreach: Outreach } =>
          row.outreach !== undefined,
      )

    return Promise.all(
      rows.map(({ assignment, outreach }) =>
        this.toMyAssignment(assignment, outreach),
      ),
    )
  }

  private async toMyAssignment(
    assignment: OutreachAssignment,
    outreach: Outreach,
  ): Promise<MyAssignment> {
    const phoneBanking =
      outreach.outreachType === OutreachType.nativePhoneBanking &&
      outreach.phoneBankingListId !== null
        ? await this.outreachSocial.computePhoneBankingDetail(
            outreach.phoneBankingListId,
          )
        : undefined
    // Same guard + scope as findDetail: the envelope's own org, never the
    // header's, and a legacy null-org row simply carries no block.
    const doorKnocking =
      outreach.outreachType === OutreachType.nativeDoorKnocking &&
      outreach.doorKnockingTurfId !== null &&
      outreach.organizationSlug !== null
        ? await this.outreachSocial.computeDoorKnockingDetail(
            outreach.doorKnockingTurfId,
            outreach.organizationSlug,
            outreach,
          )
        : undefined

    return {
      outreachId: outreach.id,
      outreachType: outreach.outreachType,
      name: outreach.name,
      status: outreach.status,
      assignedAt: assignment.createdAt,
      phoneBanking,
      doorKnocking,
    }
  }

  async existsFor(outreachId: number, userId: number): Promise<boolean> {
    const found = await this.model.findUnique({
      where: {
        outreachId_assigneeUserId: { outreachId, assigneeUserId: userId },
      },
    })
    return found !== null
  }

  // Volunteer notes-access predicate (ENG-11057): can this user reach
  // personId in this org through an assigned outreach envelope? Widens
  // existsFor from "assigned to this one outreach" to "assigned to any
  // outreach whose phone-banking list or door-knocking route carries this
  // person" — one nested query over outreachAssignment rather than a query
  // per candidate outreach.
  async existsForPerson(
    organizationSlug: string,
    personId: string,
    userId: number,
  ): Promise<boolean> {
    const found = await this.model.findFirst({
      where: {
        organizationSlug,
        assigneeUserId: userId,
        outreach: {
          OR: [
            {
              phoneBankingList: {
                entries: { some: { persons: { some: { personId } } } },
              },
            },
            {
              doorKnockingTurf: {
                stops: { some: { targets: { some: { personId } } } },
              },
            },
          ],
        },
      },
      select: { id: true },
    })
    return found !== null
  }

  async deleteAllForMember(
    organizationSlug: string,
    userId: number,
    tx?: Prisma.TransactionClient,
  ): Promise<void> {
    const client = tx ?? this.client
    await client.outreachAssignment.deleteMany({
      where: { organizationSlug, assigneeUserId: userId },
    })
  }
}
