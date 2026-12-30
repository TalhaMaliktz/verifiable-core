import { CitationDto } from '../dto/citation.dto';
import { FusedChunk } from './search-chunks.interface';

export const CORE_ANSWER_GENERATOR = Symbol('CORE_ANSWER_GENERATOR');
export const ANSWER_GENERATOR = Symbol('ANSWER_GENERATOR');

export interface AnswerGenerationInput {
  readonly query: string;
  readonly chunks: readonly FusedChunk[];
}

export interface GeneratedAnswer {
  readonly query: string;
  readonly answer: string;
  readonly sourcesUsed: number;
  readonly citations: readonly CitationDto[];
  readonly formattedCitations: readonly string[];
}

export interface IAnswerGenerator {
  generate(input: AnswerGenerationInput): Promise<GeneratedAnswer>;
}
