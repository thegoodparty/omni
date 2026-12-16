import { MimeTypes } from 'http-constants-ts'
import { z } from 'zod'
import { ScaleToWinJobSchema } from './scaleToWinCampaign.schema'

export const S2W_CONTACT_CSV_UPLOAD_TYPE = 'CONTACT_CSV'
export const S2W_PHONE_NUMBER_COLUMN = 'cellPhone'
export const S2W_MMS_MEDIA_UPLOAD_TYPE = 'MMS_MEDIA'
export const S2W_MAX_CSV_ROWS = 500_000
// The spec's cap on MMS media. Scale to Win checks it when the media is
// used, not at the PUT, so the caller enforces it.
export const S2W_MMS_MEDIA_MAX_BYTES = 5 * 1024 * 1024

// Scale to Win also accepts video/mp4 and text/vcard for MMS_MEDIA; Serve
// sends photos only.
export const S2W_MMS_IMAGE_CONTENT_TYPES: readonly string[] = [
  MimeTypes.IMAGE_JPEG,
  'image/jpg',
  MimeTypes.IMAGE_PNG,
  MimeTypes.IMAGE_GIF,
]

const PresignedPutFileNameSchema = z.string().min(1).max(255)

export const PresignedPutBodySchema = z.discriminatedUnion('type', [
  z.object({
    subaccountId: z.string(),
    type: z.literal(S2W_CONTACT_CSV_UPLOAD_TYPE),
    contentType: z.literal('text/csv'),
    fileName: PresignedPutFileNameSchema,
  }),
  z.object({
    subaccountId: z.string(),
    type: z.literal(S2W_MMS_MEDIA_UPLOAD_TYPE),
    contentType: z
      .string()
      .refine((value) => S2W_MMS_IMAGE_CONTENT_TYPES.includes(value), {
        message: `Must be one of ${S2W_MMS_IMAGE_CONTENT_TYPES.join(', ')}`,
      }),
    fileName: PresignedPutFileNameSchema,
  }),
])
export type PresignedPutBody = z.infer<typeof PresignedPutBodySchema>

export const PresignedPutResponseSchema = z.object({
  signedPutUrl: z.string().url(),
  token: z.string().min(1),
})
export type PresignedPutResponse = z.infer<typeof PresignedPutResponseSchema>

export const CsvUploadBodySchema = z.object({
  uploadToken: z.string().min(1),
  estimatedRowCount: z.number().int().min(1).max(S2W_MAX_CSV_ROWS),
  phoneNumberColumn: z.literal(S2W_PHONE_NUMBER_COLUMN),
  contactFieldMapping: z.record(z.string(), z.string().min(1)),
})
export type CsvUploadBody = z.infer<typeof CsvUploadBodySchema>

export const ScaleToWinLoadResultSchema = z.object({
  nContacts: z.number().int(),
  nInvalid: z.number().int(),
  nDuplicates: z.number().int(),
  nOptOuts: z.number().int(),
  nNotSubscribed: z.number().int(),
  nLandlines: z.number().int(),
  nFilteredOut: z.number().int(),
  importedFieldNames: z.array(z.string()).nullish(),
})
export type ScaleToWinLoadResult = z.infer<typeof ScaleToWinLoadResultSchema>

export const ScaleToWinLoadJobSchema = ScaleToWinJobSchema.extend({
  result: ScaleToWinLoadResultSchema.nullish(),
})
export type ScaleToWinLoadJob = z.infer<typeof ScaleToWinLoadJobSchema>
