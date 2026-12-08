import { Module } from '@nestjs/common'
import { generateObject, generateText, streamText } from 'ai'
import {
  GENERATE_OBJECT_TOKEN,
  GENERATE_TEXT_TOKEN,
  LlmService,
  STREAM_TEXT_TOKEN,
} from './services/llm.service'

@Module({
  providers: [
    LlmService,
    { provide: STREAM_TEXT_TOKEN, useValue: streamText },
    { provide: GENERATE_TEXT_TOKEN, useValue: generateText },
    { provide: GENERATE_OBJECT_TOKEN, useValue: generateObject },
  ],
  exports: [LlmService],
})
export class LlmModule {}
