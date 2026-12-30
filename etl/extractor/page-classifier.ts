import { ExtractedPage, PageClassification } from './extractor.schema';

const FACTSHEET_ANCHOR_PATTERNS: readonly RegExp[] = [
  /\bfund'?s?\s+information\b/i,
  /\bgeneral\s+information\b/i,
  /\bfund\s+details\b/i,
  /\bfund\s+statistics\b/i,
  /\bfund\s+net\s+assets\b/i,
  /\binvestment\s+objective\b/i,
  /\bfund\s+manager(?:'s|s'|s)?\s+comments?\b/i,
  /\bmanager(?:'s|s'|s)?\s+comments?\b/i,
  /\bfund\s+review\b/i,
  /\basset\s+allocation\b/i,
  /\bperformance\b/i,
  /\bbenchmark\b/i,
  /\blaunch\s+date\b/i,
  /\bfund\s+size\b/i,
  /\bnet\s+assets\b/i,
  /\bexpense\s+ratio\b/i,
  /\brisk\s+profile\b/i,
  /\bunit\s+price\b/i,
  /\bnav\b/i,
  /\bsharpe\s+ratio\b/i,
  /\bstandard\s+deviation\b/i,
];

const FACTSHEET_CORE_PATTERNS: readonly RegExp[] = [
  /\binvestment\s+objective\b/i,
  /\bfund\s+manager(?:'s|s'|s)?\s+comments?\b/i,
  /\bmanager(?:'s|s'|s)?\s+comments?\b/i,
  /\bfund'?s?\s+information\b/i,
  /\bgeneral\s+information\b/i,
  /\bfund\s+details\b/i,
  /\bfund\s+net\s+assets\b/i,
  /\bfund\s+statistics\b/i,
  /\basset\s+allocation\b/i,
  /\bexpense\s+ratio\b/i,
];

