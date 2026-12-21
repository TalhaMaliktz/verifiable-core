import {
  CanonicalSection,
  DocumentChunkCandidate,
  DocumentChunkCandidateSchema,
  ExtractedPage,
  FundMonthlyMetricCandidate,
  FundMonthlyMetricCandidateSchema,
  LayoutPanel,
  MetricUnit,
  SectionState,
  TextToken,
  VisualLine,
} from './extractor.schema';
import { splitPageIntoPanels } from './layout-splitter';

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
    /^(fund|general)\s+(information|details|facts|profile)\b/i,
    /^key\s+(facts|information|details)\b/i,
  ],
  PERFORMANCE: [
    /^(fund\s+)?performance\b/i,
    /^(cumulative|annualized|annual)\s+returns?\b/i,
    /^monthly\s+returns?\b/i,
    /^trailing\s+returns?\b/i,
  ],
  ASSET_ALLOCATION: [
    /^asset\s+allocation\b/i,
    /^portfolio\s+allocation\b/i,
    /^portfolio\s+composition\b/i,
  ],
  SECTOR_ALLOCATION: [/^sector\s+allocation\b/i, /^top\s+sectors?\b/i, /^sector\s+exposure\b/i],
  TOP_HOLDINGS: [
    /^top\s+(ten|10|five|5)?\s*(equity\s+|sukuk\s+|tfc\s+|debt\s+)?holdings?\b/i,
    /^major\s+holdings?\b/i,
  ],
  CREDIT_QUALITY: [/^credit\s+quality\b/i, /^rating\s+allocation\b/i, /^quality\s+exposure\b/i],
  RISK_METRICS: [
    /^risk\s+(measures?|metrics?|profile|statistics)\b/i,
    /^portfolio\s*:\s*salient\s+features\b/i,
    /^salient\s+features\b/i,
  ],
  FUND_COMMENTARY: [
    /^fund\s+manager'?s?\s+(comments?|review|note)\b/i,
    /^fund\s+review\b/i,
    /^manager'?s?\s+commentary\b/i,
  ],
  GOVERNANCE: [
    /^(members?\s+of\s+)?investment\s+committee\b/i,
    /^trustee\b/i,
    /^auditors?\b/i,
    /^shariah\s+advisor\b/i,
    /^disclaimer\b/i,
  ],
};

