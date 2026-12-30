import {
  boundedLevenshteinDistance,
  computeSimilarityConfidence,
  maxAllowedEditDistance,
} from './levenshtein';
import {
  AliasIndex,
  AliasMatchCandidate,
  AliasMatchStrategy,
  AliasResolutionResult,
} from './resolver.schema';
import { compactAliasKey } from './text-normalizer';

const CONFIDENCE_EPSILON = 1e-9;

function makeNoneResult(rawQuery: string, normalizedQuery: string): AliasResolutionResult {
  return {
    status: 'NONE',
    query: rawQuery,
    normalizedQuery,
    strategy: 'NONE',
    confidence: 0,
  };
}

function sortCandidatesById(candidates: readonly AliasMatchCandidate[]): AliasMatchCandidate[] {
  return [...candidates].sort((a, b) => a.entity.id.localeCompare(b.entity.id));
}

/**
 * O(1) average exact alias lookup using Map<normalizedAlias, ReadonlySet<entityId>>.
 * Multiple distinct entities sharing one alias return AMBIGUOUS rather than guessing.
 */
export class ExactAliasStrategy implements AliasMatchStrategy {
  public readonly name = 'EXACT_MAP';

  match(rawQuery: string, normalizedQuery: string, index: AliasIndex): AliasResolutionResult {
    let entityIds = index.aliasToEntityIds.get(normalizedQuery);
    let matchedAlias = normalizedQuery;
    if (!entityIds || entityIds.size === 0) {
      const compactQuery = compactAliasKey(normalizedQuery);
      entityIds = index.compactAliasToEntityIds?.get(compactQuery);
      matchedAlias = compactQuery;
    }
    if (!entityIds || entityIds.size === 0) {
      return makeNoneResult(rawQuery, normalizedQuery);
    }

    const candidates: AliasMatchCandidate[] = [];
    for (const entityId of entityIds) {
      const entity = index.entitiesById.get(entityId);
      if (entity) {
        candidates.push({
          entity,
          matchedAlias,
          distance: 0,
          confidence: 1,
        });
      }
    }

    if (candidates.length === 0) {
      return makeNoneResult(rawQuery, normalizedQuery);
    }

    if (candidates.length === 1) {
      const winner = candidates[0];
      return {
        status: 'EXACT',
        query: rawQuery,
        normalizedQuery,
        strategy: this.name,
        confidence: 1,
        distance: 0,
        matchedAlias: winner.matchedAlias,
        entity: winner.entity,
      };
    }

    return {
      status: 'AMBIGUOUS',
      query: rawQuery,
      normalizedQuery,
      strategy: this.name,
      confidence: 0,
      candidates: sortCandidatesById(candidates),
    };
  }
}

export interface LevenshteinFuzzyOptions {
  readonly minConfidence?: number;
}

/**
 * Length-aware bounded Levenshtein fallback strategy for minor typos.
 * Deduplicates hits by unique entity ID so multiple aliases of one fund do not look ambiguous.
 */
export class LevenshteinFuzzyStrategy implements AliasMatchStrategy {
  public readonly name = 'LEVENSHTEIN_FUZZY';
  private readonly minConfidence: number;

  constructor(options: LevenshteinFuzzyOptions = {}) {
    this.minConfidence = options.minConfidence ?? 0.78;
  }

  match(rawQuery: string, normalizedQuery: string, index: AliasIndex): AliasResolutionResult {
    const queryMaxDistance = maxAllowedEditDistance(normalizedQuery);
    if (queryMaxDistance === 0) {
      return makeNoneResult(rawQuery, normalizedQuery);
    }

    const bestByEntityId = new Map<string, AliasMatchCandidate>();

    for (const alias of index.normalizedAliases) {
      // Bound by both strings so long typos or gibberish never match short 2-4 char tickers.
      const effectiveMax = Math.min(queryMaxDistance, maxAllowedEditDistance(alias));
      if (effectiveMax === 0) {
        continue;
      }

      const distance = boundedLevenshteinDistance(normalizedQuery, alias, effectiveMax);
      if (distance === null) {
        continue;
      }

      const confidence = computeSimilarityConfidence(
        distance,
        normalizedQuery.length,
        alias.length,
      );
      if (confidence < this.minConfidence) {
        continue;
      }

      const entityIds = index.aliasToEntityIds.get(alias);
      if (!entityIds) {
        continue;
      }

      for (const entityId of entityIds) {
        const entity = index.entitiesById.get(entityId);
        if (!entity) {
          continue;
        }
        const existing = bestByEntityId.get(entityId);
        if (
          !existing ||
          distance < existing.distance ||
          (distance === existing.distance && confidence > existing.confidence + CONFIDENCE_EPSILON)
        ) {
          bestByEntityId.set(entityId, {
            entity,
            matchedAlias: alias,
            distance,
            confidence,
          });
        }
      }
    }

    if (bestByEntityId.size === 0) {
      return makeNoneResult(rawQuery, normalizedQuery);
    }

    let bestDistance = Number.POSITIVE_INFINITY;
    let bestConfidence = -1;
    for (const candidate of bestByEntityId.values()) {
      if (
        candidate.distance < bestDistance ||
        (candidate.distance === bestDistance &&
          candidate.confidence > bestConfidence + CONFIDENCE_EPSILON)
      ) {
        bestDistance = candidate.distance;
        bestConfidence = candidate.confidence;
      }
    }

    const winners: AliasMatchCandidate[] = [];
    for (const candidate of bestByEntityId.values()) {
      if (
        candidate.distance === bestDistance &&
        Math.abs(candidate.confidence - bestConfidence) <= CONFIDENCE_EPSILON
      ) {
        winners.push(candidate);
      }
    }

    if (winners.length === 1) {
      const winner = winners[0];
      return {
        status: 'FUZZY',
        query: rawQuery,
        normalizedQuery,
        strategy: this.name,
        confidence: winner.confidence,
        distance: winner.distance,
        matchedAlias: winner.matchedAlias,
        entity: winner.entity,
      };
    }

    return {
      status: 'AMBIGUOUS',
      query: rawQuery,
      normalizedQuery,
      strategy: this.name,
      confidence: 0,
      candidates: sortCandidatesById(winners),
    };
  }
}

