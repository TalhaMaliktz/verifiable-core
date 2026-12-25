import { TokenCounter } from './chunk.schema';

function isAsciiLetter(code: number): boolean {
  return (code >= 65 && code <= 90) || (code >= 97 && code <= 122);
}

function isAsciiDigit(code: number): boolean {
  return code >= 48 && code <= 57;
}

function isWhitespace(code: number): boolean {
  return code === 32 || code === 9 || code === 10 || code === 13 || code === 11 || code === 12;
}

/**
 * Estimates subword token count in O(L) time with a conservative bias for dense numeric text.
 * Used until the exact ONNX WordPiece tokenizer is injected in WP5.
 */
export function estimateSubwordTokens(text: string): number {
  const trimmed = text.trim();
  if (trimmed.length === 0) {
    return 0;
  }

  let structuralCount = 0;
  let i = 0;

  while (i < trimmed.length) {
    const code = trimmed.charCodeAt(i);

    if (isWhitespace(code)) {
      i++;
      continue;
    }

    if (isAsciiLetter(code)) {
      const start = i;
      i++;
      while (i < trimmed.length && isAsciiLetter(trimmed.charCodeAt(i))) {
        i++;
      }
      structuralCount += Math.ceil((i - start) / 5);
      continue;
    }

    if (isAsciiDigit(code)) {
      const start = i;
      i++;
      while (i < trimmed.length && isAsciiDigit(trimmed.charCodeAt(i))) {
        i++;
      }
      structuralCount += Math.ceil((i - start) / 2);
      continue;
    }

    // Punctuation, symbols, and non-ASCII characters conservatively count as one token each.
    structuralCount += 1;
    i++;
  }

  const charUpperBound = Math.ceil(trimmed.length / 3.2);
  return Math.max(structuralCount, charUpperBound);
}

function assertPositiveBudget(value: number, label: string): void {
  if (!Number.isFinite(value) || value <= 0) {
    throw new RangeError(`${label} must be a positive finite number`);
  }
}

/**
 * Splits one unbroken token into maximal prefixes that satisfy countTokens(slice) <= maxTokens.
 */
export function splitOversizedTokenByChars(
  token: string,
  maxTokens: number,
  countTokens: TokenCounter,
): readonly string[] {
  assertPositiveBudget(maxTokens, 'maxTokens');
  const trimmed = token.trim();
  if (trimmed.length === 0) {
    return Object.freeze([]);
  }
  if (countTokens(trimmed) <= maxTokens) {
    return Object.freeze([trimmed]);
  }

  const slices: string[] = [];
  let remaining = trimmed;

  while (remaining.length > 0) {
    if (countTokens(remaining) <= maxTokens) {
      slices.push(remaining);
      break;
    }
    if (countTokens(remaining.slice(0, 1)) > maxTokens) {
      throw new RangeError('Single character exceeds maxTokens budget');
    }

    let lo = 1;
    let hi = remaining.length;
    let best = 1;

    while (lo <= hi) {
      const mid = Math.floor((lo + hi) / 2);
      if (countTokens(remaining.slice(0, mid)) <= maxTokens) {
        best = mid;
        lo = mid + 1;
      } else {
        hi = mid - 1;
      }
    }

    slices.push(remaining.slice(0, best));
    remaining = remaining.slice(best);
  }

  return Object.freeze(slices);
}

function splitOversizedLineWithBudgets(
  line: string,
  firstPartMaxTokens: number,
  continuationMaxTokens: number,
  countTokens: TokenCounter,
): readonly string[] {
  assertPositiveBudget(firstPartMaxTokens, 'firstPartMaxTokens');
  assertPositiveBudget(continuationMaxTokens, 'continuationMaxTokens');

  const trimmed = line.trim();
  if (trimmed.length === 0) {
    return Object.freeze([]);
  }

  const rawWords = trimmed.split(/\s+/);
  const sepTokens = Math.max(1, countTokens(' '));
  const parts: string[] = [];
  const deferred: string[] = [];
  let wordIdx = 0;
  let buffer: string[] = [];
  let bufferTokens = 0;

  const activeBudget = (): number =>
    parts.length === 0 ? firstPartMaxTokens : continuationMaxTokens;

  const nextWord = (): string | undefined => {
    if (deferred.length > 0) {
      return deferred.pop();
    }
    if (wordIdx < rawWords.length) {
      return rawWords[wordIdx++];
    }
    return undefined;
  };

  const flush = (): void => {
    if (buffer.length === 0) {
      return;
    }
    const budget = activeBudget();
    const joined = buffer.join(' ');
    if (countTokens(joined) <= budget) {
      parts.push(joined);
      buffer = [];
      bufferTokens = 0;
      return;
    }

    // Super-additive counter guard: pop trailing words onto deferred stack until prefix fits.
    while (buffer.length > 1 && countTokens(buffer.join(' ')) > budget) {
      const trailing = buffer.pop();
      if (trailing !== undefined) {
        deferred.push(trailing);
      }
    }

    const fitted = buffer.join(' ');
    buffer = [];
    bufferTokens = 0;
    if (countTokens(fitted) <= budget) {
      parts.push(fitted);
    } else {
      const slices = splitOversizedTokenByChars(fitted, budget, countTokens);
      for (let s = slices.length - 1; s >= 0; s--) {
        deferred.push(slices[s]);
      }
    }
  };

  let word = nextWord();
  while (word !== undefined) {
    const budget = activeBudget();
    const wordTokens = countTokens(word);

    if (wordTokens > budget) {
      if (buffer.length > 0) {
        flush();
        deferred.push(word);
        word = nextWord();
        continue;
      }
      const slices = splitOversizedTokenByChars(word, budget, countTokens);
      if (slices.length > 0) {
        parts.push(slices[0]);
        for (let s = slices.length - 1; s >= 1; s--) {
          deferred.push(slices[s]);
        }
      }
      word = nextWord();
      continue;
    }

    const candidateTokens =
      buffer.length === 0 ? wordTokens : bufferTokens + sepTokens + wordTokens;
    if (candidateTokens > budget) {
      flush();
      deferred.push(word);
      word = nextWord();
      continue;
    }

    buffer.push(word);
    bufferTokens = candidateTokens;
    word = nextWord();
  }

  flush();
  return Object.freeze(parts);
}

