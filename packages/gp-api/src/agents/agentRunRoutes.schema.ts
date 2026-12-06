import { createZodDto } from 'nestjs-zod'
import { z } from 'zod'

// A run's input. The agent validates it against its own Zod input schema, and
// it names its organization: that organization is the one the caller must
// belong to.
export const AgentRunInputSchema = z.record(z.string(), z.json())
export type AgentRunInput = z.infer<typeof AgentRunInputSchema>

export const StartAgentRunRequestSchema = z.object({
  input: AgentRunInputSchema,
})

export class StartAgentRunRequestDto extends createZodDto(
  StartAgentRunRequestSchema,
) {}

export const StartAgentRunResponseSchema = z.object({
  runId: z.string(),
})

export const AGENT_RUN_ROUTE_STATUSES = [
  'queued',
  'running',
  'completed',
  'failed',
  'superseded',
] as const

export type AgentRunRouteStatus = (typeof AGENT_RUN_ROUTE_STATUSES)[number]

export const AgentRunProgressResponseSchema = z.object({
  status: z.enum(AGENT_RUN_ROUTE_STATUSES),
  artifact: z.json(),
  error: z.string().nullable(),
})