interface TrieNode {
  readonly children: Map<string, TrieNode>;
  readonly terminalAliases: Map<string, ReadonlySet<string>>;
}

export interface TriePrefixOptions {
  readonly minPrefixLength?: number;
}

/**
 * Optional O(L) prefix-tree strategy built once from AliasIndex.
 * Keeps the shortest matching alias per entity when walking the matched prefix subtree.
 */
export class TriePrefixStrategy implements AliasMatchStrategy {
  public readonly name = 'TRIE_PREFIX';
  private readonly root: TrieNode = { children: new Map(), terminalAliases: new Map() };
  private readonly minPrefixLength: number;

  constructor(index: AliasIndex, options: TriePrefixOptions = {}) {
    this.minPrefixLength = options.minPrefixLength ?? 5;

    for (const [alias, entityIds] of index.aliasToEntityIds.entries()) {
      if (entityIds.size === 0) {
        continue;
      }
      let node = this.root;
      for (let i = 0; i < alias.length; i++) {
        const ch = alias[i];
        let next = node.children.get(ch);
        if (!next) {
          next = { children: new Map(), terminalAliases: new Map() };
          node.children.set(ch, next);
        }
        node = next;
      }
      node.terminalAliases.set(alias, entityIds);
    }
  }

  match(rawQuery: string, normalizedQuery: string, index: AliasIndex): AliasResolutionResult {
    if (normalizedQuery.length < this.minPrefixLength) {
      return makeNoneResult(rawQuery, normalizedQuery);
    }

    let node: TrieNode | undefined = this.root;
    for (let i = 0; i < normalizedQuery.length; i++) {
      node = node.children.get(normalizedQuery[i]);
      if (!node) {
        return makeNoneResult(rawQuery, normalizedQuery);
      }
    }

    const bestByEntityId = new Map<string, AliasMatchCandidate>();
    const stack: TrieNode[] = [node];

    while (stack.length > 0) {
      const current = stack.pop()!;
      for (const [alias, entityIds] of current.terminalAliases.entries()) {
        const distance = Math.max(0, alias.length - normalizedQuery.length);
        const confidence = Number((normalizedQuery.length / Math.max(alias.length, 1)).toFixed(4));
        for (const entityId of entityIds) {
          const entity = index.entitiesById.get(entityId);
          if (!entity) {
            continue;
          }
          const existing = bestByEntityId.get(entityId);
          if (
            !existing ||
            alias.length < existing.matchedAlias.length ||
            (alias.length === existing.matchedAlias.length && alias < existing.matchedAlias)
          ) {
            bestByEntityId.set(entityId, {
              entity,
              matchedAlias: alias,
              distance,
              confidence,
            });
          }
        }
      }
      for (const child of current.children.values()) {
        stack.push(child);
      }
    }

    if (bestByEntityId.size === 0) {
      return makeNoneResult(rawQuery, normalizedQuery);
    }

    if (bestByEntityId.size === 1) {
      const winner = Array.from(bestByEntityId.values())[0];
      return {
        status: 'FUZZY',
        query: rawQuery,
        normalizedQuery,
        strategy: this.name,
        confidence: winner.confidence,
        distance: winner.distance,
        matchedAlias: winner.matchedAlias,
        entity: winner.entity,
      };
    }

    return {
      status: 'AMBIGUOUS',
      query: rawQuery,
      normalizedQuery,
      strategy: this.name,
      confidence: 0,
      candidates: sortCandidatesById(Array.from(bestByEntityId.values())),
    };
  }
}
