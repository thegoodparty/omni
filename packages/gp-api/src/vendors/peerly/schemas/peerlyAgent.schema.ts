import { createZodDto } from 'nestjs-zod'
import { z } from 'zod'

// POST /1to1/agents. Peerly also echoes the name and email; only the id is
// read.
const createAgentResponseSchema = z.object({
  id: z.string().min(1),
})

export class CreateAgentResponseDto extends createZodDto(
  createAgentResponseSchema,
) {}
