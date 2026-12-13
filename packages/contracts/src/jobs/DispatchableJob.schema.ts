import { z } from 'zod'

// A job staff can run by hand from gp-admin (gp-api src/jobs/AGENTS.md
// § Dispatchable jobs). `inputSchema` is the job's own payload schema as JSON
// Schema, so the console renders the form from the declaration instead of
// keeping a second copy of it.
export const DispatchableJobSchema = z.object({
  name: z.string(),
  inputSchema: z.record(z.string(), z.json()),
})

export type DispatchableJob = z.infer<typeof DispatchableJobSchema>

export const DispatchableJobsSchema = z.array(DispatchableJobSchema)

export type DispatchableJobs = z.infer<typeof DispatchableJobsSchema>

export const DispatchJobResultSchema = z.object({
  jobId: z.string(),
})

export type DispatchJobResult = z.infer<typeof DispatchJobResultSchema>
