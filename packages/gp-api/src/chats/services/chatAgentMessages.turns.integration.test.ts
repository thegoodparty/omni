import {
  BedrockClient,
  GetInferenceProfileCommand,
} from '@aws-sdk/client-bedrock'
import { mockClient } from 'aws-sdk-client-mock'
import axios from 'axios'
import { randomUUID } from 'crypto'
import { HttpStatus } from '@nestjs/common'
import { simulateReadableStream } from 'ai'
import { MockLanguageModelV3 } from 'ai/test'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  AgentMessageRole,
  AnnotationKind,
  AnnotationResourceType,
  ChatAttachmentSource,
  ChatAttachmentStatus,
  ChatMessageSegmentKind,
  ChatScope,
  PrioritySource,
} from '../../generated/prisma'
import { CHAT_INTERRUPTED_BEFORE_OUTPUT_MARKER } from '@/chats/services/chatStream.service'
import { PUBLIC_SEARCH_RULES } from '@/chats/services/chatWebSearch.tool'
import { bedrockModelArns, bedrockProfileName } from '@/llm/bedrockInference'
import {
  bedrockEventStream,
  scannedPdfFixture,
} from '@/llm/services/inferenceWire.test-utils'
import { LlmService } from '@/llm/services/llm.service'
import { PEOPLE_TOOL_RECEIPT } from '@/llm/tools/peopleDataReceipt'
import { PeopleDbxStatementClient } from '@/peopleDb/databricks/peopleDbxStatement.client'
import { PeopleDataService } from '@/peopleDb/services/peopleData.service'
import { useTestService } from '@/test-service'
import { S3Service } from '@/vendors/aws/services/s3.service'
import { z } from 'zod'

const service = useTestService()

const COS = ChatScope.chief_of_staff

type ScriptCall = {
  id: string
  name: string
  input: Record<string, unknown>
}

type ScriptStep = {
  text?: string
  calls?: ScriptCall[]
  failMidStream?: boolean
}

const scriptedModel = (script: ScriptStep[], prompts: unknown[]) => {
  let step = 0
  return new MockLanguageModelV3({
    doStream: async ({ prompt }) => {
      prompts.push(prompt)
      const s = script[step] ?? {}
      step += 1
      const chunks: unknown[] = [{ type: 'stream-start', warnings: [] }]
      if (s.text !== undefined) {
        chunks.push({ type: 'text-start', id: `t-${step}` })
        chunks.push({ type: 'text-delta', id: `t-${step}`, delta: s.text })
        chunks.push({ type: 'text-end', id: `t-${step}` })
      }
      if (s.failMidStream) {
        chunks.push({ type: 'error', error: new Error('overloaded') })
      }
      for (const call of s.calls ?? []) {
        chunks.push({
          type: 'tool-call',
          toolCallId: call.id,
          toolName: call.name,
          input: JSON.stringify(call.input),
        })
      }
      chunks.push({
        type: 'finish',
        finishReason: {
          unified: (s.calls ?? []).length > 0 ? 'tool-calls' : 'stop',
          raw: undefined,
        },
        usage: {
          inputTokens: {
            total: 100,
            noCache: 100,
            cacheRead: 0,
            cacheWrite: 0,
          },
          outputTokens: { total: 2, text: 2, reasoning: undefined },
        },
      })
      return {
        stream: simulateReadableStream({ chunks: chunks as never[] }),
      }
    },
  })
}

type ProviderSlot = { anthropicProvider: unknown }

