import {
  CanonicalSection,
  DocumentChunkCandidate,
  DocumentChunkCandidateSchema,
  ExtractedPage,
  FundMonthlyMetricCandidate,
  FundMonthlyMetricCandidateSchema,
  LayoutPanel,
  MetricCollision,
  MetricCollisionSchema,
  MetricUnit,
  SectionState,
  TextToken,
  VisualLine,
} from './extractor.schema';
import { splitPageIntoPanels } from './layout-splitter';

export interface Collision<T> {
  readonly key: string;
  readonly kept: T;
  readonly dropped: T;
}

/**
 * Deduplicates items in O(M) time using a first-seen Map while auditing every dropped collision.
 */
export function deduplicateFirstSeen<T>(
  items: readonly T[],
  keyOf: (item: T) => string,
): { readonly unique: T[]; readonly collisions: Collision<T>[] } {
  const seen = new Map<string, T>();
  const collisions: Collision<T>[] = [];
  for (const item of items) {
    const key = keyOf(item);
    const existing = seen.get(key);
    if (existing !== undefined) {
      collisions.push({ key, kept: existing, dropped: item });
    } else {
      seen.set(key, item);
    }
  }
  return { unique: Array.from(seen.values()), collisions };
}

export interface FactsheetMappingInput {
  readonly amc: string;
  readonly reportPeriod: string | null;
  readonly sourceFile: string;
  readonly sourceSha256: string;
  readonly pageNumber: number;
  readonly panels: readonly LayoutPanel[];
}

export interface FactsheetMappingResult {
  readonly fundName: string | null;
  readonly metrics: readonly FundMonthlyMetricCandidate[];
  readonly metricCollisions: readonly MetricCollision[];
  readonly chunk: DocumentChunkCandidate;
  readonly customHeadings: readonly string[];
}

export interface CommentaryMappingInput {
  readonly amc: string;
  readonly reportPeriod: string | null;
  readonly sourceFile: string;
  readonly sourceSha256: string;
  readonly page: ExtractedPage;
}

type MatchableCanonicalSection = Exclude<CanonicalSection, 'HEADER' | 'UNKNOWN'>;

