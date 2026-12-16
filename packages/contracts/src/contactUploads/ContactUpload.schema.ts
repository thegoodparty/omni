import { z } from 'zod'

export const SERVE_IMPORT_CONTACTS_FLAG = 'serve-import-contacts'

export const CONTACT_UPLOAD_MAX_ROWS = 100_000
export const CONTACT_UPLOAD_MAX_BYTES = 25 * 1024 * 1024
export const CONTACT_UPLOAD_NAME_MAX_LENGTH = 60

export const CONTACT_UPLOAD_FIELDS = [
  'firstName',
  'lastName',
  'email',
  'cellPhone',
  'landline',
  'addressLine',
  'city',
  'zip',
] as const
export type ContactUploadField = (typeof CONTACT_UPLOAD_FIELDS)[number]

export const ContactUploadColumnMappingSchema = z.object({
  firstName: z.string().min(1),
  lastName: z.string().min(1),
  email: z.string().min(1).nullable(),
  cellPhone: z.string().min(1).nullable(),
  landline: z.string().min(1).nullable(),
  addressLine: z.string().min(1).nullable(),
  city: z.string().min(1).nullable(),
  zip: z.string().min(1).nullable(),
})
export type ContactUploadColumnMapping = z.infer<
  typeof ContactUploadColumnMappingSchema
>

// The browser declares the file's size up front; the presigned PUT is signed
// for exactly that many bytes. Presign also creates the upload, waiting for
// the file.
export const PresignContactUploadFileSchema = z.object({
  byteSize: z.number().int().positive().max(CONTACT_UPLOAD_MAX_BYTES),
  fileName: z.string().trim().min(1).max(255),
  name: z.string().trim().min(1).max(CONTACT_UPLOAD_NAME_MAX_LENGTH),
  consentAffirmed: z.literal(true),
  columnMapping: ContactUploadColumnMappingSchema,
})
export type PresignContactUploadFile = z.infer<
  typeof PresignContactUploadFileSchema
>

export const PresignContactUploadFileResponseSchema = z.object({
  uploadId: z.string(),
  uploadUrl: z.string(),
  expiresAt: z.string(),
})
export type PresignContactUploadFileResponse = z.infer<
  typeof PresignContactUploadFileResponseSchema
>

export const ContactUploadStatusSchema = z.enum([
  'awaiting_file',
  'processing',
  'needs_input',
  'complete',
  'failed',
])
export type ContactUploadStatus = z.infer<typeof ContactUploadStatusSchema>

// file: the file cannot import, so a retry fails the same way. transient: the
// job did not start or finish, so a retry can succeed.
export const ContactUploadFailureKindSchema = z.enum(['file', 'transient'])
export type ContactUploadFailureKind = z.infer<
  typeof ContactUploadFailureKindSchema
>

export const ContactUploadMatchOutcomeSchema = z.enum([
  'pending',
  'matched',
  'new',
  'needs_input',
  'resolved',
  'skipped',
  'invalid',
])
export type ContactUploadMatchOutcome = z.infer<
  typeof ContactUploadMatchOutcomeSchema
>

export const ContactUploadSchema = z.object({
  id: z.string(),
  createdAt: z.string(),
  name: z.string(),
  fileName: z.string(),
  uploadedBy: z
    .object({ id: z.number(), name: z.string().nullable() })
    .nullable(),
  status: ContactUploadStatusSchema,
  columnMapping: ContactUploadColumnMappingSchema,
  // Null until the file has been read into rows.
  rowCount: z.number().nullable(),
  matchedCount: z.number(),
  newCount: z.number(),
  needsInputCount: z.number(),
  skippedCount: z.number(),
  invalidCount: z.number(),
  updatedCount: z.number(),
  unchangedCount: z.number(),
  completedAt: z.string().nullable(),
  failureReason: z.string().nullable(),
  failureKind: ContactUploadFailureKindSchema.nullable(),
  // While processing, the rows settled so far: the counts above stay 0 until
  // the job finishes. Null in every other status.
  progress: z.object({ added: z.number(), needsInput: z.number() }).nullable(),
})
export type ContactUpload = z.infer<typeof ContactUploadSchema>

export const ListContactUploadsResponseSchema = z.object({
  uploads: z.array(ContactUploadSchema),
})
export type ListContactUploadsResponse = z.infer<
  typeof ListContactUploadsResponseSchema
>

export const ContactUploadCandidateSchema = z.object({
  personId: z.string(),
  firstName: z.string().nullable(),
  lastName: z.string().nullable(),
  addressLine: z.string().nullable(),
  city: z.string().nullable(),
  zip: z.string().nullable(),
  age: z.number().nullable(),
})
export type ContactUploadCandidate = z.infer<
  typeof ContactUploadCandidateSchema
