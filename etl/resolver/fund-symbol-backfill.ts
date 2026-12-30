import {
  CanonicalEntity,
  CorpusAliasCatalog,
  CorpusAliasCatalogSchema,
} from './resolver.schema';
import {
  cleanCorpusFundHeading,
  compactAliasKey,
  extractParentheticalSymbol,
  normalizeAliasKey,
} from './text-normalizer';

export type BackfillResolutionTier =
  | 'T1_FUND_NAME'
  | 'T2_CUSTOM_SECTION'
  | 'UNMATCHED';

export interface FundSymbolMatch {
  readonly fundSymbol: string | null;
  readonly canonicalFundName: string;
  readonly tier: Exclude<BackfillResolutionTier, 'UNMATCHED'>;
}

export interface MetricEntityResolution {
  readonly fundSymbol: string | null;
  readonly canonicalFundName: string;
}

export type PageSymbolEntry =
  | {
      readonly kind: 'RESOLVED';
      readonly fundSymbol: string | null;
      readonly canonicalFundName: string;
    }
  | { readonly kind: 'CONFLICT' };

export type PageSymbolMap = Map<string, PageSymbolEntry>;

export interface ChunkSymbolInput {
  readonly amc: string;
  readonly chunkType: string;
  readonly fundName: string | null;
  readonly text: string;
}

export interface MetricSymbolInput {
  readonly tenantId: string;
  readonly sourceSha256: string;
  readonly pageNumber: number;
  readonly amc: string;
  readonly fundName: string | null;
}

interface AmcBucket {
  readonly canonicalAmc: string;
  readonly aliasToEntities: ReadonlyMap<string, ReadonlySet<CanonicalEntity>>;
  readonly compactAliasToEntities: ReadonlyMap<string, ReadonlySet<CanonicalEntity>>;
}

export interface AmcScopedSymbolIndex {
  readonly bucketsByNormalizedAmc: ReadonlyMap<string, AmcBucket>;
  readonly amcAliasToBucketKey: ReadonlyMap<string, string>;
}

const CUSTOM_SECTION_PATTERN = /\[SECTION:\s*CUSTOM:([^\]]+)\]/g;

function addToEntityMap(
  targetMap: Map<string, Set<CanonicalEntity>>,
  key: string,
  entity: CanonicalEntity,
): void {
  if (key.length === 0) {
    return;
  }
  let bucket = targetMap.get(key);
  if (!bucket) {
    bucket = new Set<CanonicalEntity>();
    targetMap.set(key, bucket);
  }
  bucket.add(entity);
}

function addEntityAlias(
  aliasMap: Map<string, Set<CanonicalEntity>>,
  compactMap: Map<string, Set<CanonicalEntity>>,
  rawAlias: string | null,
  entity: CanonicalEntity,
  alwaysCompact: boolean,
): void {
  if (rawAlias === null) {
    return;
  }
  const key = normalizeAliasKey(rawAlias);
  if (key.length === 0) {
    return;
  }
  addToEntityMap(aliasMap, key, entity);

  const compactKey = compactAliasKey(key);
  if (
    compactKey.length > 0 &&
    (alwaysCompact || (key.length <= 18 && compactKey !== key))
  ) {
    addToEntityMap(compactMap, compactKey, entity);
  }
}

/**
 * Builds an immutable AMC-partitioned lookup index covering both verified-symbol funds
 * and symbolless funds so canonicalFundName still repairs cleanly without fake tickers.
 */
