import { z } from 'zod';

export const EntityKindSchema = z.enum(['AMC', 'SERIES', 'FUND']);
export type EntityKind = z.infer<typeof EntityKindSchema>;

export const SymbolSourceSchema = z.enum([
  'PDF_SYMBOL_TABLE',
  'PDF_FACTSHEET_EXPLICIT',
  'MUFAP_OFFICIAL',
  'PSX_OFFICIAL',
]);
export type SymbolSource = z.infer<typeof SymbolSourceSchema>;

export const OFFICIAL_SYMBOL_PATTERN = /^[A-Za-z0-9][A-Za-z0-9()_ -]{1,23}$/;

const NonEmptyTrimmedStringSchema = z.string().trim().min(1);

/**
 * Canonical AMC, multi-series family, or mutual fund entry stored in the alias catalog.
 * Enforces nullable fundSymbol with mandatory symbolSource and evidenceRef provenance
 * so zero synthetic or unprovenanced tickers can ever enter the catalog.
 */
export const CanonicalEntitySchema = z
  .object({
    id: NonEmptyTrimmedStringSchema,
    kind: EntityKindSchema,
    amc: NonEmptyTrimmedStringSchema,
    fundName: NonEmptyTrimmedStringSchema.nullable(),
    fundSymbol: NonEmptyTrimmedStringSchema.nullable(),
    symbolSource: SymbolSourceSchema.nullable(),
    evidenceRef: NonEmptyTrimmedStringSchema.nullable(),
    series: NonEmptyTrimmedStringSchema.nullable(),
    aliases: z.array(NonEmptyTrimmedStringSchema).min(1).readonly(),
  })
  .superRefine((entity, ctx) => {
    if (entity.kind === 'FUND') {
      if (entity.fundName === null) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['fundName'],
          message: 'fundName is required for FUND entities',
        });
      }
      if (entity.fundSymbol !== null) {
        if (!OFFICIAL_SYMBOL_PATTERN.test(entity.fundSymbol) || /^\d{4}$/.test(entity.fundSymbol)) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: ['fundSymbol'],
            message: `Invalid official fundSymbol format: "${entity.fundSymbol}"`,
          });
        }
        if (entity.symbolSource === null) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: ['symbolSource'],
            message: 'symbolSource is required whenever fundSymbol is non-null',
          });
        }
        if (entity.evidenceRef === null) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: ['evidenceRef'],
            message: 'evidenceRef is required whenever fundSymbol is non-null',
          });
        }
      } else {
        if (entity.symbolSource !== null) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: ['symbolSource'],
            message: 'symbolSource must be null when fundSymbol is null',
          });
        }
        if (entity.evidenceRef !== null) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: ['evidenceRef'],
            message: 'evidenceRef must be null when fundSymbol is null',
          });
        }
      }
    } else {
      if (entity.fundName !== null) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['fundName'],
          message: `fundName must be null for ${entity.kind} entities`,
        });
      }
      if (entity.fundSymbol !== null) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['fundSymbol'],
          message: `fundSymbol must be null for ${entity.kind} entities`,
        });
      }
      if (entity.symbolSource !== null) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['symbolSource'],
          message: `symbolSource must be null for ${entity.kind} entities`,
        });
      }
      if (entity.evidenceRef !== null) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['evidenceRef'],
          message: `evidenceRef must be null for ${entity.kind} entities`,
        });
      }
    }

    if (entity.kind === 'SERIES' && entity.series === null) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['series'],
        message: 'series is required for SERIES entities',
      });
    }
    if (entity.kind === 'AMC' && entity.series !== null) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['series'],
        message: 'series must be null for AMC entities',
      });
    }
  })
  .readonly();

export type CanonicalEntity = z.infer<typeof CanonicalEntitySchema>;

export const CorpusAliasCatalogSchema = z
  .object({
    version: z.literal(1),
    generatedAt: z
      .string()
      .trim()
      .refine((value) => !Number.isNaN(Date.parse(value)), {
        message: 'generatedAt must be a valid ISO timestamp',
      }),
    sourceSummary: z
      .object({
        amcCount: z.number().int().nonnegative(),
        seriesCount: z.number().int().nonnegative(),
        fundCount: z.number().int().nonnegative(),
        verifiedSymbolCount: z.number().int().nonnegative().optional(),
        symbollessFundCount: z.number().int().nonnegative().optional(),
      })
      .readonly(),
    entities: z.array(CanonicalEntitySchema).min(1).readonly(),
  })
  .readonly();

export type CorpusAliasCatalog = z.infer<typeof CorpusAliasCatalogSchema>;

export type AliasResolutionStatus = 'EXACT' | 'FUZZY' | 'AMBIGUOUS' | 'NONE';

export interface AliasMatchCandidate {
  readonly entity: CanonicalEntity;
  readonly matchedAlias: string;
  readonly distance: number;
  readonly confidence: number;
}

export type AliasResolutionResult =
  | {
      readonly status: 'EXACT';
      readonly query: string;
      readonly normalizedQuery: string;
      readonly strategy: string;
      readonly confidence: 1;
      readonly distance: 0;
      readonly matchedAlias: string;
      readonly entity: CanonicalEntity;
    }
  | {
      readonly status: 'FUZZY';
      readonly query: string;
      readonly normalizedQuery: string;
      readonly strategy: string;
      readonly confidence: number;
      readonly distance: number;
      readonly matchedAlias: string;
      readonly entity: CanonicalEntity;
    }
  | {
      readonly status: 'AMBIGUOUS';
      readonly query: string;
      readonly normalizedQuery: string;
      readonly strategy: string;
      readonly confidence: number;
      readonly candidates: readonly AliasMatchCandidate[];
    }
  | {
      readonly status: 'NONE';
      readonly query: string;
      readonly normalizedQuery: string;
      readonly strategy: 'NONE';
      readonly confidence: 0;
    };

export interface AliasIndex {
  readonly entitiesById: ReadonlyMap<string, CanonicalEntity>;
  readonly aliasToEntityIds: ReadonlyMap<string, ReadonlySet<string>>;
  readonly compactAliasToEntityIds?: ReadonlyMap<string, ReadonlySet<string>>;
  readonly normalizedAliases: readonly string[];
  readonly amcNames: ReadonlySet<string>;
}

/**
 * Strategy contract enabling exact, prefix-trie, or fuzzy matchers to swap cleanly
 * without changing FundAliasResolver or downstream callers.
 */
export interface AliasMatchStrategy {
  readonly name: string;
  match(rawQuery: string, normalizedQuery: string, index: AliasIndex): AliasResolutionResult;
}

export interface ResolvedMetadataFilter {
  readonly amc: string;
  readonly fundSymbol: string | null;
  readonly series: string | null;
}
