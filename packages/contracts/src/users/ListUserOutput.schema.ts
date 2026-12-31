import { z } from 'zod'
import { ReadUserOutputSchema } from './ReadUserOutput.schema'
import { UserPlanSchema, UserTypeSchema } from './UserSegments'

// One row of GET /v1/users: the user plus the plan and user types the admin
// users list shows, worked out by the same rules as its filters.
export const ListUserOutputSchema = ReadUserOutputSchema.extend({
  plan: UserPlanSchema,
  userTypes: z.array(UserTypeSchema),
})

export type ListUserOutput = z.infer<typeof ListUserOutputSchema>
