import { createHash } from 'node:crypto'
import { z } from 'zod'

// Prompts, models and tools are not hashed. A history contract can be
// stamped explicitly when saved results cannot be used after a cutover.
export type AgentManifest = {
  input: unknown
  output: unknown
  historyVersion?: string
}

export const agentManifest = (definition: {
  input: z.ZodType
  output: z.ZodType
  historyVersion?: string
}): AgentManifest => ({
  input: z.toJSONSchema(definition.input, { unrepresentable: 'any' }),
  output: z.toJSONSchema(definition.output, { unrepresentable: 'any' }),
  ...(definition.historyVersion && {
    historyVersion: definition.historyVersion,
  }),
})

// Hash of the manifest, so a run started under one shape is never resumed
// under another.
export const manifestShapeHash = (manifest: AgentManifest): string =>
  createHash('sha256')
    .update(JSON.stringify(manifest))
    .digest('hex')
    .slice(0, 12)
