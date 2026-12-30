import { Injectable, Logger } from '@nestjs/common';
import { ChatFactory } from '../chat.factory';
import {
  MARKET_COMMENTARY_CHUNK_TYPE,
  MARKET_COMMENTARY_FUND_LABEL,
} from '../dto/citation.dto';
import {
  AnswerGenerationInput,
  GeneratedAnswer,
  IAnswerGenerator,
} from '../interfaces/answer-generator.interface';

@Injectable()
export class CoreAnswerGenerator implements IAnswerGenerator {
  private readonly logger = new Logger(CoreAnswerGenerator.name);

  constructor(private readonly chatFactory: ChatFactory) {}

  async generate(input: AnswerGenerationInput): Promise<GeneratedAnswer> {
    const formattedContext = input.chunks
      .map((chunk) => {
        const amc = chunk.amc ?? 'Unknown AMC';
        const fundLabel =
          chunk.fundName ??
          (chunk.chunkType === MARKET_COMMENTARY_CHUNK_TYPE
            ? MARKET_COMMENTARY_FUND_LABEL
            : chunk.documentTitle);
        const period = chunk.period ?? 'Unknown Period';
        const filename = chunk.filename ?? chunk.documentTitle;
        const page = chunk.pageNumber ?? 'Unknown Page';

        return `[AMC: "${amc}" | Fund: "${fundLabel}" | Period: ${period} | Filename: "${filename}" | Page: ${page} | Chunk: ${chunk.chunkIndex}]\n${chunk.text}`;
      })
      .join('\n\n---\n\n');

    const systemPrompt = `You are an expert mutual fund research assistant.
Answer the user's question using ONLY the provided context.
For every factual claim, cite the exact source report filename and page number using the format: [Filename, p. X].
If multiple reports contain relevant information, synthesize the insights and cite all applicable sources.
If the context does not contain enough information, clearly state that you do not know.`;

    const userPrompt = `CONTEXT:\n${formattedContext}\n\nUSER QUESTION:\n${input.query}`;

    this.logger.log('Delegating text generation to active chat provider...');
    const chatProvider = this.chatFactory.getProvider();
    const finalAnswer = await chatProvider.generateAnswer(systemPrompt, userPrompt);

    return Object.freeze({
      query: input.query,
      answer: finalAnswer,
      sourcesUsed: 0,
      citations: Object.freeze([]),
      formattedCitations: Object.freeze([]),
    });
  }
}
