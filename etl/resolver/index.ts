import rawCatalog from './corpus-catalog.json';
import { FundAliasResolver } from './alias-resolver';
import {
  AliasMatchStrategy,
  CorpusAliasCatalog,
  CorpusAliasCatalogSchema,
} from './resolver.schema';

export * from './resolver.schema';
export * from './text-normalizer';
export * from './levenshtein';
export * from './strategies';
export * from './alias-resolver';
export * from './corpus-catalog.builder';
export * from './fund-symbol-backfill';

/**
 * Loads and schema-validates the checked-in corpus-derived alias catalog.
 */
export function loadDefaultCorpusCatalog(): CorpusAliasCatalog {
  return CorpusAliasCatalogSchema.parse(rawCatalog);
}

/**
 * Creates a FundAliasResolver backed by the checked-in corpus-derived alias catalog.
 */
export function createDefaultFundAliasResolver(
  strategies?: readonly AliasMatchStrategy[],
): FundAliasResolver {
  return new FundAliasResolver(loadDefaultCorpusCatalog(), strategies);
}