describe('chat turns stored on AgentMessage from the real model loop', () => {
  let headers: { headers: Record<string, string> }
  let organizationSlug: string
  let electedOfficeId: string
  let originalProvider: unknown

  beforeEach(async () => {
    const slug = `tm-${service.user.id}-${Math.random().toString(36).slice(2, 10)}`
    await service.prisma.organization.create({
      data: { slug, ownerId: service.user.id, customPositionName: 'Mayor' },
    })
    const office = await service.prisma.electedOffice.create({
      data: { organizationSlug: slug, userId: service.user.id },
    })
    organizationSlug = slug
    electedOfficeId = office.id
    headers = { headers: { 'X-Organization-Slug': slug } }
    originalProvider = (service.app.get(LlmService) as unknown as ProviderSlot)
      .anthropicProvider
  })

  afterEach(() => {
    ;(
      service.app.get(LlmService) as unknown as ProviderSlot
    ).anthropicProvider = originalProvider
  })

  const mockModel = (script: ScriptStep[]) => {
    const prompts: unknown[] = []
    const model = scriptedModel(script, prompts)
    ;(
      service.app.get(LlmService) as unknown as ProviderSlot
    ).anthropicProvider = { languageModel: () => model }
    return { prompts, model }
  }

  const send = async (
    script: ScriptStep[],
    content: string,
    sendTo?: { conversationId: string; id?: string },
    scope: ChatScope = COS,
  ) => {
    const { prompts, model } = mockModel(script)
    const conversationId =
      sendTo?.conversationId ??
      ((await service.client.post('/v1/chats', { scope: COS }, headers)).data
        .conversationId as string)
    const sent = await service.client.post(
      `/v1/chats/${conversationId}/messages?scope=${scope}`,
      { content, ...(sendTo?.id && { id: sendTo.id }) },
      headers,
    )
    expect(sent.status).toBe(HttpStatus.OK)
    const rows = await service.prisma.agentMessage.findMany({
      where: { conversationId },
      orderBy: { index: 'asc' },
    })
    const history = await service.client.get(
      `/v1/chats/${conversationId}?scope=${scope}`,
      headers,
    )
    return {
      conversationId,
      rows,
      history: history.data,
      prompts,
      model,
      sse: sent.data,
    }
  }

  const partTypes = (parts: unknown): string[] =>
    (parts as Array<{ type: string; toolCallId?: string }>).map((p) =>
      p.toolCallId ? `${p.type}:${p.toolCallId}` : p.type,
    )

  it('stores parallel tool calls with their results', async () => {
    const { rows, history } = await send(
      [
        {
          calls: [
            { id: 'brief-1', name: 'list_briefings', input: {} },
            { id: 'issues-1', name: 'read_community_issues', input: {} },
          ],
        },
        { text: 'No briefings or issues yet.' },
      ],
      'What is new?',
    )
    expect(rows.map((r) => r.role)).toEqual([
      AgentMessageRole.user,
      AgentMessageRole.assistant,
      AgentMessageRole.tool,
      AgentMessageRole.assistant,
    ])
    expect(partTypes(rows[1]!.parts)).toEqual([
      'tool-call:brief-1',
      'tool-call:issues-1',
    ])
    expect(partTypes(rows[2]!.parts)).toEqual([
      'tool-result:brief-1',
      'tool-result:issues-1',
    ])
    expect(history.messages[1].content).toBe('No briefings or issues yet.')
    expect(
      history.messages[1].segments.map(
        (s: { kind: string; toolCallId: string | null }) => [
          s.kind,
          s.toolCallId,
        ],
      ),
    ).toEqual([
      [ChatMessageSegmentKind.tool, 'brief-1'],
      [ChatMessageSegmentKind.tool, 'issues-1'],
      [ChatMessageSegmentKind.text, undefined],
    ])
  })

  it.for(['mapped', 'fallback', 'partial', 'sentinel'] as const)(
    'keeps people SQL and rows out of SSE and AgentMessage (%s)',
    async (path, { onTestFinished }) => {
      const literal = 'SYNTHETIC_PRIVATE_SQL_LITERAL'
      const row = 'SYNTHETIC_UNDISPLAYED_PERSON'
      const answer = 'I found the requested constituent.'
      const interrupted = path === 'partial' || path === 'sentinel'
      const scope = vi
        .spyOn(service.app.get(PeopleDataService), 'scope')
        .mockResolvedValue({
          mode: 'serve',
          base: 'voters',
          state: 'NC',
          districtType: 'City',
          districtName: 'Test City',
        })
      const query = vi
        .spyOn(service.app.get(PeopleDbxStatementClient), 'query')
        .mockResolvedValue({ columns: ['FirstName'], rows: [[row]] })
      onTestFinished(() => {
        scope.mockRestore()
        query.mockRestore()
      })
      if (path === 'fallback') {
        const llm = service.app.get(LlmService)
        const stream = llm.streamChatCompletion.bind(llm)
        const spy = vi
          .spyOn(llm, 'streamChatCompletion')
          .mockImplementation(async (args) => ({
            ...(await stream(args)),
            // Force a draft mismatch without replacing the SDK messages.
            stepUsages: Promise.resolve([]),
          }))
        onTestFinished(() => {
          spy.mockRestore()
        })
      }

      const { rows, history, prompts, sse } = await send(
        [
          {
            calls: [
              {
                id: 'private-read',
                name: 'query_people_data',
                input: {
                  sql: `SELECT FirstName FROM people_data WHERE LastName = '${literal}'`,
                },
              },
            ],
          },
          {
            ...(path !== 'sentinel' && { text: answer }),
            failMidStream: interrupted,
          },
        ],
        'Check the district records.',
      )
      expect(query).toHaveBeenCalledOnce()
      const parts = rows.flatMap((message) => message.parts)
      expect(rows.map((message) => message.role)).toEqual([
        AgentMessageRole.user,
        AgentMessageRole.assistant,
        ...(path === 'mapped'
          ? [AgentMessageRole.tool, AgentMessageRole.assistant]
          : []),
      ])
      if (path === 'mapped') {
        expect(JSON.stringify(prompts[1])).toContain(row)
        expect(parts).toContainEqual(
          expect.objectContaining({
            type: 'tool-result',
            toolCallId: 'private-read',
            output: { type: 'json', value: PEOPLE_TOOL_RECEIPT },
          }),
        )
      }
      if (path !== 'sentinel') {
        expect(parts).toContainEqual(
          expect.objectContaining({
            type: 'tool-call',
            toolCallId: 'private-read',
            input: PEOPLE_TOOL_RECEIPT,
          }),
        )
        expect(parts).toContainEqual(
          expect.objectContaining({ type: 'text', text: answer }),
        )
        expect(String(sse)).toContain(answer)
      }
      expect(history.messages[1].content).toBe(
        path === 'sentinel' ? CHAT_INTERRUPTED_BEFORE_OUTPUT_MARKER : answer,
      )
      expect(String(sse)).toContain('"type":"tool_result"')
      expect(String(sse)).toContain('"retained":false')
      expect(String(sse)).toContain(
        interrupted ? '"type":"error"' : '"type":"done"',
      )
      for (const boundary of [
        String(sse),
        JSON.stringify(rows),
        JSON.stringify(history),
      ]) {
        expect(boundary).not.toContain(literal)
        expect(boundary).not.toContain(row)
      }
    },
  )

  const openSearchConversation = async (scope: ChatScope) => {
    const userId = service.user.id
    if (scope === ChatScope.briefing_annotation) {
      const briefing = await service.prisma.meetingBriefing.create({
        data: {
          electedOfficeId,
          meetingDate: new Date('2026-06-01T00:00:00Z'),
          meetingTime: '18:00',
          meetingTimezone: 'America/New_York',
          artifact: { fixture: 'Example council briefing' },
        },
      })
      const conversation = await service.prisma.chatConversation.create({
        data: { ownerUserId: userId, organizationSlug, scope },
      })
      await service.prisma.annotation.create({
        data: {
          authorUserId: userId,
          kind: AnnotationKind.chat,
          resourceId: briefing.id,
          resourceType: AnnotationResourceType.briefing,
          chatConversationId: conversation.id,
        },
      })
      return conversation.id
    }
    if (scope === ChatScope.campaign_assistant) {
      await service.prisma.campaign.create({
        data: { userId, organizationSlug, slug: organizationSlug },
      })
    }
    const priority =
      scope === ChatScope.priority_flow
        ? await service.prisma.priority.create({
            data: {
              electedOfficeId,
              title: 'Street trees',
              description: 'Protect street trees',
              source: PrioritySource.user_stated,
            },
          })
        : null
    const ordinance =
      scope === ChatScope.ordinance_flow
        ? await service.prisma.ordinance.create({
            data: {
              electedOfficeId,
              goalText: 'Protect street trees',
              seedType: 'new',
            },
          })
        : null
    const anchor = priority
      ? {
          resourceType: 'priority',
          resourceId: priority.id,
          url: 'https://goodparty.org/dashboard/priorities',
          snapshot: { title: priority.title, summary: 'Protect street trees' },
        }
      : ordinance
        ? {
            resourceType: 'ordinance',
            resourceId: ordinance.id,
            url: 'https://goodparty.org/dashboard/ordinances',
            snapshot: {
              title: 'Street trees',
              summary: 'Protect street trees',
            },
            step: 'current_law',
          }
        : undefined
    const created = await service.client.post(
      '/v1/chats',
      { scope, anchor },
      headers,
    )
    expect(created.status).toBe(HttpStatus.CREATED)
    return created.data.conversationId as string
  }

  it.each(Object.values(ChatScope))(
    'registers only Brave search when configured and grounds results in %s',
    async (scope) => {
      vi.stubEnv('BRAVE_API_KEY', 'fake-brave-key')
      vi.stubEnv('ANTHROPIC_API_KEY', undefined)
      const query = 'Example City street tree ordinance'
      const url = 'https://example.org/ordinance'
      const isOrdinance = scope === ChatScope.ordinance_flow
      const name = isOrdinance ? 'brave_search' : 'web_search'
      const privateText = 'Synthetic confidential contact note: fixture-person'
      const get = vi
        .spyOn(axios, 'get')
        .mockImplementation(async (requestUrl) => {
          const request = new URL(requestUrl)
          if (request.hostname === 'api.search.brave.com') {
            return {
              status: HttpStatus.OK,
              data: JSON.stringify({
                web: {
                  results: [
                    {
                      title: 'Tree ordinance',
                      url,
                      description: 'Protects street trees.',
                    },
                  ],
                },
              }),
            }
          }
          expect(requestUrl).toBe(url)
          return {
            status: HttpStatus.OK,
            headers: { 'content-type': 'text/html' },
            data: '<p>Section 9 requires a permit before removing a street tree.</p>',
          }
        })
      const conversationId = await openSearchConversation(scope)
      const answer = `See the [tree ordinance](${url}).`
      const turn = await send(
        [
          {
            calls: [{ id: 'public-search', name, input: { query, count: 2 } }],
          },
          ...(isOrdinance
            ? [
                {
                  calls: [
                    { id: 'read-source', name: 'fetch_url', input: { url } },
                  ],
                },
              ]
            : []),
          { text: answer },
        ],
        `Find Example City's street tree ordinance. ${privateText}`,
        { conversationId },
        scope,
      )
      expect(
        turn.model.doStreamCalls[0]?.tools?.filter((tool) =>
          /^(web|brave)_search$/.test(tool.name),
        ),
      ).toMatchObject([{ name, type: 'function' }])
      expect(JSON.stringify(turn.prompts[0])).toContain(
        'Never include chat transcript',
      )
      expect(get).toHaveBeenNthCalledWith(
        1,
        `https://api.search.brave.com/res/v1/web/search?${new URLSearchParams({ q: query, count: '2', extra_snippets: 'true' })}`,
        expect.objectContaining({
          headers: {
            Accept: 'application/json',
            'X-Subscription-Token': 'fake-brave-key',
          },
        }),
      )
      expect(JSON.stringify(get.mock.calls)).not.toContain(privateText)
      expect(JSON.stringify(turn.prompts[1])).toContain(url)
      if (isOrdinance) {
        expect(get).toHaveBeenNthCalledWith(2, url, expect.any(Object))
        expect(JSON.stringify(turn.prompts[2])).toContain(
          'Section 9 requires a permit',
        )
      }
      expect(turn.sse).toContain('tool_result')
      expect(turn.sse).toContain(answer)
      expect(turn.rows.flatMap((row) => partTypes(row.parts))).toContain(
        'tool-result:public-search',
      )
      expect(turn.history.messages).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            content: answer,
            segments: expect.arrayContaining([
              expect.objectContaining({
                toolName: name,
                toolCallId: 'public-search',
              }),
            ]),
          }),
        ]),
      )

      vi.stubEnv('ANTHROPIC_API_KEY', 'fake-anthropic-key')
      vi.stubEnv('BRAVE_API_KEY', undefined)
      const followUp = await send(
        [{ text: 'I cannot run another search.' }],
        'Can you look for another source?',
        { conversationId },
        scope,
      )
      expect(
        followUp.model.doStreamCalls[0]?.tools?.filter((tool) =>
          /^(web|brave)_search$/.test(tool.name),
        ),
      ).toEqual([])
      expect(JSON.stringify(followUp.prompts[0])).toContain(answer)
      expect(JSON.stringify(followUp.prompts[0])).not.toMatch(
        /(web|brave)_search/,
      )
      expect(get).toHaveBeenCalledTimes(isOrdinance ? 2 : 1)
    },
  )

  it.for(Object.values(ChatScope))(
    'keeps the Brave tool loop, attachments and SSE on native Bedrock in %s',
    async (scope, { onTestFinished }) => {
      const sonnet = 'claude-sonnet-4-6'
      const profileArn =
        'arn:aws:bedrock:us-west-2:000000000000:application-inference-profile/synthetic-sonnet'
      const bedrock = mockClient(BedrockClient)
      bedrock.on(GetInferenceProfileCommand).resolves({
        inferenceProfileName: bedrockProfileName('chat', sonnet),
        inferenceProfileArn: profileArn,
        models: bedrockModelArns(sonnet).map((modelArn) => ({ modelArn })),
        type: 'APPLICATION',
        status: 'ACTIVE',
      })
      const peopleScope = vi
        .spyOn(service.app.get(PeopleDataService), 'scope')
        .mockResolvedValue(null)
      const llm = service.app.get(LlmService)
      const nativeStream = llm.streamChatCompletion.bind(llm)
      const syntheticCap = vi
        .spyOn(llm, 'streamChatCompletion')
        .mockImplementation((args) =>
          nativeStream({ ...args, maxOutputTokens: 8_192 }),
        )
      onTestFinished(() => {
        bedrock.restore()
        peopleScope.mockRestore()
        syntheticCap.mockRestore()
        vi.unstubAllEnvs()
        vi.unstubAllGlobals()
      })
      vi.stubEnv('OTEL_SERVICE_ENVIRONMENT', 'dev')
      vi.stubEnv('AI_INFERENCE_VALIDATION_ENABLED', 'true')
      vi.stubEnv(
        'BEDROCK_PRODUCT_VALIDATION_TARGETS',
        JSON.stringify(['chat:claude-sonnet-4-6', 'chat:claude-opus-4-7']),
      )
      vi.stubEnv(
        'BEDROCK_INFERENCE_PROFILE_ARNS',
        JSON.stringify({
          'chat:claude-sonnet-4-6': profileArn,
          'chat:claude-opus-4-7': profileArn.replace('sonnet', 'opus'),
        }),
      )
      vi.stubEnv('AWS_PROFILE', undefined)
      vi.stubEnv('AWS_ACCESS_KEY_ID', 'test-access-key')
      vi.stubEnv('AWS_SECRET_ACCESS_KEY', 'test-secret-key')
      vi.stubEnv('AWS_SESSION_TOKEN', 'test-task-session')
      vi.stubEnv('BRAVE_API_KEY', 'fake-brave-key')
      const conversationId = await openSearchConversation(scope)
      const query = 'Example City tree protections'
      const url = 'https://example.org/trees'
      const privateText = 'Synthetic private note, do not send to search.'
      const docText = 'The pilot adds five trees.'
      const attachment =
        scope === COS
          ? await service.prisma.chatAttachment.create({
              data: {
                conversationId,
                ownerUserId: service.user.id,
                source: ChatAttachmentSource.UPLOAD,
                storageKey: 'synthetic-text',
                fileName: 'public-plan.txt',
                mimeType: 'text/plain',
                sizeBytes: docText.length,
                status: ChatAttachmentStatus.ready,
                extractedText: docText,
              },
            })
          : undefined
      const pdf =
        attachment &&
        (await service.prisma.chatAttachment.create({
          data: {
            conversationId,
            ownerUserId: service.user.id,
            source: ChatAttachmentSource.UPLOAD,
            storageKey: 'synthetic-scan',
            fileName: 'scan.pdf',
            mimeType: 'application/pdf',
            sizeBytes: scannedPdfFixture.length,
            status: ChatAttachmentStatus.ready,
            createdAt: new Date('2027-01-01T00:00:00Z'),
          },
        }))
      if (pdf) {
        vi.stubEnv('CHAT_ATTACHMENTS_BUCKET', 'synthetic-chat-attachments')
        const s3 = vi
          .spyOn(service.app.get(S3Service), 'getFileBytes')
          .mockResolvedValue(scannedPdfFixture)
        onTestFinished(() => {
          s3.mockRestore()
        })
      }
      const search = vi.spyOn(axios, 'get').mockResolvedValue({
        status: HttpStatus.OK,
        data: JSON.stringify({
          web: {
            results: [{ url, title: 'Trees', description: 'Plant trees.' }],
          },
        }),
      })
      onTestFinished(() => {
        search.mockRestore()
      })
      const toolName =
        scope === ChatScope.ordinance_flow ? 'brave_search' : 'web_search'
      const bodies: z.infer<ReturnType<typeof z.json>>[] = []
      const answer = `See ${url} for public details.`
      const fetch = vi.fn<typeof globalThis.fetch>(async (input, init) => {
        const request = new Request(input, init)
        expect(request.url).toBe(
          `https://bedrock-runtime.us-west-2.amazonaws.com/model/${encodeURIComponent(profileArn)}/invoke-with-response-stream`,
        )
        expect(request.headers.get('authorization')).toMatch(
          /^AWS4-HMAC-SHA256 /,
        )
        expect(request.headers.get('x-amz-security-token')).toBe(
          'test-task-session',
        )
        bodies.push(z.json().parse(await request.json()))
        const first = bodies.length === 1
        const cited = bodies.length === 2 && attachment
        return bedrockEventStream([
          {
            type: 'message_start',
            message: {
              id: `message-${bodies.length}`,
              model: sonnet,
              role: 'assistant',
              type: 'message',
              content: [],
              stop_reason: null,
              stop_sequence: null,
              usage: {
                input_tokens: 20,
                output_tokens: 0,
                cache_read_input_tokens: 40,
                cache_creation_input_tokens: 10,
              },
            },
          },
          {
            type: 'content_block_start',
            index: 0,
            content_block: first
              ? { type: 'tool_use', id: 'search-1', name: toolName, input: {} }
              : { type: 'text', text: '' },
          },
          {
            type: 'content_block_delta',
            index: 0,
            delta: first
              ? {
                  type: 'input_json_delta',
                  partial_json: JSON.stringify({ query, count: 2 }),
                }
              : { type: 'text_delta', text: answer },
          },
          ...(cited
            ? [
                {
                  type: 'content_block_delta',
                  index: 0,
                  delta: {
                    type: 'citations_delta',
                    citation: {
                      type: 'char_location',
                      cited_text: docText,
                      document_index: 0,
                      document_title: attachment.id,
                      start_char_index: 0,
                      end_char_index: docText.length,
                    },
                  },
                },
              ]
            : []),
          { type: 'content_block_stop', index: 0 },
          {
            type: 'message_delta',
            delta: {
              stop_reason: first ? 'tool_use' : 'end_turn',
              stop_sequence: null,
            },
            usage: { output_tokens: 5 },
          },
          { type: 'message_stop' },
        ])
      })
      vi.stubGlobal('fetch', fetch)
      const path = `/v1/chats/${conversationId}`
      const turn = await service.client.post(
        `${path}/messages?scope=${scope}`,
        { content: `Find a public source on street trees. ${privateText}` },
        headers,
      )
      const sse = String(turn.data)
      expect(sse).toContain('"type":"tool_input_start"')
      expect(sse).toContain('"type":"tool_result"')
      expect(sse).toContain('"type":"done"')
      expect(sse).not.toContain('"type":"error"')
      expect(bodies[0]).toMatchObject({
        max_tokens: 8_192,
        tools: expect.arrayContaining([
          expect.objectContaining({
            name: toolName,
            input_schema: expect.any(Object),
          }),
        ]),
      })
      expect(JSON.stringify(bodies[0])).toContain(
        JSON.stringify(PUBLIC_SEARCH_RULES).slice(1, -1),
      )
      expect(JSON.stringify(bodies[0])).toContain('cache_control')
      expect(JSON.stringify(bodies[0])).not.toContain('web_search_20250305')
      expect(JSON.stringify(bodies[1])).toContain(url)
      expect(search).toHaveBeenCalledExactlyOnceWith(
        expect.stringContaining(new URLSearchParams({ q: query }).toString()),
        expect.any(Object),
      )
      expect(JSON.stringify(search.mock.calls)).not.toContain(privateText)
      const rows = await service.prisma.agentMessage.findMany({
        where: { conversationId },
      })
      expect(rows).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            inputTokens: 70,
            outputTokens: 5,
            model: sonnet,
          }),
        ]),
      )
      if (attachment && pdf) {
        expect(JSON.stringify(bodies[0])).toContain(
          scannedPdfFixture.toString('base64'),
        )
        expect(sse).toContain('"type":"citation"')
        expect(sse).toContain('"charRange":[0,' + docText.length + ']')
        const history = await service.client.get(
          `${path}?scope=${scope}`,
          headers,
        )
        expect(JSON.stringify(history.data)).toContain(docText)
        expect(JSON.stringify(history.data)).toContain('"kind":"citation"')
        await service.client.post(
          `${path}/messages?scope=${scope}`,
          { content: 'What did you say before?', attachmentIds: [] },
          headers,
        )
        expect(JSON.stringify(bodies[2])).toContain(answer)
        expect(JSON.stringify(bodies[2])).not.toContain(
          scannedPdfFixture.toString('base64'),
        )
        expect(JSON.stringify(bodies[2])).not.toContain('search-1')
      }
    },
  )

  it('keeps the web_search request cap within one turn', async () => {
    vi.stubEnv('BRAVE_API_KEY', 'fake-brave-key')
    const get = vi
      .spyOn(axios, 'get')
      .mockResolvedValue({ status: HttpStatus.OK, data: '{}' })
    const turn = await send(
      [
        {
          calls: Array.from({ length: 6 }, (_, index) => ({
            id: `search-${index}`,
            name: 'web_search',
            input: { query: `Example City meeting ${index}` },
          })),
        },
        { text: 'I could not verify all the dates.' },
      ],
      'Find the public council meeting dates.',
    )
    expect(get).toHaveBeenCalledTimes(5)
    expect(turn.sse).toContain('search_limit')
    await send(
      [
        {
          calls: [
            {
              id: 'search-next-turn',
              name: 'web_search',
              input: { query: 'Example City meeting dates' },
            },
          ],
        },
        { text: 'I looked for the dates again.' },
      ],
      'Try another search.',
      { conversationId: turn.conversationId },
    )
    expect(get).toHaveBeenCalledTimes(6)
  })

  it('surfaces a failed search as unavailable and keeps the turn usable', async () => {
    vi.stubEnv('BRAVE_API_KEY', 'fake-brave-key')
    const get = vi.spyOn(axios, 'get').mockResolvedValue({
      status: HttpStatus.TOO_MANY_REQUESTS,
      data: 'rate limited',
    })
    const answer = 'I could not verify the meeting date.'
    const turn = await send(
      [
        {
          calls: [
            {
              id: 'failed-search',
              name: 'web_search',
              input: { query: 'Example City meeting date' },
            },
          ],
        },
        { text: answer },
      ],
      'When does Example City council meet?',
    )
    expect(get).toHaveBeenCalledOnce()
    expect(turn.sse).toContain('http_error')
    expect(turn.sse).toContain(answer)
    expect(turn.sse).toContain('"type":"done"')
    expect(turn.sse).not.toContain('"type":"error"')
  })

  it('cancels the Brave request when the chat client disconnects', async () => {
    vi.stubEnv('BRAVE_API_KEY', 'fake-brave-key')
    const started = Promise.withResolvers<void>()
    const cancelled = Promise.withResolvers<void>()
    vi.spyOn(axios, 'get').mockImplementation(
      (_url, config) =>
        new Promise((_, reject) => {
          config?.signal?.addEventListener?.(
            'abort',
            () => {
              cancelled.resolve()
              reject(new Error('aborted'))
            },
            { once: true },
          )
          started.resolve()
        }),
    )
    const conversationId = await openSearchConversation(COS)
    const { model } = mockModel([
      {
        calls: [
          {
            id: 'abort-search',
            name: 'web_search',
            input: { query: 'Example City meeting date' },
          },
        ],
      },
      { text: 'This should never generate.' },
    ])
    const controller = new AbortController()
    const request = service.client.post(
      `/v1/chats/${conversationId}/messages?scope=${COS}`,
      { content: 'When does Example City council meet?' },
      { ...headers, signal: controller.signal },
    )
    const disconnected = expect(request).rejects.toMatchObject({
      code: 'ERR_CANCELED',
    })
    try {
      await started.promise
    } finally {
      controller.abort()
    }
    await disconnected
    await cancelled.promise
    expect(model.doStreamCalls).toHaveLength(1)
  })

  it('replays both historical search IDs and leaves persisted outputs intact', async () => {
    vi.stubEnv('BRAVE_API_KEY', undefined)
    const scope = ChatScope.ordinance_flow
    const conversationId = await openSearchConversation(scope)
    const url = 'https://example.org/archived-code'
    const parts = [
      {
        type: 'tool-call',
        toolName: 'web_search',
        toolCallId: 'srv-1',
        input: { query: 'archived code' },
        providerExecuted: true,
      },
      {
        type: 'tool-result',
        toolName: 'web_search',
        toolCallId: 'srv-1',
        output: {
          type: 'json',
          value: [{ encryptedContent: 'opaque-old-result', url }],
        },
        providerExecuted: true,
      },
      {
        type: 'tool-call',
        toolName: 'brave_search',
        toolCallId: 'brave-1',
        input: { query: 'archived code' },
      },
    ]
    const braveResult = [
      {
        type: 'tool-result',
        toolName: 'brave_search',
        toolCallId: 'brave-1',
        output: {
          type: 'json',
          value: {
            ok: true,
            query: 'archived code',
            results: [{ title: 'Archived code', url, description: '' }],
          },
        },
      },
    ]
    await service.prisma.agentMessage.createMany({
      data: [
        {
          conversationId,
          index: 0,
          role: AgentMessageRole.user,
          parts: [{ type: 'text', text: 'Find the archived code.' }],
        },
        { conversationId, index: 1, role: AgentMessageRole.assistant, parts },
        {
          conversationId,
          index: 2,
          role: AgentMessageRole.tool,
          parts: braveResult,
        },
        {
          conversationId,
          index: 3,
          role: AgentMessageRole.assistant,
          parts: [{ type: 'text', text: `The archived code is at ${url}.` }],
        },
      ],
    })
    const turn = await send(
      [{ text: 'That link points to the archived code.' }],
      'What was that link?',
      { conversationId },
      scope,
    )
    expect(turn.history.messages[1].segments).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          toolName: 'web_search',
          toolCallId: 'srv-1',
        }),
        expect.objectContaining({
          toolName: 'brave_search',
          toolCallId: 'brave-1',
        }),
      ]),
    )
    expect(turn.rows[1]?.parts).toEqual(parts)
    expect(turn.rows[2]?.parts).toEqual(braveResult)
    const prompt = JSON.stringify(turn.prompts[0])
    expect(prompt).toContain(url)
    expect(prompt).not.toContain('opaque-old-result')
  })

  it('stores a card turn that ends on an empty step and keeps its usage', async () => {
    const { rows, history } = await send(
      [
        {
          text: 'Let me ask you one thing.',
          calls: [
            {
              id: 'card-1',
              name: 'ask_clarify_question',
              input: {
                questionId: 'focus',
                question: 'Which issue matters most?',
                options: [{ label: 'Roads' }, { label: 'Water' }],
              },
            },
          ],
        },
        {},
      ],
      'Help me choose a focus',
    )
    expect(rows.map((r) => r.role)).toEqual([
      AgentMessageRole.user,
      AgentMessageRole.assistant,
      AgentMessageRole.tool,
    ])
    expect(partTypes(rows[1]!.parts)).toEqual(['text', 'tool-call:card-1'])
    expect(partTypes(rows[2]!.parts)).toEqual(['tool-result:card-1'])
    expect(rows[1]).toMatchObject({ inputTokens: 200, outputTokens: 4 })
    expect(history.messages[1].id).toBe(rows[1]!.id)
    expect(history.messages[1].content).toBe('Let me ask you one thing.')
    expect(history.messages[1].segments[1]).toMatchObject({
      kind: ChatMessageSegmentKind.tool,
      toolName: 'ask_clarify_question',
      toolCallId: 'card-1',
      payload: {
        questionId: 'focus',
        question: 'Which issue matters most?',
        options: [{ label: 'Roads' }, { label: 'Water' }],
        multiSelect: false,
      },
    })
  })

  it('stores the legal disclaimer appendix in the last assistant row', async () => {
    const { rows, history } = await send(
      [
        { calls: [{ id: 'brief-3', name: 'list_briefings', input: {} }] },
        { text: 'Under RCW 42.30 the meeting must be public.' },
      ],
      'Does the meeting have to be public?',
    )
    expect(rows.map((r) => r.role)).toEqual([
      AgentMessageRole.user,
      AgentMessageRole.assistant,
      AgentMessageRole.tool,
      AgentMessageRole.assistant,
    ])
    const lastText = (rows[3]!.parts as Array<{ text?: string }>)
      .map((p) => p.text ?? '')
      .join('')
    expect(
      lastText.startsWith('Under RCW 42.30 the meeting must be public.'),
    ).toBe(true)
    expect(lastText.length).toBeGreaterThan(
      'Under RCW 42.30 the meeting must be public.'.length,
    )
    expect(history.messages[1].content).toBe(lastText)
  })

  it('stores an interrupted tool turn without tool results', async () => {
    const { rows, history } = await send(
      [
        { calls: [{ id: 'brief-4', name: 'list_briefings', input: {} }] },
        { text: 'Partial answer', failMidStream: true },
      ],
      'What is new?',
    )
    expect(rows.map((r) => r.role)).toEqual([
      AgentMessageRole.user,
      AgentMessageRole.assistant,
    ])
    expect(history.messages).toHaveLength(2)
  })

  it('re-runs a retried turn that was interrupted before any text', async () => {
    const created = await service.client.post(
      '/v1/chats',
      { scope: COS },
      headers,
    )
    const sendTo = {
      conversationId: created.data.conversationId as string,
      id: randomUUID(),
    }
    const interrupted = await send(
      [
        { calls: [{ id: 'brief-5', name: 'list_briefings', input: {} }] },
        { failMidStream: true },
      ],
      'What is new?',
      sendTo,
    )
    expect(interrupted.history.messages[1].content).toBe(
      CHAT_INTERRUPTED_BEFORE_OUTPUT_MARKER,
    )
    const retried = await send(
      [{ text: 'Nothing new this week.' }],
      'What is new?',
      sendTo,
    )
    expect(retried.history.messages.at(-1).content).toBe(
      'Nothing new this week.',
    )
  })

  it('re-runs a retried turn that was cut off mid-reply', async () => {
    const created = await service.client.post(
      '/v1/chats',
      { scope: COS },
      headers,
    )
    const sendTo = {
      conversationId: created.data.conversationId as string,
      id: randomUUID(),
    }
    const interrupted = await send(
      [{ text: 'Half an ans', failMidStream: true }],
      'What is new?',
      sendTo,
    )
    expect(interrupted.history.messages[1].content).toBe('Half an ans')
    const retried = await send(
      [{ text: 'Nothing new this week.' }],
      'What is new?',
      sendTo,
    )
    expect(retried.history.messages.at(-1).content).toBe(
      'Nothing new this week.',
    )
    expect(retried.prompts).toHaveLength(1)
    expect(JSON.stringify(retried.prompts[0])).toContain('Half an ans')
    expect(JSON.stringify(retried.prompts[0])).not.toContain('interrupted')
  })
})
