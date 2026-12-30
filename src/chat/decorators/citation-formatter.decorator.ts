import { Inject, Injectable } from '@nestjs/common';
import { validateAndFormatCitations } from '../dto/citation.dto';
import {
  AnswerGenerationInput,
  CORE_ANSWER_GENERATOR,
  GeneratedAnswer,
} from '../interfaces/answer-generator.interface';
import type { IAnswerGenerator } from '../interfaces/answer-generator.interface';

@Injectable()
export class CitationFormatterDecorator implements IAnswerGenerator {
  constructor(
    @Inject(CORE_ANSWER_GENERATOR)
    private readonly inner: IAnswerGenerator,
  ) {}

  async generate(input: AnswerGenerationInput): Promise<GeneratedAnswer> {
    if (input.chunks.length === 0) {
      const base = await this.inner.generate(input);
      return Object.freeze({
        ...base,
        sourcesUsed: 0,
        citations: Object.freeze([]),
        formattedCitations: Object.freeze([]),
      });
    }

    // Validate and format citations BEFORE invoking the chat model so corrupt provenance fails fast.
    const citations = validateAndFormatCitations(input.chunks);
    const baseAnswer = await this.inner.generate(input);
    const formattedCitations = Object.freeze(
      citations.map((citation) => citation.formattedLine),
    );

    return Object.freeze({
      ...baseAnswer,
      sourcesUsed: citations.length,
      citations,
      formattedCitations,
    });
  }
}
