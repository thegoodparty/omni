import { z } from 'zod/v4'
import { SdkError } from '@/shared/gpApi'

// gp-api's nestjs-zod 400 body: { statusCode, message, errors: ZodIssue[] }
const apiErrorBodySchema = z.object({
  message: z.string().optional(),
  errors: z
    .array(
      z.object({
        path: z.array(z.union([z.string(), z.number()])),
        message: z.string(),
      })
    )
    .optional(),
})

export const isPreviewMissingPostRoute = (error: SdkError): boolean => {
  if (
    process.env.VERCEL_ENV !== 'preview' ||
    error.status !== 404 ||
    !error.response?.url ||
    error.response.redirected
  ) {
    return false
  }
  const path = new URL(error.response.url).pathname
  const body = apiErrorBodySchema.safeParse(error.body)
  return body.success && body.data.message === `Cannot POST ${path}`
}

export const extractApiErrorMessage = (
  error: unknown,
  fallback: string
): string => {
  if (!(error instanceof SdkError)) return fallback
  const parsed = apiErrorBodySchema.safeParse(error.body)
  if (!parsed.success) return fallback
  const { message, errors } = parsed.data
  const details = (errors ?? [])
    .map((issue) =>
      [issue.path.join('.'), issue.message].filter(Boolean).join(': ')
    )
    .join('; ')
  if (details) return message ? `${message}: ${details}` : details
  return message ?? fallback
}
