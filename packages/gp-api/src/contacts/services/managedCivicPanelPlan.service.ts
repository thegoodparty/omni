import { ConflictException, Injectable } from '@nestjs/common'
import {
  type ManagedCivicPanelPlan,
  type ManagedCivicPanelPlanResponse,
  type SaveManagedCivicPanelPlanInput,
} from '@goodparty_org/contracts'
import {
  ManagedCivicPanelStatus,
  Organization,
  type ManagedCivicPanelPlan as PlanRow,
} from '../../generated/prisma'
import { createPrismaBase, MODELS } from '@/prisma/util/prisma.util'
import { assertManagedPlanDateAllowed } from '@/outreach/services/outreachServeSmsCreate.service'
import {
  assertManagedPanelInvite,
  assertServeOrg,
} from './managedCivicPanel.service'

// The invite and first send day an official chose when that day is further
// out than a first send may be. Only kept: the approval is still
// ManagedCivicPanelService.approve, which deletes the plan. See the contacts
// docs, "A saved plan for a later start".
@Injectable()
export class ManagedCivicPanelPlanService extends createPrismaBase(
  MODELS.ManagedCivicPanelPlan,
) {
  async read(
    organization: Organization,
  ): Promise<ManagedCivicPanelPlanResponse> {
    assertServeOrg(organization)
    const row = await this.model.findUnique({
      where: { organizationSlug: organization.slug },
    })
    return { plan: row ? toPlan(row) : null }
  }

  async save(
    organization: Organization,
    input: SaveManagedCivicPanelPlanInput,
    userId: number,
  ): Promise<ManagedCivicPanelPlanResponse> {
    assertServeOrg(organization)
    assertManagedPanelInvite(input.inviteMessage)
    assertManagedPlanDateAllowed(input.firstSendDate)
    const panel = await this.client.managedCivicPanel.findUnique({
      where: { organizationSlug: organization.slug },
      select: { status: true },
    })
    if (panel && panel.status !== ManagedCivicPanelStatus.stopped) {
      throw new ConflictException('This office already has a civic panel')
    }
    const plan = {
      inviteMessage: input.inviteMessage,
      consentVersion: input.consentVersion,
      firstSendDate: new Date(`${input.firstSendDate}T00:00:00.000Z`),
      createdByUserId: userId,
    }
    const row = await this.model.upsert({
      where: { organizationSlug: organization.slug },
      create: { ...plan, organizationSlug: organization.slug },
      // A second save is a new plan with its own consent, so it is dated
      // from now, not from the plan it replaces.
      update: { ...plan, createdAt: new Date() },
    })
    return { plan: toPlan(row) }
  }

  async remove(organization: Organization): Promise<void> {
    assertServeOrg(organization)
    await this.model.deleteMany({
      where: { organizationSlug: organization.slug },
    })
  }
}

const toPlan = (row: PlanRow): ManagedCivicPanelPlan => ({
  inviteMessage: row.inviteMessage,
  consentVersion: row.consentVersion,
  firstSendDate: row.firstSendDate.toISOString().slice(0, 10),
  createdAt: row.createdAt,
})
