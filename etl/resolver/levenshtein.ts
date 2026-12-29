/**
 * Returns the maximum allowed Levenshtein edit distance scaled by normalized input length.
 * Short keys (4 characters or fewer) allow 0 fuzzy edits so short tickers and gibberish never collide.
 */
export function maxAllowedEditDistance(normalizedInput: string): number {
  const len = normalizedInput.length;
  if (len <= 4) {
    return 0;
  }
  if (len <= 9) {
    return 1;
  }
  return Math.min(3, Math.floor(len * 0.2));
}

/**
 * Computes bounded Levenshtein edit distance using two rolling Int32Array rows.
 * Runs in O(m * n) worst-case time with early row-minimum pruning and O(min(m, n)) space.
 * Returns null as soon as the distance is guaranteed to exceed maxDistance.
 */
export function boundedLevenshteinDistance(
  source: string,
  target: string,
  maxDistance: number,
): number | null {
  if (source === target) {
    return 0;
  }
  if (maxDistance <= 0) {
    return null;
  }
  if (Math.abs(source.length - target.length) > maxDistance) {
    return null;
  }

  const short = source.length <= target.length ? source : target;
  const long = source.length <= target.length ? target : source;
  const shortLen = short.length;
  const longLen = long.length;

  let prev = new Int32Array(shortLen + 1);
  let curr = new Int32Array(shortLen + 1);

  for (let j = 0; j <= shortLen; j++) {
    prev[j] = j;
  }

  for (let i = 1; i <= longLen; i++) {
    curr[0] = i;
    let rowMin = i;
    const longChar = long.charCodeAt(i - 1);

    for (let j = 1; j <= shortLen; j++) {
      const cost = longChar === short.charCodeAt(j - 1) ? 0 : 1;
      const deletion = prev[j] + 1;
      const insertion = curr[j - 1] + 1;
      const substitution = prev[j - 1] + cost;
      const best = Math.min(deletion, insertion, substitution);
      curr[j] = best;
      if (best < rowMin) {
        rowMin = best;
      }
    }

    if (rowMin > maxDistance) {
      return null;
    }

    // Swap rolling buffers to keep heap allocations flat across all rows.
    const tmp = prev;
    prev = curr;
    curr = tmp;
  }

  const distance = prev[shortLen];
  return distance <= maxDistance ? distance : null;
}

/**
 * Converts an edit distance into a normalized similarity confidence in [0, 1].
 */
export function computeSimilarityConfidence(
  distance: number,
  sourceLength: number,
  targetLength: number,
): number {
  const maxLen = Math.max(sourceLength, targetLength, 1);
  return Number(Math.max(0, 1 - distance / maxLen).toFixed(4));
}