export function buildAmcScopedSymbolIndex(
  catalog: CorpusAliasCatalog,
): AmcScopedSymbolIndex {
  const validated = CorpusAliasCatalogSchema.parse(catalog);
  const amcAliasToBucketKey = new Map<string, string>();
  const rawBuckets = new Map<
    string,
    {
      canonicalAmc: string;
      aliasMap: Map<string, Set<CanonicalEntity>>;
      compactMap: Map<string, Set<CanonicalEntity>>;
    }
  >();

  for (const entity of validated.entities) {
    const bucketKey = normalizeAliasKey(entity.amc);
    if (bucketKey.length === 0) {
      continue;
    }
    amcAliasToBucketKey.set(bucketKey, bucketKey);

    if (entity.kind === 'AMC') {
      for (const alias of entity.aliases) {
        const aliasKey = normalizeAliasKey(alias);
        if (aliasKey.length > 0 && !amcAliasToBucketKey.has(aliasKey)) {
          amcAliasToBucketKey.set(aliasKey, bucketKey);
        }
      }
      continue;
    }

    if (entity.kind !== 'FUND' || entity.fundName === null) {
      continue;
    }

    let bucket = rawBuckets.get(bucketKey);
    if (!bucket) {
      bucket = {
        canonicalAmc: entity.amc,
        aliasMap: new Map<string, Set<CanonicalEntity>>(),
        compactMap: new Map<string, Set<CanonicalEntity>>(),
      };
      rawBuckets.set(bucketKey, bucket);
    }

    addEntityAlias(bucket.aliasMap, bucket.compactMap, entity.fundName, entity, false);
    addEntityAlias(bucket.aliasMap, bucket.compactMap, entity.fundSymbol, entity, true);
    for (const alias of entity.aliases) {
      addEntityAlias(bucket.aliasMap, bucket.compactMap, alias, entity, false);
    }
  }

  const bucketsByNormalizedAmc = new Map<string, AmcBucket>();
  for (const [bucketKey, raw] of rawBuckets.entries()) {
    bucketsByNormalizedAmc.set(
      bucketKey,
      Object.freeze({
        canonicalAmc: raw.canonicalAmc,
        aliasToEntities: raw.aliasMap,
        compactAliasToEntities: raw.compactMap,
      }),
    );
  }

  return Object.freeze({
    bucketsByNormalizedAmc,
    amcAliasToBucketKey,
  });
}

export function buildPageSymbolKey(
  tenantId: string,
  sourceSha256: string,
  pageNumber: number,
): string {
  return `${tenantId}\u0000${sourceSha256}\u0000${pageNumber}`;
}

/**
 * Records a resolved page-level fund identity while marking multi-fund pages as CONFLICT
 * so downstream metrics never inherit the wrong fund symbol silently.
 */
export function recordPageResolution(
  pageSymbolMap: PageSymbolMap,
  key: string,
  match: MetricEntityResolution,
): void {
  const existing = pageSymbolMap.get(key);
  if (existing === undefined) {
    pageSymbolMap.set(key, {
      kind: 'RESOLVED',
      fundSymbol: match.fundSymbol,
      canonicalFundName: match.canonicalFundName,
    });
    return;
  }
  if (existing.kind === 'CONFLICT') {
    return;
  }
  if (
    existing.canonicalFundName !== match.canonicalFundName ||
    existing.fundSymbol !== match.fundSymbol
  ) {
    pageSymbolMap.set(key, { kind: 'CONFLICT' });
  }
}

function getBucketForAmc(index: AmcScopedSymbolIndex, amc: string): AmcBucket | null {
  const normalizedAmc = normalizeAliasKey(amc);
  if (normalizedAmc.length === 0) {
    return null;
  }
  const bucketKey = index.amcAliasToBucketKey.get(normalizedAmc);
  if (bucketKey === undefined) {
    return null;
  }
  return index.bucketsByNormalizedAmc.get(bucketKey) ?? null;
}

function matchExactInBucket(
  bucket: AmcBucket,
  candidate: string | null,
): CanonicalEntity | null {
  if (candidate === null) {
    return null;
  }

  const tries: string[] = [];
  const cleaned = cleanCorpusFundHeading(bucket.canonicalAmc, candidate);
  if (cleaned !== null) {
    const cleanedParts = extractParentheticalSymbol(cleaned);
    tries.push(cleanedParts.cleanName);
    if (cleanedParts.symbol !== null) {
      tries.push(cleanedParts.symbol);
    }
    tries.push(cleaned);
  }

  const rawParts = extractParentheticalSymbol(candidate);
  tries.push(rawParts.cleanName);
  if (rawParts.symbol !== null) {
    tries.push(rawParts.symbol);
  }
  tries.push(candidate);

  for (const tryValue of tries) {
    const key = normalizeAliasKey(tryValue);
    if (key.length === 0) {
      continue;
    }

    const directHits = bucket.aliasToEntities.get(key);
    if (directHits && directHits.size > 0) {
      return directHits.size === 1 ? Array.from(directHits)[0] : null;
    }

    const compactKey = compactAliasKey(key);
    const compactHits = bucket.compactAliasToEntities.get(compactKey);
    if (compactHits && compactHits.size > 0) {
      return compactHits.size === 1 ? Array.from(compactHits)[0] : null;
    }
  }

  return null;
}

