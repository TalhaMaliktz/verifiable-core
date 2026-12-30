import { Module } from '@nestjs/common';
import { ChatController } from './chat.controller';
import { ChatService } from './chat.service';
import { ChatFactory } from './chat.factory';
import { GeminiChatProvider } from './providers/gemini-chat.provider';
import { OllamaChatProvider } from './providers/ollama-chat.provider';
import { CoreAnswerGenerator } from './decorators/core-answer.generator';
import { CitationFormatterDecorator } from './decorators/citation-formatter.decorator';
import {
  ANSWER_GENERATOR,
  CORE_ANSWER_GENERATOR,
} from './interfaces/answer-generator.interface';
import { PrismaModule } from '../prisma/prisma.module';
import { EmbeddingModule } from '../embedding/embedding.module';

@Module({
  imports: [PrismaModule, EmbeddingModule],
  controllers: [ChatController],
  providers: [
    ChatService,
    ChatFactory,
    GeminiChatProvider,
    OllamaChatProvider,
    CoreAnswerGenerator,
    {
      provide: CORE_ANSWER_GENERATOR,
      useExisting: CoreAnswerGenerator,
    },
    CitationFormatterDecorator,
    {
      provide: ANSWER_GENERATOR,
      useExisting: CitationFormatterDecorator,
    },
  ],
  exports: [ANSWER_GENERATOR, CitationFormatterDecorator],
})
export class ChatModule {}