/**
 * Splits a single oversized line on whitespace boundaries, falling back to character slices for unbroken tokens.
 */
export function splitOversizedLineByWords(
  line: string,
  maxTokens: number,
  countTokens: TokenCounter = estimateSubwordTokens,
): readonly string[] {
  return splitOversizedLineWithBudgets(line, maxTokens, maxTokens, countTokens);
}

/**
 * Greedily packs narrative lines into ordered parts where Part 1 uses firstPartMaxTokens
 * and Parts 2..N use continuationMaxTokens.
 */
export function splitNarrativeWithBudgets(
  narrative: string,
  firstPartMaxTokens: number,
  continuationMaxTokens: number,
  countTokens: TokenCounter = estimateSubwordTokens,
): readonly string[] {
  assertPositiveBudget(firstPartMaxTokens, 'firstPartMaxTokens');
  assertPositiveBudget(continuationMaxTokens, 'continuationMaxTokens');

  const normalized = narrative.replace(/\r\n/g, '\n').trim();
  if (normalized.length === 0) {
    return Object.freeze([]);
  }
  if (countTokens(normalized) <= firstPartMaxTokens) {
    return Object.freeze([normalized]);
  }

  const lines = normalized.split('\n');
  const sepTokens = Math.max(1, countTokens('\n'));
  const parts: string[] = [];
  const deferred: string[] = [];
  let lineIdx = 0;
  let buffer: string[] = [];
  let bufferTokens = 0;

  const activeBudget = (): number =>
    parts.length === 0 ? firstPartMaxTokens : continuationMaxTokens;

  const nextLine = (): string | undefined => {
    if (deferred.length > 0) {
      return deferred.pop();
    }
    while (lineIdx < lines.length) {
      const candidate = lines[lineIdx++].trim();
      if (candidate.length > 0) {
        return candidate;
      }
    }
    return undefined;
  };

  const flush = (): void => {
    if (buffer.length === 0) {
      return;
    }
    const budget = activeBudget();
    const joined = buffer.join('\n');
    if (countTokens(joined) <= budget) {
      parts.push(joined);
      buffer = [];
      bufferTokens = 0;
      return;
    }

    // Super-additive counter guard: pop trailing lines onto deferred stack until prefix fits.
    while (buffer.length > 1 && countTokens(buffer.join('\n')) > budget) {
      const trailing = buffer.pop();
      if (trailing !== undefined) {
        deferred.push(trailing);
      }
    }

    const fitted = buffer.join('\n');
    buffer = [];
    bufferTokens = 0;
    if (countTokens(fitted) <= budget) {
      parts.push(fitted);
    } else {
      deferred.push(fitted);
    }
  };

  let line = nextLine();
  while (line !== undefined) {
    const budget = activeBudget();
    const lineTokens = countTokens(line);

    if (lineTokens > budget) {
      if (buffer.length > 0) {
        flush();
        deferred.push(line);
        line = nextLine();
        continue;
      }
      const wordParts = splitOversizedLineWithBudgets(
        line,
        budget,
        continuationMaxTokens,
        countTokens,
      );
      if (wordParts.length > 0) {
        parts.push(wordParts[0]);
        for (let w = wordParts.length - 1; w >= 1; w--) {
          deferred.push(wordParts[w]);
        }
      }
      line = nextLine();
      continue;
    }

    const candidateTokens =
      buffer.length === 0 ? lineTokens : bufferTokens + sepTokens + lineTokens;
    if (candidateTokens > budget) {
      flush();
      deferred.push(line);
      line = nextLine();
      continue;
    }

    buffer.push(line);
    bufferTokens = candidateTokens;
    line = nextLine();
  }

  flush();
  return Object.freeze(parts);
}

/**
 * Splits narrative text into ordered parts where each part satisfies countTokens(part) <= maxTokens.
 * Splits on newline boundaries first, then falls back to whitespace for oversized single lines.
 */
export function splitNarrativeToBudget(
  narrative: string,
  maxTokens: number,
  countTokens: TokenCounter = estimateSubwordTokens,
): readonly string[] {
  assertPositiveBudget(maxTokens, 'maxTokens');
  return splitNarrativeWithBudgets(narrative, maxTokens, maxTokens, countTokens);
}
