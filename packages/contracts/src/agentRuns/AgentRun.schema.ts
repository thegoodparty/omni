import { z } from 'zod'
import { zCoerceDate } from '../shared/Date.schema'
import { PaginationOptionsSchema } from '../shared/Pagination.schema'

export const EXPERIMENT_RUN_STATUS_VALUES = [
  'QUEUED',
  'RUNNING',
  'AWAITING_RESUME',
  'COMPLETED',
  'FAILED',
  'SUPERSEDED',
] as const

export const ExperimentRunStatusSchema = z.enum(EXPERIMENT_RUN_STATUS_VALUES)
export type ExperimentRunStatus = z.infer<typeof ExperimentRunStatusSchema>

// Candidate identity surfaced on a run, read from the run's params JSON.
// Only compliance_setup params carry it; null for every other experiment type.
export const AgentRunCandidateSummarySchema = z.object({
  firstName: z.string(),
  lastName: z.string(),
  campaignId: z.number().nullable(),
})

export type AgentRunCandidateSummary = z.infer<
  typeof AgentRunCandidateSummarySchema
>

export const AgentRunListItemSchema = z.object({
  runId: z.string(),
  experimentType: z.string(),
  status: ExperimentRunStatusSchema,
  organizationSlug: z.string(),
  candidate: AgentRunCandidateSummarySchema.nullable(),
  durationSeconds: z.number().nullable(),
  costUsd: z.number().nullable(),
  createdAt: zCoerceDate(),
  stage: z.string().nullable(),
  dataQuality: z.string().nullable(),
  resumeScheduledFor: zCoerceDate().nullable(),
  resumeAttempts: z.number(),
})

export type AgentRunListItem = z.infer<typeof AgentRunListItemSchema>

export const AgentRunsListQuerySchema = PaginationOptionsSchema.extend({
  experimentType: z.string().optional(),
  status: ExperimentRunStatusSchema.optional(),
  organizationSlug: z.string().optional(),
  createdAfter: zCoerceDate().optional(),
  createdBefore: zCoerceDate().optional(),
})

export type AgentRunsListQuery = z.infer<typeof AgentRunsListQuerySchema>

// The full run row, in the staff surface's one vocabulary. Covers both an
// `agent_run` row and the private staff archive; the artifact and
// conversation log are fetched in the detail endpoint, never carried here.
export const AgentRunSchema = z.object({
  runId: z.string(),
  organizationSlug: z.string(),
  experimentType: z.string(),
  status: ExperimentRunStatusSchema,
  params: z.record(z.string(), z.unknown()),
  artifactBucket: z.string().nullable(),
  artifactKey: z.string().nullable(),
  durationSeconds: z.number().nullable(),
  costUsd: z.number().nullable(),
  error: z.string().nullable(),
  createdAt: zCoerceDate(),
  updatedAt: zCoerceDate(),
  stage: z.string().nullable(),
  dataQuality: z.string().nullable(),
  resumeScheduledFor: zCoerceDate().nullable(),
  resumeAttempts: z.number(),
})

export type AgentRun = z.infer<typeof AgentRunSchema>

// The artifact is opaque to gp-api (ComplianceSetupOutput is `{[k]: unknown}`);
// gp-admin interprets the known fields. null while the run is still RUNNING.
export const AgentRunDetailSchema = z.object({
  run: AgentRunSchema,
  artifact: z.record(z.string(), z.unknown()).nullable(),
  conversationLog: z.string().nullable(),
})

export type AgentRunDetail = z.infer<typeof AgentRunDetailSchema>