export const CANONICAL_SECTION_RULES: Record<MatchableCanonicalSection, readonly RegExp[]> = {
  INVESTMENT_OBJECTIVE: [/^investment\s+objective\b/i, /^objective\b/i],
  FUND_INFO: [
    /^(?:fund'?s?(?:\s+basic)?|general|basic(?:\s+fund)?|scheme)\s+(?:information|details|facts|profile|statistics)\b/i,
    /^fund\s+net\s+assets\b/i,
    /^expense\s+ratio\b/i,
    /^key\s+(?:facts|information|details|statistics)\b/i,
  ],
  PERFORMANCE: [
    /^(fund'?s?\s+)?performance\b/i,
    /^fund\s+returns?\b/i,
    /^returns?\s*\(\s*annualized\s*\)/i,
    /^(cumulative|annualized|annual)\s+returns?\b/i,
    /^monthly\s+returns?\b/i,
    /^trailing\s+(?:returns?|performance)\b/i,
    /^portfolio\s+performance\b/i,
    /^return\s+vs\.?\s+benchmark\b/i,
  ],
  ASSET_ALLOCATION: [
    /^(?:fund'?s?\s+)?asset\s+allocation\b/i,
    /^portfolio\s+allocation\b/i,
    /^portfolio\s+composition\b/i,
  ],
  SECTOR_ALLOCATION: [/^sector\s+allocation\b/i, /^top\s+sectors?\b/i, /^sector\s+exposure\b/i],
  TOP_HOLDINGS: [
    /^top\s+(ten|10|five|5)?\s*(equity\s+|sukuk\s+|tfc\s+|debt\s+)?holdings?\b/i,
    /^major\s+holdings?\b/i,
  ],
  CREDIT_QUALITY: [
    /^asset\s+allocation\s*\(\s*credit\s+quality\s*\)/i,
    /^credit\s+quality\b/i,
    /^rating\s+allocation\b/i,
    /^quality\s+exposure\b/i,
  ],
  RISK_METRICS: [
    /^risk\s+(measures?|metrics?|statistics)\b/i,
    /^portfolio\s*:\s*salient\s+features\b/i,
    /^salient\s+features\b/i,
  ],
  FUND_COMMENTARY: [
    /^(?:fund\s+)?manager(?:'s|s'|s)?\s+(?:comments?|commentary|review|note)\b/i,
    /^fund\s+review\b/i,
    /^monthly\s+review\b/i,
    /^performance\s+review\b/i,
  ],
  GOVERNANCE: [
    /^(members?\s+of\s+)?investment\s+committee\b/i,
    /^ic\s+members?\b/i,
    /^shariah\s+advisor\b/i,
    /^load\s+disclosure\b/i,
    /^dispute\s+resolution\b/i,
    /^details?\s+of\s+non-?compliant\b/i,
    /^disclaimer\b/i,
  ],
};

const CANONICAL_SECTION_ORDER: readonly MatchableCanonicalSection[] = [
  'INVESTMENT_OBJECTIVE',
  'FUND_INFO',
  'PERFORMANCE',
  'CREDIT_QUALITY',
  'ASSET_ALLOCATION',
  'SECTOR_ALLOCATION',
  'TOP_HOLDINGS',
  'RISK_METRICS',
  'FUND_COMMENTARY',
  'GOVERNANCE',
];

const METRIC_CAPTURING_SECTIONS = new Set<CanonicalSection>([
  'FUND_INFO',
  'PERFORMANCE',
  'ASSET_ALLOCATION',
  'RISK_METRICS',
  'CREDIT_QUALITY',
]);

const BOLD_FONT_PATTERN = /(bold|bd\b|-bd|semi|demi|black|heavy|medium)/i;
const FUND_NAME_PATTERN = /\b(fund|plan|scheme|trust|etf|vps|pension)\b/i;
const FUND_NAME_EXCLUDE_PATTERN = new RegExp(
  [
    "fund\\s+manager(?:'s|s'|s)?\\s+(?:report|comments?|review)",
    'in\\s+touch\\s+monthly',
    '\\bin\\s*focus\\b',
    'infocus',
    "mufap'?s?\\s+recommended\\s+format",
    'monthly\\s+report',
    "^fund'?s?\\s+(?:basic\\s+)?(?:information|details|facts|profile|statistics|review|type|performance)\\b",
    '^asset\\s+allocation(?:\\s*\\([^)]*\\))?$',
    '^(?:general|basic)\\s+information\\b',
    '^investment\\s+objective\\b',
    '^risk\\s+profile\\s+of\\b',
    '^kse-?\\d+',
    'not\\s+yet\\s+rated',
    'investment\\s+plans?\\s+overview',
    'details?\\s+of\\s+investment\\s+plans?',
    'investment\\s+plans?\\s+summary',
    '\\bs\\.?\\s*no\\.?\\b',
    'formation\\s+cost',
    'available\\s+collective\\s+schemes',
    'performance\\s+summary',
    'return\\s+vs\\.?\\s+benchmark',
    'table\\s+of\\s+contents',
    '\\bpage\\s+\\d+',
    '\\bdisclaimer\\b',
    'construed\\s+as\\s+a\\s+solicitation',
    'subject\\s+to\\s+market\\s+risk',
    'all\\s+investments\\s+in\\s+mutual\\s+funds',
    'also\\s+available\\s+at\\s+branches',
    'their\\s+pension\\s+savings',
    'risk\\s+of\\s+prin(?:ci|ic)pal\\s+erosion',
    '\\bamc\\s+rating\\b',
    '\\bstability\\s+rating\\b',
    '\\blaunch\\s+date\\b',
    '\\bfund\\s+size\\b',
    '\\bnet\\s+assets\\b',
    '\\bexpense\\s+ratio\\b',
    '\\bmanagement\\s+fee\\b',
    '\\btrustee\\b',
    '\\bauditor\\b',
    'investment\\s+committee',
    '\\bcomplaint\\b',
    'dispute\\s+resolution',
  ].join('|'),
  'i',
);

const DATE_ONLY_PATTERN =
  /^(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*[\s,-]*\d{0,2}[\s,-]*(?:19|20)?\d{2}$/i;
const STANDALONE_PAREN_TICKER_PATTERN = /^\([A-Za-z0-9][A-Za-z0-9-]{1,15}\)$/;
const PROSE_VERB_PATTERN =
  /\b(?:increased|decreased|posted|stood\s+at|earned|versus|compared\s+(?:to|with)|outperformed|underperformed|grew\s+by|during\s+the\s+month|remained|maintained|settled|invested|represents|includes)\b/i;

const MONTH_NAME_TO_NUM: Readonly<Record<string, number>> = {
  jan: 1,
  january: 1,
  feb: 2,
  february: 2,
  mar: 3,
  march: 3,
  apr: 4,
  april: 4,
  may: 5,
  jun: 6,
  june: 6,
  jul: 7,
  july: 7,
  aug: 8,
  august: 8,
  sep: 9,
  sept: 9,
  september: 9,
  oct: 10,
  october: 10,
  nov: 11,
  november: 11,
  dec: 12,
  december: 12,
};

const DATE_HEADER_TOKEN_PATTERN =
  /\b(jan|january|feb|february|mar|march|apr|april|may|jun|june|jul|july|aug|august|sep|sept|september|oct|october|nov|november|dec|december)[-'\s/]*(20\d{2}|\d{2})\b/gi;

const NON_RETURN_LABEL_PATTERN =
  /\b(?:expense\s+ratio|ter\b|govt\.?\s*lev|levy|levies|management\s+fee|trustee\s+fee|sales\s+load|benchmark|kse-?\d*|kmi-?\d*|nit\s*pgi|peer\s*(?:avg|average)|cash|t-?bills?|pibs?|sukuk|tfcs?|others|receivables)\b/i;

const BENCHMARK_ROW_PATTERN =
  /^(?:benchmark|bm\b|kse-?\d+|kmi-?\d+|kmi\s+all|nit\s*pgi|peer\s*(?:avg|average)|index\b|mufap\s+benchmark)/i;

const NON_ALLOCATION_LABEL_PATTERN =
  /\b(?:benchmark|nav|return|cpi|inflation|expense\s+ratio|ter\b|management\s+fee|sales\s+load|turnover|mr\.|ms\.|chief\s+executive|fund\s+manager|ytd|mtd|fytd|cytd|cagr)\b/i;

const CREDIT_QUALITY_ALLOW_PATTERN =
  /^(?:aaa|aa\+|aa-|aa|a\+|a-|a|bbb\+|bbb-|bbb|bb\+|bb-|bb|b\+|b-|b|ccc|d|a1\+|a1-|a1|a2|a3|govt\.?.*|government.*|sovereign.*|gop.*|cash|unrated|non[- ]rated|n\.?r\.?|others?.*|total|below\s+investment\s+grade|short\s+term|long\s+term)$/i;

const GENERIC_PERCENT_LINE_PATTERN =
  /^([A-Za-z][A-Za-z0-9\s/&().'+-]{1,42}?)\s*:?\s+((?:\(\d+(?:\.\d+)?%\)|-?\d+(?:\.\d+)?%))\*?/;
const GENERIC_NUMERIC_LINE_PATTERN =
  /^([A-Za-z][A-Za-z0-9\s/&().'+-]{1,42}?)\s*:?\s+(?:Rs\.?|PKR)?\s*(-?\d+(?:,\d{3})*(?:\.\d+)?)\s*(%|million|mn|days?|years?|yrs?)?/i;

function normalizeMatchText(raw: string): string {
  return raw
    .normalize('NFKC')
    .replace(/[’‘`]/g, "'")
    .replace(/[\u2010-\u2015]/g, '-')
    .replace(/\s+/g, ' ')
    .trim();
}

function parseSignedPercentToken(token: string): { rawValue: string; numericValue: number | null } {
  const cleaned = token.replace(/\*+$/g, '').trim();
  const parenMatch = /^\((\d+(?:\.\d+)?)%\)$/.exec(cleaned);
  if (parenMatch) {
    const magnitude = parseNumericValue(parenMatch[1]);
    return {
      rawValue: `-${parenMatch[1]}%`,
      numericValue: magnitude === null ? null : -magnitude,
    };
  }
  const plain = cleaned.replace('%', '');
  return {
    rawValue: cleaned,
    numericValue: parseNumericValue(plain),
  };
}

function normalizeFragmentedLineText(raw: string): string {
  return raw
    .replace(/\s+/g, ' ')
    .replace(/(\d)\s+\.\s+(\d)/g, '$1.$2')
    .replace(/(\d)\s+%/g, '$1%')
    .replace(/(\d)\s*-([A-Za-z]{3})-\s*(\d{2,4})/g, '$1-$2-$3')
    .replace(/\(\s+/g, '(')
    .replace(/\s+\)/g, ')')
    .trim();
}

function joinClusterTokens(tokens: readonly TextToken[]): string {
  const sorted = [...tokens].sort((a, b) => a.x - b.x);
  let combined = '';

  for (let i = 0; i < sorted.length; i++) {
    const token = sorted[i];
    if (i > 0) {
      const previous = sorted[i - 1];
      const horizontalGap = token.x - (previous.x + previous.width);
      const baseHeight = Math.min(previous.height || 8, token.height || 8);
      const proportionalGapThreshold = Math.min(1.5, Math.max(0.35, baseHeight * 0.18));
      const isTightMinusPrefix =
        previous.text === '-' &&
        /^\d/.test(token.text) &&
        horizontalGap <= 3 &&
        !previous.hasTrailingSpace &&
        !token.hasLeadingSpace;
      if (
        !isTightMinusPrefix &&
        (previous.hasTrailingSpace ||
          token.hasLeadingSpace ||
          horizontalGap > proportionalGapThreshold)
      ) {
        combined += ' ';
      }
    }
    combined += token.text;
  }

  return normalizeFragmentedLineText(combined);
}

function deduplicateOverlappingTokens(sortedTokens: readonly TextToken[]): {
  tokens: TextToken[];
  hadShadowDuplicate: boolean;
} {
  const deduped: TextToken[] = [];
  let hadShadowDuplicate = false;

  for (const token of sortedTokens) {
    const prev = deduped[deduped.length - 1];
    if (!prev) {
      deduped.push(token);
      continue;
    }

    const overlapX = Math.min(prev.x + prev.width, token.x + token.width) - token.x;
    const minWidth = Math.min(prev.width, token.width);

    // Case 1: Identical synthetic-bold shadow text rendered slightly offset.
    if (prev.text.toLowerCase() === token.text.toLowerCase() && overlapX > 0) {
      if (token.height > prev.height) {
        deduped[deduped.length - 1] = token;
      }
      hadShadowDuplicate = true;
      continue;
    }

    // Case 2: Overlaid near-duplicate accessibility layer sharing most of its horizontal span.
    if (minWidth > 10 && overlapX >= 0.7 * minWidth) {
      if (token.text.length > prev.text.length) {
        deduped[deduped.length - 1] = token;
      }
      hadShadowDuplicate = true;
      continue;
    }

    deduped.push(token);
  }

  return { tokens: deduped, hadShadowDuplicate };
}

/**
 * Sorts one panel's tokens top-to-bottom (O(N log N)) and clusters them into visual reading lines.
 */
export function groupPanelIntoVisualLines(
  tokens: readonly TextToken[],
  yTolerancePt = 3,
): VisualLine[] {
  if (tokens.length === 0) {
    return [];
  }

  const sorted = [...tokens].sort((a, b) => {
    if (b.y !== a.y) {
      return b.y - a.y;
    }
    return a.x - b.x;
  });

  const clusters: { anchorY: number; tokens: TextToken[] }[] = [];
  for (const token of sorted) {
    const active = clusters[clusters.length - 1];
    if (active && Math.abs(token.y - active.anchorY) <= yTolerancePt) {
      active.tokens.push(token);
    } else {
      clusters.push({ anchorY: token.y, tokens: [token] });
    }
  }

  const lines: VisualLine[] = [];
  for (const cluster of clusters) {
    const sortedCluster = [...cluster.tokens].sort((a, b) => a.x - b.x);
    const { tokens: orderedTokens, hadShadowDuplicate } = deduplicateOverlappingTokens(sortedCluster);
    const text = joinClusterTokens(orderedTokens);
    if (text.length === 0) {
      continue;
    }

    let xMin = Number.POSITIVE_INFINITY;
    let xMax = Number.NEGATIVE_INFINITY;
    let maxHeight = 0;
    let isBoldHint = hadShadowDuplicate;

    for (const token of orderedTokens) {
      if (token.x < xMin) {
        xMin = token.x;
      }
      const rightEdge = token.x + token.width;
      if (rightEdge > xMax) {
        xMax = rightEdge;
      }
      if (token.height > maxHeight) {
        maxHeight = token.height;
      }
      if (token.isBold === true || BOLD_FONT_PATTERN.test(token.fontName)) {
        isBoldHint = true;
      }
    }

    lines.push({
      y: cluster.anchorY,
      text,
      xMin,
      xMax,
      maxHeight,
      isBoldHint,
      tokens: orderedTokens,
    });
  }

  return lines;
}

function computeMedianFontHeight(panels: readonly LayoutPanel[]): number {
  const heights: number[] = [];
  for (const panel of panels) {
    for (const token of panel.tokens) {
      if (token.height > 0) {
        heights.push(token.height);
      }
    }
  }

  if (heights.length === 0) {
    return 0;
  }

  heights.sort((a, b) => a - b);
  const middle = Math.floor(heights.length / 2);
  if (heights.length % 2 === 0) {
    return (heights[middle - 1] + heights[middle]) / 2;
  }
  return heights[middle];
}

const SUBTITLE_SEPARATOR_PATTERN = /^[:(-]/;
const NUMERIC_OR_CURRENCY_VALUE_PATTERN = /(?:\bRs\.?|\bPKR|\d+(?:\.\d+)?%)/i;

const COMPACT_CANONICAL_SECTION_RULES: readonly {
  readonly section: MatchableCanonicalSection;
  readonly pattern: RegExp;
}[] = [
  {
    section: 'FUND_INFO',
    pattern:
      /^(?:fund'?s?(?:basic)?information|generalinformation|basicinformation|fundfacts|funddetails|fundprofile|fundstatistics)$/,
  },
  { section: 'INVESTMENT_OBJECTIVE', pattern: /^investmentobjective$/ },
  { section: 'PERFORMANCE', pattern: /^(?:fund'?s?)?performance%?$/ },
  {
    section: 'ASSET_ALLOCATION',
    pattern: /^(?:fund'?s?)?assetallocation(?:\(%oftotalassets\))?$/,
  },
  { section: 'CREDIT_QUALITY', pattern: /^creditquality$/ },
  { section: 'SECTOR_ALLOCATION', pattern: /^sectorallocation$/ },
  {
    section: 'TOP_HOLDINGS',
    pattern: /^top(?:ten|five)?(?:equity|sukuk|tfc|debt)?holdings?$/,
  },
  {
    section: 'FUND_COMMENTARY',
    pattern: /^(?:fund)?manager(?:'s|s'|s)?(?:comments?|commentary|review)$/,
  },
];

const CUSTOM_HEADING_ROW_PREFIX_PATTERN =
  /^(?:fund\s+type|category|fund\s+categorization|launch\s+date|date\s+of\s+fund\s+launch|listing|trustee|auditor|management\s+(?:co|fee)|stability\s+rating|amc\s+rating|asset\s+manager\s+rating|fund\s+stability\s+rating|risk\s+profile|risk\s+of\s+principal|dealing\s+days|valuation\s+days|cut-?off|cutt-?off|pricing|sales\s+load|front-?end|back-?end|leverage|benchmark|bm\b|fund\s+manager|weighted\s+avg|weighted\s+average|modified\s+duration|macaulay\s+duration|duration\s*\(|total\s+expense\s+ratio|ter\b|expense\s+ratio|net\s+assets?|fund\s+size|nav\b|unit\s+price|par\s+value|minimum\s+investment|min\.\s*(?:initial|subseq)|fund\s+name|cis\s+name|shariah\s+advisor|ratio\b|govt\.?\s*securities|unrated|cash|t-?bills?|pibs?|sukuk|tfcs?|mr\.|ms\.|mufap'?s?\s+recommended|page\s+\d+)\b/i;

const TABLE_SUBHEADER_TOKEN_PATTERN =
  /\b(?:1m|3m|6m|ytd|fytd|cytd|mtd|mom|1yr?|3yr?|5yr?|days?|months?|years?|launch|inception|since|benchmark|bm|peeravg|rolling|fy\d{2,4}|cy\d{2,4}|annualized|absolute|return|sub\s+fund)\b/gi;

function isFullyBoldLine(line: VisualLine): boolean {
  if (line.tokens.length <= 1) {
    return line.isBoldHint;
  }
  let totalChars = 0;
  let boldChars = 0;
  for (const token of line.tokens) {
    const charCount = token.text.replace(/\s+/g, '').length;
    totalChars += charCount;
    if (token.isBold === true || BOLD_FONT_PATTERN.test(token.fontName)) {
      boldChars += charCount;
    }
  }
  return totalChars > 0 && boldChars / totalChars >= 0.85;
}

function matchCanonicalSection(
  line: VisualLine,
  medianFontHeight: number,
): { section: MatchableCanonicalSection; trailingText: string } | null {
  const lineText = normalizeMatchText(line.text);
  const isProminent =
    (medianFontHeight > 0 && line.maxHeight >= medianFontHeight * 1.1) || line.isBoldHint;

  for (const section of CANONICAL_SECTION_ORDER) {
    const patterns = CANONICAL_SECTION_RULES[section];
    for (const pattern of patterns) {
      const match = pattern.exec(lineText);
      if (!match) {
        continue;
      }

      const rawRemainder = lineText.slice(match[0].length).trim();
      const trailingText = rawRemainder.replace(/^[:\s-]+/, '').trim();

      if (trailingText.length === 0) {
        return { section, trailingText };
      }

      // Allow structured section subtitles such as "Asset Allocation (% of Total Assets)" or "Performance - Cumulative Returns".
      const hasSubtitleSeparator =
        SUBTITLE_SEPARATOR_PATTERN.test(rawRemainder) &&
        !NUMERIC_OR_CURRENCY_VALUE_PATTERN.test(trailingText);
      if (hasSubtitleSeparator) {
        return { section, trailingText };
      }

      // Allow short prominent headings while blocking key-value body rows from hijacking section state.
      const trailingWordCount = trailingText.split(/\s+/).length;
      if (trailingWordCount <= 4 && !/\d/.test(trailingText) && isProminent) {
        return { section, trailingText };
      }
    }
  }

  // Fallback for wide-tracked ("F U N D F A C T S") and kerned ("General Inform ation") canonical headings.
  if (lineText.length <= 45 && !/\d/.test(lineText)) {
    const compact = lineText.replace(/\s+/g, '').toLowerCase();
    for (const rule of COMPACT_CANONICAL_SECTION_RULES) {
      if (rule.pattern.test(compact)) {
        return { section: rule.section, trailingText: '' };
      }
    }
  }

  return null;
}

/**
 * Layer 2 dynamic heading detector that identifies unlisted AMC sections via length and typography.
 */
export function detectCustomHeading(
  line: VisualLine,
  medianFontHeight: number,
  currentState?: SectionState,
): string | null {
  const text = line.text.trim();
  if (text.length < 3 || text.length > 60) {
    return null;
  }

  const words = text.split(/\s+/);
  if (words.length < 1 || words.length > 8) {
    return null;
  }

  // Horizontal performance period header rows (e.g. "1M 3M 6M FYTD") are table headers, not sections.
  if (parseHorizontalPeriodHeaders(text) !== null) {
    return null;
  }

  if (
    parseAllocationColumnIndex(text, null) !== null ||
    DATE_ONLY_PATTERN.test(text) ||
    STANDALONE_PAREN_TICKER_PATTERN.test(text) ||
    /^[\(*]/.test(text) ||
    /:\s+\S/.test(text)
  ) {
    return null;
  }

  if (
    text.endsWith('.') ||
    text.endsWith(',') ||
    text.endsWith('&') ||
    text.includes('%') ||
    /\b(Rs\.?|PKR)\b/i.test(text) ||
    /\b\d+\.\d+\b/.test(text) ||
    !/[A-Za-z]{3,}/.test(text)
  ) {
    return null;
  }

  if (CUSTOM_HEADING_ROW_PREFIX_PATTERN.test(text)) {
    return null;
  }

  if (extractFundInfoMetrics(text).length > 0 || extractRiskMetrics(text).length > 0) {
    return null;
  }

  const subheaderHits = new Set<string>();
  TABLE_SUBHEADER_TOKEN_PATTERN.lastIndex = 0;
  let subheaderMatch: RegExpExecArray | null;
  while ((subheaderMatch = TABLE_SUBHEADER_TOKEN_PATTERN.exec(text)) !== null) {
    subheaderHits.add(subheaderMatch[0].toLowerCase().replace(/\s+/g, ' '));
  }
  if (subheaderHits.size >= 2) {
    return null;
  }

  const isLargerFont = medianFontHeight > 0 && line.maxHeight >= medianFontHeight * 1.12;
  const isAllCapsHeading = text === text.toUpperCase() && /[A-Z]{3,}/.test(text);
  const isFullBold = isFullyBoldLine(line);

  // Reject single ALL-CAPS fragments (such as pie-chart labels or credit ratings) unless prominent.
  if (
    words.length === 1 &&
    !isLargerFont &&
    !(isAllCapsHeading && isFullBold && !CREDIT_QUALITY_ALLOW_PATTERN.test(text))
  ) {
    return null;
  }

  const inMetricSection =
    currentState?.kind === 'CANONICAL' && METRIC_CAPTURING_SECTIONS.has(currentState.section);
  if (inMetricSection) {
    if (CREDIT_QUALITY_ALLOW_PATTERN.test(text)) {
      return null;
    }
    if (!isFullBold && !isLargerFont) {
      return null;
    }
    const isSlightlyLargerFullBold =
      isFullBold && medianFontHeight > 0 && line.maxHeight >= medianFontHeight * 1.05;
    if (!isLargerFont && !(isAllCapsHeading && isFullBold) && !isSlightlyLargerFullBold) {
      return null;
    }
    return text;
  }

  if (!isLargerFont && !isFullBold && !isAllCapsHeading) {
    return null;
  }

  return text;
}

function slugifyLabel(label: string): string {
  return label
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 42)
    .replace(/_+$/g, '');
}

function parseNumericValue(raw: string): number | null {
  const cleaned = raw.replace(/,/g, '').trim();
  const parsed = Number.parseFloat(cleaned);
  return Number.isFinite(parsed) ? parsed : null;
}

function getSectionName(state: SectionState): string {
  return state.kind === 'CANONICAL' ? state.section : `CUSTOM:${state.title}`;
}

interface ParsedMetricDraft {
  readonly metricKey: string;
  readonly rawLabel: string;
  readonly rawValue: string;
  readonly numericValue: number | null;
  readonly unit: MetricUnit;
}

function parseAllocationColumnIndex(
  headerText: string,
  reportPeriod: string | null,
): number | null {
  const normalized = normalizeMatchText(headerText);
  const dates: Array<{ period: string; sortKey: number }> = [];
  DATE_HEADER_TOKEN_PATTERN.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = DATE_HEADER_TOKEN_PATTERN.exec(normalized)) !== null) {
    const month = MONTH_NAME_TO_NUM[match[1].toLowerCase()];
    const rawYear = match[2];
    const year = rawYear.length === 2 ? 2000 + Number.parseInt(rawYear, 10) : Number.parseInt(rawYear, 10);
    if (month !== undefined && year >= 2020 && year <= 2035) {
      dates.push({
        period: `${year}-${String(month).padStart(2, '0')}`,
        sortKey: year * 100 + month,
      });
    }
  }

  if (dates.length === 0) {
    return null;
  }

  if (reportPeriod !== null) {
    const exactIdx = dates.findIndex((entry) => entry.period === reportPeriod);
    if (exactIdx !== -1) {
      return exactIdx;
    }
  }

  if (dates.length >= 2) {
    let latestIdx = 0;
    for (let i = 1; i < dates.length; i++) {
      if (dates[i].sortKey > dates[latestIdx].sortKey) {
        latestIdx = i;
      }
    }
    return latestIdx;
  }

  return 0;
}

function roundTo4(value: number): number {
  return Math.round(value * 10000) / 10000;
}

function extractFundInfoMetrics(lineText: string): ParsedMetricDraft[] {
  const normalized = normalizeMatchText(lineText);
  if (normalized.length > 130 || PROSE_VERB_PATTERN.test(normalized)) {
    return [];
  }

  const drafts: ParsedMetricDraft[] = [];

  // Block sales-load lines such as "FEL up to 2% of NAV (Actual...) & BEL 0%".
  const isLoadLine = /\b(?:fel|bel|front\s*-?\s*end\s+load|back\s*-?\s*end\s+load|sales\s+load|of\s+nav)\b/i.test(
    normalized,
  );
  if (!isLoadLine) {
    const navLine = normalized
      .replace(
        /\bas\s+at\s+(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\s+\d{1,2},?\s+\d{4}\b/gi,
        '',
      )
      .replace(
        /\b\d{1,2}[-\s](?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*[-\s]\d{2,4}\b/gi,
        '',
      )
      .replace(/\s+/g, ' ')
      .trim();
    const navMatch =
      /^(?:nav(?:\s+per\s+unit)?|unit\s+price|net\s+assets?\s+value\s+per\s+unit|redemption\s+price)\b(?:\s*\([^)]*\))?[^0-9-]{0,25}?(?:Rs\.?|PKR)?\s*(\d+(?:,\d{3})*(?:\.\d+)?)(?!\s*%)(?:\s+(\d+(?:,\d{3})*(?:\.\d+)?)(?!\s*%)\s+-?\d+(?:\.\d+)?%)?/i.exec(
        navLine,
      );
    if (navMatch) {
      const selectedNav = navMatch[2] ?? navMatch[1];
      drafts.push({
        metricKey: 'nav_pkr',
        rawLabel: 'NAV / Unit Price',
        rawValue: selectedNav,
        numericValue: parseNumericValue(selectedNav),
        unit: 'PKR',
      });
    }
  }

  const sizeMatch =
    /^(?:fund\s+size|net\s+assets?\b(?!\s+value\b)|aum\b)(?:\s*\(([^)]*)\))?[^0-9.%-]{0,25}?(?:Rs\.?|PKR)?\s*(\d+(?:,\d{3})*(?:\.\d+)?)(?!\s*%)(?:\s+(\d+(?:,\d{3})*(?:\.\d+)?)(?!\s*%)\s+-?\d+(?:\.\d+)?%|\s*(mn|mln|million|bn|bln|billion)\b)?/i.exec(
      normalized,
    );
  if (sizeMatch) {
    const qualifier = (sizeMatch[1] ?? '').toLowerCase();
    const selectedSize = sizeMatch[3] ?? sizeMatch[2];
    const rawNum = parseNumericValue(selectedSize);
    const suffixScale = (sizeMatch[4] ?? '').toLowerCase();
    const isBillion =
      suffixScale === 'bn' ||
      suffixScale === 'bln' ||
      suffixScale === 'billion' ||
      /\b(?:bn|bln|billion)\b/.test(qualifier);
    const hasMillionQualifier =
      suffixScale === 'mn' ||
      suffixScale === 'mln' ||
      suffixScale === 'billion' === false && /\b(?:mn|mln|mil\.?|million|m)\b/.test(qualifier);
    const isRawCurrencyQualifier =
      /\b(?:pkr|rs\.?|rupees)\b/.test(qualifier) && !hasMillionQualifier && !isBillion;

    let numericValue = rawNum;
    if (rawNum !== null) {
      if (isBillion) {
        numericValue = roundTo4(rawNum * 1000);
      } else if (isRawCurrencyQualifier && rawNum >= 10_000) {
        numericValue = roundTo4(rawNum / 1_000_000);
      } else if (!hasMillionQualifier && rawNum >= 1_000_000) {
        numericValue = roundTo4(rawNum / 1_000_000);
      }
    }

    drafts.push({
      metricKey: 'fund_size_pkr_million',
      rawLabel: 'Fund Size',
      rawValue: suffixScale ? `${selectedSize} ${sizeMatch[4]}` : selectedSize,
      numericValue,
      unit: 'PKR_MILLION',
    });
  }

  const isLevyFootnote =
    /includes\s+[\d.]+%\s+representing/i.test(normalized) ||
    /^(?:govt\.?\s*lev|\*)/i.test(normalized);
  if (!isLevyFootnote && /\b(?:total\s+)?expense\s+ratio\b/i.test(normalized)) {
    const ytdTerMatch = /\bytd\b\s*[:|]?\s*(\d{1,2}(?:\.\d+)?)\s*%?(?!\d)/i.exec(normalized);
    const simpleTerMatch =
      /^(?:(?:ytd|mtd|annualized|monthly)\s+)?(?:total\s+)?expense\s+ratio\b(?:\s*\([^)]*\))?[^0-9-]{0,25}?(\d{1,2}(?:\.\d+)?)\s*%/i.exec(
        normalized,
      );
    const terValue = ytdTerMatch?.[1] ?? simpleTerMatch?.[1];
    if (terValue !== undefined) {
      drafts.push({
        metricKey: 'ter_percent',
        rawLabel: 'Total Expense Ratio',
        rawValue: `${terValue}%`,
        numericValue: parseNumericValue(terValue),
        unit: 'PERCENT',
      });
    }
  }

  const actualFeeMatch =
    /\bactual\s+rate\s+of\s+management\s+fee\s*(?:charged\s*(?:is|was)?)?\s*[:=]?\s*(\d{1,2}(?:\.\d+)?)\s*%/i.exec(
      normalized,
    );
  if (actualFeeMatch) {
    drafts.push({
      metricKey: 'management_fee_percent',
      rawLabel: 'Management Fee',
      rawValue: `${actualFeeMatch[1]}%`,
      numericValue: parseNumericValue(actualFeeMatch[1]),
      unit: 'PERCENT',
    });
  } else if (!/\b(?:up\s*to|upto|gross\s+earnings|of\s+gross|capped\s+at)\b/i.test(normalized)) {
    const feeMatch =
      /\bmanagement\s+fee\b(?:\*{1,3})?[^0-9-]{0,20}?(\d{1,2}(?:\.\d+)?)\s*%/i.exec(normalized);
    if (feeMatch) {
      drafts.push({
        metricKey: 'management_fee_percent',
        rawLabel: 'Management Fee',
        rawValue: `${feeMatch[1]}%`,
        numericValue: parseNumericValue(feeMatch[1]),
        unit: 'PERCENT',
      });
    }
  }

  const wamMatch =
    /\b(?:wt\.?\s*average\s+time\s+to\s+maturity|weighted\s+average\s+(?:time\s+to\s+)?maturity|wam)\b[^0-9-]{0,25}?(\d+(?:\.\d+)?)\s*(days?|months?|mos?|years?|yrs?)?/i.exec(
      normalized,
    );
  if (wamMatch) {
    const rawNum = parseNumericValue(wamMatch[1]);
    const unitRaw = (wamMatch[2] ?? '').toLowerCase();
    if (unitRaw.startsWith('y')) {
      drafts.push({
        metricKey: 'wam_years',
        rawLabel: 'Weighted Average Maturity',
        rawValue: `${wamMatch[1]} ${wamMatch[2]}`,
        numericValue: rawNum,
        unit: 'YEARS',
      });
    } else if (unitRaw.startsWith('m')) {
      drafts.push({
        metricKey: 'wam_days',
        rawLabel: 'Weighted Average Maturity',
        rawValue: `${wamMatch[1]} ${wamMatch[2]}`,
        numericValue: rawNum === null ? null : roundTo4(rawNum * 30),
        unit: 'DAYS',
      });
    } else {
      drafts.push({
        metricKey: 'wam_days',
        rawLabel: 'Weighted Average Maturity',
        rawValue: wamMatch[2] ? `${wamMatch[1]} ${wamMatch[2]}` : wamMatch[1],
        numericValue: rawNum,
        unit: 'DAYS',
      });
    }
  }

  const launchMatch =
    /\blaunch\s+date\b\s*:?\s*([A-Za-z]{3,9}\s+\d{1,2},\s+\d{4}|\d{1,2}-[A-Za-z]{3}-\d{2,4}|\d{1,2}\/\d{1,2}\/\d{2,4})/i.exec(
      normalized,
    );
  if (launchMatch) {
    drafts.push({
      metricKey: 'launch_date',
      rawLabel: 'Launch Date',
      rawValue: launchMatch[1],
      numericValue: null,
      unit: 'TEXT',
    });
  }

  const riskMatch =
    /\brisk\s+profile\b\s*(?:\/\s*risk\s+of\s+principal\s+erosion)?\s*:?\s*(very\s+low|low|moderate|medium|high|very\s+high)/i.exec(
      normalized,
    );
  if (riskMatch) {
    drafts.push({
      metricKey: 'risk_profile',
      rawLabel: 'Risk Profile',
      rawValue: riskMatch[1],
      numericValue: null,
      unit: 'TEXT',
    });
  }

  return drafts;
}

function extractPerformanceMetrics(lineText: string): ParsedMetricDraft[] {
  const normalized = normalizeMatchText(lineText);
  if (normalized.length > 100 || PROSE_VERB_PATTERN.test(normalized)) {
    return [];
  }

  const match = GENERIC_PERCENT_LINE_PATTERN.exec(normalized);
  if (!match) {
    return [];
  }

  const label = match[1].trim();
  const lower = label.toLowerCase();
  if (NON_RETURN_LABEL_PATTERN.test(lower) || BENCHMARK_ROW_PATTERN.test(lower)) {
    return [];
  }

  const signed = parseSignedPercentToken(match[2]);
  let metricKey: string | null = null;

  const fyMatch = /^fy\s*-?\s*(\d{2,4})\b/i.exec(lower);

  if (/\b(1\s*m|1\s+month|mtd|month\s+to\s+date)\b/.test(lower)) {
    metricKey = 'return_1m_percent';
  } else if (/\b(fy-?ytd|fytd|ytd|fiscal\s+year\s+to\s+date)\b/.test(lower)) {
    metricKey = 'return_fytd_percent';
  } else if (/\b(cy-?ytd|cytd|calendar\s+year\s+to\s+date)\b/.test(lower)) {
    metricKey = 'return_cytd_percent';
  } else if (/\brolling\s+12\s+months?\b|\b(1\s*y|1\s+year|12\s*m)\b/.test(lower)) {
    metricKey = 'return_1y_percent';
  } else if (/\b(3\s*y|3\s+years?)\b/.test(lower)) {
    metricKey = 'return_3y_percent';
  } else if (/\b(5\s*y|5\s+years?)\b/.test(lower)) {
    metricKey = 'return_5y_percent';
  } else if (/\bsince\s+(?:inception|launch)\b/.test(lower)) {
    metricKey = 'return_since_inception_percent';
  } else if (fyMatch) {
    metricKey = `return_fy_${fyMatch[1]}_percent`;
  } else if (/^(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)\b/i.test(lower)) {
    metricKey = `return_period_${slugifyLabel(label)}`;
  } else if (/\btotal\s+returns?\b/.test(lower)) {
    metricKey = 'return_total_percent';
  }

  if (metricKey === null) {
    return [];
  }

  return [
    {
      metricKey,
      rawLabel: label,
      rawValue: signed.rawValue,
      numericValue: signed.numericValue,
      unit: 'PERCENT',
    },
  ];
}

function extractAllocationMetrics(
  section: 'ASSET_ALLOCATION' | 'CREDIT_QUALITY',
  lineText: string,
  columnIndex: number,
): ParsedMetricDraft[] {
  const normalized = normalizeMatchText(lineText);
  if (normalized.length > 95 || PROSE_VERB_PATTERN.test(normalized)) {
    return [];
  }

  const firstMatch = GENERIC_PERCENT_LINE_PATTERN.exec(normalized);
  if (!firstMatch) {
    return [];
  }

  const label = firstMatch[1].trim();
  const words = label.split(/\s+/);
  if (label.length > 40 || words.length > 6) {
    return [];
  }
  if (NON_ALLOCATION_LABEL_PATTERN.test(label)) {
    return [];
  }
  // Reject labels containing embedded 6-to-8-digit IDs or full date stamps (e.g. TFC/Sukuk maturities).
  if (/\b\d{6,8}\b|\b\d{1,2}[-\s](?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[-\s]\d{2,4}\b/i.test(label)) {
    return [];
  }
  if (section === 'CREDIT_QUALITY' && !CREDIT_QUALITY_ALLOW_PATTERN.test(label)) {
    return [];
  }

  const valueTail = normalized.slice(firstMatch.index + firstMatch[1].length);
  PERCENT_TOKEN_GLOBAL_PATTERN.lastIndex = 0;
  const percentTokens = valueTail.match(PERCENT_TOKEN_GLOBAL_PATTERN);
  const chosenToken =
    percentTokens && percentTokens.length > 0
      ? (percentTokens[columnIndex] ?? percentTokens[0])
      : firstMatch[2];
  const signed = parseSignedPercentToken(chosenToken);

  // Preserve credit-rating +/- modifiers so AA+, AA, and AA- never collide on one metricKey.
  const slugSource =
    section === 'CREDIT_QUALITY'
      ? label.replace(/\+/g, '_plus').replace(/([A-Za-z])-(?=\s|$)/g, '$1_minus')
      : label;
  const slug = slugifyLabel(slugSource);
  if (slug.length === 0) {
    return [];
  }

  const prefix = section === 'ASSET_ALLOCATION' ? 'asset_allocation' : 'credit_quality';
  return [
    {
      metricKey: `${prefix}_${slug}`,
      rawLabel: label,
      rawValue: signed.rawValue,
      numericValue: signed.numericValue,
      unit: 'PERCENT',
    },
  ];
}

function extractRiskMetrics(lineText: string): ParsedMetricDraft[] {
  const normalized = normalizeMatchText(lineText);
  const sharpeMatch = /\bsharpe\s+ratio\b(?:\s*\([^)]*\))?\s*[:=]?\s*(-?\d+(?:\.\d+)?)/i.exec(
    normalized,
  );
  if (sharpeMatch) {
    return [
      {
        metricKey: 'sharpe_ratio',
        rawLabel: 'Sharpe Ratio',
        rawValue: sharpeMatch[1],
        numericValue: parseNumericValue(sharpeMatch[1]),
        unit: 'RATIO',
      },
    ];
  }

  const stdMatch = /\bstandard\s+deviation\b(?:\s*\([^)]*\))?\s*[:=]?\s*(-?\d+(?:\.\d+)?)\s*%?/i.exec(
    normalized,
  );
  if (stdMatch) {
    return [
      {
        metricKey: 'standard_deviation_percent',
        rawLabel: 'Standard Deviation',
        rawValue: `${stdMatch[1]}%`,
        numericValue: parseNumericValue(stdMatch[1]),
        unit: 'PERCENT',
      },
    ];
  }

  const generic = GENERIC_NUMERIC_LINE_PATTERN.exec(normalized);
  if (generic && /\b(beta|alpha|information\s+ratio|sortino|turnover)\b/i.test(generic[1])) {
    const unitToken = (generic[3] ?? '').toLowerCase();
    const unit: MetricUnit = unitToken === '%' ? 'PERCENT' : 'RATIO';
    return [
      {
        metricKey: slugifyLabel(generic[1]),
        rawLabel: generic[1].trim(),
        rawValue: unitToken === '%' ? `${generic[2]}%` : generic[2],
        numericValue: parseNumericValue(generic[2]),
        unit,
      },
    ];
  }

  return [];
}

function extractMetricsForState(
  state: SectionState,
  lineText: string,
  allocationColumnIndex: number,
): ParsedMetricDraft[] {
  if (state.kind !== 'CANONICAL' || !METRIC_CAPTURING_SECTIONS.has(state.section)) {
    return [];
  }

  switch (state.section) {
    case 'FUND_INFO':
      return extractFundInfoMetrics(lineText);
    case 'PERFORMANCE':
      return extractPerformanceMetrics(lineText);
    case 'ASSET_ALLOCATION':
      return extractAllocationMetrics('ASSET_ALLOCATION', lineText, allocationColumnIndex);
    case 'CREDIT_QUALITY':
      return extractAllocationMetrics('CREDIT_QUALITY', lineText, allocationColumnIndex);
    case 'RISK_METRICS':
      return extractRiskMetrics(lineText);
    default:
      return [];
  }
}

function cleanFundNameCandidateText(raw: string): string {
  return normalizeMatchText(raw)
    .replace(/^(?:IN\s*FOCUS|INFOCUS)\s+/i, '')
    .replace(/\s+MUFAP'?S?\s+Recommended\s+Format$/i, '')
    .replace(/\s+NBP\s+FUNDS$/i, '')
    .replace(/\s+Managing\s+Your\s+Savings$/i, '')
    .replace(/\s*\(\s*Cont\.{0,3}\s*\)$/i, '')
    .replace(/\bNB\s+P\b/g, 'NBP')
    .replace(/\bGOVER\s+NMENT\b/gi, 'GOVERNMENT')
    .replace(/\bS\s+ECUR\s+ITIES\b/gi, 'SECURITIES')
    .replace(/\bS\s+AVINGS\b/gi, 'SAVINGS')
    .replace(/\bS\s+AR\s+MAYA\b/gi, 'SARMAYA')
    .replace(/\bB\s+ALANCED\b/gi, 'BALANCED')
    .replace(/\(([A-Z0-9-]{1,6}(?:\s+[A-Z0-9-]{1,4})+)\)/g, (_, inner: string) =>
      `(${inner.replace(/\s+/g, '')})`,
    )
    .replace(/\s+/g, ' ')
    .trim();
}

function isValidFundNameCandidate(text: string): boolean {
  if (text.length < 4 || text.length > 105) {
    return false;
  }
  if (/^[a-z]/.test(text)) {
    return false;
  }
  if (text.includes('%') || /(?:\bRs\.?|\bPKR)\s*\d/i.test(text)) {
    return false;
  }
  if (text.endsWith('.') && !/\b(?:inc|ltd|co)\.$/i.test(text)) {
    return false;
  }
  if (DATE_ONLY_PATTERN.test(text) || STANDALONE_PAREN_TICKER_PATTERN.test(text)) {
    return false;
  }
  if (FUND_NAME_EXCLUDE_PATTERN.test(text)) {
    return false;
  }
  return FUND_NAME_PATTERN.test(text);
}

function extractProminentLineText(line: VisualLine): string {
  const cleanedFull = cleanFundNameCandidateText(line.text);
  if (line.tokens.length <= 1 || line.maxHeight < 10) {
    return cleanedFull;
  }
  let minHeight = Number.POSITIVE_INFINITY;
  for (const token of line.tokens) {
    if (token.height > 0 && token.height < minHeight) {
      minHeight = token.height;
    }
  }
  if (minHeight >= line.maxHeight * 0.72) {
    return cleanedFull;
  }

  const prominentTokens = line.tokens.filter((token) => token.height >= line.maxHeight * 0.85);
  if (prominentTokens.length === 0) {
    return cleanedFull;
  }
  const prominentText = cleanFundNameCandidateText(joinClusterTokens(prominentTokens));
  return isValidFundNameCandidate(prominentText) ? prominentText : cleanedFull;
}

function tryStitchManagedUnderPlan(lines: readonly VisualLine[]): string | null {
  let planLabel: string | null = null;
  let managedUnderIdx = -1;

  for (let i = 0; i < Math.min(lines.length, 8); i++) {
    const text = normalizeMatchText(lines[i].text);
    const planMatch = /^(PLAN[-\s]*[A-Z0-9]+)$/i.exec(text);
    if (planMatch && planLabel === null) {
      planLabel = planMatch[1].toUpperCase().replace(/\s+/g, '-');
    }
    if (/\(\s*managed\s+under\b/i.test(text)) {
      managedUnderIdx = i;
      break;
    }
  }

  if (planLabel === null || managedUnderIdx === -1) {
    return null;
  }

  for (let j = managedUnderIdx; j < Math.min(lines.length, managedUnderIdx + 4); j++) {
    const raw = normalizeMatchText(lines[j].text);
    if (j === managedUnderIdx) {
      const sameLine = /\(\s*managed\s+under\s+([^)]+)\)/i.exec(raw);
      if (sameLine) {
        const stitched = cleanFundNameCandidateText(`${sameLine[1]} - ${planLabel}`);
        return isValidFundNameCandidate(stitched) ? stitched : null;
      }
      continue;
    }
    if (raw.endsWith(')')) {
      const parent = raw.slice(0, -1).trim();
      const stitched = cleanFundNameCandidateText(`${parent} - ${planLabel}`);
      if (isValidFundNameCandidate(stitched)) {
        return stitched;
      }
    }
  }
  return null;
}

function scoreCandidatesInPanel(
  lines: readonly VisualLine[],
  maxLines: number,
  medianFontHeight: number,
  panelBonus: number,
): { text: string; score: number } | null {
  const managedPlan = tryStitchManagedUnderPlan(lines);
  if (managedPlan !== null) {
    return { text: managedPlan, score: 1000 + panelBonus };
  }

  const limit = Math.min(lines.length, maxLines);
  let best: { text: string; score: number } | null = null;
  const safeMedian = medianFontHeight > 0 ? medianFontHeight : 8;

  for (let i = 0; i < limit; i++) {
    const line = lines[i];
    const explicitMatch = /^Fund\s+Name\s*:?\s+(.+)$/i.exec(normalizeMatchText(line.text));
    if (explicitMatch) {
      const value = cleanFundNameCandidateText(explicitMatch[1]);
      if (isValidFundNameCandidate(value)) {
        const score = 20 + (line.maxHeight / safeMedian) * 2 + panelBonus - i * 0.25;
        if (best === null || score > best.score) {
          best = { text: value, score };
        }
      }
    }

    const candidateText = extractProminentLineText(line);
    if (isValidFundNameCandidate(candidateText)) {
      const heightRatio = line.maxHeight / safeMedian;
      const boldBonus = line.isBoldHint ? 1.5 : 0;
      const positionBonus = Math.max(0, 2 - i * 0.2);
      const score = heightRatio * 10 + boldBonus + positionBonus + panelBonus;
      if (best === null || score > best.score) {
        best = { text: candidateText, score };
      }
    }

    // Attempt multi-line title stitching (e.g. "Al Meezan" 36pt + "Mutual Fund" 19.9pt).
    if (i + 1 < limit) {
      const next = lines[i + 1];
      const vGap = Math.abs(line.y - next.y);
      const maxPairHeight = Math.max(line.maxHeight, next.maxHeight);
      const nextClean = extractProminentLineText(next);
      const nextProminent = next.maxHeight >= safeMedian * 1.2 || next.isBoldHint;
      const candidateAlreadyValid = isValidFundNameCandidate(candidateText);
      const blockSubtitleStitch =
        candidateAlreadyValid &&
        (next.maxHeight < line.maxHeight * 0.78 ||
          (nextClean.includes(':') && !/^\(Formerly:/i.test(nextClean)) ||
          /^(?:asset\s+allocation\s+fund|managing\s+your\s+savings|shariah\s+compliant\s+.+\s+scheme|fund\s*:|amc\s+rating)/i.test(
            nextClean,
          ));
      const nextUsable =
        !blockSubtitleStitch &&
        nextClean.length >= 3 &&
        !/^[a-z]/.test(nextClean) &&
        !nextClean.includes('%') &&
        !/(?:\bRs\.?|\bPKR)\s*\d/i.test(nextClean) &&
        !DATE_ONLY_PATTERN.test(nextClean) &&
        !STANDALONE_PAREN_TICKER_PATTERN.test(nextClean) &&
        !FUND_NAME_EXCLUDE_PATTERN.test(nextClean);
      const firstUsable =
        candidateText.length >= 3 &&
        !/^[a-z]/.test(candidateText) &&
        !candidateText.includes('%') &&
        !/(?:\bRs\.?|\bPKR)\s*\d/i.test(candidateText) &&
        !DATE_ONLY_PATTERN.test(candidateText) &&
        !STANDALONE_PAREN_TICKER_PATTERN.test(candidateText) &&
        !FUND_NAME_EXCLUDE_PATTERN.test(candidateText);

      if (firstUsable && nextUsable && nextProminent && vGap <= maxPairHeight * 1.6) {
        const stitched = `${candidateText} ${nextClean}`.replace(/\s+/g, ' ').trim();
        if (isValidFundNameCandidate(stitched)) {
          const heightRatio = maxPairHeight / safeMedian;
          const boldBonus = line.isBoldHint || next.isBoldHint ? 1.5 : 0;
          const positionBonus = Math.max(0, 2 - i * 0.2);
          const score = heightRatio * 10 + boldBonus + positionBonus + panelBonus + 1;
          if (best === null || score > best.score) {
            best = { text: stitched, score };
          }
        }
      }
    }
  }

  return best;
}

const NARRATIVE_FUND_SUBJECT_PATTERN =
  /^(?:The\s+(?:investment\s+)?objective\s+of\s+(?:the\s+)?|During\s+the\s+month(?:\s+of\s+[A-Za-z]+\s+\d{4})?,?\s+|For\s+the\s+month(?:\s+of\s+[A-Za-z]+\s+\d{4})?,?\s+)?([A-Z][A-Za-z0-9&'./-]*(?:\s+[A-Za-z0-9&'./()-]+){1,9}?\s+(?:Fund|Plan|Scheme|Trust|ETF)(?:\s*(?:-\s*)?(?:Plan\s+[IVX0-9]+|Class\s+[A-Z]|[IVX]+)|\s*\([A-Z0-9-]{2,14}\))?)\s+(?:is\s+an?\s+(?:open|closed|shariah|islamic)|is\s+to\b|was\b|has\b|shall\s+be\s+an?|aims?\s+to|seeks?\s+to|earned\b|posted\b|delivered\b|generated\b|yielded\b|achieved\b|recorded\b|provided\b|registered\b|offered\b|outperformed\b|underperformed\b|maintained\b|remained\b|closed\b|witnessed\b|invested\b|returned\b|grew\b|net\s+assets\b)/;

const GENERIC_NARRATIVE_SUBJECT_PATTERN = /^(?:the|this|our|a|an)\s+(?:fund|plan|scheme|trust)\b/i;

const CHART_TICKER_FALLBACK_PATTERNS: readonly RegExp[] = [
  /^FUND\s+RETURNS?\*?\s+([A-Z][A-Z0-9-]{1,10}(?:\s+[A-Z0-9-]{1,10})?)\s*BENCHMARK\b/i,
  /^([A-Z][A-Z0-9() -]{2,18}?)\s+(?:vs\.?|v\/s)\s+(?:benchmark|kse-?\d+|kmi-?\d+)\b/i,
  /^NAV\s+OF\s+([A-Z][A-Z0-9() -]{2,18})$/i,
  /^([A-Z]{3,8}(?:-[A-Z0-9]{1,8}|\([A-Z]\)[A-Z])?)(?:\s*\(p\.?a\.?\))?\s+(?:Year\s+to\s+Date\s+Return|-?\d+(?:\.\d+)?%)/,
];

const PASS5_TICKER_STOPWORDS =
  /^(?:CASH|TOTAL|OTHERS?|PIBS?|TFCS?|SUKUK|BILLS?|FYTD|CYTD|CAGR|YTD|MTD|MOM|NAV|TER|WAM|DPU|BENCHMARK|FUND|PLAN|SCHEME|EQUITY|DEBT|INDEX|RETURN|RETURNS|MONTHLY|ANNUAL)$/i;

function inferFundName(
  panels: readonly LayoutPanel[],
  linesByPanel: readonly VisualLine[][],
  medianFontHeight: number,
): string | null {
  if (panels.length === 0) {
    return null;
  }

  // Primary pass: FULL_WIDTH_TOP or panel 0 scored by typography prominence.
  if (panels[0].role === 'FULL_WIDTH_TOP' || panels[0].role === 'SINGLE') {
    const topHit = scoreCandidatesInPanel(linesByPanel[0], 12, medianFontHeight, 5);
    if (topHit !== null) {
      return topHit.text;
    }
  }

  // Fallback pass: scan top 15 lines of Panel 1 when FULL_WIDTH_TOP holds only a running banner.
  for (let p = 0; p < Math.min(panels.length, 2); p++) {
    if (panels[p].role === 'FULL_WIDTH_BOTTOM') {
      continue;
    }
    const panelHit = scoreCandidatesInPanel(linesByPanel[p], 15, medianFontHeight, 0);
    if (panelHit !== null) {
      return panelHit.text;
    }
  }

  // Pass 3: explicit "Fund Name <value>" key-value row across all panels.
  for (let p = 0; p < linesByPanel.length; p++) {
    for (const line of linesByPanel[p]) {
      const explicit = /^Fund\s+Name\s*:?\s+(.+)$/i.exec(normalizeMatchText(line.text));
      if (explicit) {
        const value = cleanFundNameCandidateText(explicit[1]);
        if (isValidFundNameCandidate(value)) {
          return value;
        }
      }
    }
  }

  // Pass 4: narrative subject fallback for PDFs whose top banner title is a raster image.
  for (let p = 0; p < linesByPanel.length; p++) {
    const limit = Math.min(linesByPanel[p].length, 35);
    for (let i = 0; i < limit; i++) {
      const lineText = normalizeMatchText(linesByPanel[p][i].text);
      const match = NARRATIVE_FUND_SUBJECT_PATTERN.exec(lineText);
      if (!match) {
        continue;
      }
      const rawSubject = match[1].replace(/^The\s+/i, '').trim();
      if (GENERIC_NARRATIVE_SUBJECT_PATTERN.test(rawSubject)) {
        continue;
      }
      const cleaned = cleanFundNameCandidateText(rawSubject);
      if (isValidFundNameCandidate(cleaned)) {
        return cleaned;
      }
    }
  }

  // Pass 5: chart or performance-table ticker fallback for raster-title sheets (e.g. NIT).
  for (let p = 0; p < linesByPanel.length; p++) {
    const limit = Math.min(linesByPanel[p].length, 30);
    for (let i = 0; i < limit; i++) {
      const lineText = normalizeMatchText(linesByPanel[p][i].text);
      for (const pattern of CHART_TICKER_FALLBACK_PATTERNS) {
        const match = pattern.exec(lineText);
        if (!match) {
          continue;
        }
        const candidate = match[1].trim();
        if (
          candidate.length >= 4 &&
          candidate.length <= 24 &&
          /^[A-Z]/.test(candidate) &&
          !PASS5_TICKER_STOPWORDS.test(candidate) &&
          !BENCHMARK_ROW_PATTERN.test(candidate) &&
          !FUND_NAME_EXCLUDE_PATTERN.test(candidate)
        ) {
          return candidate;
        }
      }
    }
  }

  return null;
}

const PERIOD_HEADER_TOKEN_PATTERN =
  /^(1m|mtd|mom|3m|6m|ytd|fytd|cytd|1yr?|3yr?|5yr?|psd|launch|inception|cagr|fy\d{2,4}|cy\d{2,4})$/i;
const PERCENT_TOKEN_GLOBAL_PATTERN = /(?:\(\d+(?:\.\d+)?%\)|-?\d+(?:\.\d+)?%)\*?/g;
const BARE_DECIMAL_TOKEN_GLOBAL_PATTERN = /-?\d+\.\d+/g;
const DIVIDEND_ROW_PATTERN = /^(?:dpu\b|dividend|payout|distribution)/i;

function parseHorizontalPeriodHeaders(lineText: string): string[] | null {
  const prepared = normalizeMatchText(lineText)
    .replace(/^(?:performance\s+period|period|fund\s+returns?|returns?)\s*:?\s*/i, '')
    .replace(/\*/g, '')
    .replace(/\brolling\s+12\s+months?\b/gi, '1y')
    .replace(/\b12\s+months?\b/gi, '1y')
    .replace(/\b365[-\s]*days?\b/gi, '1y')
    .replace(/\b30[-\s]*days?\b/gi, '1m')
    .replace(/\b90[-\s]*days?\b/gi, '3m')
    .replace(/\b180[-\s]*days?\b/gi, '6m')
    .replace(/\b1\s+years?\b/gi, '1y')
    .replace(/\b3\s+years?\b/gi, '3y')
    .replace(/\b5\s+years?\b/gi, '5y')
    .replace(/\bsince\s+(?:inception|launch)\b/gi, 'psd')
    .replace(/\bfy\s*-\s*(\d{2,4})\b/gi, 'fy$1')
    .replace(/\bcy\s*-\s*(\d{2,4})\b/gi, 'cy$1')
    .trim();
  if (prepared.length === 0) {
    return null;
  }
  const tokens = prepared.split(/\s+/);
  if (tokens.length < 2) {
    return null;
  }
  for (const token of tokens) {
    if (!PERIOD_HEADER_TOKEN_PATTERN.test(token)) {
      return null;
    }
  }
  return tokens;
}

function mapPeriodHeaderToMetricKey(header: string): string {
  const normalized = header.toLowerCase();
  if (normalized === '1m' || normalized === 'mtd' || normalized === 'mom') {
    return 'return_1m_percent';
  }
  if (normalized === '3m') return 'return_3m_percent';
  if (normalized === '6m') return 'return_6m_percent';
  if (normalized === 'fytd' || normalized === 'ytd') return 'return_fytd_percent';
  if (normalized === 'cytd') return 'return_cytd_percent';
  if (normalized === '1y' || normalized === '1yr') return 'return_1y_percent';
  if (normalized === '3y' || normalized === '3yr') return 'return_3y_percent';
  if (normalized === '5y' || normalized === '5yr') return 'return_5y_percent';
  if (normalized === 'cagr') return 'return_since_inception_cagr_percent';
  if (normalized === 'psd' || normalized === 'launch' || normalized === 'inception') {
    return 'return_since_inception_percent';
  }
  return `return_${normalized}_percent`;
}

/**
 * Runs the two-layer hybrid FSM across ordered panels to emit structured SQL metric candidates
 * and one lossless atomic fund-period DocumentChunk candidate.
 */
export function mapFactsheetPanelsToOutputs(input: FactsheetMappingInput): FactsheetMappingResult {
  const medianFontHeight = computeMedianFontHeight(input.panels);
  const linesByPanel = input.panels.map((panel) => groupPanelIntoVisualLines(panel.tokens));
  const fundName = inferFundName(input.panels, linesByPanel, medianFontHeight);

  let state: SectionState = { kind: 'CANONICAL', section: 'HEADER' };
  let pendingPerformanceHeaders: string[] | null = null;
  let performanceAllowsBareNumbers = false;
  let pendingAllocationColumnIndex = 0;
  let awaitingAllocationDateHeader = false;
  const sectionBuckets = new Map<string, string[]>();
  const sectionOrder: string[] = [];
  const customHeadingSet = new Set<string>();
  const metrics: FundMonthlyMetricCandidate[] = [];

  const appendLine = (sectionName: string, text: string): void => {
    const trimmed = text.trim();
    if (trimmed.length === 0) {
      return;
    }
    let bucket = sectionBuckets.get(sectionName);
    if (!bucket) {
      bucket = [];
      sectionBuckets.set(sectionName, bucket);
      sectionOrder.push(sectionName);
    }
    bucket.push(trimmed);
  };

  const recordMetricDrafts = (drafts: readonly ParsedMetricDraft[], sectionName: string): void => {
    for (const draft of drafts) {
      metrics.push(
        FundMonthlyMetricCandidateSchema.parse({
          amc: input.amc,
          reportPeriod: input.reportPeriod,
          sourceFile: input.sourceFile,
          pageNumber: input.pageNumber,
          fundName,
          section: sectionName,
          metricKey: draft.metricKey,
          rawLabel: draft.rawLabel,
          rawValue: draft.rawValue,
          numericValue: draft.numericValue,
          unit: draft.unit,
        }),
      );
    }
  };

  for (let p = 0; p < linesByPanel.length; p++) {
    // Reset FSM section state at every panel boundary after panel 0 to stop cross-column leakage.
    if (p > 0) {
      state = { kind: 'CANONICAL', section: 'UNKNOWN' };
      pendingPerformanceHeaders = null;
      performanceAllowsBareNumbers = false;
      pendingAllocationColumnIndex = 0;
      awaitingAllocationDateHeader = false;
    }
    const lines = linesByPanel[p];
    for (const line of lines) {
      const canonicalMatch = matchCanonicalSection(line, medianFontHeight);
      if (canonicalMatch !== null) {
        state = { kind: 'CANONICAL', section: canonicalMatch.section };
        if (canonicalMatch.section === 'PERFORMANCE') {
          performanceAllowsBareNumbers = line.text.includes('%');
        } else {
          pendingPerformanceHeaders = null;
          performanceAllowsBareNumbers = false;
        }
        if (
          canonicalMatch.section === 'ASSET_ALLOCATION' ||
          canonicalMatch.section === 'CREDIT_QUALITY'
        ) {
          const parsedCol = parseAllocationColumnIndex(
            canonicalMatch.trailingText || line.text,
            input.reportPeriod,
          );
          if (parsedCol !== null) {
            pendingAllocationColumnIndex = parsedCol;
            awaitingAllocationDateHeader = false;
          } else {
            pendingAllocationColumnIndex = 0;
            awaitingAllocationDateHeader = true;
          }
        } else {
          awaitingAllocationDateHeader = false;
        }
        const sectionName = getSectionName(state);
        appendLine(sectionName, line.text);
        if (canonicalMatch.trailingText.length > 0) {
          recordMetricDrafts(
            extractMetricsForState(state, canonicalMatch.trailingText, pendingAllocationColumnIndex),
            sectionName,
          );
        } else {
          // Some headers like "Unit Price (31/05/2026): Rs.10.0000" sit in HEADER before FUND_INFO.
          recordMetricDrafts(
            extractMetricsForState(state, line.text, pendingAllocationColumnIndex),
            sectionName,
          );
        }
        continue;
      }

      const customHeading = detectCustomHeading(line, medianFontHeight, state);
      if (customHeading !== null && customHeading !== fundName) {
        state = { kind: 'CUSTOM', title: customHeading };
        pendingPerformanceHeaders = null;
        performanceAllowsBareNumbers = false;
        awaitingAllocationDateHeader = false;
        customHeadingSet.add(customHeading);
        appendLine(getSectionName(state), line.text);
        continue;
      }

      const sectionName = getSectionName(state);
      appendLine(sectionName, line.text);

      // Extract short top-level NAV/size lines in HEADER while blocking narrative prose sentences.
      if (state.kind === 'CANONICAL' && state.section === 'HEADER') {
        const normalizedHeaderLine = normalizeMatchText(line.text);
        if (normalizedHeaderLine.length <= 75 && !PROSE_VERB_PATTERN.test(normalizedHeaderLine)) {
          const headerMetrics = extractFundInfoMetrics(line.text);
          recordMetricDrafts(headerMetrics, 'FUND_INFO');
        }
        continue;
      }

      if (
        state.kind === 'CANONICAL' &&
        (state.section === 'ASSET_ALLOCATION' || state.section === 'CREDIT_QUALITY') &&
        awaitingAllocationDateHeader
      ) {
        const parsedCol = parseAllocationColumnIndex(line.text, input.reportPeriod);
        if (parsedCol !== null) {
          pendingAllocationColumnIndex = parsedCol;
          awaitingAllocationDateHeader = false;
          continue;
        }
        awaitingAllocationDateHeader = false;
      }

      if (state.kind === 'CANONICAL' && state.section === 'PERFORMANCE') {
        const periodHeaders = parseHorizontalPeriodHeaders(line.text);
        if (periodHeaders !== null) {
          pendingPerformanceHeaders = periodHeaders;
          continue;
        }

        if (pendingPerformanceHeaders !== null) {
          const normalizedRow = normalizeMatchText(line.text);
          if (
            BENCHMARK_ROW_PATTERN.test(normalizedRow) ||
            DIVIDEND_ROW_PATTERN.test(normalizedRow)
          ) {
            // Skip benchmark and dividend rows without discarding pending headers so a fund row can still match.
            continue;
          }

          PERCENT_TOKEN_GLOBAL_PATTERN.lastIndex = 0;
          const percentValues = normalizedRow.match(PERCENT_TOKEN_GLOBAL_PATTERN);
          if (percentValues && percentValues.length === pendingPerformanceHeaders.length) {
            const drafts: ParsedMetricDraft[] = pendingPerformanceHeaders.map((header, idx) => {
              const signed = parseSignedPercentToken(percentValues[idx]);
              return {
                metricKey: mapPeriodHeaderToMetricKey(header),
                rawLabel: header,
                rawValue: signed.rawValue,
                numericValue: signed.numericValue,
                unit: 'PERCENT',
              };
            });
            recordMetricDrafts(drafts, sectionName);
            pendingPerformanceHeaders = null;
            continue;
          }

          if (performanceAllowsBareNumbers) {
            BARE_DECIMAL_TOKEN_GLOBAL_PATTERN.lastIndex = 0;
            const bareValues = normalizedRow.match(BARE_DECIMAL_TOKEN_GLOBAL_PATTERN);
            if (bareValues && bareValues.length === pendingPerformanceHeaders.length) {
              const drafts: ParsedMetricDraft[] = pendingPerformanceHeaders.map((header, idx) => ({
                metricKey: mapPeriodHeaderToMetricKey(header),
                rawLabel: header,
                rawValue: `${bareValues[idx]}%`,
                numericValue: parseNumericValue(bareValues[idx]),
                unit: 'PERCENT',
              }));
              recordMetricDrafts(drafts, sectionName);
              pendingPerformanceHeaders = null;
              continue;
            }
          }
        }
      }

      recordMetricDrafts(
        extractMetricsForState(state, line.text, pendingAllocationColumnIndex),
        sectionName,
      );
    }
  }

  const headerLine = `AMC: ${input.amc} | Report Period: ${input.reportPeriod ?? 'UNKNOWN'} | Fund: ${fundName ?? 'UNKNOWN'} | Page: ${input.pageNumber}`;
  const chunkParts: string[] = [headerLine];
  for (const sectionName of sectionOrder) {
    const bucket = sectionBuckets.get(sectionName);
    if (!bucket || bucket.length === 0) {
      continue;
    }
    chunkParts.push(`[SECTION: ${sectionName}]\n${bucket.join('\n')}`);
  }

  const customHeadings = Array.from(customHeadingSet);
  const chunk = DocumentChunkCandidateSchema.parse({
    amc: input.amc,
    reportPeriod: input.reportPeriod,
    sourceFile: input.sourceFile,
    sourceSha256: input.sourceSha256,
    pageNumber: input.pageNumber,
    chunkType: 'FUND_FACTSHEET',
    fundName,
    sections: sectionOrder,
    customHeadings,
    text: chunkParts.join('\n\n'),
  });

  const { unique: uniqueMetrics, collisions } = deduplicateFirstSeen(
    metrics,
    (metric) => `${metric.section}::${metric.metricKey}`,
  );
  const metricCollisions = collisions.map((collision) =>
    MetricCollisionSchema.parse({
      pageNumber: input.pageNumber,
      section: collision.kept.section,
      metricKey: collision.kept.metricKey,
      keptValue: collision.kept.rawValue,
      droppedValue: collision.dropped.rawValue,
    }),
  );

  return {
    fundName,
    metrics: uniqueMetrics,
    metricCollisions,
    chunk,
    customHeadings,
  };
}

/**
 * Emits a lossless AMC-period DocumentChunk for market commentary pages without SQL metric extraction.
 */
export function buildMarketCommentaryChunk(input: CommentaryMappingInput): DocumentChunkCandidate {
  const layout = splitPageIntoPanels(input.page);
  const bodyLines: string[] = [];

  for (const panel of layout.panels) {
    const lines = groupPanelIntoVisualLines(panel.tokens);
    for (const line of lines) {
      bodyLines.push(line.text);
    }
  }

  const headerLine = `AMC: ${input.amc} | Report Period: ${input.reportPeriod ?? 'UNKNOWN'} | Type: MARKET_COMMENTARY | Page: ${input.page.pageNumber}`;
  const text =
    bodyLines.length > 0 ? `${headerLine}\n\n${bodyLines.join('\n')}` : headerLine;

  return DocumentChunkCandidateSchema.parse({
    amc: input.amc,
    reportPeriod: input.reportPeriod,
    sourceFile: input.sourceFile,
    sourceSha256: input.sourceSha256,
    pageNumber: input.page.pageNumber,
    chunkType: 'MARKET_COMMENTARY',
    fundName: null,
    sections: ['MARKET_COMMENTARY'],
    customHeadings: [],
    text,
  });
}
