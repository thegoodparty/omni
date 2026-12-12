import { defaultProvider } from '@aws-sdk/credential-provider-node'
import { Module } from '@nestjs/common'
import { generateObject, generateText, streamText } from 'ai'
import { AgentWebModule } from '@/agents/tools/agentWeb.module'
import {
  GENERATE_OBJECT_TOKEN,
  GENERATE_TEXT_TOKEN,
  LlmService,
  STREAM_TEXT_TOKEN,
} from './services/llm.service'
import { WebGroundedCompletionService } from './services/webGroundedCompletion.service'
import {
  AgentCoreWebAnswerTransport,
  WEB_ANSWER_CREDENTIALS,
  WEB_ANSWER_TRANSPORT,
} from './services/webAnswerTransport'

@Module({
  imports: [AgentWebModule],
  providers: [
    LlmService,
    WebGroundedCompletionService,
    AgentCoreWebAnswerTransport,
    { provide: WEB_ANSWER_CREDENTIALS, useFactory: () => defaultProvider() },
    { provide: WEB_ANSWER_TRANSPORT, useExisting: AgentCoreWebAnswerTransport },
    { provide: STREAM_TEXT_TOKEN, useValue: streamText },
    { provide: GENERATE_TEXT_TOKEN, useValue: generateText },
    { provide: GENERATE_OBJECT_TOKEN, useValue: generateObject },
  ],
  exports: [LlmService, WebGroundedCompletionService],
})
export class LlmModule {}
