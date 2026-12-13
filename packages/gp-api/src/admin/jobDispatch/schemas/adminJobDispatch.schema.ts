import { createZodDto } from 'nestjs-zod'
import { z } from 'zod'

export class DispatchJobDto extends createZodDto(
  z.object({
    // The payload as the console collected it. Its shape is the job's own
    // schema, which JobsService.send() checks on the way in.
    data: z.record(z.string(), z.json()),
  }),
) {}

export {
  DispatchableJobSchema,
  type DispatchableJob,
  DispatchableJobsSchema,
  type DispatchableJobs,
  DispatchJobResultSchema,
  type DispatchJobResult,
} from '@goodparty_org/contracts'
