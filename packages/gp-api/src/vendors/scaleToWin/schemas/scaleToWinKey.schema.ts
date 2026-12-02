import { z } from 'zod'

// The scopes the panel wave sweep needs. send-full and preview-messages need
// campaigns:send, which Scale to Win grants only on request.
export const S2W_REQUIRED_SCOPES = [
  'campaigns:read',
  'campaigns:write',
  'campaigns:send',
] as const

export const TestKeyResponseSchema = z.object({
  id: z.string().nullish(),
  scopes: z.array(z.string()),
})
export type TestKeyResponse = z.infer<typeof TestKeyResponseSchema>
