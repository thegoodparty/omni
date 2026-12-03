import { z } from 'zod'

export const rescheduleTaskBodySchema = z.object({
  date: z.iso.date(),
  source: z.enum(['campaign_plan', 'campaign_manager']).optional(),
})

export type RescheduleTaskBody = z.infer<typeof rescheduleTaskBodySchema>
