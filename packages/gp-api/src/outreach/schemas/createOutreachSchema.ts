import { createZodDto } from 'nestjs-zod'
import { z } from 'zod'
import { P2P_SCRIPT_MAX_LENGTH } from '@goodparty_org/contracts'
import { OutreachStatus, OutreachType } from '../../generated/prisma'
import { isValid, parseISO } from 'date-fns'

export class CreateOutreachSchema extends createZodDto(
  z
    .object({
      campaignId: z.coerce.number().int().positive(),
      outreachType: z.nativeEnum(OutreachType),
      projectId: z.string().optional(),
      name: z.string().optional(),
      status: z
        .nativeEnum(OutreachStatus)
        .optional()
        .default(OutreachStatus.pending),
      error: z.string().optional(),
      audienceRequest: z.string().optional(),
      // Multipart encoding rewrites lone LF to CRLF in field values, so the
      // wire length exceeds what the client counted; normalize before the
      // P2P length check below.
      script: z
        .string()
        .transform((s) => s.replace(/\r\n/g, '\n'))
        .optional(),
      message: z.string().optional(),
      aiDraft: z
        .string()
        .transform((s) => s.replace(/\r\n/g, '\n'))
        .pipe(z.string().max(P2P_SCRIPT_MAX_LENGTH))
        .optional(),
      date: z.string().datetime({ offset: true }).optional(),
      // The candidate's chosen wall-clock send time, applied in each
      // contact's LOCAL timezone when approve books Peerly's window. Capped
      // at 20:00 so the start never collapses the fixed 21:00 window end.
      scheduledLocalTime: z
        .string()
        .regex(/^\d{2}:[0-5]\d$/, 'scheduledLocalTime must be HH:mm')
        .refine(
          (time) => time >= '09:00' && time <= '20:00',
          'scheduledLocalTime must be between 09:00 and 20:00',
        )
        .optional(),
      imageUrl: z.string().url().optional(),
      voterFileFilterId: z.coerce.number().int().positive().optional(),
      phoneListId: z.coerce.number().int().positive().optional(),
      draftOutreachId: z.coerce.number().int().positive().optional(),
      // The paid draft a new text send was built from, deleted once the send
      // is booked. A resume converts its draft instead, so never both.
      sourceDraftOutreachId: z.coerce.number().int().positive().optional(),
      priorityId: z.string().min(1).optional(),
      // The chat card this text was started from, derived by the card and
      // never written by the model.
      proposalKey: z.string().uuid().optional(),
      // P2P-specific fields
      didState: z
        .string()
        .regex(
          /^([A-Z]{2}|USA)$/,
          'didState must be a 2-letter US state code or "USA"',
        )
        .optional(),
      didNpaSubset: z
        .array(z.string().regex(/^\d{3}$/, 'Each area code must be 3 digits'))
        .max(50, 'didNpaSubset cannot exceed 50 area codes')
        .optional(),
      title: z.string().optional(),
      campaignPlanDueDate: z
        .string()
        .regex(/^\d{4}-\d{2}-\d{2}$/, 'campaignPlanDueDate must be YYYY-MM-DD')
        .refine(
          (s) => isValid(parseISO(s)),
          'campaignPlanDueDate must be a valid calendar date',
        )
        .optional(),
      // The campaign-plan task the flow was opened from. Stored on the row so
      // the task list can mark that task done once the text is scheduled.
      trackerTaskId: z.string().min(1).optional(),
      // Metadata for the CAS Slack message, persisted so a payment-webhook
      // finalize can rebuild the notification after the request is gone.
      textCount: z.coerce.number().int().nonnegative().optional(),
      billableTextCount: z.coerce.number().int().nonnegative().optional(),
      // z.coerce.boolean() treats the multipart string 'false' as true, so
      // string values need an explicit transform.
      draft: z
        .union([
          z.boolean(),
          z.enum(['true', 'false']).transform((v) => v === 'true'),
        ])
        .optional(),
    })
    .strict()
    .superRefine((data, ctx) => {
      // Win SMS hold pay-before-build: under the managed flag
      // (`win_sms_hold_billing`, per-user) a p2p draft may be created before
      // its phone-list build finishes, so phoneListId is not required here —
      // R1's build-ready edge stamps it later. The flag is per-user and this
      // DTO has no request context to evaluate it against, so the schema
      // never enforces this requirement; OutreachService.create (which has
      // the user) is the single enforcement point and 400s the same way when
      // the flag is off for this caller.
      if (data.outreachType === OutreachType.p2p && !data.script) {
        ctx.addIssue({
          path: ['script'],
          code: z.ZodIssueCode.custom,
          message: 'Script is required for P2P outreach',
        })
      }
      if (
        data.outreachType === OutreachType.p2p &&
        data.script &&
        data.script.length > P2P_SCRIPT_MAX_LENGTH
      ) {
        ctx.addIssue({
          path: ['script'],
          code: z.ZodIssueCode.custom,
          message:
            `Script cannot exceed ${P2P_SCRIPT_MAX_LENGTH} characters ` +
            'for P2P outreach',
        })
      }
      if (
        data.sourceDraftOutreachId !== undefined &&
        (data.outreachType !== OutreachType.p2p ||
          data.draft !== true ||
          data.draftOutreachId)
      ) {
        ctx.addIssue({
          path: ['sourceDraftOutreachId'],
          code: z.ZodIssueCode.custom,
          message:
            'sourceDraftOutreachId is only accepted on a new P2P draft, ' +
            'not a resume',
        })
      }
      if (data.draft && data.outreachType !== OutreachType.p2p) {
        ctx.addIssue({
          path: ['draft'],
          code: z.ZodIssueCode.custom,
          message: 'Draft creation is only supported for P2P outreach',
        })
      }
      // P2P is draft-first end to end: a row is written unpaid and only
      // handed to Peerly once the purchase settles. A create that is
      // neither a new draft nor a resume has no purchase behind it, so it
      // is refused here rather than reaching the service.
      if (
        data.outreachType === OutreachType.p2p &&
        data.draft !== true &&
        !data.draftOutreachId
      ) {
        ctx.addIssue({
          path: ['draft'],
          code: z.ZodIssueCode.custom,
          message:
            'P2P outreach must be created with draft: true, or resumed ' +
            'with draftOutreachId',
        })
      }
      // A resume converts a saved draft that was built without the card, so
      // only a fresh text draft can be the card's send.
      if (
        data.proposalKey !== undefined &&
        (data.outreachType !== OutreachType.p2p || data.draftOutreachId)
      ) {
        ctx.addIssue({
          path: ['proposalKey'],
          code: z.ZodIssueCode.custom,
          message:
            'proposalKey is only accepted on a new P2P draft, not a resume',
        })
      }
      if (data.status === OutreachStatus.pending_payment) {
        ctx.addIssue({
          path: ['status'],
          code: z.ZodIssueCode.custom,
          message: 'pending_payment is set by the draft flow, not the client',
        })
      }
      if (data.status === OutreachStatus.draft) {
        ctx.addIssue({
          path: ['status'],
          code: z.ZodIssueCode.custom,
          message: 'draft is set by POST /outreach/drafts, not the client',
        })
      }
      if (data.outreachType === OutreachType.nativeDoorKnocking) {
        ctx.addIssue({
          path: ['outreachType'],
          code: z.ZodIssueCode.custom,
          message:
            'nativeDoorKnocking outreach is created only by the knock ' +
            'transaction, not the client',
        })
      }
      if (data.outreachType === OutreachType.email) {
        ctx.addIssue({
          path: ['outreachType'],
          code: z.ZodIssueCode.custom,
          message:
            'email outreach is created only through /outreach/email, not ' +
            'the generic create',
        })
      }
      if (data.outreachType === OutreachType.nativePhoneBanking) {
        ctx.addIssue({
          path: ['outreachType'],
          code: z.ZodIssueCode.custom,
          message:
            'nativePhoneBanking outreach is created only by the phone ' +
            'banking freeze transaction, not the client',
        })
      }
    }),
) {}
