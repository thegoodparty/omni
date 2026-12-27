import { HttpException, Injectable } from '@nestjs/common'
import { formatInTimeZone } from 'date-fns-tz'
import { MimeTypes } from 'http-constants-ts'
import { z } from 'zod'
import {
  OutreachHandoffApiStep,
  OutreachHandoffHandler,
  OutreachTextHandoff,
  Prisma,
} from '@/generated/prisma'
import { AnalyticsService } from '@/analytics/analytics.service'
import { OrganizationsService } from '@/organizations/services/organizations.service'
import { trackForOffice } from '@/priorities/util/priorityAnalytics.util'
import { createPrismaBase, MODELS } from '@/prisma/util/prisma.util'
import {
  ASSET_DOMAIN,
  VENDOR_CRONS_ENABLED,
} from '@/shared/util/appEnvironment.util'
import { getUserFullName } from '@/users/util/users.util'
import { S3Service } from '@/vendors/aws/services/s3.service'
import { resolveSendingNumber } from '@/vendors/scaleToWin/config/sendingNumbers.config'
import {
  expectedTextingHoursZone,
  resolveServeTemplateCampaignId,
  resolveTemplateCampaignId,
} from '@/vendors/scaleToWin/config/templates.config'
import { ScaleToWinCampaignStatus } from '@/vendors/scaleToWin/schemas/scaleToWinCampaign.schema'
import {
  S2W_CONTACT_CSV_UPLOAD_TYPE,
  S2W_MMS_IMAGE_CONTENT_TYPES,
  S2W_MMS_MEDIA_MAX_BYTES,
  S2W_MMS_MEDIA_UPLOAD_TYPE,
} from '@/vendors/scaleToWin/schemas/scaleToWinContacts.schema'
import { ScaleToWinCampaignService } from '@/vendors/scaleToWin/services/scaleToWinCampaign.service'
import { ScaleToWinContactsService } from '@/vendors/scaleToWin/services/scaleToWinContacts.service'
import { ScaleToWinApiError } from '@/vendors/scaleToWin/services/scaleToWinHttp.service'
import { EVENTS } from '@/vendors/segment/segment.types'
import { SlackService } from '@/vendors/slack/services/slack.service'
import {
  SlackChannel,
  SlackMessageType,
} from '@/vendors/slack/slackService.types'
import { recordManagedPanelHandoffApiSteps } from '../observability/managedPanelHandoff.metrics'
import { keyFromAssetUrl } from '../util/assetUrl.util'
import { resolveBucket } from '../util/outreachTextCsvLocation.util'
import { checkS2wLoadCounts } from '../util/s2wCountCheck.util'
import {
  S2W_SEND_KIND_SELECT,
  s2wCampaignName,
  s2wCsvFileName,
  s2wMediaFileName,
  s2wSendKind,
  usesPanelTemplate,
} from '../util/s2wSendKind.util'
import { OutreachSendDateService } from './outreachSendDate.service'
import { OutreachPanelRepliesService } from './outreachPanelReplies.service'

// Dev and prod only, as the overdue sweep: every preview stack runs its own
// copy of the schedule, and all of them at once would drive one vendor
// account.
const SWEEP_DEPLOY_ENVIRONMENTS = new Set(['dev', 'prod'])

const HTTP_FORBIDDEN = 403
const HTTP_TOO_MANY_REQUESTS = 429
const HTTP_SERVER_ERROR_MIN = 500
const HTTP_BAD_GATEWAY = 502
const HTTP_SERVICE_UNAVAILABLE = 503

const CAMPAIGN_NAME_MAX_LENGTH = 255
const FIRST_SEND_SEQ = 1
// Serve's only merge tag (contracts MergeTag.const.ts). Scale to Win scripts
// are Liquid, so any other `{{` or a `{%` would render as something else.
const SERVE_FIRST_NAME_TAG = '{{first_name}}'
const US_PHONE_NUMBER = /^\+1\d{10}$/

// loadSkips holds this between an interrupted load's one re-upload and the
// count check, which overwrites it with the per-reason skip counts.
const ReuploadMarkerSchema = z.object({ reuploads: z.number().int() })

// The initial send has begun, whether a person clicked Send or gp-api called
// send-full.
const SEND_BEGUN_STATUSES = new Set<ScaleToWinCampaignStatus>([
  'INITIAL_SEND_RUNNING',
  'INITIAL_SEND_COMPLETE',
])
// Archived, or a send being canceled, before the watch saw it begin.
const CANCELED_STATUSES = new Set<ScaleToWinCampaignStatus>([
  'ARCHIVED',
  'INITIAL_SEND_CANCELING',
])

