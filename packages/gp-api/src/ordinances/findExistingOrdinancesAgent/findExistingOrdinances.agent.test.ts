import type {
  LanguageModelV3CallOptions,
  LanguageModelV3StreamPart,
} from '@ai-sdk/provider'
import { simulateReadableStream } from 'ai'
import { MockLanguageModelV3 } from 'ai/test'
import { v7 as uuidv7 } from 'uuid'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AgentModels } from '@/agents/agentModels'
import { AgentsService } from '@/agents/agents.service'
import { AGENTS } from '@/agents/agents.registry'
import { ExperimentRunsService } from '@/agentExperiments/services/experimentRuns.service'
import { OrdinanceDataQuality, OrdinanceHostType } from '@/generated/prisma'
import { useTestService } from '@/test-service'
import { FIND_EXISTING_ORDINANCES } from '../ordinances.constants'

const service = useTestService({ jobs: true })

const spies: { mockRestore: () => void }[] = []

const OUTPUT = {
  schema_version: 1,
  jurisdiction: {
    state: 'MA',
    place: 'Amherst',
    verified_evidence:
      'Read the General Bylaws of the Town of Amherst, effective June 15 2026',
  },
  code_found: true,
  code_source: {
    host_type: 'city_gov',
    url: 'https://www.amherstma.gov/DocumentCenter/View/87221/general-bylaws',
    edition_or_date: 'Effective June 15, 2026',
  },
  confidence: 'high',
  data_quality: 'ok',
  toc: [{ number: 'Article 3', title: 'Town Meetings' }],
  code_capture: { saved: false, files: [], note: null },
}

const toolCall = (toolName: string, input: unknown) => ({
  type: 'tool-call' as const,
  toolCallId: `call-${uuidv7()}`,
  toolName,
  input: JSON.stringify(input),
})

// One scripted run: submit the artifact on the first step. The tools the run
// would use are not reached, so this measures the definition, the output
// schema and the ingest, not the web.
const scriptedModel = () =>
  new MockLanguageModelV3({
    doStream: async (_options: LanguageModelV3CallOptions) => ({
      stream: simulateReadableStream<LanguageModelV3StreamPart>({
        chunks: [
          { type: 'stream-start', warnings: [] },
          toolCall('submitOutput', { output: OUTPUT }),
          {
            type: 'finish',
            finishReason: { unified: 'tool-calls', raw: 'tool_use' },
            usage: {
              inputTokens: {
                total: 2000,
                noCache: 2000,
                cacheRead: 0,
                cacheWrite: 0,
              },
              outputTokens: { total: 200, text: 200, reasoning: undefined },
            },
          },
        ],
      }),
    }),
  })

let orgSlug: string

beforeEach(async () => {
  orgSlug = `eo-ordinances-${uuidv7()}`
  await service.prisma.organization.create({
    data: { slug: orgSlug, ownerId: service.user.id },
  })
  spies.push(
    vi.spyOn(service.app.get(AgentModels), 'resolve').mockReturnValue({
      model: scriptedModel(),
      modelId: 'claude-sonnet-4-6',
      provider: 'anthropic',
    }),
  )
})

afterEach(() => {
  vi.unstubAllEnvs()
  spies.splice(0).forEach((spy) => spy.mockRestore())
})

describe('find_existing_ordinances on gp-api agents', () => {
  it('is the agent every environment lists, so a preview never compares PMF with itself', () => {
    expect(Object.keys(AGENTS)).toContain(FIND_EXISTING_ORDINANCES)
  })

  it('runs on gp-api when switched on and writes the record the product reads', async () => {
    vi.stubEnv('AGENTS_ON_GP_API', FIND_EXISTING_ORDINANCES)
    const pmf = vi.spyOn(service.app.get(ExperimentRunsService), 'dispatchRun')
    spies.push(pmf)

    const { runId } = await service.app
      .get(AgentsService)
      .run(FIND_EXISTING_ORDINANCES, {
        organizationSlug: orgSlug,
        state: 'MA',
        office: 'Amherst Town Council',
      })
    await service.jobs.settle()

    const run = await service.prisma.agentRun.findUnique({
      where: { id: runId },
    })
    expect(run?.status).toBe('completed')

    const record = await service.prisma.ordinanceCodeRecord.findUnique({
      where: { organizationSlug: orgSlug },
    })
    expect(record).toMatchObject({
      codeFound: true,
      dataQuality: OrdinanceDataQuality.OK,
      hostType: OrdinanceHostType.CITY_GOV,
      place: 'Amherst',
      state: 'MA',
      agentRunId: runId,
      experimentRunId: null,
      artifactBucket: null,
      artifactKey: null,
    })
    // The artifact the judge grades is the run's own row, not a published file.
    expect(run?.artifact).toMatchObject({
      jurisdiction: { state: 'MA', place: 'Amherst' },
      code_found: true,
    })
  })

  it('hands a claimed capture back to the model as an error it corrects in the run', async () => {
    const prompts: string[] = []
    const reply = (options: LanguageModelV3CallOptions) => {
      prompts.push(JSON.stringify(options.prompt))
      const step = options.prompt.filter((m) => m.role === 'assistant').length
      return step === 0
        ? toolCall('submitOutput', {
            output: {
              ...OUTPUT,
              code_capture: {
                saved: true,
                files: [
                  {
                    path: 'code_capture/code.pdf',
                    byte_size: 100,
                    content_type: 'application/pdf',
                    source_url: 'https://town.example/code.pdf',
                  },
                ],
                note: null,
              },
            },
          })
        : toolCall('submitOutput', { output: OUTPUT })
    }
    const model = new MockLanguageModelV3({
      doStream: async (options: LanguageModelV3CallOptions) => ({
        stream: simulateReadableStream<LanguageModelV3StreamPart>({
          chunks: [
            { type: 'stream-start', warnings: [] },
            reply(options),
            {
              type: 'finish',
              finishReason: { unified: 'tool-calls', raw: 'tool_use' },
              usage: {
                inputTokens: {
                  total: 2000,
                  noCache: 2000,
                  cacheRead: 0,
                  cacheWrite: 0,
                },
                outputTokens: { total: 200, text: 200, reasoning: undefined },
              },
            },
          ],
        }),
      }),
    })
    spies.push(
      vi.spyOn(service.app.get(AgentModels), 'resolve').mockReturnValue({
        model,
        modelId: 'claude-sonnet-4-6',
        provider: 'anthropic',
      }),
    )
    vi.stubEnv('AGENTS_ON_GP_API', FIND_EXISTING_ORDINANCES)

    const { runId } = await service.app
      .get(AgentsService)
      .run(FIND_EXISTING_ORDINANCES, {
        organizationSlug: orgSlug,
        state: 'MA',
        office: 'Amherst Town Council',
      })
    await service.jobs.settle()

    // The refusal reached the model, which is what makes it a correctable
    // error rather than a failed run.
    expect(prompts.length).toBe(2)
    expect(prompts[1]).toContain('saved')
    const record = await service.prisma.ordinanceCodeRecord.findUnique({
      where: { organizationSlug: orgSlug },
    })
    expect(record).toMatchObject({ agentRunId: runId, codeFound: true })
    expect(
      await service.prisma.agentRun.findUnique({ where: { id: runId } }),
    ).toMatchObject({ status: 'completed' })
  })
})
