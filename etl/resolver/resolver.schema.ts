import { z } from 'zod';

export const EntityKindSchema = z.enum(['AMC', 'SERIES', 'FUND']);
export type EntityKind = z.infer<typeof EntityKindSchema>;

const NonEmptyTrimmedStringSchema = z.string().trim().min(1);

/**
 * Canonical AMC, multi-series family, or mutual fund entry stored in the alias catalog.
 * Enforces kind-specific nullability invariants so callers never receive half-populated entities.
 */
export const CanonicalEntitySchema = z
  .object({
    id: NonEmptyTrimmedStringSchema,
    kind: EntityKindSchema,
    amc: NonEmptyTrimmedStringSchema,
    fundName: NonEmptyTrimmedStringSchema.nullable(),
    fundSymbol: NonEmptyTrimmedStringSchema.nullable(),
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
      if (entity.fundSymbol === null) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['fundSymbol'],
          message: 'fundSymbol is required for FUND entities',
        });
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