function toMatch(
  entity: CanonicalEntity,
  tier: Exclude<BackfillResolutionTier, 'UNMATCHED'>,
): FundSymbolMatch | null {
  if (entity.fundName === null) {
    return null;
  }
  return Object.freeze({
    fundSymbol: entity.fundSymbol,
    canonicalFundName: entity.fundName,
    tier,
  });
}

/**
 * Resolves a canonical fund entity (nullable official fundSymbol + canonicalFundName)
 * for a FUND_FACTSHEET chunk strictly within its AMC using heading-only Tier 1/2 matching.
 * Unsafe whole-body Tier 3/4 matching is permanently disabled.
 */
export function resolveChunkFundSymbol(
  index: AmcScopedSymbolIndex,
  input: ChunkSymbolInput,
): FundSymbolMatch | null {
  if (input.chunkType !== 'FUND_FACTSHEET') {
    return null;
  }

  const bucket = getBucketForAmc(index, input.amc);
  if (bucket === null) {
    return null;
  }

  // Tier 1: Direct AMC-scoped fund_name match.
  const tier1Entity = matchExactInBucket(bucket, input.fundName);
  if (tier1Entity !== null) {
    return toMatch(tier1Entity, 'T1_FUND_NAME');
  }

  // Tier 2: Unique fund heading captured inside [SECTION: CUSTOM:...] markers.
  CUSTOM_SECTION_PATTERN.lastIndex = 0;
  const customHits = new Map<string, CanonicalEntity>();
  let customMatch: RegExpExecArray | null;
  while ((customMatch = CUSTOM_SECTION_PATTERN.exec(input.text)) !== null) {
    const entity = matchExactInBucket(bucket, customMatch[1]);
    if (entity !== null) {
      customHits.set(entity.id, entity);
    }
  }
  if (customHits.size === 1) {
    return toMatch(Array.from(customHits.values())[0], 'T2_CUSTOM_SECTION');
  }

  return null;
}

/**
 * Resolves a FundMonthlyMetric row using both its sibling page resolution and direct Tier 1 match.
 * Returns null whenever both exist and disagree, or when the page itself is marked CONFLICT.
 */
export function resolveMetricFundSymbol(
  index: AmcScopedSymbolIndex,
  pageSymbolMap: ReadonlyMap<string, PageSymbolEntry>,
  input: MetricSymbolInput,
): MetricEntityResolution | null {
  const bucket = getBucketForAmc(index, input.amc);
  const directEntity = bucket !== null ? matchExactInBucket(bucket, input.fundName) : null;
  const directMatch: MetricEntityResolution | null =
    directEntity !== null && directEntity.fundName !== null
      ? { fundSymbol: directEntity.fundSymbol, canonicalFundName: directEntity.fundName }
      : null;

  const entry = pageSymbolMap.get(
    buildPageSymbolKey(input.tenantId, input.sourceSha256, input.pageNumber),
  );
  const pageMatch: MetricEntityResolution | null =
    entry !== undefined && entry.kind === 'RESOLVED'
      ? { fundSymbol: entry.fundSymbol, canonicalFundName: entry.canonicalFundName }
      : null;

  if (directMatch !== null && pageMatch !== null) {
    if (
      directMatch.canonicalFundName !== pageMatch.canonicalFundName ||
      directMatch.fundSymbol !== pageMatch.fundSymbol
    ) {
      return null;
    }
    return Object.freeze(directMatch);
  }

  if (directMatch !== null) {
    return Object.freeze(directMatch);
  }
  if (pageMatch !== null) {
    return Object.freeze(pageMatch);
  }
  return null;
}
