import { afterAll, describe, expect, it, vi } from 'vitest'
import type { Annotation } from '../../generated/prisma'
import type { LlmTool } from '@/llm/services/llm.service'
import type { PeopleDataService } from '@/peopleDb/services/peopleData.service'
import { BriefingSchema } from './types/briefing.schema'
import { HENDERSONVILLE_FIXTURE } from './evals/fixtures/hendersonvilleBriefing.fixture'
import { BriefingAnnotationHandler } from './briefingAnnotation.handler'
import type {
  BriefingContextResult,
  BriefingContextService,
} from './services/briefingContext.service'
import type { BriefingNotesService } from './services/briefingNotes.service'
import { extractHighlight } from './services/extractHighlight'
import {
  buildSystemPrompt,
  todayInTimezone,
} from './services/systemPromptBuilder'

// The tool matrix for briefing chat. Every tool-gating input is crossed, and
// for each the handler must register the same tool list and tool
// configuration the pre-registry service did, with a prompt byte-identical to
// the pure builder given that list.
//
// The baseline (expectedTools, assertToolConfig) is a hand-written SPEC of that
// behavior, not a copy of deleted code. It was checked once against
// origin/main's pre-registry BriefingChatsService (all 40 cases passed there);
// from here on it is the contract.

const USER_ID = 42
const ORG_SLUG = 'org-hendersonville'
const SCOPE = {
  mode: 'serve',
  base: 'voters',
  state: 'NC',
  districtType: 'City',
  districtName: 'Hendersonville',
} as const

const JSON_ARTIFACT = JSON.stringify(
  BriefingSchema.parse({
    version: '1.0',
    generatedAt: '2026-05-01T00:00:00Z',
    generationModel: 'test-model',
    meeting: {
      citySlug: 'springfield',
      cityName: 'Springfield',
      state: 'OR',
      body: 'City Council',
      date: '2026-06-01',
      time: '6:30 PM',
      title: 'Regular Council Meeting',
      readTime: '8 min',
      sourceUrl: 'https://example.com/agenda.pdf',
      sourceType: 'agenda packet',
    },
    executiveSummary: {
      headline: 'Headline here',
      subheadline: 'Sub',
      priorityItemCount: 0,
      totalAgendaItems: 0,
    },
    priorityIssues: [],
    fullAgenda: [],
    fullAgendaSummary: 'summary',
    constituentData: {
      available: false,
      voterCount: null,
      topIssues: [],
      ideology: null,
    },
    footer: { preparedBy: 'GP', contactNote: 'contact' },
  }),
)

const ARTIFACTS: Array<[string, string, Annotation]> = [
  [
    'markdown, top-level',
    HENDERSONVILLE_FIXTURE.artifactContent,
    HENDERSONVILLE_FIXTURE.annotation,
  ],
  [
    'briefing JSON, anchored',
    JSON_ARTIFACT,
    {
      ...HENDERSONVILLE_FIXTURE.annotation,
      jsonPath: '/executiveSummary/headline',
      start: 0,
      end: 8,
    },
  ],
]

const DISTRICT = ['none', 'resolves-null', 'resolves'] as const
type District = (typeof DISTRICT)[number]

// The pre-registry service's registration order and gates.
const expectedTools = (
  key: boolean,
  district: District,
  notes: number,
): string[] => [
  'get_artifacts',
  ...(key ? ['web_search'] : []),
  ...(district === 'resolves'
    ? [
        'query_people_data',
        'describe_people_data',
        'get_district_issue_signals',
      ]
    : []),
  ...(notes > 0 ? ['get_my_notes'] : []),
]

const IN_DISTRICT_SQL = 'SELECT FirstName FROM people_data LIMIT 1'
const CALL = { toolCallId: 'matrix', messages: [] }

type Executable = {
  description?: string
  execute: (input: unknown, options: unknown) => Promise<unknown>
}
const executable = (tool: LlmTool | undefined): Executable => {
  expect(tool).toBeDefined()
  expect(tool).toHaveProperty('execute')
  return tool as unknown as Executable
}