>

export const ContactUploadRowSchema = z.object({
  id: z.string(),
  rowIndex: z.number(),
  firstName: z.string().nullable(),
  lastName: z.string().nullable(),
  email: z.string().nullable(),
  cellPhone: z.string().nullable(),
  landline: z.string().nullable(),
  addressLine: z.string().nullable(),
  city: z.string().nullable(),
  zip: z.string().nullable(),
  outcome: ContactUploadMatchOutcomeSchema,
  personId: z.string().nullable(),
  isNewPerson: z.boolean(),
  changedFields: z.array(z.string()),
  // Filled only for rows that need input: the people the user can pick from.
  candidates: z.array(ContactUploadCandidateSchema),
  suggestedPersonId: z.string().nullable(),
})
export type ContactUploadRow = z.infer<typeof ContactUploadRowSchema>

export const ListContactUploadRowsQuerySchema = z.object({
  outcome: z
    .enum(['needs_input', 'processed', 'skipped', 'invalid'])
    .default('processed'),
  search: z.string().trim().max(200).optional(),
  // One row by id, so a link can open it on the upload's page.
  rowId: z.guid().optional(),
  // Processed rows only: true keeps rows on a person already in the voter
  // file, false keeps the people this org's imports created.
  inVoterFile: z
    .enum(['true', 'false'])
    .transform((value) => value === 'true')
    .optional(),
  cursor: z.coerce.number().int().min(0).optional(),
  take: z.coerce.number().int().min(1).max(100).default(50),
})
export type ListContactUploadRowsQuery = z.input<
  typeof ListContactUploadRowsQuerySchema
>

export const ListContactUploadRowsResponseSchema = z.object({
  rows: z.array(ContactUploadRowSchema),
  nextCursor: z.number().nullable(),
  total: z.number(),
})
export type ListContactUploadRowsResponse = z.infer<
  typeof ListContactUploadRowsResponseSchema
>

// z.guid(), not z.uuid(): L2 person ids are uuid-shaped hashes that do not
// carry an RFC version, which z.uuid() rejects.
export const SetContactUploadRowMatchSchema = z.union([
  z.object({ personId: z.guid() }),
  z.object({ newPerson: z.literal(true) }),
  z.object({ skip: z.literal(true) }),
])
export type SetContactUploadRowMatch = z.infer<
  typeof SetContactUploadRowMatchSchema
>

export const AcceptSuggestedMatchesResponseSchema = z.object({
  accepted: z.number(),
  upload: ContactUploadSchema,
})
export type AcceptSuggestedMatchesResponse = z.infer<
  typeof AcceptSuggestedMatchesResponseSchema
>

// Undo is offered once matching has stopped; a processing upload 409s.
export const CONTACT_UPLOAD_UNDOABLE_STATUSES = [
  'complete',
  'needs_input',
  'failed',
] as const satisfies readonly ContactUploadStatus[]

// What undoing an upload takes away before the user confirms: the people
// only it added, and whether any of them has notes or activity, which stay
// recorded against an id no people read returns any more.
export const ContactUploadUndoPreviewSchema = z.object({
  removedPeopleCount: z.number(),
  hasActivity: z.boolean(),
})
export type ContactUploadUndoPreview = z.infer<
  typeof ContactUploadUndoPreviewSchema
>

export const ContactFieldSourceSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('constituent_file') }),
  // Deliberately without an office slug. The membership row already carries
  // the office a resident belongs to, and a field-level office would leak one
  // office's affiliation onto a person another office can read.
  z.object({ kind: z.literal('resident_signup') }),
  z.object({
    kind: z.literal('upload'),
    uploadId: z.string(),
    uploadName: z.string(),
    uploadedAt: z.string(),
  }),
])
export type ContactFieldSource = z.infer<typeof ContactFieldSourceSchema>

// Where each contact detail on the person panel came from, plus the upload
// rows pointing at this person (for Change match).
export const ContactSourcesResponseSchema = z.object({
  fields: z.object({
    email: ContactFieldSourceSchema.nullable(),
    cellPhone: ContactFieldSourceSchema.nullable(),
    landline: ContactFieldSourceSchema.nullable(),
    address: ContactFieldSourceSchema.nullable(),
  }),
  uploadRows: z.array(
    z.object({
      rowId: z.string(),
      uploadId: z.string(),
      uploadName: z.string(),
      uploadedAt: z.string(),
    }),
  ),
  // Notes, statuses, interactions or outreach recorded against this person:
  // Change match does not carry them to the new person.
  hasActivity: z.boolean(),
})
export type ContactSourcesResponse = z.infer<
  typeof ContactSourcesResponseSchema
>
