import { Inject, Injectable } from '@nestjs/common'
import { BedrockModelIdSchema } from '@/llm/bedrockInference'
import { ChatScope } from '../../../generated/prisma'
import {
  CHAT_SCOPE_HANDLERS,
  ChatScopeHandler,
} from '../types/chatScopeHandler'

@Injectable()
export class ChatScopeRegistry {
  private readonly byScope = new Map<ChatScope, ChatScopeHandler>()

  constructor(@Inject(CHAT_SCOPE_HANDLERS) handlers: ChatScopeHandler[]) {
    for (const handler of handlers) {
      // Reject an unsupported model in a sensitive scope before its first turn.
      if (handler.isSensitive) {
        const offending = handler.models.filter(
          (m) => !BedrockModelIdSchema.safeParse(m).success,
        )
        if (handler.models.length === 0 || offending.length > 0) {
          throw new Error(
            `Sensitive chat scope "${handler.scope}" must declare a ` +
              `non-empty supported Claude model chain; offending models: ` +
              `${offending.join(', ') || '(none configured)'}`,
          )
        }
      }
      this.byScope.set(handler.scope, handler)
    }
  }

  has(scope: ChatScope): boolean {
    return this.byScope.has(scope)
  }

  get(scope: ChatScope): ChatScopeHandler | undefined {
    return this.byScope.get(scope)
  }
}
