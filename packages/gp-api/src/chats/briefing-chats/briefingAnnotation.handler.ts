import { BadRequestException, NotFoundException } from '@nestjs/common'
import { Annotation, ChatScope, MeetingBriefing } from '../../generated/prisma'
import { z } from 'zod'
import type { LlmTool } from '@/llm/services/llm.service'
import type { PeopleDataScope } from '@/peopleDb/query/peopleDataQuery'
import { chatPeopleTools } from '@/llm/tools/peopleData.tools'
import {
  buildGetMyNotesTool,
  Note,
  NotesProvider,
} from '@/llm/tools/getMyNotes.tool'
import { buildGetArtifactsTool } from '@/llm/tools/getArtifacts.tool'
import type { PeopleDataService } from '@/peopleDb/services/peopleData.service'
import { BriefingSchema } from '@/chats/briefing-chats/types/briefing.schema'
import type { FinalizeTurn } from '@/chats/services/chatStream.service'
import {
  composeAppendix,
  legalAdviceBackstop,
  smallCountBackstop,
} from '@/chats/general/services/guardrailBackstops'
import {
  ADVICE_SIGNALS,
  SECTION_MARK_SIGNAL,
} from '@/chats/general/services/professionalAdviceCheck'
import type {
  ChatScopeHandler,
  ResolveConversationResult,
} from '@/chats/general/types/chatScopeHandler'
import { BriefingArtifactsProvider } from './services/briefingArtifactsProvider'
import {
  BriefingContextOffice,
  BriefingContextResult,
  BriefingContextService,
  BriefingContextUser,
} from './services/briefingContext.service'
import { BriefingNotesService } from './services/briefingNotes.service'
import { extractHighlight, HighlightSnippet } from './services/extractHighlight'
import {
  buildSystemPrompt as buildBriefingSystemPrompt,
  todayInTimezone,
} from './services/systemPromptBuilder'

type ParsedBriefing = z.infer<typeof BriefingSchema>

// Sensitive scope: query_people_data can read constituent records and its
// rows flow back into the model context, so this scope runs Anthropic-only. The
// registry fails closed if any of these is not claude-routed.
export const BRIEFING_CHAT_MODELS = [
  'claude-sonnet-4-6',
  'claude-opus-4-7',
] as const

// Briefing replies describe agenda items whose material cites code sections
// ("item 2 amends § 5.04"), which is a summary, not a legal reading, so the
// bare section mark is not a signal on this chat. A named statute in a
// summary ("per RCW 35A.33") still draws the line: it points the reader at
// law, and the audit found no summary shape where that misled.
const BRIEFING_LEGAL_SIGNALS = ADVICE_SIGNALS.filter(
  (re) => re !== SECTION_MARK_SIGNAL,
)

// Braintrust filters key on this name, and it predates the registry's
// `${scope}-chat-stream` default, so the handler carries it explicitly.
export const BRIEFING_CHAT_TRACE_NAME = 'briefing-chat-stream'

const safeParseArtifact = (raw: string): ParsedBriefing | null => {
  let json: unknown
  try {
    json = JSON.parse(raw)
  } catch {
    return null
  }
  const parsed = BriefingSchema.safeParse(json)
  return parsed.success ? parsed.data : null
}

export const requireConversationId = (
  chatConversationId: string | null,
): string => {
  if (chatConversationId === null) {
    throw new NotFoundException(
      'Conversation not initialized for this annotation',
    )
  }
  return chatConversationId
}

class LazyNotesProvider implements NotesProvider {
  private cached: Promise<Note[]> | null = null

  constructor(
    private readonly notesService: BriefingNotesService,
    private readonly userId: number,
    private readonly briefingId: string,
    private readonly artifactContent: string,
  ) {}

  list(): Promise<Note[]> {
    if (this.cached === null) {
      const pending = this.notesService.loadNotesForChat({
        userId: this.userId,
        briefingId: this.briefingId,
        artifactContent: this.artifactContent,
      })
      this.cached = pending
      pending.catch(() => {
        if (this.cached === pending) this.cached = null
      })
    }
    return this.cached
  }
}

export interface BriefingChatContext {
  conversationId: string
  userId: number
  annotation: Annotation
  briefing: MeetingBriefing
  artifactContent: string
  user: BriefingContextUser | null
  office: BriefingContextOffice | null
  parsed: ParsedBriefing | null
  today: string
  highlight: HighlightSnippet | null
  notesCount: number
  peopleScope?: PeopleDataScope | null
}