export type ApiHandoffRow = OutreachTextHandoff

type StepHandler = (row: ApiHandoffRow) => Promise<void>

type StepData = Omit<
  Prisma.OutreachTextHandoffUpdateManyMutationInput,
  'apiStep' | 'needsHumanAt' | 'needsHumanReason'
>

export type StopDetail = {
  // Scale to Win's own error code; the reason itself when omitted.
  errorCode?: string
  // One line for the person who picks the row up. Never a phone number or
  // reply text.
  cause?: string
  adminUrl?: string
}

// Our own storage failed in a way the next run may not: marks it for
// isTransient, which a plain Error would not satisfy.
class StorageUnavailableError extends Error {}

// No response (a timeout, a dropped connection), a throttle or a server
// error may succeed on the next run, so the run fails and pg-boss retries.
const isTransient = (err: Error): boolean =>
  err instanceof StorageUnavailableError ||
  (err instanceof ScaleToWinApiError &&
    (err.vendorStatus === undefined ||
      err.vendorStatus === HTTP_TOO_MANY_REQUESTS ||
      err.vendorStatus >= HTTP_SERVER_ERROR_MIN))

// S3Service maps a throttle to 503 and a server fault to 502, and a dropped
// connection is no HttpException at all. Every other status (a 403, or a
// client fault it could not name) is ours to stop on.
const isTransientStorageError = (err: Error): boolean =>
  !(err instanceof HttpException) ||
  err.getStatus() === HTTP_BAD_GATEWAY ||
  err.getStatus() === HTTP_SERVICE_UNAVAILABLE

const asError = (caught: unknown): Error =>
  caught instanceof Error ? caught : new Error(String(caught))

type MediaStep = 'fetch' | 'presign' | 'upload'

// Set by the pending step's transition, so a later step without it is a
// bug, not a state to wait out.
const requireCampaignId = (row: ApiHandoffRow): string => {
  if (!row.apiCampaignId) {
    throw new Error(`Hand-off ${row.id} has no Scale to Win campaign id`)
  }
  return row.apiCampaignId
}

