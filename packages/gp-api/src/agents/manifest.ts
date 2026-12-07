import { createHash } from 'node:crypto'
import { z } from 'zod'
import type { AgentDefinition } from './defineAgent'

// Saved tool calls depend on their registered names and accepted arguments,
// not on descriptions, prompts, models or implementation.
export const agentManifest = (
  definition: Pick<AgentDefinition, 'input' | 'output' | 'tools'>,
) => ({
  input: z.toJSONSchema(definition.input, { unrepresentable: 'any' }),
  output: z.toJSONSchema(definition.output, { unrepresentable: 'any' }),
  tools: Object.entries(definition.tools)
    .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0))
    .map(([name, tool]) => ({
      name,
      input: z.toJSONSchema(tool.input, {
        io: 'input',
        unrepresentable: 'any',
        override: ({ jsonSchema }) => {
          for (const annotation of [
            '$comment',
            'title',
            'description',
            'default',
            'deprecated',
            'example',
            'examples',
            'readOnly',
            'writeOnly',
          ]) {
            Reflect.deleteProperty(jsonSchema, annotation)
          }
        },
      }),
    })),
})

export type AgentManifest = ReturnType<typeof agentManifest>

// Hash of the manifest, so a run started under one shape is never resumed
// under another.
export const manifestShapeHash = (manifest: AgentManifest): string =>
  createHash('sha256')
    .update(JSON.stringify(manifest))
    .digest('hex')
    .slice(0, 12)