const assertToolConfig = async (
  tools: Record<string, LlmTool>,
  deps: {
    key: boolean
    district: District
    notes: number
    query: ReturnType<typeof vi.fn>
    notesService: BriefingNotesService
    briefingId: string
    artifactContent: string
  },
): Promise<void> => {
  await expect(
    executable(tools.get_artifacts).execute({}, CALL),
  ).resolves.toBeDefined()

  if (deps.key) {
    expect(tools.web_search?.execute).toEqual(expect.any(Function))
  }

  if (deps.district === 'resolves') {
    const people = executable(tools.query_people_data)
    const abortSignal = new AbortController().signal
    await people.execute({ sql: IN_DISTRICT_SQL }, { ...CALL, abortSignal })
    expect(deps.query).toHaveBeenCalledWith(SCOPE, IN_DISTRICT_SQL, abortSignal)
    expect(executable(tools.describe_people_data)).toBeDefined()
  }

  if (deps.notes > 0) {
    const load = vi.mocked(deps.notesService.loadNotesForChat)
    load.mockClear()
    await executable(tools.get_my_notes).execute({}, CALL)
    expect(load).toHaveBeenCalledWith({
      userId: USER_ID,
      briefingId: deps.briefingId,
      artifactContent: deps.artifactContent,
    })
  }
}

const CASES = ARTIFACTS.flatMap(([label, content, annotation]) =>
  [true, false].flatMap((key) =>
    DISTRICT.flatMap((district) =>
      [0, 2].map(
        (notes) => [label, key, district, notes, content, annotation] as const,
      ),
    ),
  ),
)

describe('briefing chat prompt and tool matrix', () => {
  const originalKey = process.env.BRAVE_API_KEY
  afterAll(() => {
    process.env.BRAVE_API_KEY = originalKey
  })

  it.each(CASES)(
    '%s, key=%s, district=%s, notes=%s',
    async (_label, key, district, notes, artifactContent, annotation) => {
      if (key) process.env.BRAVE_API_KEY = 'test-key'
      else delete process.env.BRAVE_API_KEY

      const { briefing, user, office } = HENDERSONVILLE_FIXTURE
      const loaded = {
        annotation,
        briefing,
        artifactContent,
        user,
        office,
        organizationSlug: ORG_SLUG,
        organization: {
          ownerId: 9,
          overrideDistrictId: null,
          positionId: null,
        },
      } as BriefingContextResult

      const briefingContext = {
        // Answers only for the right caller and conversation, so a handler
        // that looked something up under the wrong id would fail here.
        loadContextByConversation: vi.fn(
          (conversationId: string, userId: number) =>
            conversationId === annotation.chatConversationId &&
            userId === USER_ID
              ? Promise.resolve(loaded)
              : Promise.reject(new Error('wrong key')),
        ),
      } as unknown as BriefingContextService
      const notesService = {
        countNotesForUser: vi.fn(
          (args: { userId: number; briefingId: string }) =>
            Promise.resolve(
              args.userId === USER_ID && args.briefingId === briefing.id
                ? notes
                : 0,
            ),
        ),
        loadNotesForChat: vi.fn(() => Promise.resolve([])),
      } as unknown as BriefingNotesService
      const query = vi.fn().mockResolvedValue({ ok: true })
      const scope = vi.fn((slug: string) =>
        Promise.resolve(
          district === 'resolves' && slug === ORG_SLUG ? SCOPE : null,
        ),
      )
      const peopleData =
        district === 'none'
          ? undefined
          : ({ query, scope } as never as PeopleDataService)

      const handler = new BriefingAnnotationHandler(
        briefingContext,
        notesService,
        peopleData,
      )

      const tools = expectedTools(key, district, notes)
      const parsed = BriefingSchema.safeParse(
        (() => {
          try {
            return JSON.parse(artifactContent) as unknown
          } catch {
            return null
          }
        })(),
      )
      const expectedPrompt = buildSystemPrompt({
        annotation,
        briefing,
        artifactContent,
        today: todayInTimezone(briefing.meetingTimezone),
        availableToolNames: tools,
        notesCount: notes,
        user,
        office,
        highlight: extractHighlight(artifactContent, annotation),
        parsed: parsed.success ? parsed.data : null,
      })

      const ctx = await handler.loadContext(
        annotation.chatConversationId!,
        USER_ID,
      )
      expect(ctx.conversationId).toBe(annotation.chatConversationId)
      expect(handler.buildSystemPrompt(ctx)).toBe(expectedPrompt)
      const registered = handler.buildTools(ctx)
      expect(Object.keys(registered)).toEqual(tools)
      await assertToolConfig(registered, {
        key,
        district,
        notes,
        query,
        notesService,
        briefingId: briefing.id,
        artifactContent,
      })
      expect(handler.models).toEqual([
        'bedrock.anthropic.claude-sonnet-4-6',
        'bedrock.anthropic.claude-opus-4-7',
      ])
      expect(handler.traceName).toBe('briefing-chat-stream')
      // District scoping is keyed on the briefing's own org, not the user.
      if (peopleData) {
        expect(scope).toHaveBeenCalledWith(ORG_SLUG, 'serve')
      } else {
        expect(scope).not.toHaveBeenCalled()
      }
    },
  )
})