const CANONICAL_SECTION_ORDER: readonly MatchableCanonicalSection[] = [
  'INVESTMENT_OBJECTIVE',
  'FUND_INFO',
  'PERFORMANCE',
  'ASSET_ALLOCATION',
  'SECTOR_ALLOCATION',
  'TOP_HOLDINGS',
  'CREDIT_QUALITY',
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

const BOLD_FONT_PATTERN = /(bold|bd|semi|demi|black|heavy|med)/i;
const FUND_NAME_PATTERN = /\b(fund|plan|scheme|trust|etf|vps|pension)\b/i;
const FUND_NAME_EXCLUDE_PATTERN =
  /^(mufap|monthly\s+report|table\s+of\s+contents|disclaimer|page\s+\d+|investment\s+objective|fund\s+information|general\s+information)/i;

const GENERIC_PERCENT_LINE_PATTERN = /^([A-Za-z][A-Za-z0-9\s/&().'-]{1,42}?)\s*:?\s+(-?\d+(?:\.\d+)?)\s*%/;
const GENERIC_NUMERIC_LINE_PATTERN =
  /^([A-Za-z][A-Za-z0-9\s/&().'-]{1,42}?)\s*:?\s+(?:Rs\.?|PKR)?\s*(-?\d+(?:,\d{3})*(?:\.\d+)?)\s*(%|million|mn|days?|years?|yrs?)?/i;

function normalizeFragmentedLineText(raw: string): string {
  return raw
    .replace(/\s+/g, ' ')
    .replace(/(\d)\s+\.\s+(\d)/g, '$1.$2')
    .replace(/(\d)\s+%/g, '$1%')
    .replace(/-\s+(\d)/g, '-$1')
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
      if (horizontalGap > 1.5) {
        combined += ' ';
      }
    }
    combined += token.text;
  }

  return normalizeFragmentedLineText(combined);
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
    const orderedTokens = [...cluster.tokens].sort((a, b) => a.x - b.x);
    const text = joinClusterTokens(orderedTokens);
    if (text.length === 0) {
      continue;
    }

    let xMin = Number.POSITIVE_INFINITY;
    let xMax = Number.NEGATIVE_INFINITY;
    let maxHeight = 0;
    let isBoldHint = false;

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
      if (BOLD_FONT_PATTERN.test(token.fontName)) {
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

function matchCanonicalSection(
  lineText: string,
): { section: MatchableCanonicalSection; trailingText: string } | null {
  for (const section of CANONICAL_SECTION_ORDER) {
    const patterns = CANONICAL_SECTION_RULES[section];
    for (const pattern of patterns) {
      const match = pattern.exec(lineText);
      if (match) {
        const trailing = lineText
          .slice(match[0].length)
          .replace(/^[:\s-]+/, '')
          .trim();
        // Reject long sentence matches that merely start with a common word like "Performance".
        if (section === 'PERFORMANCE' && trailing.split(/\s+/).length > 8 && !/\d/.test(trailing)) {
          continue;
        }
        return { section, trailingText: trailing };
      }
    }
  }
  return null;
}

/**
 * Layer 2 dynamic heading detector that identifies unlisted AMC sections via length and typography.
 */
export function detectCustomHeading(line: VisualLine, medianFontHeight: number): string | null {
  const text = line.text.trim();
  if (text.length < 3 || text.length > 60) {
    return null;
  }

  const words = text.split(/\s+/);
  if (words.length < 1 || words.length > 8) {
    return null;
  }

  if (
    text.endsWith('.') ||
    text.includes('%') ||
    /\b(Rs\.?|PKR)\b/i.test(text) ||
    /\b\d+\.\d+\b/.test(text) ||
    !/[A-Za-z]{3,}/.test(text)
  ) {
    return null;
  }

  const isLargerFont = medianFontHeight > 0 && line.maxHeight >= medianFontHeight * 1.12;
  const isAllCapsHeading = text === text.toUpperCase() && /[A-Z]{3,}/.test(text);

  if (!isLargerFont && !line.isBoldHint && !isAllCapsHeading) {
    return null;
  }

  return text;
}

function slugifyLabel(label: string): string {
  return label
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 48);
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

function extractFundInfoMetrics(lineText: string): ParsedMetricDraft[] {
  const drafts: ParsedMetricDraft[] = [];

  const navMatch =
    /\b(?:unit\s+price|nav(?:\s+per\s+unit)?)\b(?:\s*\([^)]*\))?[^0-9-]*?(?:Rs\.?|PKR)?\s*(\d+(?:,\d{3})*(?:\.\d+)?)/i.exec(
      lineText,
    );
  if (navMatch) {
    drafts.push({
      metricKey: 'nav_pkr',
      rawLabel: 'NAV / Unit Price',
      rawValue: navMatch[1],
      numericValue: parseNumericValue(navMatch[1]),
      unit: 'PKR',
    });
  }

  const sizeMatch = /\b(?:fund\s+size|net\s+assets?)\b[^0-9-]*?(?:Rs\.?|PKR)?\s*(\d+(?:,\d{3})*(?:\.\d+)?)\s*(mn|million|bn|billion)?/i.exec(lineText);
  if (sizeMatch) {
    const rawNum = parseNumericValue(sizeMatch[1]);
    const scale = (sizeMatch[2] ?? '').toLowerCase();
    const numericValue =
      rawNum !== null && (scale === 'bn' || scale === 'billion') ? rawNum * 1000 : rawNum;
    drafts.push({
      metricKey: 'fund_size_pkr_million',
      rawLabel: 'Fund Size',
      rawValue: sizeMatch[2] ? `${sizeMatch[1]} ${sizeMatch[2]}` : sizeMatch[1],
      numericValue,
      unit: 'PKR_MILLION',
    });
  }

  const terMatch = /\b(?:total\s+expense\s+ratio|ter)\b[^0-9-]*?(-?\d+(?:\.\d+)?)\s*%/i.exec(lineText);
  if (terMatch) {
    drafts.push({
      metricKey: 'ter_percent',
      rawLabel: 'Total Expense Ratio',
      rawValue: `${terMatch[1]}%`,
      numericValue: parseNumericValue(terMatch[1]),
      unit: 'PERCENT',
    });
  }

  const feeMatch = /\bmanagement\s+fee\b[^0-9-]*?(-?\d+(?:\.\d+)?)\s*%/i.exec(lineText);
  if (feeMatch) {
    drafts.push({
      metricKey: 'management_fee_percent',
      rawLabel: 'Management Fee',
      rawValue: `${feeMatch[1]}%`,
      numericValue: parseNumericValue(feeMatch[1]),
      unit: 'PERCENT',
    });
  }

  const wamMatch = /\b(?:weighted\s+average\s+maturity|wam)\b[^0-9-]*?(\d+(?:\.\d+)?)\s*(days?|years?|yrs?)?/i.exec(lineText);
  if (wamMatch) {
    const unitRaw = (wamMatch[2] ?? '').toLowerCase();
    const unit: MetricUnit = unitRaw.startsWith('y') ? 'YEARS' : 'DAYS';
    drafts.push({
      metricKey: unit === 'YEARS' ? 'wam_years' : 'wam_days',
      rawLabel: 'Weighted Average Maturity',
      rawValue: wamMatch[2] ? `${wamMatch[1]} ${wamMatch[2]}` : wamMatch[1],
      numericValue: parseNumericValue(wamMatch[1]),
      unit,
    });
  }

  const launchMatch = /\blaunch\s+date\b\s*:?\s*([A-Za-z]{3,9}\s+\d{1,2},\s+\d{4}|\d{1,2}-[A-Za-z]{3}-\d{2,4}|\d{1,2}\/\d{1,2}\/\d{2,4})/i.exec(lineText);
  if (launchMatch) {
    drafts.push({
      metricKey: 'launch_date',
      rawLabel: 'Launch Date',
      rawValue: launchMatch[1],
      numericValue: null,
      unit: 'TEXT',
    });
  }

  const riskMatch = /\brisk\s+profile\b\s*(?:\/\s*risk\s+of\s+principal\s+erosion)?\s*:?\s*(very\s+low|low|moderate|medium|high|very\s+high)/i.exec(lineText);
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
  const match = GENERIC_PERCENT_LINE_PATTERN.exec(lineText);
  if (!match) {
    return [];
  }

  const label = match[1].trim();
  const value = match[2];
  const lower = label.toLowerCase();
  let metricKey: string | null = null;

  if (/\b(1\s*m|1\s+month|mtd|month\s+to\s+date)\b/.test(lower)) {
    metricKey = 'return_1m_percent';
  } else if (/\b(fy-?ytd|fytd|ytd|fiscal\s+year\s+to\s+date)\b/.test(lower)) {
    metricKey = 'return_fytd_percent';
  } else if (/\b(cy-?ytd|cytd|calendar\s+year\s+to\s+date)\b/.test(lower)) {
    metricKey = 'return_cytd_percent';
  } else if (/\b(1\s*y|1\s+year|12\s*m)\b/.test(lower)) {
    metricKey = 'return_1y_percent';
  } else if (/\b(3\s*y|3\s+years?)\b/.test(lower)) {
    metricKey = 'return_3y_percent';
  } else if (/\b(5\s*y|5\s+years?)\b/.test(lower)) {
    metricKey = 'return_5y_percent';
  } else if (/\bsince\s+inception\b/.test(lower)) {
    metricKey = 'return_since_inception_percent';
  } else if (/^(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)\b/i.test(lower)) {
    metricKey = `return_period_${slugifyLabel(label)}`;
  } else if (/\btotal\b/.test(lower)) {
    metricKey = 'return_total_percent';
  }

  if (metricKey === null) {
    return [];
  }

  return [
    {
      metricKey,
      rawLabel: label,
      rawValue: `${value}%`,
      numericValue: parseNumericValue(value),
      unit: 'PERCENT',
    },
  ];
}

function extractAllocationMetrics(
  section: 'ASSET_ALLOCATION' | 'CREDIT_QUALITY',
  lineText: string,
): ParsedMetricDraft[] {
  const match = GENERIC_PERCENT_LINE_PATTERN.exec(lineText);
  if (!match) {
    return [];
  }

  const label = match[1].trim();
  const value = match[2];
  const slug = slugifyLabel(label);
  if (slug.length === 0) {
    return [];
  }

  const prefix = section === 'ASSET_ALLOCATION' ? 'asset_allocation' : 'credit_quality';
  return [
    {
      metricKey: `${prefix}_${slug}`,
      rawLabel: label,
      rawValue: `${value}%`,
      numericValue: parseNumericValue(value),
      unit: 'PERCENT',
    },
  ];
}

function extractRiskMetrics(lineText: string): ParsedMetricDraft[] {
  const sharpeMatch = /\bsharpe\s+ratio\b[^0-9-]*?(-?\d+(?:\.\d+)?)/i.exec(lineText);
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

  const stdMatch = /\bstandard\s+deviation\b[^0-9-]*?(-?\d+(?:\.\d+)?)\s*%?/i.exec(lineText);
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

  const generic = GENERIC_NUMERIC_LINE_PATTERN.exec(lineText);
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

function extractMetricsForState(state: SectionState, lineText: string): ParsedMetricDraft[] {
  if (state.kind !== 'CANONICAL' || !METRIC_CAPTURING_SECTIONS.has(state.section)) {
    return [];
  }

  switch (state.section) {
    case 'FUND_INFO':
      return extractFundInfoMetrics(lineText);
    case 'PERFORMANCE':
      return extractPerformanceMetrics(lineText);
    case 'ASSET_ALLOCATION':
      return extractAllocationMetrics('ASSET_ALLOCATION', lineText);
    case 'CREDIT_QUALITY':
      return extractAllocationMetrics('CREDIT_QUALITY', lineText);
    case 'RISK_METRICS':
      return extractRiskMetrics(lineText);
    default:
      return [];
  }
}

function inferFundName(panels: readonly LayoutPanel[], linesByPanel: readonly VisualLine[][]): string | null {
  let fallbackLine: string | null = null;

  for (let p = 0; p < panels.length; p++) {
    const panel = panels[p];
    const lines = linesByPanel[p];
    const isHeaderRegion = panel.role === 'FULL_WIDTH_TOP' || p === 0;
    if (!isHeaderRegion) {
      continue;
    }

    for (const line of lines.slice(0, 6)) {
      if (FUND_NAME_EXCLUDE_PATTERN.test(line.text)) {
        continue;
      }
      if (FUND_NAME_PATTERN.test(line.text) && line.text.length <= 100) {
        return line.text;
      }
      if (fallbackLine === null && line.maxHeight >= 11 && line.text.length >= 4 && line.text.length <= 80) {
        fallbackLine = line.text;
      }
    }
  }

  return fallbackLine;
}

/**
 * Runs the two-layer hybrid FSM across ordered panels to emit structured SQL metric candidates
 * and one lossless atomic fund-period DocumentChunk candidate.
 */
export function mapFactsheetPanelsToOutputs(input: FactsheetMappingInput): FactsheetMappingResult {
  const medianFontHeight = computeMedianFontHeight(input.panels);
  const linesByPanel = input.panels.map((panel) => groupPanelIntoVisualLines(panel.tokens));
  const fundName = inferFundName(input.panels, linesByPanel);

  let state: SectionState = { kind: 'CANONICAL', section: 'HEADER' };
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
    const lines = linesByPanel[p];
    for (const line of lines) {
      const canonicalMatch = matchCanonicalSection(line.text);
      if (canonicalMatch !== null) {
        state = { kind: 'CANONICAL', section: canonicalMatch.section };
        const sectionName = getSectionName(state);
        appendLine(sectionName, line.text);
        if (canonicalMatch.trailingText.length > 0) {
          recordMetricDrafts(extractMetricsForState(state, canonicalMatch.trailingText), sectionName);
        } else {
          // Some headers like "Unit Price (31/05/2026): Rs.10.0000" sit in HEADER before FUND_INFO.
          recordMetricDrafts(extractMetricsForState(state, line.text), sectionName);
        }
        continue;
      }

      const customHeading = detectCustomHeading(line, medianFontHeight);
      if (customHeading !== null && customHeading !== fundName) {
        state = { kind: 'CUSTOM', title: customHeading };
        customHeadingSet.add(customHeading);
        appendLine(getSectionName(state), line.text);
        continue;
      }

      const sectionName = getSectionName(state);
      appendLine(sectionName, line.text);

      // Extract top-level NAV lines even when they appear inside the page header banner.
      if (state.kind === 'CANONICAL' && state.section === 'HEADER') {
        const headerMetrics = extractFundInfoMetrics(line.text);
        recordMetricDrafts(headerMetrics, 'FUND_INFO');
      } else {
        recordMetricDrafts(extractMetricsForState(state, line.text), sectionName);
      }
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

  return {
    fundName,
    metrics,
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
