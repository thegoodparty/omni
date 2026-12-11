import { z } from 'zod'

export const WebCitationSchema = z.object({
  url: z.httpUrl(),
  label: z.string().min(1),
})

export type WebCitation = z.infer<typeof WebCitationSchema>
