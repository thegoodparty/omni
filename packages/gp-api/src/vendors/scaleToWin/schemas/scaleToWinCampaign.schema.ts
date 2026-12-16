import { z } from 'zod'

// Shapes follow Scale to Win's OpenAPI spec
// (https://shared.app-api.scaletowin.com/api/v1-docs). Response schemas
// require only the fields we read; the rest are nullish (vendors/README.md).

// The spec types status as a string and lists these values in its
// description. A new one fails the parse, so the row stops for a person
// rather than the sweep guessing what it means.
export const SCALE_TO_WIN_CAMPAIGN_STATUSES = [
  'DRAFT',
  'INITIAL_SEND_READY',
  'INITIAL_SEND_SCHEDULED',
  'INITIAL_SEND_RUNNING',
  'INITIAL_SEND_CANCELING',
  'INITIAL_SEND_COMPLETE',
  'ARCHIVED',
  'PARTIAL_SEND_EVALUATION_PENDING',
] as const

export const ScaleToWinCampaignStatusSchema = z.enum(
  SCALE_TO_WIN_CAMPAIGN_STATUSES,
)
export type ScaleToWinCampaignStatus = z.infer<
  typeof ScaleToWinCampaignStatusSchema
>

export const ScaleToWinJobStatusSchema = z.enum([
  'NOT_RUNNING',
  'RUNNING',
  'INTERRUPTED',
  'FAILED',
  'DONE',
])
export type ScaleToWinJobStatus = z.infer<typeof ScaleToWinJobStatusSchema>

// E.164, US only: every number we send from is a +1 number.
const UsPhoneNumberSchema = z.string().regex(/^\+1\d{10}$/)

export const ScaleToWinScriptVariantSchema = z.object({
  script: z.string(),
  mediaUrl: z.string().nullish(),
})

export const CopyCampaignBodySchema = z.object({
  name: z.string().min(3).max(255),
  contactFields: z
    .array(
      z
        .string()
        .min(1)
        .max(255)
        .regex(/^[a-zA-Z_][a-zA-Z0-9_]*$/),
    )
    .max(100),
  scriptVariants: z
    .array(
      z.object({
        script: z.string().min(1).max(5000),
        mediaUploadToken: z.string().min(1).optional(),
      }),
    )
    .min(1)
    .max(10),
  sendingPhoneNumber: UsPhoneNumberSchema,
})
export type CopyCampaignBody = z.infer<typeof CopyCampaignBodySchema>

// The texting-hours fields are null when the campaign doesn't override the
// subaccount default.
export const ScaleToWinCampaignSchema = z.object({
  id: z.string(),
  name: z.string().nullish(),
  status: ScaleToWinCampaignStatusSchema,
  scriptVariants: z.array(ScaleToWinScriptVariantSchema),
  textingHoursTimezone: z.string().nullish(),
  textingHoursStart: z.string().nullish(),
  textingHoursEnd: z.string().nullish(),
  startedAt: z.string().nullish(),
  contactCount: z.number().nullish(),
  sendingPhoneNumber: z.string().nullish(),
  adminUrl: z.string().nullish(),
})
export type ScaleToWinCampaign = z.infer<typeof ScaleToWinCampaignSchema>

// Optional in the spec, but required for a campaign not yet started, which
// is every campaign we preview.
export const PreviewMessagesBodySchema = z.object({
  phoneNumber: UsPhoneNumberSchema,
  sampleContactData: z.record(z.string(), z.string().max(1000)),
})
export type PreviewMessagesBody = z.infer<typeof PreviewMessagesBodySchema>

// `status` and `providerErrorCode` stay null until a delivery report arrives,
// which a POST response never carries.
export const PreviewMessagesResponseSchema = z.object({
  messages: z.array(
    z.object({
      status: z.string().nullish(),
      providerErrorCode: z.string().nullish(),
    }),
  ),
  errors: z.array(
    z.object({
      phoneNumber: z.string().nullish(),
      scriptVariantId: z.string().nullish(),
      error: z.string(),
    }),
  ),
})
export type PreviewMessagesResponse = z.infer<
  typeof PreviewMessagesResponseSchema
>

// `error` is set only on FAILED.
export const ScaleToWinJobSchema = z.object({
  status: ScaleToWinJobStatusSchema,
  error: z.string().nullish(),
})
export type ScaleToWinJob = z.infer<typeof ScaleToWinJobSchema>

// POST /start and POST csv-upload only kick a job off; the outcome is read
// from the matching GET.
export const JobStartedResponseSchema = z.object({
  status: z.literal('RUNNING'),
})
export type JobStartedResponse = z.infer<typeof JobStartedResponseSchema>
