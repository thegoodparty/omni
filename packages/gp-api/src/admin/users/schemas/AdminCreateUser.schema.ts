import { createZodDto } from 'nestjs-zod'
import { WriteEmailSchema } from 'src/shared/schemas'
import { z } from 'zod'

export class AdminCreateUserSchema extends createZodDto(
  z
    .object({
      firstName: z.string(),
      lastName: z.string(),
      email: WriteEmailSchema,
    })
    .strict(),
) {}
