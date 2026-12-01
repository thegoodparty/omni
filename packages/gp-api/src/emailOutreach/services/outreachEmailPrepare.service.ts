import { Injectable } from '@nestjs/common'
import { JobsService } from '@/jobs/jobs.service'
import { createPrismaBase, MODELS } from '@/prisma/util/prisma.util'
import { OutreachHoldState, OutreachStatus } from '../../generated/prisma'
import { renderOutreachEmail } from '../util/renderOutreachEmail.util'
import { OutreachEmailAudienceService } from './outreachEmailAudience.service'
import { OutreachEmailProfileService } from './outreachEmailProfile.service'
import { SesService, sesTemplateNameFor, sesTenantNameFor } from './ses.service'

const PREPARE_TRANSACTION_TIMEOUT_MS = 60_000

@Injectable()
export class OutreachEmailPrepareService extends createPrismaBase(
  MODELS.OutreachEmail,
) {
  constructor(
    private readonly ses: SesService,
    private readonly audiences: OutreachEmailAudienceService,
    private readonly jobs: JobsService,
    private readonly profiles: OutreachEmailProfileService,
  ) {
    super()
  }

  // The emailSendPrepare step, run once a due send's hold is held: write the
  // audience onto the send (over as many deliveries as it takes), make sure
  // the organization's tenant exists, build the SES template, and trim the
  // recipients to the frozen cap. Every SES call tolerates "already exists",
  // the audience resumes from its cursor and the database half commits
  // once, so a retry is safe. On shutdown (signal) a delivery stops between
  // pages and throws, and the retry resumes from the cursor.
  async prepare(outreachEmailId: number, signal?: AbortSignal): Promise<void> {
    const row = await this.model.findUnique({
      where: { id: outreachEmailId },
      include: {
        outreach: {
          select: {
            status: true,
            organizationSlug: true,
            campaignId: true,
            voterFileFilterId: true,
            date: true,
          },
        },
        sender: true,
      },
    })
    if (!row) {
      this.logger.warn({ outreachEmailId }, 'Prepare for a missing email send')
      return
    }
    if (
      row.preparedAt ||
      row.stoppingAt ||
      row.outreach.status !== OutreachStatus.in_progress
    ) {
      return
    }
    // The due sweep started this send on a held hold; if that changed before
    // prepare ran (a release, a capture by the expiry guard), it never sends.
    const hold = await this.client.outreachPaymentHold.findUnique({
      where: { outreachId: row.outreachId },
      select: { state: true },
    })
    if (hold?.state !== OutreachHoldState.held) {
      await this.client.outreach.updateMany({
        where: { id: row.outreachId, status: OutreachStatus.in_progress },
        data: {
          status: OutreachStatus.failed,
          error: `payment hold ${hold?.state ?? 'missing'}`,
        },
      })
      this.logger.warn(
        { outreachEmailId, holdState: hold?.state },
        'Email send failed at prepare: its hold is not held',
      )
      return
    }
    if (row.recipientCap === null) {
      throw new Error(`Email send ${outreachEmailId} has no recipient cap`)
    }
    if (!row.outreach.organizationSlug) {
      throw new Error(`Email send ${outreachEmailId} has no organization`)
    }

    const suppressionSlugs = await this.suppressionSlugsFor(
      row.outreach.organizationSlug,
      row.outreach.campaignId,
    )
    if (!row.audienceResolvedAt) {
      const outcome = await this.audiences.resolve(
        {
          id: row.id,
          senderId: row.senderId,
          recipientCap: row.recipientCap,
          audienceCursor: row.audienceCursor,
          organizationSlug: row.outreach.organizationSlug,
          voterFileFilterId: row.outreach.voterFileFilterId,
        },
        suppressionSlugs,
        signal,
      )
      if (outcome === 'moved') return
      if (signal?.aborted) {
        throw new Error(`Prepare of email send ${outreachEmailId} stopped`)
      }
      if (outcome === 'more') {
        await this.continueResolve(row.id, row.outreachId)
        return
      }
    }

    const tenantName =
      row.sender.sesTenantName ?? sesTenantNameFor(row.sender.organizationSlug)
    if (!row.sender.sesTenantName) {
      await this.ses.ensureTenant(tenantName)
      await this.client.outreachEmailSender.updateMany({
        where: { id: row.senderId, sesTenantName: null },
        data: { sesTenantName: tenantName },
      })
    }

    const templateName = sesTemplateNameFor(row.id)
    await this.ses.createTemplate(
      tenantName,
      templateName,
      await renderOutreachEmail(
        row,
        row.sender.displayName,
        row.outreach.date ?? new Date(),
        this.profiles,
        row.sender.organizationSlug,
        { requireResolved: true },
      ),
    )

    const cap = row.recipientCap
    await this.client.$transaction(
      async (tx) => {
        const locked = await tx.$queryRaw<{ prepared_at: Date | null }[]>`
          SELECT prepared_at FROM outreach_email
          WHERE id = ${row.id} FOR UPDATE
        `
        if (locked[0]?.prepared_at) return
        await tx.$executeRaw`
          DELETE FROM outreach_email_recipient r
          WHERE r.outreach_email_id = ${row.id}
            AND EXISTS (
              SELECT 1 FROM outreach_email_suppression s
              WHERE s.email = r.email
                AND s.organization_slug = ANY(${suppressionSlugs})
                AND s.revoked_at IS NULL
            )
        `
        // An address that hard bounced or complained on any sender's send
        // is never emailed again: another bounce counts toward the
        // auto-pause and is charged for. OFFSET 0 keeps the lookup one
        // index probe per recipient, as in the audience's countFresh.
        await tx.$executeRaw`
          DELETE FROM outreach_email_recipient r
          WHERE r.outreach_email_id = ${row.id}
            AND EXISTS (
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
        // Never emailed by this sender first, then the longest ago, then
        // the order the audience was written (voter-file id order).
        await tx.$executeRaw`
          DELETE FROM outreach_email_recipient
          WHERE outreach_email_id = ${row.id}
            AND id NOT IN (
              SELECT r.id FROM outreach_email_recipient r
              LEFT JOIN LATERAL (
                SELECT MAX(p.sent_at) AS last_sent_at
                FROM outreach_email_recipient p
                WHERE p.sender_id = r.sender_id
                  AND p.email = r.email
                  AND p.sent_at IS NOT NULL
              ) history ON true
              WHERE r.outreach_email_id = ${row.id}
              ORDER BY history.last_sent_at ASC NULLS FIRST, r.id ASC
              LIMIT ${cap}
            )
        `
        await tx.outreachEmail.update({
          where: { id: row.id },
          data: { preparedAt: new Date(), sesTemplateName: templateName },
        })
      },
      { timeout: PREPARE_TRANSACTION_TIMEOUT_MS },
    )
  }

  // The next delivery resumes from the saved cursor, in the send's group,
  // so it starts once this one has finished. Touching the send keeps the
  // stalled-prepare sweep from starting a second chain.
  private async continueResolve(
    outreachEmailId: number,
    outreachId: number,
  ): Promise<void> {
    await this.client.$transaction(async (tx) => {
      await tx.outreach.update({
        where: { id: outreachId },
        data: { updatedAt: new Date() },
      })
      await this.jobs.send(
        'emailSendPrepare',
        { outreachEmailId },
        { group: String(outreachEmailId), tx },
      )
    })
  }

  // An office's sends also honor the unsubscribes of the campaign it came
  // from.
  async suppressionSlugsFor(
    organizationSlug: string | null,
    campaignId: number | null,
  ): Promise<string[]> {
    if (!organizationSlug) return []
    if (campaignId !== null) return [organizationSlug]
    const office = await this.client.electedOffice.findUnique({
      where: { organizationSlug },
      select: { campaign: { select: { organizationSlug: true } } },
    })
    return office?.campaign?.organizationSlug
      ? [organizationSlug, office.campaign.organizationSlug]
      : [organizationSlug]
  }
}