// Not @Injectable: BriefingChatsService constructs the single instance from the
// deps it already holds, and briefing-chats.module republishes that instance
// under this class token, which is how briefing chat registers as a scope.
export class BriefingAnnotationHandler implements ChatScopeHandler<BriefingChatContext> {
  readonly scope = ChatScope.briefing_annotation
  readonly isSensitive = true
  readonly models = [...BRIEFING_CHAT_MODELS]
  readonly traceName = BRIEFING_CHAT_TRACE_NAME
  // A briefing chat is named by its annotation; it must not be titled from the
  // first user message on the shared route.
  readonly setsTitle = false

  constructor(
    private readonly briefingContext: BriefingContextService,
    private readonly notesService: BriefingNotesService,
    private readonly peopleData?: PeopleDataService,
  ) {}

  // A briefing conversation is created annotation-first, in one transaction
  // with its Annotation (POST /v1/briefing-chats), so the generic create path
  // cannot produce a usable one — it would leave a conversation no annotation
  // points at. Closing the hook here keeps the default from creating that row.
  async resolveConversation(): Promise<ResolveConversationResult> {
    throw new BadRequestException(
      'briefing_annotation conversations are created with their annotation',
    )
  }

  async loadContext(
    conversationId: string,
    userId: number,
  ): Promise<BriefingChatContext> {
    return this.toContext(
      await this.briefingContext.loadContextByConversation(
        conversationId,
        userId,
      ),
      userId,
    )
  }

  buildSystemPrompt(ctx: BriefingChatContext): string {
    return buildBriefingSystemPrompt({
      annotation: ctx.annotation,
      briefing: ctx.briefing,
      artifactContent: ctx.artifactContent,
      today: ctx.today,
      availableToolNames: Object.keys(this.assembleTools(ctx)),
      notesCount: ctx.notesCount,
      user: ctx.user,
      office: ctx.office,
      highlight: ctx.highlight,
      parsed: ctx.parsed,
    })
  }

  buildTools(ctx: BriefingChatContext): Record<string, LlmTool> {
    return this.assembleTools(ctx)
  }

  finalizeAssistantText(text: string, turn: FinalizeTurn): string | null {
    return composeAppendix([
      legalAdviceBackstop(text, 'briefing_chat', BRIEFING_LEGAL_SIGNALS),
      smallCountBackstop(text, 'briefing_chat', turn.toolEvents),
    ])
  }

  private async toContext(
    loaded: BriefingContextResult,
    userId: number,
  ): Promise<BriefingChatContext> {
    const { annotation, briefing, artifactContent, user, office } = loaded
    const conversationId = requireConversationId(annotation.chatConversationId)
    const [peopleScope, notesCount] = await Promise.all([
      this.peopleData?.scope(loaded.organizationSlug, 'serve'),
      this.notesService.countNotesForUser({
        userId,
        briefingId: briefing.id,
      }),
    ])
    return {
      conversationId,
      userId,
      annotation,
      briefing,
      artifactContent,
      user,
      office,
      parsed: safeParseArtifact(artifactContent),
      today: todayInTimezone(briefing.meetingTimezone),
      highlight: extractHighlight(artifactContent, annotation),
      notesCount,
      peopleScope,
    }
  }

  private assembleTools(ctx: BriefingChatContext): Record<string, LlmTool> {
    const tools: Record<string, LlmTool> = {}
    const artifactsProvider = new BriefingArtifactsProvider(
      ctx.parsed,
      ctx.briefing.id,
    )
    tools.get_artifacts = buildGetArtifactsTool({ provider: artifactsProvider })

    // Web search via Anthropic's native tool (briefing chat is Claude-only), so
    // queries stay within the enterprise agreement. Gated on the key here too
    // so the system prompt never advertises a tool that wasn't registered.
    if (process.env.ANTHROPIC_API_KEY) {
      tools.web_search = { kind: 'native_web_search', maxUses: 5 }
    }

    if (this.peopleData && ctx.peopleScope) {
      Object.assign(tools, chatPeopleTools(this.peopleData, ctx.peopleScope))
    }

    if (ctx.notesCount > 0) {
      const lazyProvider = new LazyNotesProvider(
        this.notesService,
        ctx.userId,
        ctx.briefing.id,
        ctx.artifactContent,
      )
      tools.get_my_notes = buildGetMyNotesTool({ provider: lazyProvider })
    }

    return tools
  }
}
