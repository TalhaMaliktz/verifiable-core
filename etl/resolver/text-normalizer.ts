import { isSuspiciousFundName } from '../records/fund-record.schema';

const APOSTROPHE_PATTERN = /['’‘`]/g;
const NON_ALNUM_PATTERN = /[^a-z0-9]+/g;

/**
 * Normalizes user queries and corpus aliases into one deterministic lookup key.
 * Runs in O(L) time and O(L) auxiliary space.
 */
export function normalizeAliasKey(raw: string): string {
  return raw
    .normalize('NFKC')
    .replace(APOSTROPHE_PATTERN, '')
    .toLowerCase()
    .replace(NON_ALNUM_PATTERN, ' ')
    .trim();
}

/**
 * Removes single-space separators from an already normalized alias key.
 */
export function compactAliasKey(normalizedKey: string): string {
  return normalizedKey.replace(/\s+/g, '');
}

const BOILERPLATE_HEADING_PATTERN = new RegExp(
  [
    "fund\\s+manager(?:['’]?s|s['’])(?:\\s+(?:report|comments?|review))?",
    'fund\\s+managers?\\s+(?:report|comments?|review)',
    "^fund\\s+managers?['’]?s?$",
    'in\\s+touch\\s+monthly',
    'investment\\s+plans?\\s+summary',
    'asset\\s+allocation',
    'return\\s+vs\\s+benchmark',
    '\\bvs\\s+benchmark\\b',
    '\\bfund\\s+size\\b',
    '\\bfund\\s+type\\b',
    '\\bfund\\s+performance\\b',
    '\\bkarachi\\b',
    '\\bhead\\s+office\\b',
    'ratios\\s+for\\s+the\\s+month',
    'value\\s+added\\s+services',
    'managers[’\']?\\s+comment',
    'funds\\s+prices',
    '^contents$',
    'non[-\\u2010\\s]performing',
    '\\bsuitability\\b',
    'also\\s+available',
    'basic\\s+fund\\s+information',
    'available\\s+collective\\s+schemes',
    'investment\\s+plan\\s+name',
    'top\\s+equity\\s+holding',
    'top\\s+tfc',
    'aum\\s+of\\s+the\\s+plan',
    'name\\s+of\\s+scheme',
    'last\\s+5\\s+years',
    'funds\\s+return\\s+history',
    'economic\\s+&\\s+markets?\\s+review',
    'collective\\s+investment\\s+markets?\\s+review',
    'cis\\s+plan\\s+summary',
    '^fund\\s+name\\s+fy',
    '^fund\\s+fund\\s+',
    '^debt\\s+sub\\s+fund$',
    '^stock\\s+fund$',
    '^fund$',
    '^plan-1$',
    '^plan\\s+as\\s+of$',
    '^review\\s*[\\u2013\\u2014-]',
    '^from\\s+cio',
    '^mufap',
    '^islamic\\s+chamber\\s+of\\s+commerce',
    '^category\\s+of\\s+collective',
    '^allocation\\s+plan\\s+of',
    '\\(an\\s+allocation\\s+plan\\s+of',
    '^metric\\s+ublp',
    '^period\\s+ublp',
    '^trust\\s+investment\\s+bank',
    'holds\\s+certain\\s+non-compliant',
    '^the\\s+investment\\s+objective',
    '\\bscheme\\b.*\\bprincipal\\b',
    '^astablefuture',
    '^startyourjurney',
    '^june2026$',
    '^march$',
    '^august\\s+2025$',
    '^july\\s+2025$',
    '^june\\s+2025$',
    '^october\\s+2025$',
    '^september$',
    '^april,?\\s+202',
    '^december,?\\s+202',
    '^february,?\\s+202',
    '^january,?\\s+202',
    '^july,?\\s+202',
    '^june,?\\s+202',
    '^march,?\\s+202',
    '^may,?\\s+202',
    '^november,?\\s+202',
    '^october,?\\s+202',
    '^september,?\\s+202',
    '^their\\s+pension\\s+savings',
    '^voluntary\\s+pension$',
    '^takaful\\s+flexi\\s+plan$',
    '^nbp\\s+fund\\s+management\\s+limited',
  ].join('|'),
  'i',
);

const MONTH_YEAR_SUFFIX_PATTERN =
  /\s+(?:JAN|FEB|MAR|APR|MAY|JUN|JUNE|JUL|JULY|AUG|SEP|SEPT|OCT|NOV|DEC)\s*['’]?\d{2,4}$/i;

const ALL_MONTH_NAMES =
  '(?:JANUARY|FEBRUARY|MARCH|APRIL|MAY|JUNE|JULY|AUGUST|SEPTEMBER|SEPT|OCTOBER|NOVEMBER|DECEMBER|JAN|FEB|MAR|APR|JUN|JUL|AUG|SEP|OCT|NOV|DEC)';

const ABL_PREFIX_PATTERN = new RegExp(
  `^(?:IN\\s*(?:FOCUS(?:FOCUS)?|FUND\\s+MANAGER(?:['’]?S|S['’])?\\s+REPORT)\\s*|FOCUS\\s+|FUND\\s+MANAGER(?:['’]?S|S['’])?\\s*(?:REPORT,?\\s*)?|,?\\s*${ALL_MONTH_NAMES}\\s*\\d{4}\\s*)+`,
  'i',
);
const ABL_IN_PREFIX_PATTERN = new RegExp(
  `^IN\\s+FUND\\s+MANAGER['’]?S?\\s+REPORT,?\\s*${ALL_MONTH_NAMES}\\s*\\d{4}\\s*`,
  'i',
);
const FIRST_CAPITAL_SUFFIX_PATTERN = /\s+MUFAP['’]?S?\s+Recommended\s+Format$/i;
const FAYSAL_TRAILING_RETURNS_PATTERN = /\s+(?:-\s+){2,}.*$/;
const NBP_FUNDS_SUFFIX_PATTERN = /\s+NBP\s+FUNDS$/i;
const NBP_BROKEN_PREFIX_PATTERN = /\bNB\s+P\b/g;
const AL_MEEZAN_CONT_PATTERN = /\s*\(\s*Cont\.{0,3}\s*\)$/i;
const SUMMARY_SUFFIX_PATTERN = /\s*[-–—]\s*(?:Summary)?\s*$/i;
const LEADING_ROW_INDEX_PATTERN = /^\d{1,2}\s+(?=Alfalah\b)/i;
const CIS_NAME_PREFIX_PATTERN = /^CIS\s+Name\s+/i;
const TRAILING_HEADER_NOISE_PATTERN = /\s+Fund['’]?s?\s+Information$/i;
const TRAILING_DATE_PATTERN = /\s+\d{1,2}-[A-Za-z]{3}-\d{2,4}$/i;
const FORMERLY_SUFFIX_PATTERN = /\s*\(\s*Formerly\b[^)]*\)\s*$/i;
const DANGLING_PREPOSITION_PATTERN = /\b(?:of|for|in|to|as|by|with|and|or)$/i;

const KNOWN_PDF_BOILERPLATE_STARTS_LOWER = /^[a-z-]/;
const NBP_KERNING_FIXES: readonly (readonly [RegExp, string])[] = [
  [/\bB\s+ALANCED\b/g, 'BALANCED'],
  [/\bS\s+ECTOR\b/g, 'SECTOR'],
  [/\bGOVER\s+NMENT\b/g, 'GOVERNMENT'],
  [/\bS\s+ECUR\s+ITIES\b/g, 'SECURITIES'],
  [/\bS\s+AVINGS\b/g, 'SAVINGS'],
  [/\bCAS\s+H\b/g, 'CASH'],
  [/\bIS\s+LAMIC\b/g, 'ISLAMIC'],
  [/\bMUS\s+TAHKAM\b/g, 'MUSTAHKAM'],
  [/\bTER\s+M\b/g, 'TERM'],
  [/\bENER\s+GY\b/g, 'ENERGY'],
  [/\bS\s+AR\s+MAYA\b/g, 'SARMAYA'],
  [/\bS\s+TOCK\b/g, 'STOCK'],
  [/\bPAKIS\s+TAN\b/g, 'PAKISTAN'],
  [/\bGR\s+OWTH\b/g, 'GROWTH'],
  [/\bTR\s+ADED\b/g, 'TRADED'],
  [/\(NB\s+F\)/g, '(NBF)'],
  [/\(NFS\s+F\)/g, '(NFSF)'],
  [/\(NGS\s+P-/g, '(NGSP-'],
  [/\(NGS\s+S\s+F\)/g, '(NGSSF)'],
  [/\(NIGS\s+P-/g, '(NIGSP-'],
  [/\(NIS\s+IF\)/g, '(NISIF)'],
  [/\(NIS\s+F\)/g, '(NISF)'],
  [/\(NS\s+IF\)/g, '(NSIF)'],
  [/\(NS\s+F\)/g, '(NSF)'],
  [/\(NB\s+PGETF\)/g, '(NBPGETF)'],
];

/**
 * Strips known noisy PDF header wrappers observed in PostgreSQL and rejects boilerplate headings.
 * Returns null when the input heading does not represent a clean fund title.
 */
export function cleanCorpusFundHeading(amc: string, rawHeading: string): string | null {
  let cleaned = rawHeading.normalize('NFKC').replace(/\s+/g, ' ').trim();
  if (cleaned.length === 0) {
    return null;
  }

  // Strip known AMC-specific header wrappers before boilerplate rejection checks.
  if (amc === 'ABL Asset Management') {
    cleaned = cleaned.replace(ABL_PREFIX_PATTERN, '').replace(ABL_IN_PREFIX_PATTERN, '').trim();
    cleaned = cleaned.replace(/^[,:\s-]+/, '').trim();
  } else if (amc === 'First Capital Investments') {
    cleaned = cleaned.replace(FIRST_CAPITAL_SUFFIX_PATTERN, '').trim();
  } else if (amc === 'Faysal Asset Management') {
    cleaned = cleaned.replace(FAYSAL_TRAILING_RETURNS_PATTERN, '').trim();
  } else if (amc === 'NBP Fund Management') {
    cleaned = cleaned.replace(NBP_BROKEN_PREFIX_PATTERN, 'NBP').replace(NBP_FUNDS_SUFFIX_PATTERN, '').trim();
    for (const [pattern, replacement] of NBP_KERNING_FIXES) {
      cleaned = cleaned.replace(pattern, replacement);
    }
  } else if (amc === 'Al Meezan Investment Management') {
    cleaned = cleaned.replace(AL_MEEZAN_CONT_PATTERN, '').trim();
  } else if (amc === '786 Investments') {
    cleaned = cleaned.replace(MONTH_YEAR_SUFFIX_PATTERN, '').trim();
  } else if (amc === 'Alfalah Asset Management') {
    cleaned = cleaned
      .replace(LEADING_ROW_INDEX_PATTERN, '')
      .replace(TRAILING_DATE_PATTERN, '')
      .replace(FORMERLY_SUFFIX_PATTERN, '')
      .trim();
  } else if (amc === 'JS Investments') {
    cleaned = cleaned.replace(SUMMARY_SUFFIX_PATTERN, '').trim();
  }

  cleaned = cleaned
    .replace(CIS_NAME_PREFIX_PATTERN, '')
    .replace(TRAILING_HEADER_NOISE_PATTERN, '')
    .trim();

  // Collapse exact full-string duplicates (e.g. "ABL Cash Fund ABL Cash Fund").
  const words = cleaned.split(/\s+/);
  if (words.length >= 2 && words.length % 2 === 0) {
    const half = words.length / 2;
    const left = words.slice(0, half).join(' ');
    const right = words.slice(half).join(' ');
    if (left.toLowerCase() === right.toLowerCase()) {
      cleaned = left;
    }
  }

  // Remove a trailing unmatched closing parenthesis left by column-split PDF titles.
  if (cleaned.endsWith(')') && !cleaned.includes('(')) {
    cleaned = cleaned.slice(0, -1).trim();
  }

  // Collapse stray trailing hyphens left after stripping report suffixes.
  cleaned = cleaned.replace(/\s*[-–—]\s*$/, '').trim();
  cleaned = cleaned.replace(/\s+/g, ' ');

  if (cleaned.length < 4 || cleaned.length > 110) {
    return null;
  }
  if (cleaned.includes('%')) {
    return null;
  }
  if (KNOWN_PDF_BOILERPLATE_STARTS_LOWER.test(cleaned)) {
    return null;
  }
  if (BOILERPLATE_HEADING_PATTERN.test(cleaned)) {
    return null;
  }
  if (DANGLING_PREPOSITION_PATTERN.test(cleaned)) {
    return null;
  }
  if (isSuspiciousFundName(cleaned) !== null) {
    return null;
  }
  // Reject truncated trailing NBP/FMR headings ending with a lone hyphen inside an open parenthesis.
  if (cleaned.includes('(') && !cleaned.includes(')')) {
    return null;
  }

  // Require at least one fund/plan/scheme/trust/etf/pension/saving/optimizer token or known name token.
  if (
    !/\b(fund|plan|scheme|trust|etf|optimizer|savings?|pension|money|equity|income|cash|dividend|takaful|wada|amdani|munafa|sovereign|liquid|asset|stock|index|value|growth|alpha|sector|financial|opportunity|energy|gold|balanced|aggressive|special|fixed|multi|capital|smarta?)\b/i.test(
      cleaned,
    )
  ) {
    return null;
  }

  return cleaned;
}

const PARENTHETICAL_SYMBOL_PATTERN = /\(((?:NI\(U\)T|[A-Za-z0-9][A-Za-z0-9_ -]{1,17}))\)\s*$/;
const PURE_DIGIT_OR_DATE_SYMBOL_PATTERN = /^\d+(?:[-/]\d+)*$/;
const IGNORED_PARENTHETICAL_WORDS =
  /^(?:cont|formerly|revised|draft|summary|note|pkr|rs|usd|frozen|pacra|vis|ytd|mtd|cagr|fytd|cytd|annualized|absolute|conventional|shariah|islamic|open-end|closed-end|cis|vps|rhs|lhs|stable outlook|nav|swwf|sts|tfc|com|fed|shc|ytm|nil)$/i;

/**
 * Extracts an official trailing parenthetical fund ticker when present (for example "Atlas Income Fund (AIF)").
 * Allows hyphens, underscores, internal single spaces, and nested "NI(U)T", while ignoring dates and editorial tags.
 */
export function extractParentheticalSymbol(
  fundName: string,
): { readonly cleanName: string; readonly symbol: string | null } {
  const trimmed = fundName.trim();
  const match = PARENTHETICAL_SYMBOL_PATTERN.exec(trimmed);
  if (!match) {
    return { cleanName: trimmed, symbol: null };
  }

  const candidate = match[1].replace(/\s+/g, ' ').trim();
  if (
    PURE_DIGIT_OR_DATE_SYMBOL_PATTERN.test(candidate) ||
    IGNORED_PARENTHETICAL_WORDS.test(candidate)
  ) {
    return { cleanName: trimmed, symbol: null };
  }

  const cleanName = trimmed.slice(0, match.index).replace(/\s*[-–—]\s*$/, '').trim();
  if (cleanName.length === 0) {
    return { cleanName: trimmed, symbol: null };
  }

  return { cleanName, symbol: candidate };
}
