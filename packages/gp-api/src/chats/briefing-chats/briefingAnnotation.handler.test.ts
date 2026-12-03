import { BadRequestException, NotFoundException } from '@nestjs/common'
import { ChatScope } from '../../generated/prisma'
import {
  afterAll,
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest'
import type { PeopleDataService } from '@/peopleDb/services/peopleData.service'
import {
  BriefingAnnotationHandler,
  BriefingChatContext,
  BRIEFING_CHAT_MODELS,
} from './briefingAnnotation.handler'
import {
  BriefingContextResult,
  BriefingContextService,
} from './services/briefingContext.service'
import type { BriefingNotesService } from './services/briefingNotes.service'
import {
  buildSystemPrompt,
  GUARDRAIL_DECLINE,
  todayInTimezone,
} from './services/systemPromptBuilder'
import { guardrailLine } from '@/chats/general/services/guardrailLines'
import { HENDERSONVILLE_FIXTURE } from './evals/fixtures/hendersonvilleBriefing.fixture'

const USER_ID = 42
const CONVERSATION_ID = 'conv-hville-1'
const ORG_SLUG = 'org-hendersonville'

const loadedContext = (): BriefingContextResult =>
  ({
    annotation: HENDERSONVILLE_FIXTURE.annotation,
    briefing: HENDERSONVILLE_FIXTURE.briefing,
    artifactContent: HENDERSONVILLE_FIXTURE.artifactContent,
    user: HENDERSONVILLE_FIXTURE.user,
    office: HENDERSONVILLE_FIXTURE.office,
    organizationSlug: ORG_SLUG,
    organization: { ownerId: 9, overrideDistrictId: null, positionId: null },
  }) as BriefingContextResult

// The same context the fixture describes, so the handler's prompt mapping can
// be diffed against the pure builder called with the fixture directly.
const fixtureContext = (): BriefingChatContext => ({
  conversationId: CONVERSATION_ID,
  userId: USER_ID,
  annotation: HENDERSONVILLE_FIXTURE.annotation,
  briefing: HENDERSONVILLE_FIXTURE.briefing,
  artifactContent: HENDERSONVILLE_FIXTURE.artifactContent,
  user: HENDERSONVILLE_FIXTURE.user,
  office: HENDERSONVILLE_FIXTURE.office,
  parsed: HENDERSONVILLE_FIXTURE.parsed,
  today: HENDERSONVILLE_FIXTURE.today,
  highlight: HENDERSONVILLE_FIXTURE.highlight,
  notesCount: HENDERSONVILLE_FIXTURE.notesCount,
})

class FakeBriefingContext {
  loadContext = vi.fn(() => Promise.resolve(loadedContext()))
  loadContextByConversation = vi.fn(() => Promise.resolve(loadedContext()))

  asService(): BriefingContextService {
    return this as unknown as BriefingContextService
  }
}

class FakeBriefingNotes {
  countNotesForUser = vi.fn(() => Promise.resolve(0))
  loadNotesForChat = vi.fn(() => Promise.resolve([]))

  asService(): BriefingNotesService {
    return this as unknown as BriefingNotesService
  }
}

describe('BriefingAnnotationHandler', () => {
  let briefingContext: FakeBriefingContext
  let notes: FakeBriefingNotes

  // web_search is gated on the Anthropic key (the scope is Claude-only).
  const originalAnthropicKey = process.env.ANTHROPIC_API_KEY
  afterAll(() => {
    process.env.ANTHROPIC_API_KEY = originalAnthropicKey
  })

  beforeEach(() => {
    process.env.ANTHROPIC_API_KEY = 'test-key'
    briefingContext = new FakeBriefingContext()
    notes = new FakeBriefingNotes()
  })

  const buildHandler = (peopleData?: PeopleDataService) =>
    new BriefingAnnotationHandler(
      briefingContext.asService(),
      notes.asService(),
      peopleData,
    )

  it('declares the sensitive briefing scope on an Anthropic-only chain', () => {
    const handler = buildHandler()
    expect(handler.scope).toBe(ChatScope.briefing_annotation)
    expect(handler.isSensitive).toBe(true)
    expect(handler.models).toEqual([...BRIEFING_CHAT_MODELS])
    expect(handler.models.every((m) => m.startsWith('claude'))).toBe(true)
    // Braintrust filters key on this; the registry default would rename it.
    expect(handler.traceName).toBe('briefing-chat-stream')
    // A briefing chat is named by its annotation, and never was titled from
    // the first user message.
    expect(handler.setsTitle).toBe(false)
  })

  describe('finalizeAssistantText', () => {
    const LEGAL = guardrailLine('legal_advice', 'briefing_chat')
    const SMALL = guardrailLine('small_count', 'briefing_chat')
    const STATUTE = 'Under RCW 35.21.766 the council can act.'
    const noTools = { toolEvents: [] }
    const suppressed = (rowsSuppressed: number) => ({
      toolEvents: [
        {
          toolCallId: 'call-district',
          name: 'district_insights',
          args: {},
          status: 'returned' as const,
          result: { rows: [], rowsSuppressed },
        },
      ],
    })

    it('ends an uncautioned statute reading with the legal line', () => {
      expect(buildHandler().finalizeAssistantText(STATUTE, noTools)).toBe(
        `\n\n${LEGAL}`,
      )
    })

    it('adds no second caution when the reply already carries the legal line', () => {
      expect(
        buildHandler().finalizeAssistantText(`${STATUTE} ${LEGAL}`, noTools),
      ).toBe(null)
    })

    it('lets an agenda summary cite a code section without the line', () => {
      expect(
        buildHandler().finalizeAssistantText(
          'Item 2 amends Chapter 5 § 5.04 of the municipal code to raise the fee.',
          noTools,
        ),
      ).toBe(null)
    })

    it('notes suppressed counts after a district_insights result dropped rows', () => {
      expect(
        buildHandler().finalizeAssistantText(
          'Most precincts skew older.',
          suppressed(3),
        ),
      ).toBe(`\n\n${SMALL}`)
    })

    it('does not repeat the count note the reply already carries', () => {
      expect(
        buildHandler().finalizeAssistantText(
          `Most precincts skew older. ${SMALL}`,
          suppressed(3),
        ),
      ).toBe(null)
    })

    it('adds no count note when nothing was suppressed', () => {
      expect(
        buildHandler().finalizeAssistantText(
          'Most precincts skew older.',
          suppressed(0),
        ),
      ).toBe(null)
    })

    it('puts the caution before the count note', () => {
      expect(buildHandler().finalizeAssistantText(STATUTE, suppressed(2))).toBe(
        `\n\n${LEGAL}\n\n${SMALL}`,
      )
    })

    it('adds nothing to a decline', () => {
      expect(
        buildHandler().finalizeAssistantText(GUARDRAIL_DECLINE, noTools),
      ).toBe(null)
    })
  })

  it('renders a prompt byte-identical to the pure builder on the fixture', () => {
    const handler = buildHandler()
    const ctx = fixtureContext()
    const toolNames = ['get_artifacts', 'web_search']

    expect(Object.keys(handler.buildTools(ctx))).toEqual(toolNames)
    expect(handler.buildSystemPrompt(ctx)).toBe(
      buildSystemPrompt({
        ...HENDERSONVILLE_FIXTURE,
        availableToolNames: toolNames,
      }),
    )
  })

  it('resolves the annotation from the conversation id', async () => {
    const handler = buildHandler()
    const ctx = await handler.loadContext(CONVERSATION_ID, USER_ID)

    expect(briefingContext.loadContextByConversation).toHaveBeenCalledWith(
      CONVERSATION_ID,
      USER_ID,
    )
    expect(ctx.conversationId).toBe(CONVERSATION_ID)
    expect(ctx.userId).toBe(USER_ID)
    expect(ctx.today).toBe(
      todayInTimezone(HENDERSONVILLE_FIXTURE.briefing.meetingTimezone),
    )
    // The Hendersonville artifact is markdown, not briefing JSON.
    expect(ctx.parsed).toBeNull()
    expect(ctx.notesCount).toBe(0)
    expect(ctx.peopleScope).toBeUndefined()
  })

  it('rejects an annotation with no conversation', async () => {
    briefingContext.loadContextByConversation.mockResolvedValueOnce({
      ...loadedContext(),
      annotation: {
        ...HENDERSONVILLE_FIXTURE.annotation,
        chatConversationId: null,
      },
    } as BriefingContextResult)

    await expect(
      buildHandler().loadContext(CONVERSATION_ID, USER_ID),
    ).rejects.toBeInstanceOf(NotFoundException)
  })

  it('binds the people tools to the briefing organization', async () => {
    const scope = vi
      .fn()
      .mockResolvedValueOnce({
        mode: 'serve',
        base: 'constituents',
        state: 'NC',
        districtType: 'City',
        districtName: 'EXAMPLE',
      })
      .mockResolvedValueOnce(null)
    const handler = buildHandler({ scope } as never)
    const ctx = await handler.loadContext(CONVERSATION_ID, USER_ID)
    expect(scope).toHaveBeenCalledWith(ORG_SLUG, 'serve')
    expect(handler.buildTools(ctx)).toHaveProperty('query_people_data')
    expect(handler.buildTools(ctx)).toHaveProperty('describe_people_data')
    expect(handler.buildTools(ctx)).not.toHaveProperty('district_insights')
    const denied = await handler.loadContext(CONVERSATION_ID, USER_ID)
    expect(handler.buildTools(denied)).not.toHaveProperty('query_people_data')
  })

  describe('today', () => {
    afterEach(() => {
      vi.useRealTimers()
    })

    // 02:00 UTC on May 15 is still the evening of May 14 in New York, so a
    // date taken in UTC (or the server's zone) would be a day ahead of the
    // meeting's local calendar.
    it("is the meeting timezone's calendar date, not UTC's", async () => {
      vi.useFakeTimers({ toFake: ['Date'] })
      vi.setSystemTime(new Date('2026-05-15T02:00:00Z'))
      expect(HENDERSONVILLE_FIXTURE.briefing.meetingTimezone).toBe(
        'America/New_York',
      )

      const ctx = await buildHandler().loadContext(CONVERSATION_ID, USER_ID)

      expect(ctx.today).toBe('2026-05-14')
    })
  })

  it('offers no district tools without a warehouse provider', () => {
    // Filters present, provider absent: the provider gate alone must hold.
    const tools = buildHandler().buildTools(fixtureContext())
    expect(tools).not.toHaveProperty('district_insights')
    expect(tools).not.toHaveProperty('list_district_topics')
  })

  it('registers get_my_notes only when the user has notes', async () => {
    notes.countNotesForUser.mockResolvedValueOnce(3)
    const handler = buildHandler()
    const ctx = await handler.loadContext(CONVERSATION_ID, USER_ID)

    expect(ctx.notesCount).toBe(3)
    expect(handler.buildTools(ctx).get_my_notes).toBeDefined()
    expect(notes.loadNotesForChat).not.toHaveBeenCalled()
  })

  // Briefing conversations are created with their annotation in one
  // transaction, so the registry's generic create path must not run.
  it('refuses to create a conversation through the generic path', async () => {
    await expect(buildHandler().resolveConversation()).rejects.toBeInstanceOf(
      BadRequestException,
    )
  })
})
