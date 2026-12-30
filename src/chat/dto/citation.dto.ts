import { z } from 'zod';
import { FusedChunk } from '../interfaces/search-chunks.interface';

export const MARKET_COMMENTARY_CHUNK_TYPE = 'MARKET_COMMENTARY' as const;
export const MARKET_COMMENTARY_FUND_LABEL = 'Market Commentary' as const;

function hasAsciiControlChar(value: string): boolean {
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i);
    if (code < 0x20 || code === 0x7f) {
      return true;
    }
  }
  return false;
}

export const HttpSourceUrlSchema = z
  .string({
    required_error: 'Source URL is required',
    invalid_type_error: 'Source URL must be a string',
  })
  .trim()
  .min(1, 'Source URL is required')
  .refine((value) => !hasAsciiControlChar(value), {
    message: 'Source URL must not contain control characters',
  })
  // Encode only literal spaces so URLs that already contain %20 are not double-encoded.
  .transform((value) => value.replace(/ /g, '%20'))
  .refine(
    (value) => {
      try {
        const parsed = new URL(value);
        return (
          (parsed.protocol === 'http:' || parsed.protocol === 'https:') &&
          parsed.hostname.length > 0
        );
      } catch {
        return false;
      }
    },
    { message: 'Source URL must be a valid HTTP or HTTPS URL' },
  );

const BaseCitationFieldsObjectSchema = z.object({
  documentId: z.string().trim().min(1, 'documentId is required'),
  documentTitle: z.string().trim().min(1, 'documentTitle is required'),
  chunkIndex: z
    .number()
    .int('chunkIndex must be an integer')
    .nonnegative('chunkIndex must be non-negative'),
  rrfScore: z
    .number()
    .finite('rrfScore must be finite')
    .nonnegative('rrfScore must be non-negative'),
  amc: z
    .string({
      required_error: 'AMC name is required',
      invalid_type_error: 'AMC name must be a string',
    })
    .trim()
    .min(1, 'AMC name is required'),
  fundName: z
    .string({
      required_error: 'Fund name is required',
      invalid_type_error: 'Fund name must be a string',
    })
    .trim()
    .min(1, 'Fund name is required'),
  fundSymbol: z.string().trim().min(1, 'Fund symbol cannot be empty').nullable(),
  period: z
    .string({
      required_error: 'Period is required',
      invalid_type_error: 'Period must be a string',
    })
    .trim()
    .regex(/^\d{4}-(0[1-9]|1[0-2])$/, 'period must match YYYY-MM'),
  filename: z
    .string({
      required_error: 'Filename is required',
      invalid_type_error: 'Filename must be a string',
    })
    .trim()
    .min(1, 'Filename is required'),
  pageNumber: z
    .number({
      required_error: 'pageNumber is required',
      invalid_type_error: 'pageNumber must be a number',
    })
    .int('pageNumber must be an integer')
    .positive('pageNumber must be a positive integer'),
  sourceUrl: HttpSourceUrlSchema,
});

export const BaseCitationFieldsSchema = BaseCitationFieldsObjectSchema.readonly();

export const CitationSchema = BaseCitationFieldsObjectSchema.extend({
  formattedLine: z.string().trim().min(1, 'formattedLine is required'),
}).readonly();

export type CitationDto = z.infer<typeof CitationSchema>;

type ValidatedBaseCitation = z.infer<typeof BaseCitationFieldsSchema>;

export interface CitationValidationIssue {
  readonly path: string;
  readonly message: string;
}

export class CitationValidationError extends Error {
  readonly chunkId: string;
  readonly issues: readonly CitationValidationIssue[];

  constructor(chunkId: string, issues: readonly CitationValidationIssue[]) {
    const detail = issues.map((issue) => `${issue.path}: ${issue.message}`).join('; ');
    super(`Citation validation failed for chunk "${chunkId}": ${detail}`);
    this.name = 'CitationValidationError';
    this.chunkId = chunkId;
    this.issues = Object.freeze(issues.map((issue) => Object.freeze({ ...issue })));
    Object.setPrototypeOf(this, new.target.prototype);
  }
}

