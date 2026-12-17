import {
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common'
import { OutreachCivicPanelBlock } from '@goodparty_org/contracts'
import { ManagedCivicPanelStatus } from '@/generated/prisma'
import { assertManagedPanelInvite } from '@/contacts/services/managedCivicPanel.service'
import { createPrismaBase, MODELS } from '@/prisma/util/prisma.util'
import {
  managedPanelInviteEditable,
  managedPanelInviteEditableUntil,
} from '../util/managedPanelCampaignRow.util'

// What the history and the drawer show on a panel's row in place of its
// own columns, which hold only the invite: the panel's state, its first
// send day, and the people its sent waves texted.
export type ManagedPanelRowView = {
  civicPanel: OutreachCivicPanelBlock
  scheduledLocalDate: string | null
  sentOn: string | null
  textCount: number | null
}

type ScopedRow = { id: number; managedCivicPanelId: string | null }

@Injectable()
export class OutreachManagedPanelRowService extends createPrismaBase(
  MODELS.Outreach,
) {
  async views(
    rows: ScopedRow[],
    now: Date = new Date(),
  ): Promise<Map<number, ManagedPanelRowView>> {
    const panelIds = rows.flatMap((row) =>
      row.managedCivicPanelId ? [row.managedCivicPanelId] : [],
    )
    if (panelIds.length === 0) return new Map()
    const panels = await this.client.managedCivicPanel.findMany({
      where: { id: { in: panelIds } },
      select: {
        id: true,
        status: true,
        firstSendDate: true,
        waves: {
          select: {
            sentAt: true,
            outreach: { select: { textCount: true, sentOn: true } },
          },
        },
      },
    })
    const byPanel = new Map(panels.map((panel) => [panel.id, panel]))
    const views = new Map<number, ManagedPanelRowView>()
    for (const row of rows) {
      const panel = row.managedCivicPanelId
        ? byPanel.get(row.managedCivicPanelId)
        : undefined
      if (!panel) continue
      const sent = panel.waves.filter((wave) => wave.sentAt !== null)
      const sentDays = sent.flatMap((wave) =>
        wave.outreach?.sentOn ? [wave.outreach.sentOn] : [],
      )
      views.set(row.id, {
        civicPanel: {
          status: panel.status,
          wavesSent: sent.length,
          firstSendDate: panel.firstSendDate,
          editable: managedPanelInviteEditable(
            {
              status: panel.status,
              firstSendDate: panel.firstSendDate,
              wavesDrawn: panel.waves.length,
            },
            now,
          ),
          editableUntil: managedPanelInviteEditableUntil(panel.firstSendDate),
        },
        scheduledLocalDate: panel.firstSendDate,
        sentOn: sentDays.sort()[0] ?? null,
        textCount:
          sent.length > 0
            ? sent.reduce(
                (sum, wave) => sum + (wave.outreach?.textCount ?? 0),
                0,
              )
            : null,
      })
    }
    return views
  }

  // The sends a panel's row stands for: one per wave that has one.
  async sendIds(managedCivicPanelId: string): Promise<number[]> {
    const sends = await this.model.findMany({
      where: { managedPanelWave: { enrollmentId: managedCivicPanelId } },
      select: { id: true },
    })
    return sends.map((send) => send.id)
  }

  // The official's edit of an approved invite, recorded on the panel rather
  // than approved again. Under the wave draw's own lock, so an edit and the
  // first draw cannot both land: whichever goes second sees the other.
  async editInvite(
    organizationSlug: string,
    outreachId: number,
    message: string,
    userId: number,
    now: Date = new Date(),
  ): Promise<void> {
    const row = await this.model.findFirst({
      where: { id: outreachId, organizationSlug, campaignId: null },
      select: { managedCivicPanelId: true },
    })
    const panelId = row?.managedCivicPanelId
    if (!panelId) throw new NotFoundException('Outreach not found')
    assertManagedPanelInvite(message)
    await this.client.$transaction(async (tx) => {
      const lockKey = `managed_civic_panel:${panelId}`
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${lockKey}))`
      const panel = await tx.managedCivicPanel.findUniqueOrThrow({
        where: { id: panelId },
        select: {
          status: true,
          firstSendDate: true,
          _count: { select: { waves: true } },
        },
      })
      const editable = managedPanelInviteEditable(
        {
          status: panel.status,
          firstSendDate: panel.firstSendDate,
          wavesDrawn: panel._count.waves,
        },
        now,
      )
      if (!editable) {
        throw new ConflictException(
          panel.status === ManagedCivicPanelStatus.building ||
            panel.status === ManagedCivicPanelStatus.paused
            ? 'Your invites are already going out, so the invite can no longer change.'
            : 'This civic panel is no longer sending invites.',
        )
      }
      await tx.managedCivicPanel.update({
        where: { id: panelId },
        data: {
          inviteMessage: message,
          editedAt: now,
          editedById: userId,
        },
      })
      await tx.outreach.update({
        where: { id: outreachId },
        data: { message },
      })
    })
  }
}
