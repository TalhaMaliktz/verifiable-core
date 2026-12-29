import { deepFreeze } from '../records/fund-record.normalizer';
import {
  AliasIndex,
  AliasMatchStrategy,
  AliasResolutionResult,
  CanonicalEntity,
  CorpusAliasCatalog,
  CorpusAliasCatalogSchema,
  ResolvedMetadataFilter,
} from './resolver.schema';
import { ExactAliasStrategy, LevenshteinFuzzyStrategy } from './strategies';
import { normalizeAliasKey } from './text-normalizer';

function registerAlias(
  aliasMap: Map<string, Set<string>>,
  rawAlias: string,
  entityId: string,
): void {
  const key = normalizeAliasKey(rawAlias);
  if (key.length === 0) {
    return;
  }
  let bucket = aliasMap.get(key);
  if (!bucket) {
    bucket = new Set<string>();
    aliasMap.set(key, bucket);
  }
  bucket.add(entityId);
}

/**
 * Validates the alias catalog and builds an immutable O(1) lookup index.
 * Duplicate entity IDs throw loudly so corrupt catalogs never load silently.
 */
export function buildAliasIndex(catalog: CorpusAliasCatalog): AliasIndex {
  const validated = CorpusAliasCatalogSchema.parse(catalog);
  const entitiesById = new Map<string, CanonicalEntity>();
  const mutableAliasMap = new Map<string, Set<string>>();
  const amcNames = new Set<string>();

  for (const entity of validated.entities) {
    if (entitiesById.has(entity.id)) {
      throw new Error(`Duplicate canonical entity id in alias catalog: "${entity.id}"`);
    }
    entitiesById.set(entity.id, deepFreeze(entity));
    amcNames.add(entity.amc);

    for (const alias of entity.aliases) {
      registerAlias(mutableAliasMap, alias, entity.id);
    }
    if (entity.fundName !== null) {
      registerAlias(mutableAliasMap, entity.fundName, entity.id);
    }
    if (entity.fundSymbol !== null) {
      registerAlias(mutableAliasMap, entity.fundSymbol, entity.id);
    }
  }

  const aliasToEntityIds = new Map<string, ReadonlySet<string>>();
  for (const [alias, ids] of mutableAliasMap.entries()) {
    aliasToEntityIds.set(alias, ids);
  }

  const normalizedAliases = Object.freeze(Array.from(aliasToEntityIds.keys()).sort());
  return Object.freeze({
    entitiesById,
    aliasToEntityIds,
    normalizedAliases,
    amcNames,
  });
}

/**
 * Strategy-pattern coordinator resolving messy user text to canonical AMC, series,
 * or fund identifiers without touching PostgreSQL per query.
 */
export class FundAliasResolver {
  private readonly catalog: CorpusAliasCatalog;
  private readonly index: AliasIndex;
  private readonly strategies: readonly AliasMatchStrategy[];

  constructor(
    catalog: CorpusAliasCatalog,
    strategies?: readonly AliasMatchStrategy[],
  ) {
    this.catalog = deepFreeze(CorpusAliasCatalogSchema.parse(catalog));
    this.index = buildAliasIndex(this.catalog);
    this.strategies = Object.freeze(
      strategies ? [...strategies] : [new ExactAliasStrategy(), new LevenshteinFuzzyStrategy()],
    );
  }

  resolve(rawQuery: string): AliasResolutionResult {
    const normalizedQuery = normalizeAliasKey(rawQuery);
    if (normalizedQuery.length === 0) {
      return deepFreeze({
        status: 'NONE' as const,
        query: rawQuery,
        normalizedQuery,
        strategy: 'NONE' as const,
        confidence: 0 as const,
      });
    }

    for (const strategy of this.strategies) {
      const result = strategy.match(rawQuery, normalizedQuery, this.index);
      if (result.status !== 'NONE') {
        return deepFreeze(result);
      }
    }

    return deepFreeze({
      status: 'NONE' as const,
      query: rawQuery,
      normalizedQuery,
      strategy: 'NONE' as const,
      confidence: 0 as const,
    });
  }

  resolveFilter(rawQuery: string): ResolvedMetadataFilter | null {
    const result = this.resolve(rawQuery);
    if (result.status !== 'EXACT' && result.status !== 'FUZZY') {
      return null;
    }
    return deepFreeze({
      amc: result.entity.amc,
      fundSymbol: result.entity.fundSymbol,
      series: result.entity.series,
    });
  }

  getIndex(): AliasIndex {
    return this.index;
  }

  getCatalog(): CorpusAliasCatalog {
    return this.catalog;
  }

  getAmcNames(): readonly string[] {
    return Object.freeze(Array.from(this.index.amcNames).sort());
  }

  withStrategies(strategies: readonly AliasMatchStrategy[]): FundAliasResolver {
    return new FundAliasResolver(this.catalog, strategies);
  }
}