@Injectable()
export class S2wPanelWaveSweepService extends createPrismaBase(
  MODELS.OutreachTextHandoff,
) {
  constructor(
    private readonly slack: SlackService,
    private readonly analytics: AnalyticsService,
    private readonly organizations: OrganizationsService,
    private readonly s3: S3Service,
    private readonly campaigns: ScaleToWinCampaignService,
    private readonly contacts: ScaleToWinContactsService,
    private readonly panelReplies: OutreachPanelRepliesService,
    private readonly sendDates: OutreachSendDateService,
  ) {
    super()
  }

  // The s2wPanelWaveSweep schedule's worker, every 5 minutes. One step per
  // row per run, rows one at a time, so the whole account stays well under
  // Scale to Win's shared 60 requests a minute.
  async sweep(): Promise<void> {
    if (
      !SWEEP_DEPLOY_ENVIRONMENTS.has(process.env.OTEL_SERVICE_ENVIRONMENT ?? '')
    ) {
      return
    }
    // Dev reaches the S2W sandbox through LIVE_VENDORS while VENDOR_MODE
    // stays mock. A local process in live mode turns every vendor live, so
    // the sweep stays off there.
    if (!VENDOR_CRONS_ENABLED) return

    const rows = await this.model.findMany({
      where: {
        handler: OutreachHandoffHandler.api,
        apiStep: { not: OutreachHandoffApiStep.sent },
      },
      orderBy: [{ sendAt: Prisma.SortOrder.asc }, { id: Prisma.SortOrder.asc }],
    })
    // A deploy with no keys would stop every row on the missing-key error,
    // one Slack post each, so the whole run waits for the keys instead.
    if (rows.length > 0 && !this.campaigns.isConfigured) {
      this.logger.warn(
        { rows: rows.length },
        'Scale to Win sweep skipped: S2W_API_KEY_ID, S2W_API_KEY_SECRET ' +
          'or S2W_SUBACCOUNT_ID is unset',
      )
      await this.recordStepCounts()
      return
    }
    const retry: string[] = []
    for (const row of rows) {
      try {
        await (row.needsHumanAt ? this.watchNeedsHuman(row) : this.advance(row))
      } catch (err) {
        // The 60 a minute limit is shared by the whole account, so a throttle
        // ends the run. A 5xx or timeout may belong to this row alone, so the
        // rows behind it still move.
        if (
          err instanceof ScaleToWinApiError &&
          err.vendorStatus === HTTP_TOO_MANY_REQUESTS
        ) {
          throw err
        }
        this.logger.warn(
          { err, handoffId: row.id, outreachId: row.outreachId },
          'Scale to Win panel wave step left to the retry',
        )
        retry.push(row.id)
      }
    }

    await this.recordStepCounts()
    if (retry.length > 0) {
      throw new Error(
        `Scale to Win sweep left hand-offs to the retry: ${retry.join(', ')}`,
      )
    }
  }

  async advance(row: ApiHandoffRow): Promise<void> {
    try {
      await this.runStep(row)
    } catch (caught) {
      const err = caught instanceof Error ? caught : new Error(String(caught))
      if (isTransient(err)) throw err
      const code =
        err instanceof ScaleToWinApiError
          ? (err.code ?? String(err.vendorStatus))
          : 'error'
      this.logger.warn(
        { err, handoffId: row.id, outreachId: row.outreachId },
        'Scale to Win panel wave step failed',
      )
      await this.stop(row, `${row.apiStep}_${code}`, {
        errorCode: code,
        cause:
          err instanceof ScaleToWinApiError
            ? err.message
            : 'Unexpected error, see the gp-api logs',
      })
    }
  }

  /**
   * Moves a row one step, only if it is still at `from` and no person has it.
   * False means another run moved it first, so the caller does nothing more.
   */
  async transition(
    id: string,
    from: OutreachHandoffApiStep,
    to: OutreachHandoffApiStep,
    data: StepData = {},
  ): Promise<boolean> {
    const { count } = await this.model.updateMany({
      where: { id, apiStep: from, needsHumanAt: null },
      data: { ...data, apiStep: to },
    })
    return count === 1
  }

  /**
   * Hands a row to a person. Only the run whose write lands posts to Slack
   * and fires Wave Errored, so a row stopped twice is announced once. After
   * this the sweep only watches the row.
   */
  async stop(
    row: ApiHandoffRow,
    reason: string,
    { errorCode = reason, cause, adminUrl }: StopDetail = {},
  ): Promise<boolean> {
    // Read before the claim: a failed read after it would leave the row
    // stopped with no notice and no retry able to send one.
    const { official, wave, organizationSlug } = await this.readNotice(row)

    const { count } = await this.model.updateMany({
      where: { id: row.id, apiStep: row.apiStep, needsHumanAt: null },
      data: { needsHumanAt: new Date(), needsHumanReason: reason },
    })
    if (count === 0) return false

    this.logger.warn(
      {
        handoffId: row.id,
        outreachId: row.outreachId,
        step: row.apiStep,
        reason,
      },
      'Scale to Win panel wave stopped for a person',
    )

    try {
      await this.announceApiStop({
        official,
        outreachId: row.outreachId,
        wave,
        step: row.apiStep,
        reason,
        cause,
        adminUrl,
      })
    } catch (err) {
      this.logger.error(
        { err, handoffId: row.id },
        'Scale to Win stop notice failed',
      )
    }

    if (organizationSlug) {
      void trackForOffice(this.client, this.analytics, { organizationSlug }, [
        [
          EVENTS.Contacts.CivicPanelWaveErrored,
          { wave, handoff: 'api', step: row.apiStep, errorCode },
        ],
      ])
    }
    return true
  }

  // Each step moves its row only through transition(), stop() or, once
  // Scale to Win reports the send, recordSent(). Nothing calls start or
  // send-full: a started send can't be canceled through the API, so a shadow
  // row ends at checked and a person sends it in Scale to Win.

  // pending to created: copy the zone's template with the send's script and
  // sending number. A panel wave or its confirmation copies the panel
  // template, every other send the `{Serve}` one. A crash between the copy
  // and the write leaves a draft that texts no one; the next run copies
  // again, and the `#<outreachId>` in the name lets a person archive the
  // orphan.
  buildCampaign: StepHandler = async (row) => {
    const { outreach } = await this.model.findUniqueOrThrow({
      where: { id: row.id },
      select: {
        outreach: {
          select: {
            ...S2W_SEND_KIND_SELECT,
            message: true,
            imageUrl: true,
            organizationSlug: true,
            organization: {
              select: {
                owner: {
                  select: { firstName: true, lastName: true, name: true },
                },
              },
            },
          },
        },
      },
    })
    const kind = s2wSendKind(outreach)
    const templateId = (
      usesPanelTemplate(kind)
        ? resolveTemplateCampaignId
        : resolveServeTemplateCampaignId
    )(row.timeZone)
    if (!templateId) {
      await this.stop(row, 'no_template_for_zone', {
        cause: `No template campaign is configured for ${row.timeZone}`,
      })
      return
    }
    if (!row.recipientCsvKey || !row.recipientCount) {
      await this.stop(row, 'recipient_csv_missing', {
        cause: 'The hand-off has no recipient CSV or count',
      })
      return
    }
    if (!outreach.message) {
      await this.stop(row, 'message_missing', {
        cause: 'The outreach has no message to send',
      })
      return
    }
    const { organizationSlug } = outreach
    const district = organizationSlug
      ? await this.organizations.getDistrictForOrgSlug(organizationSlug)
      : null
    // Dev sets S2W_SENDING_NUMBER: the sandbox owns none of the prod numbers.
    const sendingPhoneNumber =
      process.env.S2W_SENDING_NUMBER ||
      resolveSendingNumber({
        organizationSlug: organizationSlug ?? '',
        state: district?.state ?? null,
      })
    const owner = outreach.organization?.owner
    const official = (owner && getUserFullName(owner)) || 'Unknown'
    const name = s2wCampaignName(kind, row.outreachId, row.sendSeq, official)

    // Never copy without the photo the official paid for. A fresh upload on
    // every run: an unused token is cheap, and a retry must not trust one a
    // crashed run left behind.
    let mediaUploadToken: string | undefined
    if (outreach.imageUrl) {
      const token = await this.uploadMedia(row, outreach.imageUrl)
      if (!token) return
      mediaUploadToken = token
    }

    const campaign = await this.campaigns.copy(templateId, {
      name: name.slice(0, CAMPAIGN_NAME_MAX_LENGTH),
      script: outreach.message,
      sendingPhoneNumber,
      mediaUploadToken,
    })
    const moved = await this.transition(
      row.id,
      OutreachHandoffApiStep.pending,
      OutreachHandoffApiStep.created,
      { apiCampaignId: campaign.id, sendingPhoneNumber },
    )
    if (!moved) {
      this.logger.warn(
        { handoffId: row.id, outreachId: row.outreachId },
        'Scale to Win copy made after another run moved the row; ' +
          'archive the orphan draft',
      )
    }
  }

  // created to loading: check the copy kept the zone's texting hours and the
  // exact script, then hand Scale to Win the recipient CSV.
  loadContacts: StepHandler = async (row) => {
    const campaignId = requireCampaignId(row)
    const { message, imageUrl } = await this.client.outreach.findUniqueOrThrow({
      where: { id: row.outreachId },
      select: { message: true, imageUrl: true },
    })
    const campaign = await this.campaigns.get(campaignId)
    const adminUrl = campaign.adminUrl ?? undefined

    const expectedZone = expectedTextingHoursZone(row.timeZone)
    if (!expectedZone || campaign.textingHoursTimezone !== expectedZone) {
      const actual = campaign.textingHoursTimezone ?? 'the subaccount default'
      await this.stop(row, 'hours_mismatch', {
        cause: `Texting hours are in ${actual}, expected ${expectedZone ?? row.timeZone}`,
        adminUrl,
      })
      return
    }
    const scripts = campaign.scriptVariants.map(({ script }) => script)
    if (!message || scripts.length !== 1 || scripts[0] !== message) {
      await this.stop(row, 'script_mismatch', {
        cause: 'The campaign script is not the approved message',
        adminUrl,
      })
      return
    }
    if (imageUrl && !campaign.scriptVariants[0]?.mediaUrl) {
      await this.stop(row, 'media_missing', {
        cause: 'The campaign copy carries no image',
        adminUrl,
      })
      return
    }
    if (
      message.replaceAll(SERVE_FIRST_NAME_TAG, '').includes('{{') ||
      message.includes('{%')
    ) {
      await this.stop(row, 'script_unsupported_tag', {
        cause: 'The message holds a Liquid tag other than {{first_name}}',
        adminUrl,
      })
      return
    }

    // A run that uploaded and then failed before its write left a job
    // behind (a second upload would 409 while it runs), so only a campaign
    // with no load yet gets the CSV.
    const job = await this.contacts.getLoadJob(campaignId)
    if (job.status === 'NOT_RUNNING' && !(await this.uploadCsv(row))) {
      await this.stop(row, 'recipient_csv_missing', {
        cause: 'The recipient CSV is not in S3',
        adminUrl,
      })
      return
    }
    await this.transition(
      row.id,
      OutreachHandoffApiStep.created,
      OutreachHandoffApiStep.loading,
    )
  }

  // loading to checked: wait out the load, check the counts exactly, try a
  // preview, then post "built".
  checkLoad: StepHandler = async (row) => {
    const campaignId = requireCampaignId(row)
    const job = await this.contacts.getLoadJob(campaignId)
    switch (job.status) {
      case 'NOT_RUNNING':
      case 'RUNNING':
        return
      case 'FAILED':
        await this.stop(row, 'load_failed', {
          cause: 'Scale to Win failed to load the contacts',
        })
        return
      case 'INTERRUPTED':
        return this.retryInterruptedLoad(row)
      case 'DONE':
        break
    }
    if (!job.result) {
      await this.stop(row, 'load_failed', {
        cause: 'Scale to Win finished the load with no counts',
      })
      return
    }
    const recipientCount = row.recipientCount ?? 0
    const check = checkS2wLoadCounts(job.result, recipientCount)
    const campaign = await this.campaigns.get(campaignId)
    const adminUrl = campaign.adminUrl ?? undefined
    if (!check.ok) {
      await this.stop(row, check.reason, {
        cause: `Loaded ${check.loadedCount} of ${recipientCount}`,
        adminUrl,
      })
      return
    }

    const preview = await this.sendPreview(campaignId)
    if (preview === 'failed') {
      await this.stop(row, 'preview_failed', {
        cause: 'Scale to Win reported errors sending the preview',
        adminUrl,
      })
      return
    }
    const moved = await this.transition(
      row.id,
      OutreachHandoffApiStep.loading,
      OutreachHandoffApiStep.checked,
      {
        loadedCount: check.loadedCount,
        loadSkips: check.skips,
        previewSentAt: preview,
      },
    )
    if (!moved) return
    try {
      await this.announceBuilt(row, {
        loadedCount: check.loadedCount,
        recipientCount,
        previewSent: preview !== null,
        adminUrl,
      })
    } catch (err) {
      this.logger.error(
        { err, handoffId: row.id },
        'Scale to Win built notice failed',
      )
    }
  }

  // Nothing starts an auto row yet, so a person sends every checked row by
  // hand and the sweep only watches for it.
  afterCheck: StepHandler = (row) => this.watchSend(row)

  checkStart: StepHandler = () => Promise.resolve()

  sendAtSlot: StepHandler = (row) => this.watchSend(row)

  // checked, ready or sending to sent: read the campaign until its initial
  // send begins. Only reads. A campaign still a draft, ready, scheduled by a
  // person in the UI, or evaluating a partial send is watched again next
  // run; one never sent (still short of `sent`) is flagged by the hand-off
  // overdue sweep.
  watchSend: StepHandler = async (row) => {
    const campaign = await this.campaigns.get(requireCampaignId(row))
    if (SEND_BEGUN_STATUSES.has(campaign.status)) {
      await this.recordSent(row)
      return
    }
    if (CANCELED_STATUSES.has(campaign.status)) {
      await this.stop(row, 'campaign_canceled', {
        cause: `The campaign is ${campaign.status} in Scale to Win`,
        adminUrl: campaign.adminUrl ?? undefined,
      })
    }
  }

  // A person owns a stopped row, so this may only read Scale to Win (to
  // record a send they finish by hand), never write to it. A campaign that
  // can't be read (a person deleted it) is left to them: the stop already
  // told them, and the row stays on the needs-human alarm.
  watchNeedsHuman: StepHandler = async (row) => {
    if (!row.apiCampaignId) return
    try {
      const campaign = await this.campaigns.get(row.apiCampaignId)
      if (SEND_BEGUN_STATUSES.has(campaign.status)) {
        await this.recordSent(row)
      }
    } catch (err) {
      if (!(err instanceof ScaleToWinApiError) || isTransient(err)) throw err
      this.logger.warn(
        { err, handoffId: row.id, outreachId: row.outreachId },
        'Scale to Win campaign of a stopped wave is unreadable',
      )
    }
  }

  // Any step to sent, a stopped row included: Scale to Win has sent it, so
  // the only guard is the step the read was made at. The one run that moves
  // the row does the rest. A panel wave dates its reply window and fires
  // Wave Sent; a crash between the two leaves the window to the wave job,
  // which dates a null window from the hand-off's sendAt, and to the replies
  // upload, which dates it from the export. A first send of any other kind
  // records the day it went out on the outreach in the same transaction as
  // `sentAt`: once a sender has recorded the send, nothing else may fill that
  // day in, and a recorded row is never visited again.
  private async recordSent(row: ApiHandoffRow): Promise<void> {
    const { outreach } = await this.model.findUniqueOrThrow({
      where: { id: row.id },
      select: { outreach: { select: S2W_SEND_KIND_SELECT } },
    })
    const kind = s2wSendKind(outreach)
    const recordsDay = kind !== 'panel_wave' && row.sendSeq === FIRST_SEND_SEQ
    const sentAt = new Date()
    const moved = await this.client.$transaction(async (tx) => {
      const { count } = await tx.outreachTextHandoff.updateMany({
        where: { id: row.id, apiStep: row.apiStep },
        data: { apiStep: OutreachHandoffApiStep.sent, sentAt },
      })
      if (count === 0) return false
      if (recordsDay) {
        await this.sendDates.recordFromSender(
          tx,
          row.outreachId,
          sentAt,
          row.timeZone,
        )
      }
      return true
    })
    if (!moved) return
    this.logger.info(
      {
        handoffId: row.id,
        outreachId: row.outreachId,
        step: row.apiStep,
        stopped: row.needsHumanAt !== null,
      },
      'Scale to Win panel wave sent',
    )
    if (kind === 'panel_wave') {
      await this.panelReplies.openAgentReplyWindow(row.outreachId, sentAt)
    }
  }

  // Scale to Win asks for a retry on an interrupted load. One re-upload; a
  // second interrupt goes to a person.
  private async retryInterruptedLoad(row: ApiHandoffRow): Promise<void> {
    if (ReuploadMarkerSchema.safeParse(row.loadSkips).success) {
      await this.stop(row, 'load_interrupted', {
        cause: 'The contact load was interrupted twice',
      })
      return
    }
    if (!(await this.uploadCsv(row))) {
      await this.stop(row, 'recipient_csv_missing', {
        cause: 'The recipient CSV is not in S3',
      })
      return
    }
    this.logger.warn(
      { handoffId: row.id, outreachId: row.outreachId },
      'Scale to Win contact load interrupted, uploaded the CSV again',
    )
    await this.transition(
      row.id,
      OutreachHandoffApiStep.loading,
      OutreachHandoffApiStep.loading,
      { loadSkips: { reuploads: 1 } },
    )
  }

  // Streams the send's image from our asset bucket into an MMS_MEDIA upload
  // and returns its token; null once the row is stopped `media_failed`. The
  // size and type checks run first, because Scale to Win checks the cap only
  // when the copy uses the media and a mismatched type fails that copy.
  // Transient failures rethrow so the run is retried.
  private async uploadMedia(
    row: ApiHandoffRow,
    imageUrl: string,
  ): Promise<string | null> {
    const fail = async (step: MediaStep, cause: string) => {
      await this.stop(row, 'media_failed', { cause: `${step}: ${cause}` })
      return null
    }
    // The Serve create takes `imageUrl` from the client, so it may name any
    // host, not only an object of ours.
    const key = keyFromAssetUrl(imageUrl)
    if (!key) return fail('fetch', 'The image is not on the asset domain')

    let object: Awaited<ReturnType<S3Service['getFileStreamWithLength']>>
    try {
      object = await this.s3.getFileStreamWithLength(ASSET_DOMAIN, key)
    } catch (caught) {
      const err = asError(caught)
      if (isTransientStorageError(err)) {
        throw new StorageUnavailableError(err.message, { cause: err })
      }
      return fail('fetch', 'The image could not be read from storage')
    }
    if (!object) return fail('fetch', 'The image is not in storage')

    try {
      const { contentType, contentLength } = object
      if (!contentType || !S2W_MMS_IMAGE_CONTENT_TYPES.includes(contentType)) {
        return await fail('fetch', 'The image is not a JPEG, PNG or GIF')
      }
      if (contentLength > S2W_MMS_MEDIA_MAX_BYTES) {
        return await fail('fetch', 'The image is over the 5 MB MMS limit')
      }

      let presigned: Awaited<
        ReturnType<ScaleToWinContactsService['presignedPut']>
      >
      try {
        presigned = await this.contacts.presignedPut({
          type: S2W_MMS_MEDIA_UPLOAD_TYPE,
          contentType,
          fileName: s2wMediaFileName(row.outreachId, row.sendSeq, contentType),
        })
      } catch (caught) {
        return await this.failMediaCall(row, 'presign', caught)
      }
      try {
        await this.contacts.putMedia({
          signedPutUrl: presigned.signedPutUrl,
          body: object.body,
          contentLength,
          contentType,
        })
      } catch (caught) {
        return await this.failMediaCall(row, 'upload', caught)
      }
      return presigned.token
    } finally {
      object.body.destroy()
    }
  }

  // Message only: a Scale to Win error never carries the presigned URL or
  // the token, but the cause goes to Slack, so it stays one line.
  private async failMediaCall(
    row: ApiHandoffRow,
    step: MediaStep,
    caught: unknown,
  ): Promise<null> {
    const err = asError(caught)
    if (isTransient(err)) throw err
    this.logger.warn(
      { err, handoffId: row.id, outreachId: row.outreachId },
      'Scale to Win media upload failed',
    )
    await this.stop(row, 'media_failed', {
      cause:
        err instanceof ScaleToWinApiError
          ? `${step}: ${err.message}`
          : `${step}: Unexpected error, see the gp-api logs`,
    })
    return null
  }

  // Streams the CSV from S3 straight into the presigned PUT; gp-api never
  // reads a row of it. False when the object is missing.
  private async uploadCsv(row: ApiHandoffRow): Promise<boolean> {
    const campaignId = requireCampaignId(row)
    if (!row.recipientCsvKey || !row.recipientCount) return false
    const object = await this.s3.getFileStreamWithLength(
      resolveBucket(),
      row.recipientCsvKey,
    )
    if (!object) return false
    const { outreach } = await this.model.findUniqueOrThrow({
      where: { id: row.id },
      select: { outreach: { select: S2W_SEND_KIND_SELECT } },
    })
    try {
      const { signedPutUrl, token } = await this.contacts.presignedPut({
        type: S2W_CONTACT_CSV_UPLOAD_TYPE,
        contentType: MimeTypes.IMAGE_CSV,
        fileName: s2wCsvFileName(
          s2wSendKind(outreach),
          row.outreachId,
          row.sendSeq,
        ),
      })
      await this.contacts.putCsv({
        signedPutUrl,
        body: object.body,
        contentLength: object.contentLength,
      })
      await this.contacts.csvUpload(campaignId, {
        uploadToken: token,
        estimatedRowCount: row.recipientCount,
      })
    } finally {
      object.body.destroy()
    }
    return true
  }

  // The preview's time; null when skipped (no preview phone configured, or
  // the key lacks the campaigns:send scope); 'failed' when Scale to Win
  // reported errors.
  private async sendPreview(
    campaignId: string,
  ): Promise<Date | null | 'failed'> {
    const phoneNumber = process.env.S2W_PREVIEW_PHONE
    if (!phoneNumber || !US_PHONE_NUMBER.test(phoneNumber)) {
      this.logger.warn(
        { campaignId },
        'Scale to Win preview skipped: S2W_PREVIEW_PHONE is unset or invalid',
      )
      return null
    }
    try {
      const { errors } = await this.campaigns.previewMessages(campaignId, {
        phoneNumber,
        sampleContactData: { first_name: 'Preview' },
      })
      return errors.length > 0 ? 'failed' : new Date()
    } catch (err) {
      if (
        err instanceof ScaleToWinApiError &&
        err.vendorStatus === HTTP_FORBIDDEN
      ) {
        this.logger.info(
          { campaignId },
          'Scale to Win preview skipped: the key lacks campaigns:send',
        )
        return null
      }
      throw err
    }
  }

  private async readNotice(row: ApiHandoffRow): Promise<{
    official: string
    wave: number | null
    organizationSlug: string | null
  }> {
    const { outreach } = await this.model.findUniqueOrThrow({
      where: { id: row.id },
      select: {
        outreach: {
          select: {
            organizationSlug: true,
            managedPanelWave: { select: { wave: true } },
            organization: {
              select: {
                owner: {
                  select: { firstName: true, lastName: true, name: true },
                },
              },
            },
          },
        },
      },
    })
    const owner = outreach.organization?.owner
    return {
      official: (owner && getUserFullName(owner)) || 'Unknown',
      wave: outreach.managedPanelWave?.wave ?? null,
      organizationSlug: outreach.organizationSlug,
    }
  }

  private runStep(row: ApiHandoffRow): Promise<void> {
    switch (row.apiStep) {
      case OutreachHandoffApiStep.pending:
        return this.buildCampaign(row)
      case OutreachHandoffApiStep.created:
        return this.loadContacts(row)
      case OutreachHandoffApiStep.loading:
        return this.checkLoad(row)
      case OutreachHandoffApiStep.checked:
        return this.afterCheck(row)
      case OutreachHandoffApiStep.starting:
        return this.checkStart(row)
      case OutreachHandoffApiStep.ready:
        return this.sendAtSlot(row)
      case OutreachHandoffApiStep.sending:
        return this.watchSend(row)
      case OutreachHandoffApiStep.sent:
      case null:
        return Promise.resolve()
    }
  }

  private async recordStepCounts(): Promise<void> {
    const groups = await this.model.groupBy({
      by: ['apiStep'],
      where: { handler: OutreachHandoffHandler.api },
      _count: { _all: true },
    })
    const counts: Record<OutreachHandoffApiStep, number> = {
      pending: 0,
      created: 0,
      loading: 0,
      checked: 0,
      starting: 0,
      ready: 0,
      sending: 0,
      sent: 0,
    }
    for (const { apiStep, _count } of groups) {
      if (apiStep) counts[apiStep] = _count._all
    }
    recordManagedPanelHandoffApiSteps(counts)
  }

  private async announceBuilt(
    row: ApiHandoffRow,
    built: {
      loadedCount: number
      recipientCount: number
      previewSent: boolean
      adminUrl?: string
    },
  ): Promise<void> {
    const { official, wave } = await this.readNotice(row)
    const sendTime = formatInTimeZone(
      row.sendAt,
      row.timeZone,
      'EEE MMM d, h:mm a zzz',
    )
    const lines = [
      `• Official: ${official}`,
      `• Outreach: ${row.outreachId}`,
      `• Wave: ${wave ?? 'n/a'}`,
      `• Send time: ${sendTime}`,
      `• Loaded: ${built.loadedCount} of ${built.recipientCount}`,
      `• Preview: ${built.previewSent ? 'sent' : 'skipped'}`,
      ...(built.adminUrl ? [`• Campaign: ${built.adminUrl}`] : []),
    ]
    // Nothing starts or sends a wave yet, so an auto row is sent by hand
    // too.
    await this.slack.message(
      {
        blocks: [
          {
            type: SlackMessageType.HEADER,
            text: {
              type: SlackMessageType.PLAIN_TEXT,
              text: 'Text wave built and checked',
              emoji: true,
            },
          },
          {
            type: SlackMessageType.SECTION,
            text: {
              type: SlackMessageType.MRKDWN,
              text:
                'gp-api built this wave through the Scale to Win API and ' +
                'its contact counts check out. Send it from Scale to Win ' +
                'at the send time.\n' +
                lines.join('\n'),
            },
          },
        ],
      },
      SlackChannel.botTevynApi,
    )
  }

  // A standalone post, not a thread reply: the hand-off post's `ts` is not
  // stored.
  private async announceApiStop(notice: {
    official: string
    outreachId: number
    wave: number | null
    step: OutreachHandoffApiStep | null
    reason: string
    cause?: string
    adminUrl?: string
  }): Promise<void> {
    const lines = [
      `• Official: ${notice.official}`,
      `• Outreach: ${notice.outreachId}`,
      `• Wave: ${notice.wave ?? 'n/a'}`,
      `• Step: ${notice.step ?? 'n/a'}`,
      `• Reason: ${notice.reason}`,
      ...(notice.cause ? [`• Cause: ${notice.cause}`] : []),
      ...(notice.adminUrl ? [`• Campaign: ${notice.adminUrl}`] : []),
    ]
    await this.slack.message(
      {
        blocks: [
          {
            type: SlackMessageType.HEADER,
            text: {
              type: SlackMessageType.PLAIN_TEXT,
              text: 'Text wave stopped, needs a person',
              emoji: true,
            },
          },
          {
            type: SlackMessageType.SECTION,
            text: {
              type: SlackMessageType.MRKDWN,
              text:
                'gp-api stopped building this wave through the Scale to ' +
                'Win API and will make no more changes to it. Check the ' +
                'campaign in Scale to Win, then finish it there or archive ' +
                'the draft.\n' +
                lines.join('\n'),
            },
          },
        ],
      },
      SlackChannel.botTevynApi,
    )
  }
}
