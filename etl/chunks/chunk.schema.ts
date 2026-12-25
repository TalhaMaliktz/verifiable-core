import { z } from 'zod';
import {
  HttpUrlSchema,
  PageNumberSchema,
  PeriodStringSchema,
  Sha256Schema,
} from '../records/fund-record.schema';

export const NOMIC_DOCUMENT_PREFIX = 'search_document: ' as const;
export const NOMIC_QUERY_PREFIX = 'search_query: ' as const;
export const NOMIC_MAX_CONTEXT_TOKENS = 8192;
export const DEFAULT_SAFE_TOKEN_BUDGET = 7500;

export type TokenCounter = (text: string) => number;
export type NomicDocumentInput = `${typeof NOMIC_DOCUMENT_PREFIX}${string}`;
export type NomicQueryInput = `${typeof NOMIC_QUERY_PREFIX}${string}`;
export type ChunkType = 'FUND_FACTSHEET' | 'MARKET_COMMENTARY';

export type ChunkBuilderErrorCode =
  | 'MISSING_REQUIRED_FIELD'
  | 'INVALID_TOKEN_BUDGET'
  | 'ATOMIC_CORE_EXCEEDS_BUDGET'
  | 'INVALID_CHUNK_PAYLOAD';

export class ChunkBuilderError extends Error {
  readonly code: ChunkBuilderErrorCode;

  constructor(code: ChunkBuilderErrorCode, message: string) {
    super(message);
    this.name = 'ChunkBuilderError';
    this.code = code;
    Object.setPrototypeOf(this, new.target.prototype);
  }
}

/**
 * Formats chunk text for nomic-embed-text-v1.5 document indexing without double-prefixing.
 */
export function formatNomicDocumentInput(text: string): NomicDocumentInput {
  const trimmed = text.trim();
  if (trimmed.length === 0) {
    throw new ChunkBuilderError('INVALID_CHUNK_PAYLOAD', 'Document text cannot be empty');
  }
  if (trimmed.startsWith(NOMIC_DOCUMENT_PREFIX)) {
    throw new ChunkBuilderError(
      'INVALID_CHUNK_PAYLOAD',
      'Document text must not already start with the "search_document: " prefix',
    );
  }
  return `${NOMIC_DOCUMENT_PREFIX}${trimmed}`;
}

/**
 * Formats a user query for nomic-embed-text-v1.5 asymmetric retrieval parity.
 */
export function formatNomicQueryInput(query: string): NomicQueryInput {
  const trimmed = query.trim();
  if (trimmed.length === 0) {
    throw new ChunkBuilderError('INVALID_CHUNK_PAYLOAD', 'Query text cannot be empty');
  }
  if (trimmed.startsWith(NOMIC_QUERY_PREFIX)) {
    throw new ChunkBuilderError(
      'INVALID_CHUNK_PAYLOAD',
      'Query text must not already start with the "search_query: " prefix',
    );
  }
  return `${NOMIC_QUERY_PREFIX}${trimmed}`;
}

export const ChunkSourcePointerSchema = z
  .object({
    amc: z.string().trim().min(1, 'AMC name is required'),
    fund_name: z.string().trim().min(1, 'Fund name cannot be empty').nullable(),
    fund_symbol: z.string().trim().min(1, 'Fund symbol cannot be empty').nullable(),
    period: PeriodStringSchema,
    filename: z.string().trim().min(1, 'Filename is required'),
    local_path: z.string().trim().min(1, 'Local file path is required'),
    page_number: PageNumberSchema,
    source_url: HttpUrlSchema,
    sha256: Sha256Schema,
  })
  .readonly();

export type ChunkSourcePointer = z.infer<typeof ChunkSourcePointerSchema>;

function isNomicDocumentInput(value: string): value is NomicDocumentInput {
  return (
    value.startsWith(NOMIC_DOCUMENT_PREFIX) &&
    value.length > NOMIC_DOCUMENT_PREFIX.length
  );
}

export const BuiltDocumentChunkSchema = z
  .object({
    chunkType: z.enum(['FUND_FACTSHEET', 'MARKET_COMMENTARY']),
    text: z.string().trim().min(1, 'Chunk text is required'),
    embeddingInput: z
      .string()
      .refine(isNomicDocumentInput, {
        message: 'embeddingInput must start with "search_document: " and contain text',
      }),
    estimatedTokens: z
      .number()
      .int('estimatedTokens must be an integer')
      .positive('estimatedTokens must be positive')
      .max(
        NOMIC_MAX_CONTEXT_TOKENS,
        `estimatedTokens must not exceed ${NOMIC_MAX_CONTEXT_TOKENS}`,
      ),
    partIndex: z.number().int('partIndex must be an integer').nonnegative(),
    totalParts: z.number().int('totalParts must be an integer').positive(),
    sections: z.array(z.string().trim().min(1)).readonly(),
    customHeadings: z.array(z.string().trim().min(1)).readonly(),
    sourcePointer: ChunkSourcePointerSchema,
  })
  .superRefine((data, ctx) => {
    if (data.partIndex >= data.totalParts) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['partIndex'],
        message: 'partIndex must be strictly less than totalParts',
      });
    }
    if (data.text.startsWith(NOMIC_DOCUMENT_PREFIX)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['text'],
        message: 'Clean chunk text must not include the "search_document: " prefix',
      });
    }
    if (data.embeddingInput !== `${NOMIC_DOCUMENT_PREFIX}${data.text}`) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['embeddingInput'],
        message: 'embeddingInput must equal "search_document: " followed by text',
      });
    }
    if (data.chunkType === 'FUND_FACTSHEET' && data.sourcePointer.fund_name === null) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['sourcePointer', 'fund_name'],
        message: 'fund_name is required for FUND_FACTSHEET chunks',
      });
    }
  })
  .readonly();

export type BuiltDocumentChunk = z.infer<typeof BuiltDocumentChunkSchema>;