const COMMENTARY_HEADING_PATTERN =
  /(cio\s+note|from\s+the\s+cio|ceo'?s?\s+write-?up|capital\s+markets?\s+review|economic\s*(?:&|and)\s*markets?\s+review|economic\s+review|economy\s+review|economic\s+outlook|money\s+market\s+review|fixed\s+income\s+(?:market\s+)?review|debt\s+market\s+review|stock\s+market\s+review|equity\s+market\s+review|equity\s+review|shariah\s+compliant\s+market\s+review|market\s+review|market\s+outlook|macroeconomic\s+review)/i;

const MACRO_KEYWORD_PATTERN =
  /\b(inflation|cpi|gdp|sbp|policy\s+rate|kibor|kse-?100|kmi-?30|imf|fiscal|remittances|t-?bill|yield\s+curve|current\s+account)\b/gi;

const COMPLAINT_PATTERN =
  /complaint\s+handling\s+mechanism|dispute\s+resolution|investor\s+grievance/i;

const DISCLAIMER_PATTERN = /\bdisclaimer\b|subject\s+to\s+market\s+risk/i;

const BOILERPLATE_SUMMARY_PATTERN =
  /(\brisk\s+profile\s+of\s+(?:cis|collective\s+investment\s+schemes?)\b|\bfunds?\s+prices\s*&?\s*performance\b|\bnon-performing\s+(?:assets?|exposures?|investments?)\b|\bfunds?\s+return\s+history\b|\binvestment\s+plans?\s+overview\b|\bdetails?\s+of\s+investment\s+plans?\b)/i;

const INVESTMENT_PLANS_SUMMARY_PATTERN =
  /(investment\s+plans?\s+summary\s+report|total\s+number\s+of\s+investment\s+plans|cis\s+level\s+expense\s+breakdown|level\s+expense\s+breakdown[\s\S]{0,400}investment\s+plans?\s+overview|\bsummary\s+of\s+[a-z0-9\s&-]{3,60}\s+-\s+plans\b|\bformation\s+cost\b[\s\S]{0,120}\baudit\s+fee\b|\baudit\s+fee\b[\s\S]{0,120}\bformation\s+cost\b)/i;

const MULTI_FUND_LEFT_PATTERN =
  /(performance\s+summary|available\s+collective\s+schemes|investment\s+plans?\s+summary|cis\s+plan\s+summary|risk\s+profile\s+of\s+(?:cis|collective\s+investment\s+schemes?)|details?\s+of\s+investment\s+plans?|investment\s+plans?\s+overview|\bs\.?\s*no\.?\b|\bsr\.?\s*no\.?\b)/i;
const MULTI_FUND_RIGHT_PATTERN =
  /(risk\s+of\s+prin(?:ci|ic)pal\s+erosion|fund\s+category|funds\s+category|inception\s+date|category\s+of\s+the\s+scheme|risk\s+profile\s+of\s+the\s+scheme|date\s+of\s+launch)/i;
const SINGLE_FUND_NARRATIVE_PATTERN =
  /(investment\s+objective|fund\s+manager(?:'s|s'|s)?\s+comments?|manager(?:'s|s'|s)?\s+comments?|general\s+information|fund\s+details)/i;

function normalizePageText(raw: string): string {
  return raw
    .normalize('NFKC')
    .replace(/[’‘`]/g, "'")
    .replace(/[\u2010-\u2015]/g, '-')
    .replace(/\s+/g, ' ')
    .trim();
}

function countPatternHits(text: string, patterns: readonly RegExp[]): number {
  let hits = 0;
  for (const pattern of patterns) {
    if (pattern.test(text)) {
      hits++;
    }
  }
  return hits;
}

function countDistinctMacroKeywords(text: string): number {
  const seen = new Set<string>();
  const matches = text.matchAll(MACRO_KEYWORD_PATTERN);
  for (const match of matches) {
    seen.add(match[0].toLowerCase().replace(/\s+/g, ' '));
  }
  return seen.size;
}

function countCorruptCharacters(text: string): number {
  let corrupt = 0;
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    const isReplacement = code === 0xfffd;
    const isControl = code < 0x20 && code !== 0x09 && code !== 0x0a && code !== 0x0d;
    if (isReplacement || isControl) {
      corrupt++;
    }
  }
  return corrupt;
}

/**
 * Classifies one extracted PDF page in O(N) time and bounded auxiliary space before layout splitting.
 */
export function classifyPage(page: ExtractedPage): PageClassification {
  const tokenCount = page.tokens.length;
  let charCount = 0;
  let numericTokenCount = 0;
  let corruptCharCount = 0;
  const parts: string[] = [];

  for (const token of page.tokens) {
    const text = token.text;
    charCount += text.length;
    if (/\d/.test(text)) {
      numericTokenCount++;
    }
    corruptCharCount += countCorruptCharacters(text);
    parts.push(text);
  }

  const normalizedText = normalizePageText(parts.join(' '));
  const factsheetAnchorHits = countPatternHits(normalizedText, FACTSHEET_ANCHOR_PATTERNS);
  const factsheetCoreHits = countPatternHits(normalizedText, FACTSHEET_CORE_PATTERNS);
  const commentaryHeadingHit = COMMENTARY_HEADING_PATTERN.test(normalizedText);
  const macroHits = countDistinctMacroKeywords(normalizedText);
  const base = { tokenCount, numericTokenCount, charCount };

  // 1. Scanned, unreadable, or heading-only raster-table pages route to Ollama VLM fallback.
  if (tokenCount < 15 || charCount < 80) {
    return {
      category: 'SCANNED_IMAGE',
      reasons: ['low_token_or_char_density'],
      ...base,
    };
  }

  if (charCount > 0 && corruptCharCount / charCount > 0.15) {
    return {
      category: 'SCANNED_IMAGE',
      reasons: ['corrupt_glyph_stream'],
      ...base,
    };
  }

  if (factsheetAnchorHits >= 2 && tokenCount < 45 && numericTokenCount <= 5) {
    return {
      category: 'SCANNED_IMAGE',
      reasons: ['heading_only_raster_tables'],
      ...base,
    };
  }

  // 2. Multi-fund summary tables and SECP investment-plan fee breakdowns bypass single-fund panel splitting.
  if (
    INVESTMENT_PLANS_SUMMARY_PATTERN.test(normalizedText) &&
    !/\binvestment\s+objective\b/i.test(normalizedText) &&
    !/\bfund\s+manager(?:'s|s'|s)?\s+comments?\b/i.test(normalizedText)
  ) {
    return {
      category: 'MULTI_FUND_TABLE',
      reasons: ['investment_plans_summary_page'],
      ...base,
    };
  }

  if (
    MULTI_FUND_LEFT_PATTERN.test(normalizedText) &&
    MULTI_FUND_RIGHT_PATTERN.test(normalizedText) &&
    !SINGLE_FUND_NARRATIVE_PATTERN.test(normalizedText)
  ) {
    return {
      category: 'MULTI_FUND_TABLE',
      reasons: ['comparative_multi_fund_table'],
      ...base,
    };
  }

  // 3. Non-analytical regulatory, TOC, disclaimer, summary, and sparse cover pages are skipped.
  // Require zero factsheet core signals and no commentary signal so footer links never drop real pages.
  if (
    COMPLAINT_PATTERN.test(normalizedText) &&
    factsheetCoreHits === 0 &&
    !commentaryHeadingHit &&
    macroHits < 3
  ) {
    return {
      category: 'BOILERPLATE',
      reasons: ['complaint_handling_policy'],
      ...base,
    };
  }

  if (
    /\btable\s+of\s+contents\b/i.test(normalizedText) ||
    (/\bcontents\b/i.test(normalizedText) && factsheetCoreHits === 0 && !commentaryHeadingHit)
  ) {
    return {
      category: 'BOILERPLATE',
      reasons: ['table_of_contents'],
      ...base,
    };
  }

  if (BOILERPLATE_SUMMARY_PATTERN.test(normalizedText) && factsheetCoreHits === 0) {
    return {
      category: 'BOILERPLATE',
      reasons: ['disclaimer_or_risk_summary'],
      ...base,
    };
  }

  if (
    DISCLAIMER_PATTERN.test(normalizedText) &&
    factsheetCoreHits === 0 &&
    !commentaryHeadingHit &&
    macroHits < 2
  ) {
    return {
      category: 'BOILERPLATE',
      reasons: ['disclaimer_or_risk_summary'],
      ...base,
    };
  }

  if (tokenCount < 45 && factsheetCoreHits === 0 && !commentaryHeadingHit) {
    return {
      category: 'BOILERPLATE',
      reasons: ['sparse_cover_page'],
      ...base,
    };
  }

  // 4. Market commentary pages are retained as AMC-period RAG chunks without SQL metrics.
  if (commentaryHeadingHit && factsheetCoreHits < 2) {
    return {
      category: 'MARKET_COMMENTARY',
      reasons: ['commentary_heading_anchor'],
      ...base,
    };
  }

  if (charCount >= 500 && factsheetCoreHits === 0 && macroHits >= 2) {
    return {
      category: 'MARKET_COMMENTARY',
      reasons: ['macro_narrative_continuation'],
      ...base,
    };
  }

  // 5. Require genuine single-fund factsheet core anchors before entering layout splitting.
  if (factsheetCoreHits >= 2 || (factsheetCoreHits >= 1 && factsheetAnchorHits >= 3)) {
    return {
      category: 'FUND_FACTSHEET',
      reasons: ['factsheet_anchor_match'],
      ...base,
    };
  }

  // 6. Conservative fallback: unmatched pages never enter FUND_FACTSHEET on numeric density alone.
  if (charCount >= 500 && macroHits >= 2) {
    return {
      category: 'MARKET_COMMENTARY',
      reasons: ['fallback_macro_prose'],
      ...base,
    };
  }

  return {
    category: 'BOILERPLATE',
    reasons: ['fallback_unmatched_page'],
    ...base,
  };
}