export function normalizeFundSymbol(raw: string | null | undefined): string | null {
  if (raw === null || raw === undefined) {
    return null;
  }
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    return trimmed.length === 0 ? null : trimmed;
  }
  return raw as never;
}

export function resolveFundNameForCitation(chunk: FusedChunk): unknown {
  if (
    chunk.chunkType === MARKET_COMMENTARY_CHUNK_TYPE &&
    (chunk.fundName === null || chunk.fundName === undefined)
  ) {
    return MARKET_COMMENTARY_FUND_LABEL;
  }
  return chunk.fundName;
}

/**
 * Builds the composite deduplication key for a validated citation.
 * Includes sourceUrl because 6 distinct AMCs in PostgreSQL share generic filenames
 * such as "FMR-March-2024.pdf" on identical page numbers.
 */
export function buildCitationDedupKey(
  sourceUrl: string,
  filename: string,
  pageNumber: number,
): string {
  return `${sourceUrl}\u0000${filename.toLowerCase()}\u0000${pageNumber}`;
}

export function formatCitationLine(fields: {
  readonly index: number;
  readonly amc: string;
  readonly fundName: string;
  readonly fundSymbol: string | null;
  readonly period: string;
  readonly filename: string;
  readonly pageNumber: number;
  readonly sourceUrl: string;
}): string {
  const fundPart =
    fields.fundSymbol !== null
      ? `${fields.fundName} (${fields.fundSymbol})`
      : fields.fundName;
  return `[${fields.index}] ${fields.amc} — ${fundPart} | ${fields.period} | ${fields.filename}, p. ${fields.pageNumber} | ${fields.sourceUrl}`;
}

/**
 * Validates every retrieved chunk strictly BEFORE deduplicating so corrupt sibling parts
 * can never hide behind a valid chunk sharing the same page key.
 */
export function validateAndFormatCitations(
  chunks: readonly FusedChunk[],
): readonly CitationDto[] {
  // Pass 1: Validate every chunk strictly before deduplication (O(K)).
  const validated: ValidatedBaseCitation[] = [];
  for (const chunk of chunks) {
    const parsed = BaseCitationFieldsSchema.safeParse({
      documentId: chunk.documentId,
      documentTitle: chunk.documentTitle,
      chunkIndex: chunk.chunkIndex,
      rrfScore: Number(chunk.rrfScore.toFixed(6)),
      amc: chunk.amc,
      fundName: resolveFundNameForCitation(chunk),
      fundSymbol: normalizeFundSymbol(chunk.fundSymbol),
      period: chunk.period,
      filename: chunk.filename,
      pageNumber: chunk.pageNumber,
      sourceUrl: chunk.sourceUrl,
    });

    if (!parsed.success) {
      const issues: CitationValidationIssue[] = parsed.error.issues.map((issue) => ({
        path: issue.path.length > 0 ? issue.path.join('.') : '(root)',
        message: issue.message,
      }));
      throw new CitationValidationError(chunk.id, issues);
    }

    validated.push(parsed.data);
  }

  // Pass 2: Deduplicate in rank order so the highest-ranked chunk per page wins (O(K)).
  const dedupMap = new Map<string, ValidatedBaseCitation>();
  for (const item of validated) {
    const key = buildCitationDedupKey(item.sourceUrl, item.filename, item.pageNumber);
    if (!dedupMap.has(key)) {
      dedupMap.set(key, item);
    }
  }

  // Pass 3: Render sequential 1-based formatted lines and freeze outputs (O(K)).
  const citations: CitationDto[] = Array.from(dedupMap.values()).map((item, idx) => {
    const formattedLine = formatCitationLine({
      index: idx + 1,
      amc: item.amc,
      fundName: item.fundName,
      fundSymbol: item.fundSymbol,
      period: item.period,
      filename: item.filename,
      pageNumber: item.pageNumber,
      sourceUrl: item.sourceUrl,
    });
    return Object.freeze(
      CitationSchema.parse({
        ...item,
        formattedLine,
      }),
    );
  });

  return Object.freeze(citations);
}
